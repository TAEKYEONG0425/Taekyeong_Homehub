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
    channels/          OTA 5사 채널 어댑터 (실연동 구조)
      base.js          공통 인터페이스 (상태 조회·마감/오픈·동기화·presence 확인)
      agoda.js         아고다 (Gmail 예약 메일 + YCS 포털 세션 + 파트너 API)
      yeogi.js         여기어때 (파트너센터 세션/쿠키 스크래핑 훅)
      nol.js           놀 (NOL/야놀자, 파트너센터 세션/쿠키 스크래핑 훅)
      kkulstay.js      꿀스테이 (파트너센터 세션/쿠키 스크래핑 훅)
      naver.js         네이버 (파트너센터 세션/쿠키 스크래핑 훅)
      index.js         어댑터 레지스트리 (createChannelAdapters)
      queue.js         채널 작업 큐 (마감/오픈/동기화 순차 처리·재시도·claim/complete)
  data/
    state.json         실행 시 자동 생성 (예약·규칙·경쟁 모텔 영속 상태)
  test/
    api.test.js        API 테스트 (Node 내장 node:test)
    calendar.test.js   캘린더 제목 파서/가져오기/호실 배정 테스트
    settings.test.js   설정·파트너 계정·채널 개폐·호실판 테스트
    auto-assign.test.js 타입 단위 예약·재배정·자동 차단·조기 퇴실 테스트
    channels.test.js   채널 어댑터·작업 큐·채널 API·15개 차단 신호 테스트
  public/
    index.html         3단 메뉴(예약관리/객실관리/설정) + 달력 / 가격 엔진 / 경쟁가 대시보드
    app.js             프론트엔드 (달력 렌더, 규칙 UI, 시뮬레이션, 경쟁가 표)
    style.css          스타일 (채널 색상 포함)
