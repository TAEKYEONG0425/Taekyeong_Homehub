# StayOps — 모텔 통합 예약 / 가격 / 경쟁가 프로토타입

> **샘플/데모 데이터만 사용합니다.** 화면의 예약·가격·경쟁가는 실제 예약/매출이 아닙니다.

## 실행 방법 (로컬)

```bash
cd stayops
node server.js
# → http://localhost:3000
```

- Node.js 18+ 필요. 외부 의존성 없음 (`package.json`에 dependencies 없음).
- 포트 변경: `PORT=3001 node server.js`
- 상태 파일 위치 변경: `STATE_FILE=/tmp/stayops-state.json node server.js` (기본값 `data/state.json`)

## 데이터 저장 (영속화)

- 예약·가격 규칙·경쟁 모텔은 **`data/state.json`**에 저장됩니다. 서버를 껐다 켜도 유지돼요.
- 서버 시작 시 `data/state.json`을 읽고, 없으면 샘플 데이터로 초기 생성합니다.
- 파일이 손상되면 `data/state.json.corrupt-<시간>`으로 백업하고 샘플로 다시 만듭니다.
- 예약 추가/취소, 규칙 변경, 경쟁 모텔 변경 시마다 즉시 저장합니다 (원자적 저장: 임시 파일 쓰고 이름 바꾸기).
- ⚠️ `data/state.json`은 샘플 데이터 포함 — 실제 운영 DB가 아닙니다. `stayops/.gitignore`에 포함돼 있어 Git에는 올라가지 않습니다.

## 해밀스테이 설정

- 모텔: **해밀스테이** — 실제 호실 **3층 301,302,303,305,306,307,308,309 / 5층 501,502,503,505,506,507,508,509, 총 16실** (304호·504호는 없음).
- 호실별 고정 타입은 일부만 확인됨: **301·509 = 미니, 306 = 디럭스**, 나머지 13실은 미확인.
  타입이 확정되면 `server.js` 상단 `KNOWN_ROOM_TYPES`에 채우면 된다.
- 기본가 (**임시값, 사장 확정 전**): 디럭스 85,000원 / 미니룸 45,000원. 대실 요금은 미확정이라
  대실 예약은 `pricePerNight: null`, 총액 0원으로 저장된다. `server.js` 상단 `CONFIG`에서 변경.

## 화면

1. **예약관리** — 통합 달력(채널 5곳 + Google Calendar + 직접 예약, 일간/주간/월간, 객실 타입·채널 필터,
   예약 추가/취소, 오버부킹 배지·미배정 표시), 가격 엔진(규칙 목록/토글/추가, 시뮬레이션 dry-run),
   경쟁가 대시보드(반경 기본 3km, 내 가격과 차이, 추천가, 막대 차트).
2. **객실관리** — 오늘 객실 상태(빈 방/입실 중/입실 완료/청소 중), 입실/퇴실/청소 기록.
3. **설정** — 객실 화면·대시보드 외부 URL, 경쟁 모텔 반경, 파트너 계정(ID/비밀번호), 브라우저 실행기 위치 저장 (`state.json`의 `settings`). 비밀번호는 응답에 절대 평문으로 나가지 않고 `passwordSet`/`********` 형태로만 보인다.

## 설정 바꾸기

- 모텔 이름, 객실 수/타입, 기본가: `server.js` 상단 `CONFIG`에서 변경.
- 가격 규칙: 화면에서 추가/토글하거나 `server.js`의 `pricingRules`에서 변경.
- 경쟁 모텔: 화면에서 추가하거나 `server.js`의 `competitors`에서 변경.
- 반경 기본값: `CONFIG.radiusKmDefault` (기본 3km).

## 타입 단위 예약·재배정·자동 차단

- **타입 단위 예약**: `POST /api/bookings`에 `roomId` 없이 `typeId`(디럭스/미니) 또는
  `kind: 'dayuse'`(대실)로 예약하면 빈 호실을 자동 배정합니다 (확정 타입 객실 우선).
  빈 호실이 없으면 거부하지 않고 미배정(`roomId: null`, `assignment: 'unassigned'`)으로 저장합니다.
- **겹침 시 재배정**: 객실을 지정한 예약이 겹치면 다른 빈 호실로 재배정합니다
  (`roomChanged: true`, `originalRoomId` 기록). 빈 호실이 하나도 없을 때만 오버부킹으로 저장합니다.
