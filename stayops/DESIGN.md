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
    calendar.js        구글 캘린더 제목 파서/생성 ([호실][타입/대실]-[이름]([채널])([도/차]) [시간])
    adapters.js        Google Calendar + OTA 5사 어댑터 인터페이스/스텁
  data/
    state.json         실행 시 자동 생성 (예약·규칙·경쟁 모텔 영속 상태)
  test/
    api.test.js        API 테스트 (Node 내장 node:test)
    calendar.test.js   캘린더 제목 파서/가져오기/호실 배정 테스트
  public/
    index.html         3단 메뉴(예약관리/객실관리/설정) + 달력 / 가격 엔진 / 경쟁가 대시보드
    app.js             프론트엔드 (달력 렌더, 규칙 UI, 시뮬레이션, 경쟁가 표)
    style.css          스타일 (채널 색상 포함)
```

## 3. 데이터 모델

### 3.1 rooms (객실)

```json
{ "id": "R301", "number": "301", "typeId": "DLX", "floor": 3, "status": "available" }
```

- `typeId`: `DLX`(디럭스) / `MINI`(미니룸). (2026-12-11 확정으로 16실 모두 타입이 정해져 `null`은 없다.)
- **해밀스테이 확정: 총 16실 — 3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509 (3자리). 304호·504호는 없다.**
  호실별 타입(2026-12-11 확정): **301·302·303·305·306·307·308 = 디럭스, 309 = 미니룸 /
  501·502·503·505·506·507·508 = 디럭스, 509 = 미니룸** (디럭스 14 + 미니 2).
  `server.js`의 `KNOWN_ROOM_TYPES`에 들어 있다. 타입 미확인 객실은 가격 시뮬레이션의
  타입별 집계에서 제외되고, 달력 타입 필터에서는 모든 타입에 함께 보인다.
- **대실은 객실 타입이 아니라 예약 종류**다 (`bookings.kind = 'dayuse'`).
  캘린더 제목의 `대실`은 그 예약이 당일 시간대 이용이라는 뜻이다.
- **상품 타입(요금)과 배정 호실 타입(재고)은 별개다** (2026-12-11 사장 확정).
  `bookings[].typeId`는 손님이 결제한 상품 타입으로, 캘린더 제목의 `미니/디럭스`를
  따른다. 미니로 결제한 손님을 디럭스 호실에 배정해도 요금은 미니(45,000원)로 남고,
  제목도 `305미니-…`처럼 호실만 앞에 붙는다. 반대로 잔여 객실(재고)은 배정된
  호실(`bookings[].roomId`)의 타입 기준으로 차감한다 — 미니 손님이 묵는 305호는
  디럭스 잔여에서 빠지고, 미니룸(309·509) 잔여는 줄지 않는다.

### 3.2 bookings (예약)

```json
{
  "id": "B0001", "roomId": "R301", "typeId": "DLX",
  "channel": "naver",            // naver | yeogi | nol | kkulstay | agoda | google | cash | card
  "guestName": "홍*동",          // 샘플은 마스킹
  "checkIn": "2026-12-11", "checkOut": "2026-12-13",
  "nights": 2, "pricePerNight": 85000, "totalPrice": 170000,
  "status": "confirmed",         // confirmed | cancelled | noshow | checkedin | checkedout
  "source": "mock",              // mock | ics | google | ota | calendar
  "kind": "stay",                // stay(숙박) | dayuse(대실)
  "assignment": "assigned",      // assigned | unassigned (미배정: roomId null)
  "transport": "walk",           // walk(도보) | car(차량) | null
  "timeRange": null,             // 대실 시간대 { startHour, endHour } (예: 15-20)
  "calendarEventId": null,       // 구글 캘린더 이벤트 ID (가져온 예약)
  "calendarTitle": null          // 원본 캘린더 제목
}
```

- 날짜는 `checkIn <= 날짜 < checkOut` 구간으로 점유를 계산한다.
  대실(`dayuse`)은 당일만 점유한다 (`checkIn == checkOut`).
- 취소된 예약은 점유에서 제외한다.
- `overbooked`: 저장된 필드가 아니라 **계산 필드**다. 같은 날짜·같은 호실에
  숙박(`kind != 'dayuse'`)이 2건 이상 겹치면 해당 예약들에 `overbooked: true`가
  붙는다 (`GET /api/bookings`, `GET /api/status`의 `overbookedCount`).
  어떤 날짜의 확정 숙박 예약 건수가 16실을 넘어가면 16번째 이후의 초과분
  예약도 오버부킹으로 표시한다. 대실과 숙박의 겹침은 오버부킹으로 세지 않는다.
- `roomChanged`: 객실 지정 예약이 겹쳐서 다른 빈 호실로 재배정됐을 때 `true`,
  `originalRoomId`에 원래 방을 기록한다.
- `autoAssigned`: 타입 단위 예약(`roomId` 없음)에서 빈 호실을 자동 배정했으면 `true`.

### 3.3 channels (채널)

| id | 이름 | 색상 | 비고 |
|---|---|---|---|
| naver | 네이버 | #03C75A | |
| yeogi | 여기어때 | #E53935 | |
| nol | 놀 (NOL/야놀자) | #1E88E5 | |
| kkulstay | 꿀스테이 | #EAB308 | |
| agoda | 아고다 | #7E57C2 | |
| google | Google Calendar | #4285F4 | 캘린더 동기화 원본(예약 채널 아님) |
| cash | 현금 | #6B7280 | 현장 결제 — 채널 표기 없는 예약 중 '카드'가 없으면 현금 |
| card | 카드 | #6B7280 | 현장 결제 — 제목/이름에 '카드'가 있으면 카드 |

옛 `manual`(직접/전화) 채널은 폐지됐다(2026-12-12). 이미 저장된 manual/direct 예약은
로드할 때 제목·이름을 보고 `card` 또는 `cash`로 바로잡는다(`lib/store.js` normalize).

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
- **경쟁사 만실 인상**(`type: 'competitorSoldout'`, 2026-12-12): `competitorIds[]`(비우면 반경 내 전체)·
  `competitorSource: 'yeogi'`·`raisePct`/`raiseKrw`·`maxRaiseKrw`(상한). 판정은 `lib/rules.js`.
  - 스냅샷(`competitorMeta.collectedAt`)이 **6시간 이상 지났거나 없으면** 인상하지 않고 `보류`.
  - 스냅샷이 신선하고 지정 경쟁 숙소가 **만실**(`todaySoldOut` 또는 `todayRemainCount === 0`)이면 인상액 계산(상한 적용).
  - 결과는 언제나 **`미리보기(실제 반영 대기)`** — `dryRun: true`, `appliedToChannels: false`. 채널 실제 가격을 바꾸는 경로는 없다.

### 3.5 competitors (경쟁 모텔) — 2026-12-11 실제 수집 10곳

`lib/competitors.js`에 스냅샷으로 저장, `lib/store.js`가 시드·마이그레이션한다
(구버전 샘플 5곳은 서버 기동 시 실제 10곳으로 자동 교체, 버전 6).

```json
{
  "id": "C1", "name": "토요코인 대구 동성로", "address": "대구광역시 중구 동성로1길 15",
  "lat": null, "lon": null, "distanceKm": null, "distanceMethod": null,
  "distanceNote": "좌표 미확인 — 거리 확인 불가",
  "prices": { "weekday": 57267, "weekend": null, "sameDay": null },
  "priceNote": "평일 싱글 조식포함 아고다 실결제 57,267원. 주말/당일 미확인.",
  "sourceName": "TRVLOGUE 토요코인 후기 / Trip.com",
  "sourceUrl": "https://www.trvlogue.com/ko/toyoko-inn-daegu-dongseongro",
  "collectedAt": "2026-12-11T21:15:00+09:00", "verified": true
}
```

- 10곳: 토요코인 대구 동성로, 브라운도트 대구동성로점, 대구 동성로 헤븐스토리,
  H Avenue 대구 동성로 대구역점, 대구 동성로 호텔 AU, 노블스테이호텔,
  스타비앤비 동성로, 대구 동성로 MTM, 동성로 스테이, 랑데자뷰 대구동성로점.
- **가격은 확인된 값만, 미확인은 null(확인 불가)** — 지어내지 않는다.
  평일/주말/당일 구분 가격이 확인된 곳은 스타비앤비 1곳뿐(평일 57,000원,
  토요일 169,000원, 금요일 99,000원). 나머지 6곳은 Trip.com/후기 기준
  1박 최저가를 평일 란에 두고 priceNote에 근거를 적었다.
  가격 전부 미확인 3곳: MTM, 동성로 스테이, 랑데자뷰.
- **거리: 좌표 확인된 3곳만 haversine 직선거리**(MTM 1.08km, 동성로 스테이
  1.61km, 랑데자뷰 1.22km — 해밀스테이 35.857217, 128.597399 기준).
  나머지 7곳은 좌표 미확인이라 distanceKm: null, inRadius: null(판정 불가).
- 기본 반경: 3km (화면에서 변경 가능). 반경 밖 경쟁사는 목록에서 제외 표시.
- 비교 항목: 평일가/주말가/당일가, 해밀스테이 디럭스 기본가(85,000원)와의
  차이(`diff.weekday/weekend/sameDay`, 미확인 시 null), 추천가
  (`GET /api/competitors/summary`의 `suggestedPrice` = 반경 안 평일가 확인된
  곳들의 평일 평균 — 지금은 반경 안 3곳 모두 가격 미확인이라 null).
- 수집기: `collectCompetitors()`가 스냅샷을 반환한다. 실시간 가격 수집은
  채널 어댑터가 붙으면 이 함수를 교체하는 방식으로 연결한다.
  `POST /api/competitors/refresh`로 최신 수집 결과로 다시 채울 수 있다.
- 프론트 주의: `public/app.js`의 renderComps는 아직 null 가격을 가정하지
  않는다 (가격 미확인 곳의 차액이 -85,000원으로 잘못 표시되고 평균이 0이 됨).
  콩 담당 프론트에서 null-safe 처리 필요 — 백엔드는 건드리지 않는다.

## 4. 화면 설계

링콩앱처럼 **3단 메뉴: 예약관리 / 객실관리 / 설정**. 상단에 “샘플 데이터” 배지를 항상 표시한다.
프론트 다듬기는 콩 담당이고, 백엔드는 API/데이터 구조 + 탭 전환 뼈대만 준비했다.

### 4.0 3단 메뉴

- **예약관리**: 기존 3개 탭(통합 달력 / 가격 엔진 / 경쟁가 대시보드).
- **객실관리**: `GET /api/rooms-control`로 오늘 객실 상태(빈 방/입실 중/입실 완료/청소 중)를 보고,
  `POST /api/rooms-control`로 입실/퇴실/청소를 기록한다. 입실하면 오늘 예약이 `checkedin`,
  퇴실하면 `checkedout`으로 바뀐다. 기록은 `state.json`의 `roomControlLog`에 남는다.
- **설정**: `GET/PATCH /api/settings`로 외부 URL(객실 화면 등)과 경쟁 모텔 반경, 브라우저 실행기 위치를 바꾼다. 파트너 계정은 전용 엔드포인트 `GET/PATCH/DELETE /api/settings/partners`로 저장하고, 비밀번호는 마스킹해서만 반환한다.
  설정은 `state.json`의 `settings`에 저장된다.

### 4.1 탭 1 — 통합 달력

- 보기: 일간 / 주간 / 월간 전환. 채널 색상 범례는 유지하되 타입·채널 필터는 화면에서 뺐다(2026-12-12).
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
| GET | /api/status | 모텔 설정, 오늘 요약(잔여실/점유율/오버부킹 수/미배정 수) |
| GET | /api/rooms | 객실 + 타입 목록 (16실, 304·504 없음) |
| GET | /api/rooms/grid | 호실판용 층별 객실 상태 (층당 8실, 공실/숙박/대실/오버부킹 + 미배정) |
| POST | /api/channels/:id/open | 채널 열기 실행 작업 생성 (세션·비밀번호 없는 식별자 있으면 큐, 둘 다 없을 때만 409) |
| POST | /api/channels/:id/close | 채널 닫기 실행 작업 생성 (세션·비밀번호 없는 식별자 있으면 큐, 둘 다 없을 때만 409) |
| GET | /api/settings/partners | 파트너 계정 조회 (마스킹 반환) |
| PATCH | /api/settings/partners | 파트너 계정 저장 (비밀번호 마스킹 반환) |
| DELETE | /api/settings/partners/:channel | 파트너 계정 삭제 |
| GET | /api/bookings?from=&to= | 예약 목록 (기간 필터, `overbooked` 계산 필드 포함) |
| POST | /api/bookings | 예약 추가 — 객실 지정 또는 타입 단위 자동 배정 (아래 §6 참조) |
| PATCH | /api/bookings/:id | 예약 수정/취소 (취소·퇴실 시 자동 차단 다시 평가) |
| GET | /api/channels/blocks | 날짜별 자동 차단 기록 (`?date=` 필터, 활성 목록 포함) |
| POST | /api/bookings/:id/assign-room | 미배정 예약에 호실 지정 + 캘린더 제목 업데이트 훅 |
| GET | /api/channels | 채널 목록 + 색상 |
| GET | /api/pricing/rules | 가격 규칙 목록 (경쟁사 만실 규칙은 `status`·`statusReason` 동봉) |
| POST | /api/pricing/rules | 규칙 추가/수정 (잔여실 기준 / `competitorSoldout` 경쟁사 만실 인상) |
| POST | /api/pricing/simulate | 가격 시뮬레이션 (dry-run 전용 — `ruleStatuses`·`competitorRules`·`previewOnly: true`) |
| GET | /api/competitors?radiusKm= | 경쟁 모텔 목록 — `{ ok, competitors, schedule, scheduleTimes, nextRunAt }` (`?format=array`는 옛 배열 응답) |
| GET | /api/competitors/schedule | 경쟁가 자동 수집 스케줄 (하루 4회 `times`·`nextRunAtKst`) |
| GET | /api/competitors/summary | 경쟁가 요약 (추천가 = 반경 안 평일가 평균, 미확인 시 null) |
| POST | /api/competitors | 경쟁 모텔 추가/수정 (가격 모르면 null) |
| POST | /api/competitors/refresh | 최신 수집 결과(10곳)로 교체 |
| GET | /api/calendar/sample.ics | 샘플 .ics 다운로드 (Google Calendar 가져오기 연습용) |
| POST | /api/calendar/ics | .ics 텍스트 업로드 → 파싱 (dry-run, 확정 안 함) |
| POST | /api/calendar/ics/confirm | 파싱한 이벤트를 예약으로 확정 (빈 방 자동 배정, 중복은 conflicts) |
| POST | /api/import/calendar | 캘린더 이벤트 배열(JSON) 가져오기 — 실무 제목 파서 적용, 호실 필터링·미배정 저장·오버부킹 표시 |
| GET | /api/settings | 설정 조회 (외부 URL, 경쟁 반경, 실행기 위치, 파트너 계정 마스킹) |
| PATCH | /api/settings | 설정 변경 (state.json에 저장, partnerAccounts는 전용 엔드포인트로만) |
| GET | /api/rooms-control | 오늘 객실 상태 (빈 방/입실 중/입실 완료/청소 중) |
| POST | /api/rooms-control | 입실/퇴실/청소 기록 (예약 상태 전이 포함) |
| GET | /api/sync/status | 채널별 어댑터 설정 상태 (configured / 필요한 환경변수) |
| GET | /api/sync/spec | 채널별 실연동 필요 값 스펙 (환경변수명만, 값 없음) |
| POST | /api/sync/run | 전체 채널 동기화 dry-run (가격 변경·채널 닫기 절대 안 함) |

### 3.6 state.json (영속 상태)

`data/state.json` — `{ version, updatedAt, nextBooking, bookings, pricingRules, competitors, settings, roomControlLog, channelControlLog, channelBlocks }`.
서버 시작 시 읽고, 없으면 샘플로 초기 생성. 모든 변경(예약 추가/취소, 규칙 변경,
경쟁 모텔 변경, .ics 확정, 캘린더 가져오기, 호실 배정, 설정 변경, 객실관리 기록)은 즉시 원자적 저장(임시 파일 → rename)한다.
객실 설정(CONFIG)은 코드에 두고 state.json에는 넣지 않는다. 손상된 파일은
`state.json.corrupt-<시간>`으로 백업하고 샘플로 다시 만든다.
구버전 state(v1, 구 호실 R201/R101 등)를 읽으면 `lib/store.js`가 새 호실로 재배정하고
`settings`/`roomControlLog`와 예약 신규 필드를 채운다.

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

**실무 제목 포맷** (태경이 쓰는 그대로, `lib/calendar.js`):
`[호실][타입/대실]-[이름]([채널])([도/차]) [시간]`
- 예: `306디럭스-황선민(때)도`, `307대실-전혜수(야)도 15-20`, `509미니-양승재(때)차`,
  `508대실-박민국(꿀)차 15-20`, `301미니-daeseop kim(아)도`
- 미배정: `미니-윤승주(때)차`, `디럭스-정효진(때)도`
- 채널 코드: `(때)`여기어때, `(야)`놀/야놀자, `(아)`아고다, `(꿀)`꿀스테이, `(네)`네이버.
  이동: `(도)`도보, `(차)`차량. 시간 `15-20`은 대실 시간대.
- 숙박은 체크인 당일~체크아웃일, 대실은 당일 시간대.

1. **가져오기**: `POST /api/import/calendar`에 이벤트 배열
   `[{ id, title, start, end }]`을 보내면 제목을 파싱해 예약으로 저장한다.
   `301,302,303,305,306,307,308,309 / 501,502,503,505,506,507,508,509`로 시작하는 이벤트만 객실 예약으로 가져오고 (304호·504호는 없는 호실이라 제외),
   그 외(노르·해밀·개인 일정 등)는 `excluded`로 돌려준다.
   미배정 제목은 `roomId: null, assignment: 'unassigned'`로 저장하고,
   `POST /api/bookings/:id/assign-room { roomId }`로 호실을 지정하면
   예약이 바뀌고 캘린더 제목 앞에 호실이 붙는다
   (예: `미니-윤승주(때)차` → `301미니-윤승주(때)차`).
   제목 업데이트는 `GoogleCalendarAdapter.updateEventTitle()` 진입점
   (Calendar API `events.update` 스텁) — 실제 API 토큰이 없으면
   `not-configured`로 보고하고, `.ics URL`만으로는 제목 업데이트가 안 된다.
   같은 이벤트를 두 번 가져오면 `duplicateCount`로 건너뛴다.
2. **.ics 가져오기**: Google Calendar → 설정 → 캘린더 내보내기(.ics) → 이 앱에서
   `.ics` 파일 업로드 → `DTSTART/DTEND/SUMMARY` 파싱 → 예약 후보로 표시 →
   사장이 확인 후 확정. 프로토타입은 샘플 .ics와 파싱 스텁만 제공한다.
3. **API 동기화(실연동)**: Google Calendar API OAuth 2.0(캘린더 읽기/쓰기 스코프) →
   `events.list`로 예약 이벤트를 주기적으로 가져오고, 이 앱 예약 변경 시
   `events.insert/update/delete`로 반영. 양방향 동기화는 중복 방지를 위해
   이벤트 ID ↔ 예약 ID 매핑(`calendarEventId`)을 쓴다. `lib/adapters.js`의
   `GoogleCalendarAdapter`는 `.ics URL` 경로(`GOOGLE_CALENDAR_ICS_URL`, 읽기 전용 후보)와
   API OAuth 경로(`GOOGLE_CALENDAR_ID` + OAuth 클라이언트)를 구분하고, 설정 없으면
   `configured: false`를 보고한다. API 토큰 교환/호출 구현은 아직 스텁이다.
4. **충돌 규칙**: 같은 객실·같은 날짜에 숙박이 두 건 이상 겹치면
   `overbooked: true`로 표시하고 사장이 직접 정한다. 자동 덮어쓰지 않고,
   가져오기에서 자동 거부하지도 않는다.

### 5.3 채널별 실연동 필요 값 스펙

`GET /api/sync/spec`으로도 같은 내용을 JSON으로 볼 수 있다. **값은 여기에 두지 않고
환경변수명으로만 주입한다** (자격증명·쿠키·토큰을 코드/파일에 넣지 말 것).

| 채널 | 방법 | 필요한 것 | 환경변수 |
|---|---|---|---|
| Google Calendar | .ics URL (읽기 전용) | 캘린더 비공개 .ics 주소 | `GOOGLE_CALENDAR_ICS_URL` |
| Google Calendar | Calendar API (양방향) | OAuth 클라이언트 ID/시크릿, 캘린더 ID, 리프레시 토큰 (`calendar.events` 스코프) | `GOOGLE_CALENDAR_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN` |
| 아고다 | Gmail 예약 메일 + ICS | 아고다 예약 확인 메일 수신 Gmail 계정, Gmail API OAuth 리프레시 토큰 | `AGODA_GMAIL_OAUTH_CLIENT_ID`, `AGODA_GMAIL_OAUTH_CLIENT_SECRET`, `AGODA_GMAIL_REFRESH_TOKEN` |
| 아고다 | 파트너 포털 스크래핑 훅 | 아고다 파트너(익스트라넷) 로그인 세션 쿠키 | `AGODA_PORTAL_SESSION_COOKIE` |
| 아고다 | 파트너 API (있을 경우) | 파트너 ID / API 키 (발급 여부 미확인) | `AGODA_PARTNER_ID`, `AGODA_API_KEY` |
| 네이버 | 파트너센터 세션/쿠키 동기화 | 파트너센터 로그인 세션 쿠키, 파트너 ID (공식 API가 있으면 키 경로로 교체) | `NAVER_PARTNER_ID`, `NAVER_PARTNER_SESSION_COOKIE`, `NAVER_API_KEY` |
| 여기어때 | 파트너센터 세션/쿠키 동기화 | 파트너센터 로그인 세션 쿠키, 파트너 ID | `YEOGI_PARTNER_ID`, `YEOGI_PARTNER_SESSION_COOKIE`, `YEOGI_API_KEY` |
| 놀 (NOL) | 파트너센터 세션/쿠키 동기화 | 파트너센터 로그인 세션 쿠키, 파트너 ID | `NOL_PARTNER_ID`, `NOL_PARTNER_SESSION_COOKIE`, `NOL_API_KEY` |
| 꿀스테이 | 파트너센터 세션/쿠키 동기화 | 파트너센터 로그인 세션 쿠키, 파트너 ID | `KKULSTAY_PARTNER_ID`, `KKULSTAY_PARTNER_SESSION_COOKIE`, `KKULSTAY_API_KEY` |

- 세션/쿠키는 만료되면 재로그인해서 다시 넣어줘야 한다. 쿠키를 파일에 저장하지 않고
  실행 환경의 환경변수로만 주입한다.
- 아고다 Gmail 메일의 발신·제목 규칙은 실메일을 보고 확정해야 한다 (아직 미확인).

## 6. 중복 예약(Overbooking) 방지 규칙

1. **타입 단위 예약**: `POST /api/bookings`에 `roomId` 없이 `typeId`(디럭스/미니)
   또는 `kind: 'dayuse'`(대실)로 예약하면, 해당 날짜에 빈 호실을 자동 배정한다
   (확정 타입 객실 우선 → 타입 미확인 객실). 빈 호실이 없으면 거부하지 않고
   미배정(`assignment: 'unassigned'`, `roomId: null`)으로 저장한다. 타입이 다른
   확정 객실(예: 디럭스 예약을 미니룸에)로는 배정하지 않는다.
2. **겹침 시 재배정**: 객실을 지정한 숙박 예약이 같은 날짜·같은 호실의 기존
   예약과 겹치면, 먼저 다른 빈 호실로 재배정한다. 재배정되면 `roomChanged: true`,
   `originalRoomId`에 원래 방을 기록하고 `overbooked`는 아니다. 빈 호실이
   하나도 없을 때만 원래 방에 그대로 저장하고 오버부킹으로 표시한다 (409 거부 안 함).
   대실은 당일 시간대 이용이라 숙박과 겹쳐도 막지 않는다.
   화면의 호실 카드도 같은 규칙이다 — 같은 방에 대실+숙박(또는 대실 여러 건)이 있어도
   '방 이동' 경고를 띄우지 않고, 경고는 숙박+숙박이 실제로 겹칠 때만이다
   (`public/room-card.js` `moveConflict`). 대실/숙박이 함께 있으면 예약 한 건씩
   개별 칸(위 = 대실, 아래 = 숙박)으로 그려 각각 따로 끌어 옮길 수 있다. 자세한 화면 규칙은 README
   "영업일 기준 = 오전 11:00 · 호실 카드 2단" 참고.
3. 캘린더 가져오기(`POST /api/import/calendar`)는 숙박이 겹쳐도 저장하고
   `overbooked: true`로 표시한다 (자동 거부하지 않음). 같은 날짜·같은 호실에
   숙박이 2건 이상이면 해당 예약들과 `GET /api/status`의 `overbookedCount`에
   경고가 뜬다. 대실과 숙박의 겹침은 오버부킹으로 세지 않는다.
4. **정원 초과**: 어떤 날짜의 확정 숙박 예약 건수(미배정 포함)가 16실을
   넘어가면, 16번째 이후의 초과분 예약만 오버부킹으로 표시한다.
5. **채널 자동 차단/재오픈** (규칙 rule-5): 해당 날짜 확정 숙박 예약이 15개
   이상이면 남은 파트너 채널 5곳(네이버·여기어때·놀·꿀스테이·아고다)을 자동
   차단하고 `state.channelBlocks`에 기록한다. 취소·조기 퇴실로 15개 미만이
   되면 차단이 풀린다(재오픈). `GET /api/channels/blocks`로 확인하고,
   `POST /api/pricing/simulate` 결과의 `autoBlock` 필드(dry-run)에서도 볼 수 있다.
   조기 퇴실은 `POST /api/rooms-control { action: 'checkout' }`으로 처리한다 —
   퇴실한 방의 남은 숙박 날짜가 비면서 차단이 다시 평가된다.
6. Google Calendar/ICS 가져오기는 “후보” 상태로 먼저 넣고, 충돌이 있으면
   확정 전에 사장에게 보여준다.

## 7. 가격 규칙 예시

| 규칙 | 조건 | 액션 |
|---|---|---|
| 마감 임박 인상 | 타입 잔여 ≤ 2실 | 아고다·꿀스테이 닫기, 가격 +15% |
| 주말 수요 인상 | 금·토, 잔여 ≤ 3실 | 가격 +10% |
| 평일 공실 할인 | 평일, 잔여 ≥ 5실 | 가격 −10%, 전 채널 열기 |
| 당일 특가 | 당일, 잔여 ≥ 4실 | 가격 −15% (당일만) |
| 자동 차단 (rule-5) | 해당 날짜 예약 ≥ 15개 | 파트너 채널 5곳 전부 닫기 (취소·조기 퇴실 시 재오픈) |

## 8. 실연동 전 체크리스트

- [ ] 각 OTA 파트너센터 계정/ API 키 또는 로그인 세션 쿠키 (사용자/금콩/태콩이 제공 — 절대 코드에 하드코딩 금지, DESIGN.md §5.3 표 참조)
- [ ] Google Calendar API OAuth 클라이언트 ID/시크릿 + 캘린더 ID + 리프레시 토큰 (또는 .ics URL — 읽기 전용)
- [ ] 아고다 Gmail 예약 메일 발신·제목 규칙 실메일로 확인
- [x] 실제 객실 수/호실 확정 — 해밀스테이 16실 (3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509, 304호·504호 없음)
- [x] 호실별 고정 타입 확정 (301~308·501~508 디럭스, 309·509 미니룸 — 2026-12-11)
- [x] 대실 요금 확정 — **기본 30,000원** (사장 확정 2026-12-13). 요금이 비어 있는 대실만 채우고, 이미 있는 금액(25,000·35,000원 등)은 그대로 둔다 (`lib/dayuse-price.js`, `CONFIG.dayuseBasePrice`)
- [x] 경쟁 모텔 목록 확정 — 2026-12-11 수집 동성로 실제 10곳 (가격·거리 미확인 항목은 null/확인 불가 표기), 반경 3km 기본값
- [ ] 예약 확정 전 사장 확인 워크플로우 (자동 확정 vs 수동 확인)

## 9. 가정 사항

- 모텔 이름: 해밀스테이.
- 객실: 16실, 3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509 (304호·504호 없음). 호실별 타입은 301~308·501~508 디럭스, 309·509 미니룸으로 확정.
  기본가는 임시값 (디럭스 85,000원 / 미니룸 45,000원, 사장 확정 전). 대실 요금은 미확정.
- 날짜 기준: 프로토타입 샘플 예약은 2026-12-11 전후 2주.
- 경쟁가: 2026-12-11 수집 동성로 실제 10곳(lib/competitors.js 스냅샷), 기본 반경 3km. 가격·거리 미확인 항목은 null(확인 불가).
- 모든 가격·예약은 샘플이며, 실제 매출/예약과 무관하다.
