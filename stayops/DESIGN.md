# StayOps — 설계안

> 상태: 1차 설계 + 동작하는 프로토타입 (샘플 데이터). 실제 OTA 연동은 아직 없음.
> 모텔 이름, 객실 수, 요금, 경쟁 모텔 목록은 모두 설정 파일/화면에서 바꿀 수 있게 했다.

## 1. 목표

모텔 사장이 채널 5곳(네이버, 여기어때, 놀(NOL/야놀자), 꿀스테이, 아고다) + Google Calendar 예약을
한 화면에서 보고, 빈 방 기준으로 가격·판매 채널을 자동으로 조절하고, 근처 경쟁 모텔 가격과
비교해서 내 가격을 정하는 내부 운영 앱. 외부 판매가 아니라 **내부 운영 도구**다.

## 2. 폴더 구조

```
stayops/
  DESIGN.md            이 문서
  README.md            실행 방법, 설정, Mock vs 실연동 구분
  package.json         외부 의존성 없음 (Node 내장 http/fs만 사용)
  server.js            정적 서빙 + API 서버 (어댑터/규칙 엔진 포함)
  lib/
    store.js           data/state.json 영속 저장/로드 (원자적 저장)
    ics.js             .ics 파싱
    adapters.js        Google Calendar + OTA 5사 어댑터 인터페이스/스텁
  data/
    state.json         실행 시 자동 생성 (예약·규칙·경쟁 모텔 영속 상태)
  test/
    api.test.js        API 테스트 (Node 내장 node:test)
  public/
    index.html         달력 / 가격 엔진 / 경쟁가 대시보드 3개 탭
    app.js             프론트엔드 (달력 렌더, 규칙 UI, 시뮬레이션, 경쟁가 표)
    style.css          스타일 (채널 색상 포함)
```

## 3. 데이터 모델

### 3.1 rooms (객실)

```json
{ "id": "R301", "number": "301", "typeId": "DLX", "floor": 3, "status": "available" }
```

- `typeId`: `DLX`(디럭스) / `MINI`(미니룸)
- 객실 타입: `{ id, name, basePrice, capacity, count }`
- **해밀스테이 확정: 총 16실 — 디럭스 14실(3층 301·302·303·305·306·307·308, 5층 501·502·503·505·506·507·508, 기본가 85,000원 임시값), 미니룸 2실(3층 309·5층 509, 기본가 45,000원 임시값). 4호(304·504)는 없는 호실.**
  객실 수/타입/기본가는 `server.js`의 `CONFIG`에서 바꾼다.

### 3.2 bookings (예약)

```json
{
  "id": "B0001", "roomId": "R301", "typeId": "DLX",
  "channel": "naver",            // naver | yeogi | nol | kkulstay | agoda | google | manual
  "guestName": "홍*동",          // 샘플은 마스킹
  "checkIn": "2026-12-11", "checkOut": "2026-12-13",
  "nights": 2, "pricePerNight": 85000, "totalPrice": 170000,
  "status": "confirmed",         // confirmed | cancelled | noshow | checkedin
  "source": "mock"               // mock | ics | google | ota
}
```

- 날짜는 `checkIn <= 날짜 < checkOut` 구간으로 점유를 계산한다.
- 취소된 예약은 점유에서 제외한다.

### 3.3 channels (채널)

| id | 이름 | 색상 | 비고 |
|---|---|---|---|
| naver | 네이버 | #03C75A | |
| yeogi | 여기어때 | #FF5A5F | |
| nol | 놀 (NOL/야놀자) | #7B61FF | |
| kkulstay | 꿀스테이 | #FFB300 | |
| agoda | 아고다 | #FF6B35 | |
| google | Google Calendar | #4285F4 | 직접/캘린더 동기화 |
| manual | 직접/전화 | #607D8B | 수기 입력 |

### 3.4 pricingRules (가격 규칙)

```json
{
  "id": "rule-1", "enabled": true,
  "name": "잔여 2실 이하: 채널 일부 닫기 + 15% 인상",
  "condition": { "remainingRooms": "<=2", "scope": "type" },
  "actions": [
    { "type": "closeChannel", "channels": ["agoda", "kkulstay"] },
    { "type": "raisePricePct", "value": 15 }
  ]
}
```

- 조건은 객실 타입별 잔여실 수(`remainingRooms`) 기준. 범위: `type`(타입별) 또는 `all`(전체).
- 액션 종류: `closeChannel`(채널 판매 중단), `raisePricePct`(%), `raisePriceKrw`(원),
  `lowerPricePct`(%), `openChannel`(채널 다시 열기).
- 규칙은 `GET /api/pricing/rules`로 조회, 화면에서 토글/수정 가능(프로토타입은 메모리 저장).
- **시뮬레이션(dry-run)**: `POST /api/pricing/simulate` — 실제 가격/채널을 바꾸지 않고,
  주어진 날짜·규칙으로 “어떤 채널이 닫히고, 가격이 얼마가 되는지”만 계산해서 로그와 함께 반환한다.

### 3.5 competitors (경쟁 모텔)