- **자동 차단/재오픈** (규칙 rule-5): 해당 날짜 확정 숙박 예약이 **15개 이상**이면 남은 파트너
  채널 5곳이 자동으로 닫히고 `GET /api/channels/blocks`에 기록됩니다. 취소하거나 일찍 퇴실하면
  15개 미만이 돼서 닫혔던 채널이 다시 열립니다. 시뮬레이션(`POST /api/pricing/simulate`) 결과의
  `autoBlock` 필드(dry-run)에서도 확인할 수 있습니다.
- **16개 초과 오버부킹**: 어떤 날짜의 확정 숙박 예약이 16개를 넘어가면 초과분 예약에
  오버부킹 표시가 뜹니다.
- **4x4 땡겨 넣기**: `GET /api/rooms/grid?date=YYYY-MM-DD`는 층당 8실 호실판 + 해당 날짜의
  미배정 목록을 줍니다. 미배정 예약은 `POST /api/bookings/:id/assign-room { roomId }`로 빈 호실에
  배정합니다 (명시적 배정은 유지되고, 겹치면 오버부킹으로 표시됩니다).

## Google Calendar (.ics) 및 동기화

- `GET /api/calendar/sample.ics` — 샘플 .ics 다운로드.
- 달력 탭에서 .ics 텍스트를 붙여넣고 “파싱” → 이벤트 후보만 표시 (dry-run, 확정 안 함).
- `POST /api/calendar/ics/confirm` — 파싱한 이벤트를 실제 예약으로 확정. 빈 방을 자동 배정하고, 중복이면 `conflicts`로 돌려주고 저장하지 않음.
- `GET /api/sync/status` — 채널별 어댑터 설정 상태 (설정됨/미설정, 필요한 환경변수).
- `GET /api/sync/spec` — 채널별 실연동 필요 값 스펙 (환경변수명만, 값 없음). 열기/닫기 방법(`openClose`) 포함.
- `GET /api/rooms/grid?date=YYYY-MM-DD` — 호실판용 층별 객실 상태 (층당 8실, 공실/숙박/대실/오버부킹 + 미배정 목록).
- `GET /api/settings/partners`, `PATCH /api/settings/partners` — 파트너 계정 조회/저장 (비밀번호 마스킹 반환), `DELETE /api/settings/partners/:channel` — 계정 삭제.
- `POST /api/channels/:id/open`, `POST /api/channels/:id/close` — 채널 열기/닫기. 작업을 채널 작업 큐에 넣는다 (dry-run 기본, 계정 미설정 시 409). dry-run 작업은 서버 워커가 계획만 실행하고, live 작업은 외부 실행기가 claim해서 수행한다.
- `GET /api/channels/status` — OTA 5사 어댑터 상태 일괄 조회 (configured / presence). `GET /api/channels/:id/status`, `GET /api/channels/:id/presence` — 채널별 상태·세션 presence 확인 (세션 있는지 여부만, 값 없음).
- `POST /api/channels/:id/sync` — 채널 동기화 작업을 큐에 넣는다 (dry-run 기본).
- `POST /api/channels/sync`, `POST /api/channels/close-today`, `POST /api/channels/open-today` — 일괄 별칭. 동기화는 5채널 작업 생성, 오늘 열기/닫기는 계정 있는 채널만 작업 생성 (없으면 skipped, 전부 없으면 409). 오늘 날짜는 KST 기준.
- `GET /api/channels/jobs?status=pending_bridge&limit=20` — 브리지가 가져갈 작업 목록 (bridgeStatus 기준, 기본 20개).
- 브리지 계약: `POST /api/channels/jobs/:id/claim`, `POST /api/channels/jobs/:id/heartbeat`, `POST /api/channels/jobs/:id/complete`, `GET /api/channels/bridge/presence` — 헤더 `x-stayops-bridge` 토큰 필수. 토큰은 환경변수 `STAYOPS_BRIDGE_TOKEN`으로만 받는다 (값은 만들지 않음, 미설정 시 503, 불일치 시 401). 상태 전이: needs_approval → queued → pending_bridge → claimed → running → done|failed. `POST /api/channels/jobs/:id/approve`는 승인 대기 작업 승인 (앱/사장용, 토큰 불필요).
- 날짜는 전부 KST 기준이다. 서버 TZ가 UTC여도 `todayKst()`로 오늘을 구해 KST 00~09시에 하루가 밀리지 않는다. 프론트 `addDays()`도 UTC 산술로 고쳤다 (예전 코드는 KST에서 하루 밀려 날짜가 전진하지 않았다).
- `GET /api/channels/queue`, `POST /api/channels/queue/drain` — 작업 큐 목록/통계, 대기 중인 dry-run 작업 전부 처리.
- `POST /api/channels/queue/:id/claim`, `POST /api/channels/queue/:id/complete` — live 작업을 외부 실행기(모텔 PC / haemil 서버)가 가져가고 결과를 보고한다.
- `POST /api/sync/run` — 전체 채널 동기화 dry-run. 실제 가격 변경·채널 닫기는 하지 않음.