```

## 3. 데이터 모델

### 3.1 rooms (객실)

```json
{ "id": "R301", "number": "301", "typeId": "MINI", "floor": 3, "status": "available" }
```

- `typeId`: `DLX`(디럭스) / `MINI`(미니룸). `null` = 타입 미확인.
- **해밀스테이 확정: 총 16실 — 3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509 (3자리). 304호·504호는 없다.**
  호실별 고정 타입은 일부만 확인됨: **301·509 = 미니, 306 = 디럭스**,
  나머지 13실은 미확인(`null`)이다. 타입이 확정되면 `server.js`의
  `KNOWN_ROOM_TYPES`에 채우면 된다. 타입 미확인 객실은 가격 시뮬레이션의
  타입별 집계에서 제외되고, 달력 타입 필터에서는 모든 타입에 함께 보인다.
- **대실은 객실 타입이 아니라 예약 종류**다 (`bookings.kind = 'dayuse'`).
  캘린더 제목의 `대실`은 그 예약이 당일 시간대 이용이라는 뜻이다.

### 3.2 bookings (예약)

```json
{
  "id": "B0001", "roomId": "R301", "typeId": "MINI",
  "channel": "naver",            // naver | yeogi | nol | kkulstay | agoda | google | manual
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
| GET | /api/status | 모텔 설정, 오늘 요약(잔여실/점유율/오버부킹 수/미배정 수) |
| GET | /api/rooms | 객실 + 타입 목록 (16실, 304·504 없음) |
| GET | /api/rooms/grid | 호실판용 층별 객실 상태 (층당 8실, 공실/숙박/대실/오버부킹 + 미배정) |
| POST | /api/channels/:id/open | 채널 열기 — 작업 큐에 넣는다 (dry-run 기본, 계정 미설정 시 409) |
| POST | /api/channels/:id/close | 채널 닫기 — 작업 큐에 넣는다 (dry-run 기본, 계정 미설정 시 409) |
| POST | /api/channels/close-today | 오늘(KST) 파트너 5채널 한 번에 닫기 — 계정 있는 채널만 작업 생성 (없으면 skipped, 전부 없으면 409) |
| POST | /api/channels/open-today | 오늘(KST) 파트너 5채널 한 번에 열기 (close-today와 동일) |
| POST | /api/channels/sync | 파트너 5채널 동기화 일괄 — 작업 5개 생성 (dry-run 기본, 프론트가 이미 부르는 경로) |
| GET | /api/channels/jobs | 작업 목록 — `?status=pending_bridge&limit=20` 브리지 대기 작업 조회 (bridgeStatus 기준) |
| POST | /api/channels/jobs/:id/claim | 브리지 계약: live 작업 가져가기 (헤더 `x-stayops-bridge` 토큰 필수) |
| POST | /api/channels/jobs/:id/heartbeat | 브리지 계약: 수행 중 생존 신호 (claimed → running) |
| POST | /api/channels/jobs/:id/complete | 브리지 계약: 결과 보고 (done\|failed) |
| POST | /api/channels/jobs/:id/approve | 승인 대기 작업 승인 (앱/사장용, 토큰 불필요) |
| GET | /api/channels/bridge/presence | 브리지 계약: 브리지 연결 상태 (토큰 필수, 120초 내 신호면 present) |
| GET | /api/channels/status | OTA 5사 어댑터 상태 일괄 조회 (configured / presence) |
| GET | /api/channels/:id/status | 채널 어댑터 상태 (configured / mode / missingEnv) |
| GET | /api/channels/:id/presence | 라이브 세션 presence 확인 (세션 있는지 여부만, 값 없음) |
| POST | /api/channels/:id/sync | 채널 동기화 — 작업 큐에 넣는다 (dry-run 기본) |
| GET | /api/channels/queue | 채널 작업 큐 목록 + 통계 |
| POST | /api/channels/queue/drain | 대기 중인 dry-run 작업 전부 순차 처리 |
| POST | /api/channels/queue/:id/claim | live 작업을 외부 실행기가 가져간다 |
| POST | /api/channels/queue/:id/complete | 외부 실행기가 작업 결과 보고 (applied / 오류) |
| GET | /api/settings/partners | 파트너 계정 조회 (마스킹 반환) |
| PATCH | /api/settings/partners | 파트너 계정 저장 (비밀번호 마스킹 반환) |
| DELETE | /api/settings/partners/:channel | 파트너 계정 삭제 |
| GET | /api/bookings?from=&to= | 예약 목록 (기간 필터, `overbooked` 계산 필드 포함) |
| POST | /api/bookings | 예약 추가 — 객실 지정 또는 타입 단위 자동 배정 (아래 §6 참조) |
| PATCH | /api/bookings/:id | 예약 수정/취소 (취소·퇴실 시 자동 차단 다시 평가) |
| GET | /api/channels/blocks | 날짜별 자동 차단 기록 (`?date=` 필터, 활성 목록 포함) |
| POST | /api/bookings/:id/assign-room | 미배정 예약에 호실 지정 + 캘린더 제목 업데이트 훅 |
| GET | /api/channels | 채널 목록 + 색상 |
| GET | /api/pricing/rules | 가격 규칙 목록 |
| POST | /api/pricing/rules | 규칙 추가/수정 |
| POST | /api/pricing/simulate | 가격 시뮬레이션 (dry-run) |
| GET | /api/competitors?radiusKm= | 경쟁 모텔 목록 |
| POST | /api/competitors | 경쟁 모텔 추가/수정 |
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

### 5.1 OTA 어댑터 (실연동 구조, `lib/channels/`)

```js
// lib/channels/base.js — BaseChannelAdapter 공통 인터페이스
class BaseChannelAdapter {
  status();                 // { channel, configured, mode, presence, missingEnv, detail }
  checkPresence();          // 라이브 세션이 지금 잡혀 있는지 (있는지 여부만)
  listBookings({ from, to, dryRun }); // 해당 채널 예약 조회
  closeChannel(opts);       // 판매 중단
  openChannel(opts);        // 판매 재개
  sync({ from, to, dryRun });// 동기화 요약
}
```

- 채널별 파일: `lib/channels/agoda.js`(`AgodaAdapter`: Gmail 예약 메일 +
  YCS 포털 세션 + 파트너 API), `yeogi.js`, `nol.js`, `kkulstay.js`,
  `naver.js` (파트너센터 세션/쿠키 스크래핑 훅). 레지스트리는
  `lib/channels/index.js`의 `createChannelAdapters()` — `GET /api/channels/status`로
  5사 상태를 한 번에 본다.
- 키가 없으면 `configured: false`이고, live 호출은 `NotConfiguredError`로
  거부한다 (조용히 실패하거나 값을 지어내지 않는다).
- **세션 처리**: 로그인 세션/쿠키는 서버에 저장하지 않는다. 환경변수에서만
  읽는다 (금콩이 보안 경로로 세션을 잡아 서버 실행 환경에 환경변수로 넣어주는
  구조). `checkPresence()`는 세션 환경변수가 있는지만 보고하고, 값 자체는
  로그·응답·작업 기록 어디에도 남기지 않는다. 세션이 없으면
  `mode: 'not-configured'`로 명확히 보고한다.
- **dry-run**: 네트워크를 쓰지 않고 실제 적용도 하지 않는다. dry-run 결과는
  "무엇을 요청할지" 계획(plan)과 `applied: false`만 돌려준다. 가짜 예약
  데이터를 실제인 것처럼 만들지 않는다.
- **포털 주소**: 아고다 YCS(`https://ycs.agoda.com`)만 확정. 여기어때·놀·네이버
  파트너센터 주소는 미확인(`portalUrlVerified: false`), 꿀스테이 주소는 아직
  없음 — 금콩 확인 후 채워야 한다. 주소가 없으면 live 조회는 거부된다.
- `GET /api/sync/status`로 채널별 설정 상태를, `POST /api/sync/run`으로
  dry-run 동기화 요약을 확인할 수 있다. `sync/run`은 가격 변경·채널 닫기를 절대 하지 않는다.

### 5.1a 채널 작업 큐 (`lib/channels/queue.js`)

채널 작업(마감/오픈/동기화)은 큐에 넣고 순차 처리한다.

- **dry-run 작업**은 서버 안의 워커가 바로 처리한다 (실제 적용 없음,
  `applied: false`). `POST /api/channels/queue/drain`으로 대기 중인
  dry-run 작업을 전부 처리할 수 있다.
- **live 작업**(`dryRun: false`)은 서버가 임의로 실행하지 않는다. 외부 실행기
  (모텔 PC / haemil 서버)가 `POST /api/channels/queue/:id/claim`으로 가져가고,
  `POST /api/channels/queue/:id/complete`로 결과를 보고한다.
- **재시도**: 일시적 오류(네트워크 등)만 최대 3회까지 다시 시도한다.
  세션 미설정(`NotConfiguredError`)처럼 다시 시도해도 안 되는 오류는
  재시도하지 않고 바로 실패로 기록한다.
- **중복 방지**: `enqueueIfAbsent(key, ...)` — 같은 날짜·채널·동작의 신호가
  대기/진행 중이면 새로 넣지 않는다.
- **기록**: 완료된 작업은 `channelControlLog`에 남겨 `state.json`에 영속
  저장한다. 작업 기록에는 세션/쿠키/비밀번호 값을 절대 남기지 않는다
  (payload에는 loginId까지만).
- **브리지 상태머신** (`bridgeStatus`, 브리지가 보는 작업 상태):
  `needs_approval → queued → pending_bridge → claimed → running → done|failed`.
  live 작업은 enqueue 직후 `pending_bridge`가 된다 (서버가 임의로 실행하지
  않음). dry-run 작업은 서버 워커가 처리하고 `bridgeStatus`는 서버 상태와
  같이 움직인다 (`queued → running → done|failed`). `requireApproval: true`로
  만든 작업은 `needs_approval`에서 시작하고 `POST /api/channels/jobs/:id/approve`로만
  넘어간다. 브리지 계약 4종(`claim`/`heartbeat`/`complete`/`presence`)은
  헤더 `x-stayops-bridge` 토큰 필수 — 토큰은 환경변수 `STAYOPS_BRIDGE_TOKEN`으로만
  받는다 (값은 코드·파일·응답·로그에 두지 않음). 토큰 미설정 시 503,
  토큰 없음/불일치 시 401. heartbeat는 claimed 작업을 running으로 넘기고
  생존 신호를 갱신한다. `GET /api/channels/jobs?status=pending_bridge&limit=20`으로
  브리지가 가져갈 작업을 조회한다.
- **날짜는 전부 KST 기준**: `d()`/`fmt()`는 UTC 자정 기준으로 동작하고,
  "오늘"은 `todayKst()`로 구한다. 서버 TZ가 UTC여도 KST 00~09시에 날짜가
  하루 밀리지 않는다. 프론트 `addDays()`도 같은 패턴(로컬 자정 + toISOString)으로
  하루가 밀렸던 것을 UTC 산술로 고쳤다.
- **15개 자동 차단 신호**: 해당 날짜 확정 숙박 예약이 15개 이상이면
  `refreshAutoBlocks()`가 채널 5곳의 마감(close) 작업을 큐에 넣는다
  (dry-run, `reason: '자동 차단: ...'`). 취소·조기 퇴실로 15개 미만이 되면
  재오픈(open) 신호 5개가 큐로 간다. 자동 차단 기록 자체는
  `state.channelBlocks` + `GET /api/channels/blocks`에 남는다.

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
3. 캘린더 가져오기(`POST /api/import/calendar`)는 숙박이 겹쳐도 저장하고
   `overbooked: true`로 표시한다 (자동 거부하지 않음). 같은 날짜·같은 호실에
   숙박이 2건 이상이면 해당 예약들과 `GET /api/status`의 `overbookedCount`에
   경고가 뜬다. 대실과 숙박의 겹침은 오버부킹으로 세지 않는다.
4. **정원 초과**: 어떤 날짜의 확정 숙박 예약 건수(미배정 포함)가 16실을
   넘어가면, 16번째 이후의 초과분 예약만 오버부킹으로 표시한다.
5. **채널 자동 차단/재오픈** (규칙 rule-5): 해당 날짜 확정 숙박 예약이 15개
   이상이면 남은 파트너 채널 5곳(네이버·여기어때·놀·꿀스테이·아고다)을 자동
   차단하고 `state.channelBlocks`에 기록한다. 동시에 마감(close) 신호 5개가
   채널 작업 큐(`lib/channels/queue.js`)로 간다 (dry-run — 실제 파트너센터
   적용은 live 실행기가 claim해서 수행). 취소·조기 퇴실로 15개 미만이
   되면 차단이 풀리고(재오픈) 재오픈 신호 5개가 큐로 간다.
   `GET /api/channels/blocks`로 차단 기록을, `GET /api/channels/queue`로
   큐 신호를 확인하고, `POST /api/pricing/simulate` 결과의 `autoBlock` 필드(dry-run)에서도 볼 수 있다.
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
- [ ] 파트너센터 로그인 세션 확보 (금콩이 보안 경로로 세션 잡기 — 서버에 쿠키·비밀번호 저장 금지, 환경변수로만 주입. `GET /api/channels/:id/presence`로 확인)
- [ ] live 마감/오픈 실행기 연결 (모텔 PC 또는 haemil 서버 Playwright — `POST /api/channels/queue/:id/claim` → `complete` 흐름, 지금은 dry-run만 동작)
- [ ] 파트너센터 주소 확인 (여기어때·놀·네이버 `portalUrlVerified: false`, 꿀스테이 주소 없음 — 금콩 확인 후 `lib/channels/*.js`에 채울 것)
- [ ] Google Calendar API OAuth 클라이언트 ID/시크릿 + 캘린더 ID + 리프레시 토큰 (또는 .ics URL — 읽기 전용)
- [ ] 아고다 Gmail 예약 메일 발신·제목 규칙 실메일로 확인
- [x] 실제 객실 수/호실 확정 — 해밀스테이 16실 (3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509, 304호·504호 없음)
- [ ] 호실별 고정 타입 확정 (현재 확인된 것만: 301·509 미니, 306 디럭스, 나머지 13실 미확인)
- [ ] 대실 요금 확정 (현재 대실은 `pricePerNight: null`, 총액 0원으로 저장됨)
- [ ] 미니룸 기본가 확정 (현재 45,000원 임시값), 가격 규칙 임계값/인상폭 사장 확정
- [ ] 경쟁 모텔 목록/반경 확정 (현재 샘플 5곳, 반경 3km 기본값)
- [ ] 예약 확정 전 사장 확인 워크플로우 (자동 확정 vs 수동 확인)

## 9. 가정 사항

- 모텔 이름: 해밀스테이.
- 객실: 16실, 3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509 (304호·504호 없음). 호실별 타입은 301·509 미니, 306 디럭스만 확인됨.
  기본가는 임시값 (디럭스 85,000원 / 미니룸 45,000원, 사장 확정 전). 대실 요금은 미확정.
- 날짜 기준: 프로토타입 샘플 예약은 2026-12-11 전후 2주.
- 경쟁가: 샘플 5곳, 기본 반경 3km (사장/사용자가 반경·이름 아직 미제공).
- 모든 가격·예약은 샘플이며, 실제 매출/예약과 무관하다.