```json
{
  "id": "C1", "name": "○○모텔", "distanceKm": 0.8,
  "prices": { "weekday": 45000, "weekend": 60000, "sameDay": 50000 }
}
```

- 기본 반경: 3km (화면에서 변경 가능). 반경 밖 경쟁사는 목록에서 제외 표시.
- 비교 항목: 평일가/주말가/당일가, 내 가격과의 차이(+/- 원, %), 추천가(경쟁가 평균 ± 조정값).

## 4. 화면 설계

단일 페이지, 탭 3개. 상단에 “샘플 데이터” 배지를 항상 표시한다.

### 4.1 탭 1 — 통합 달력

- 보기: 일간 / 주간 / 월간 전환. 객실 타입 필터, 채널 필터(색상 범례).
- 각 셀: 날짜 × 객실. 예약이 있으면 채널 색상 바로 표시, 빈 방은 “예약 가능”.
- 클릭: 예약 추가(수기), 예약 상세/수정/취소. 날짜 범위 선택으로 여러 날 예약 가능.
- 하단 요약: 날짜별 잔여실, 점유율, 채널별 예약 수.

### 4.2 탭 2 — 가격 엔진

- 현재 규칙 목록(토글, 조건/액션 편집), 규칙 추가 폼.
- 시뮬레이션: 날짜 + 객실 타입 선택 → “시뮬레이션 실행” → 결과 표(채널별 열림/닫힘,
  기본가 → 적용가, 적용된 규칙)와 실행 로그.
- “적용” 버튼은 프로토타입에서는 실제 가격을 바꾸지 않고 시뮬레이션 결과만 저장한다
  (실연동 단계에서 `applyPricing`으로 분리).

### 4.3 탭 3 — 경쟁가 대시보드

- 반경 설정(km), 경쟁 모텔 추가/삭제/이름·거리·가격 편집.
- 표: 모텔명, 거리, 평일/주말/당일가, 내 가격과의 차이, 추천가.
- 차트: 막대 차트(순수 CSS/JS, 외부 라이브러리 없음)로 평일가 비교.
- 추천가 로직: 경쟁가 평균을 기준으로, 내 평일가는 평균의 ±5% 밴드 안에 들도록 제안.
  (프로토타입 제안값 — 최종 가격은 사장이 정한다.)

## 5. API / 어댑터 인터페이스

서버는 Node 내장 `http`만 사용한다. 모든 API는 `/api/*` JSON이다.

| 메소드 | 경로 | 설명 |
|---|---|---|
| GET | /api/status | 모텔 설정, 오늘 요약(잔여실/점유율) |
| GET | /api/rooms | 객실 + 타입 목록 |
| GET | /api/bookings?from=&to= | 예약 목록 (기간 필터) |
| POST | /api/bookings | 예약 추가 (중복 예약 검사) |
| PATCH | /api/bookings/:id | 예약 수정/취소 |
| GET | /api/channels | 채널 목록 + 색상 |
| GET | /api/pricing/rules | 가격 규칙 목록 |
| POST | /api/pricing/rules | 규칙 추가/수정 |
| POST | /api/pricing/simulate | 가격 시뮬레이션 (dry-run) |
| GET | /api/competitors?radiusKm= | 경쟁 모텔 목록 |
| POST | /api/competitors | 경쟁 모텔 추가/수정 |
| GET | /api/calendar/sample.ics | 샘플 .ics 다운로드 (Google Calendar 가져오기 연습용) |
| POST | /api/calendar/ics | .ics 텍스트 업로드 → 파싱 (dry-run, 확정 안 함) |
| POST | /api/calendar/ics/confirm | 파싱한 이벤트를 예약으로 확정 (빈 방 자동 배정, 중복은 conflicts) |
| GET | /api/sync/status | 채널별 어댑터 설정 상태 (configured / 필요한 환경변수) |
| POST | /api/sync/run | 전체 채널 동기화 dry-run (가격 변경·채널 닫기 절대 안 함) |

### 3.6 state.json (영속 상태)

`data/state.json` — `{ version, updatedAt, nextBooking, bookings, pricingRules, competitors }`.
서버 시작 시 읽고, 없으면 샘플로 초기 생성. 모든 변경(예약 추가/취소, 규칙 변경,
경쟁 모텔 변경, .ics 확정)은 즉시 원자적 저장(임시 파일 → rename)한다.
객실 설정(CONFIG)은 코드에 두고 state.json에는 넣지 않는다. 손상된 파일은
`state.json.corrupt-<시간>`으로 백업하고 샘플로 다시 만든다.

### 5.1 OTA 어댑터 (실연동용 인터페이스, `lib/adapters.js`)

```js
// lib/adapters.js — ChannelAdapter 인터페이스
class ChannelAdapter {
  listBookings(from, to);   // 해당 채널 예약 조회
  updatePrice(roomType, price); // 가격 변경
  closeChannel(roomType);   // 판매 중단
  openChannel(roomType);    // 판매 재개
  status();                 // { channel, configured, mode, detail }
}
```

- 키가 없으면 `configured: false`이고, 모든 호출은 `NotConfiguredError`로 거부한다
  (조용히 실패하거나 값을 지어내지 않는다).