### 캘린더 가져오기 — 실무 제목 포맷

태경이 구글 캘린더에 쓰는 제목 그대로 가져온다. `POST /api/import/calendar`에
`{ events: [{ id, title, start, end }] }`를 보내면 된다.

```
[호실][타입/대실]-[이름]([채널])([도/차]) [시간]
306디럭스-황선민(때)도 / 307대실-전혜수(야)도 15-20 / 509미니-양승재(때)차
508대실-박민국(꿀)차 15-20 / 301미니-daeseop kim(아)도
미배정: 미니-윤승주(때)차 / 디럭스-정효진(때)도
```

- 채널 코드: `(때)`여기어때, `(야)`놀, `(아)`아고다, `(꿀)`꿀스테이, `(네)`네이버.
  `(도)`도보, `(차)`차량. `15-20`은 대실 시간대(15시–20시).
- `301,302,303,305,306,307,308,309 / 501,502,503,505,506,507,508,509`로 시작하는 이벤트만 객실 예약으로 가져오고 (304호·504호는 없는 호실이라 제외),
  그 외(노르·해밀·개인 일정 등)는 제외한다. 같은 이벤트를 두 번 가져오면 건너뛴다.
- 같은 날짜·같은 호실에 숙박이 2건 이상 겹치면 저장하고 `overbooked: true`로 표시한다
  (자동 거부하지 않음). `GET /api/status`의 `overbookedCount`와 예약 목록의 배지로 확인.
- 미배정 예약은 `POST /api/bookings/:id/assign-room { roomId }`로 호실을 지정한다.
  지정하면 캘린더 제목 앞에 호실이 붙는다 (예: `301미니-윤승주(때)차`).
  실제 구글 캘린더 제목 업데이트는 Calendar API 토큰이 필요해서 아직 스텁이다.

## 파트너 계정 + 채널 열기/닫기 (설정 탭)

- 설정 탭에서 채널별 파트너센터 계정(ID/비밀번호)을 입력하면 서버 로컬 `data/state.json`에만 저장된다.
  비밀번호는 API 응답·로그에 절대 평문으로 나가지 않고, 조회하면 `passwordSet: true` + `passwordMasked: '********'` 형태로만 보인다.
  `PATCH /api/settings`로는 계정을 바꿀 수 없고, 전용 엔드포인트 `PATCH /api/settings/partners`로만 바꾼다.
- 채널 열기/닫기 버튼은 `POST /api/channels/:id/open|close`를 부른다. 계정이 없으면 409로 계정 입력을 안내하고,
  계정이 있으면 작업을 채널 작업 큐(`lib/channels/queue.js`)에 넣는다. dry-run 작업은 서버 워커가
  계획만 실행하고 실제 파트너센터에는 적용하지 않고 `applied: false`를 반환한다.
  live 작업(`dryRun: false`)은 서버가 임의로 실행하지 않고, 외부 실행기(모텔 PC / haemil 서버)가
  `POST /api/channels/queue/:id/claim`으로 가져가서 `complete`로 결과를 보고한다.
  실제 조작은 파트너센터를 자동 브라우저(Playwright)로 조작하는 실행기에서 수행한다.
  오라클 1GB 서버에서 Chromium을 돌리면 메모리가 모자라서, 실행기 위치는 설정에서 바꾼다:
  `oracle`(비권장) / `motel-pc`(모텔 PC) / `haemil-server`(haemil 전용 서버) / `custom`(직접 입력 호스트).
  자세한 채널별 필요 값은 `DESIGN.md` §5.3과 `GET /api/sync/spec`의 `openClose` 참조.

## 채널 어댑터 + 작업 큐 (`lib/channels/`)