- 실제 연동 시 채널별로 `NaverAdapter`, `YeogiAdapter`, `NolAdapter`, `KkulstayAdapter`,
  `AgodaAdapter`를 이 인터페이스에 맞춰 구현하고, 각 채널 파트너센터 계정/키를
  **환경변수**로 주입한다 (`NAVER_PARTNER_ID`/`NAVER_API_KEY` 등, README 표 참조).
  **키/자격증명을 코드에 넣지 않는다.**
- `GET /api/sync/status`로 채널별 설정 상태를, `POST /api/sync/run`으로
  dry-run 동기화 요약을 확인할 수 있다. `sync/run`은 가격 변경·채널 닫기를 절대 하지 않는다.

### 5.2 Google Calendar 동기화 설계

1. **가져오기(.ics)**: Google Calendar → 설정 → 캘린더 내보내기(.ics) → 이 앱에서
   `.ics` 파일 업로드 → `DTSTART/DTEND/SUMMARY` 파싱 → 예약 후보로 표시 →
   사장이 확인 후 확정. 프로토타입은 샘플 .ics와 파싱 스텁만 제공한다.
2. **API 동기화(실연동)**: Google Calendar API OAuth 2.0(캘린더 읽기/쓰기 스코프) →
   `events.list`로 예약 이벤트를 주기적으로 가져오고, 이 앱 예약 변경 시
   `events.insert/update/delete`로 반영. 양방향 동기화는 중복 방지를 위해
   이벤트 ID ↔ 예약 ID 매핑 테이블이 필요하다. `lib/adapters.js`의
   `GoogleCalendarAdapter`는 `.ics URL` 경로(`GOOGLE_CALENDAR_ICS_URL`, 읽기 전용 후보)와
   API OAuth 경로(`GOOGLE_CALENDAR_ID` + OAuth 클라이언트)를 구분하고, 설정 없으면
   `configured: false`를 보고한다. API 토큰 교환/호출 구현은 아직 스텁이다.
3. **충돌 규칙**: 같은 객실·같은 날짜에 두 소스 예약이 있으면, 나중에 들어온 예약을
   “충돌 검토” 상태로 두고 사장이 직접 정한다. 자동 덮어쓰지 않는다.

## 6. 중복 예약(Overbooking) 방지 규칙

1. 예약 추가/수정 시, 해당 객실(`roomId`)의 `checkIn <= d < checkOut` 구간에
   `confirmed/checkedin` 상태 예약이 이미 있으면 저장 거부 (`409 conflict`).
2. 객실 미지정(타입만 지정) 예약은 해당 타입의 빈 방을 자동으로 배정하고,
   빈 방이 없으면 저장 거부.
3. 채널 자동 닫기: 잔여실이 규칙 임계값 이하가 되면, 해당 채널의 신규 예약을
   받지 않는 것으로 표시한다 (프로토타입은 시뮬레이션 결과로만 표시).
4. Google Calendar/ICS 가져오기는 “후보” 상태로 먼저 넣고, 충돌이 있으면
   확정 전에 사장에게 보여준다.

## 7. 가격 규칙 예시

| 규칙 | 조건 | 액션 |
|---|---|---|
| 마감 임박 인상 | 타입 잔여 ≤ 2실 | 아고다·꿀스테이 닫기, 가격 +15% |
| 주말 수요 인상 | 금·토, 잔여 ≤ 3실 | 가격 +10% |
| 평일 공실 할인 | 평일, 잔여 ≥ 5실 | 가격 −10%, 전 채널 열기 |
| 당일 특가 | 당일, 잔여 ≥ 4실 | 가격 −15% (당일만) |

## 8. 실연동 전 체크리스트

- [ ] 각 OTA 파트너센터 계정/ API 키 (사용자/금콩/태콩이 제공 — 절대 코드에 하드코딩 금지)
- [ ] Google Calendar API OAuth 클라이언트 ID/시크릿 + 캘린더 ID
- [x] 실제 객실 수/타입/기본가 확정 — 해밀스테이 디럭스 14 / 미니룸 2, 총 16실, 호실 번호는 실제(301~309·501~509, 4호 없음) (기본가는 임시값)
- [ ] 가격 규칙 임계값/인상폭 사장 확정
- [ ] 경쟁 모텔 목록/반경 확정 (현재 샘플 5곳, 반경 3km 기본값)
- [ ] 예약 확정 전 사장 확인 워크플로우 (자동 확정 vs 수동 확인)

## 9. 가정 사항

- 모텔 이름: 해밀스테이.
- 객실: 16실, 2개 타입 (디럭스 14 / 미니룸 2). 호실 번호는 실제(3층 301~309, 5층 501~509, 4호 없음). 기본가는 임시값 (디럭스 85,000원 / 미니룸 45,000원, 사장 확정 전).
- 날짜 기준: 프로토타입 샘플 예약은 2026-12-11 전후 2주.
- 경쟁가: 샘플 5곳, 기본 반경 3km (사장/사용자가 반경·이름 아직 미제공).
- 모든 가격·예약은 샘플이며, 실제 매출/예약과 무관하다.