- **어댑터 5사**: `lib/channels/agoda.js`(Gmail 예약 메일 + YCS 포털 세션 + 파트너 API),
  `yeogi.js`, `nol.js`, `kkulstay.js`, `naver.js`(파트너센터 세션/쿠키 스크래핑 훅).
  공통 인터페이스는 `lib/channels/base.js`(`status`·`checkPresence`·`listBookings`·`closeChannel`·`openChannel`·`sync`),
  레지스트리는 `lib/channels/index.js`(`createChannelAdapters()`).
- **세션 처리**: 로그인 세션/쿠키는 서버에 저장하지 않는다. 환경변수에서만 읽는다
  (금콩이 보안 경로로 세션을 잡아 서버 실행 환경에 환경변수로 넣어주는 구조).
  `GET /api/channels/:id/presence`는 세션이 있는지만 보고하고, 세션 값은 로그·응답·작업 기록
  어디에도 남기지 않는다. 세션이 없으면 `mode: 'not-configured'`로 명확히 보고하고,
  live 호출은 거부한다. 가짜 성공, 가짜 예약 데이터는 만들지 않는다.
- **작업 큐**(`lib/channels/queue.js`): 마감/오픈/동기화 작업을 순차 처리한다.
  일시적 오류만 최대 3회 재시도하고, 세션 미설정 같은 영구 오류는 바로 실패로 기록한다.
  15개 자동 차단 신호도 큐로 간다: 해당 날짜 확정 숙박 예약이 15개 이상이면 채널 5곳의
  마감 신호가 큐에 들어가고, 15개 미만으로 줄면 재오픈 신호 5개가 들어간다
  (`GET /api/channels/queue`로 확인, `POST /api/channels/queue/drain`으로 dry-run 처리).
- **포털 주소**: 아고다 YCS(`https://ycs.agoda.com`)만 확정. 여기어때·놀·네이버 파트너센터
  주소는 미확인, 꿀스테이 주소는 없음 — 금콩 확인 후 `lib/channels/*.js`에 채워야 한다.
- **dry-run 검증 방법**: `npm test` (test/channels.test.js — 어댑터 인터페이스·큐 동작·API·15개 차단 신호),
  또는 서버 실행 후 `curl http://localhost:3000/api/channels/status` (전부 not-configured 확인) →
  파트너 계정 저장 후 `POST /api/channels/:id/close` → `GET /api/channels/queue`에서 작업이
  `done`, `applied: false`로 끝나는지 확인. 실제 파트너센터에는 아무것도 적용되지 않는다.

## 실연동 연결 방법 (키/자격증명 절대 코드에 넣지 말 것)

연동은 **환경변수**로만 주입합니다. 키가 없으면 어댑터는 `configured: false`를 보고하고 동기화를 건너뜁니다.
자세한 스펙은 `DESIGN.md` §5.3과 `GET /api/sync/spec` 참조.

| 채널 | 방법 | 필요한 것 (환경변수명만) |
|---|---|---|
| Google Calendar | .ics URL (읽기 전용) | `GOOGLE_CALENDAR_ICS_URL` |
| Google Calendar | Calendar API (양방향) | `GOOGLE_CALENDAR_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN` |
| 아고다 | Gmail 예약 메일 + ICS | `AGODA_GMAIL_OAUTH_CLIENT_ID`, `AGODA_GMAIL_OAUTH_CLIENT_SECRET`, `AGODA_GMAIL_REFRESH_TOKEN` |
| 아고다 | 파트너 포털 스크래핑 훅 | `AGODA_PORTAL_SESSION_COOKIE` |
| 아고다 | 파트너 API (있을 경우) | `AGODA_PARTNER_ID`, `AGODA_API_KEY` |
| 네이버 | 파트너센터 세션/쿠키 동기화 | `NAVER_PARTNER_ID`, `NAVER_PARTNER_SESSION_COOKIE` (+ 공식 API가 있으면 `NAVER_API_KEY`) |
| 여기어때 | 파트너센터 세션/쿠키 동기화 | `YEOGI_PARTNER_ID`, `YEOGI_PARTNER_SESSION_COOKIE` (+ `YEOGI_API_KEY`) |
| 놀 (NOL) | 파트너센터 세션/쿠키 동기화 | `NOL_PARTNER_ID`, `NOL_PARTNER_SESSION_COOKIE` (+ `NOL_API_KEY`) |
| 꿀스테이 | 파트너센터 세션/쿠키 동기화 | `KKULSTAY_PARTNER_ID`, `KKULSTAY_PARTNER_SESSION_COOKIE` (+ `KKULSTAY_API_KEY`) |

절차: ① 각 파트너센터에서 계정/키·세션 발급 (사장·금콩·태콩) → ② 서버 실행 환경에 환경변수로 설정 → ③ `GET /api/sync/status`로 `configured: true` 확인 → ④ `POST /api/sync/run` dry-run 확인 → ⑤ 채널별 실연동 함수(`listBookings`/`updatePrice`/`closeChannel`)를 `lib/adapters.js`의 스텁 자리에 실제 API 호출로 교체. 세션/쿠키는 만료되면 재로그인해서 다시 넣어줘야 한다. 자세한 인터페이스는 `DESIGN.md` §5 참조.

## Mock vs 실연동

| 항목 | 현재 상태 | 실연동 시 필요한 것 |
|---|---|---|
| 예약 | `data/state.json`에 영속 저장 (샘플 데이터) + 캘린더 제목 가져오기 | 각 OTA 파트너센터 API 키/세션 쿠키, 실 DB |
| 가격 변경 | 시뮬레이션만 (dry-run) | OTA 가격 변경 API + 사장 승인 절차 |
| 채널 닫기/열기 | `POST /api/channels/:id/open|close` → 채널 작업 큐 (dry-run 기본, live는 외부 실행기 claim) | 파트너센터 계정 + Playwright 실행기 연결 + 로그인 세션 (금콩 보안 경로) |
| Google Calendar | 제목 파서 + 가져오기 + 호실 배정 훅, API 제목 업데이트는 스텁 | Google Calendar API OAuth + 캘린더 ID + 리프레시 토큰 |
| 아고다 | Gmail 메일/포털 스펙 정리, 파싱 스텁 | Gmail OAuth 토큰 또는 포털 세션 쿠키 |
| 경쟁가 | 샘플 5곳, 수기 입력 (state.json 저장) | 경쟁가 수집 소스(수기/크롤링/제휴) + 업데이트 주기 |

## 검증 (테스트)

```bash
npm test            # node --test test/api.test.js test/calendar.test.js test/settings.test.js test/auto-assign.test.js test/channels.test.js — API·재배정·시뮬레이션·영속화·동기화 상태·캘린더 파서/가져오기/호실 배정·16실/304·504 거부·계정 마스킹·채널 개폐·호실판·타입 자동 배정·15개 차단·조기 퇴실 재오픈·16개 초과 오버부킹·채널 어댑터·작업 큐·claim/complete (42개)
node --check server.js
node --check public/app.js
node server.js & curl http://localhost:3000/ | head
curl http://localhost:3000/api/status
curl -X POST http://localhost:3000/api/pricing/simulate -H 'Content-Type: application/json' -d '{"date":"2026-12-12","typeId":"MINI"}'
curl http://localhost:3000/api/sync/status
curl -X POST http://localhost:3000/api/import/calendar -H 'Content-Type: application/json' -d '{"events":[{"id":"e1","title":"306디럭스-황선민(때)도","start":"2026-12-26","end":"2026-12-27"}]}'
```

## 파일

- `DESIGN.md` — 설계안 (데이터 모델, API/어댑터, 동기화 설계, 중복예약 방지, 채널별 필요 값 스펙)
- `server.js` — Node 서버 + API + 가격 규칙 엔진
- `lib/store.js` — `data/state.json` 영속 저장/로드 (구버전 state 마이그레이션 포함)
- `lib/ics.js` — .ics 파싱
- `lib/calendar.js` — 구글 캘린더 실무 제목 파서/생성
- `lib/adapters.js` — Google Calendar + OTA 5사 어댑터 인터페이스/스텁 + 채널별 필요 값 스펙 + Playwright 실행기(`BrowserExecutor`) 진입점
- `lib/channels/` — OTA 5사 채널 어댑터 (`base.js` 공통 인터페이스, `agoda.js`·`yeogi.js`·`nol.js`·`kkulstay.js`·`naver.js`, `index.js` 레지스트리, `queue.js` 채널 작업 큐)
- `test/api.test.js`, `test/calendar.test.js`, `test/settings.test.js`, `test/auto-assign.test.js`, `test/channels.test.js` — API 테스트 (Node 내장 `node:test`만 사용)
- `data/state.json` — 실행 시 자동 생성되는 영속 상태 (Git 제외 권장)
- `public/index.html`, `public/app.js`, `public/style.css` — 프론트엔드
