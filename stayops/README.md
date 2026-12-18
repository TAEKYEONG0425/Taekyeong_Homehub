# StayOps — 모텔 통합 예약 / 가격 / 경쟁가 프로토타입

> **예약·가격 규칙은 아직 샘플/데모 데이터입니다.** 경쟁가 대시보드의 숙소·거리·가격은
> 여기어때 공개 검색에서 서버가 **실시간으로 받아 온 실제 판매가**입니다(`lib/competitors.js`).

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
- 호실별 타입(2026-12-11 확정): **3층 301·302·303·305·306·307·308 = 디럭스, 309 = 미니룸 / 5층 501·502·503·505·506·507·508 = 디럭스, 509 = 미니룸**
  — 디럭스 14실 + 미니룸 2실. `server.js` 상단 `KNOWN_ROOM_TYPES`에 들어 있다.
- 기본가 (**숙박 임시값, 사장 확정 전**): 디럭스 85,000원 / 미니룸 45,000원. 대실은 **기본 30,000원**(사장 확정 2026-12-13)이라
  요금이 비어 있는 대실 예약은 자동으로 30,000원이 채워진다(`lib/dayuse-price.js`, `CONFIG.dayuseBasePrice`).
  실제로 다른 금액(25,000 · 35,000원 등)이 들어 있는 대실은 그 금액을 그대로 둔다. `server.js` 상단 `CONFIG`에서 변경.

## 화면

1. **예약관리** — 통합 달력(채널 5곳 + Google Calendar + 현금·카드 예약, 일간/주간/월간,
   예약 추가/취소, 오버부킹 배지·미배정 표시, 화면 맨 아래 접이식 **[오늘 일정 보기 · N건]** 바),
   가격 엔진(규칙 목록/토글/추가, 시뮬레이션 dry-run),
   경쟁가 대시보드(반경 기본 3km, 내 가격과 차이, 추천가, 막대 차트).
2. **객실관리** — 오늘 객실 상태(빈 방/입실 중/입실 완료/청소 중), 입실/퇴실/청소 기록.
3. **설정** — 객실 화면·대시보드 외부 URL, 경쟁 모텔 반경, 파트너 계정(ID/비밀번호), 브라우저 실행기 위치 저장 (`state.json`의 `settings`). 비밀번호는 응답에 절대 평문으로 나가지 않고 `passwordSet`/`********` 형태로만 보인다.

## 설정 바꾸기

- 모텔 이름, 객실 수/타입, 기본가: `server.js` 상단 `CONFIG`에서 변경.
- 가격 규칙: 화면에서 추가/토글하거나 `server.js`의 `pricingRules`에서 변경.
  - **잔여실 기준** 규칙(옛 방식): 잔여실 임계값·기간·인상/할인 %·닫을 채널.
  - **경쟁사 만실 인상**(`type: 'competitorSoldout'`, 2026-12-12 추가): 지정한(또는 반경 내 전체)
    경쟁 숙소가 **만실**(당일 판매 불가 또는 남은 객실 0)이면 `raisePct`/`raiseKrw`만큼 올린다.
    `maxRaiseKrw`(> 0)로 인상 상한을 건다. 경쟁가 스냅샷이 **6시간 이상 지났거나 없으면 인상하지 않고
    상태 `보류`**로 두고, 계산 결과는 **`미리보기(실제 반영 대기)`**로만 보여 준다 —
    채널 실제 가격은 이 규칙도, 시뮬레이션도 바꾸지 않는다(`dryRun: true`, `appliedToChannels: false`).
    계산은 `lib/rules.js`, 화면 행은 `public/rules-view.js`.
- 경쟁 숙소: 코드에 고정 스냅샷을 두지 않는다. 서버가 여기어때 공개 검색 API
  (`/api/gateway/web-product-api/places/search`)를 실제로 호출해 **오늘 당일 /
  다음 평일(월) / 다음 금요일 / 다음 토요일** 4개 날짜의 숙박 판매가와 좌표를 받아
  `state.json`에 저장한다. 거리는 해밀스테이 좌표와의 haversine 직선거리(단위 m).
  - 화면의 **[지금 가격 새로고침]** = `POST /api/competitors/refresh` — 다시 수집하고
    표·차트·통계(최저·평균·최고·추천가)를 즉시 갱신한다.
  - 수집 실패(사이트 차단·네트워크) 시 **저장된 이전 수집분을 그대로 유지**하고 502와 이유를 돌려준다.
  - **하루 4회 자동 수집** — 기본 `11:00 / 16:00 / 19:00 / 22:00` KST (`data/state.json`을 쓰는 실서버에서만).
    `STAYOPS_COMPETITOR_TIMES="11:00,16:00,19:00,22:00"`로 시각을 바꾼다(형식 오류 값은 버리고 기본값).
    임시 `STATE_FILE`로 띄우는 테스트에서는 돌지 않는다 — `STAYOPS_COMPETITOR_AUTOCOLLECT=1|0`으로 강제/차단.
    스케줄은 `GET /api/status`(competitorSchedule)·`GET /api/competitors`(schedule·scheduleTimes·nextRunAt)·
    `GET /api/competitors/schedule`에서 `nextRunAt`·`scheduleTimes`로 확인한다.
  - 가격을 못 받은 숙소는 후보에서 빼고, 4개 날짜 가격이 모두 있는 가장 가까운 모텔·호텔
    10곳을 쓴다(빈 칸 없음). 미확인 값은 null, 화면은 `—`.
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
- 설정 화면 맨 밑 [구글 캘린더 가져오기 (.ics)]에서 .ics 텍스트를 붙여넣고 “파싱” → 이벤트 후보만 표시 (dry-run, 확정 안 함).
  설정 화면은 웹 서브 탭에 없고 주소 끝 `#settings` 로 연다(헤밀 앱 하단 [설정]과 겹쳐서 웹 탭에서 뺐다). 2026-12-12 이 섹션과 [실행 작업 보기]를 [예약 · 작업] 탭에서 이리로 옮겼다.
- `POST /api/calendar/ics/confirm` — 파싱한 이벤트를 실제 예약으로 확정. 빈 방을 자동 배정하고, 중복이면 `conflicts`로 돌려주고 저장하지 않음.
- `GET /api/sync/status` — 채널별 어댑터 설정 상태 (설정됨/미설정, 필요한 환경변수).
- `GET /api/sync/spec` — 채널별 실연동 필요 값 스펙 (환경변수명만, 값 없음). 열기/닫기 방법(`openClose`) 포함.
- `GET /api/rooms/grid?date=YYYY-MM-DD` — 호실판용 층별 객실 상태 (층당 8실, 공실/숙박/대실/오버부킹 + 미배정 목록).
- `GET /api/settings/partners`, `PATCH /api/settings/partners` — 파트너 계정 조회/저장 (비밀번호 마스킹 반환), `DELETE /api/settings/partners/:channel` — 계정 삭제.
- `POST /api/channels/:id/open`, `POST /api/channels/:id/close` — 채널 열기/닫기 실행 작업 생성. 세션(브리지 `hasSession`)이나 비밀번호 없는 채널 식별자만 있으면 큐에 들어가고, 둘 다 없을 때만 409.
- `POST /api/sync/run` — 전체 채널 동기화 dry-run. 실제 가격 변경·채널 닫기는 하지 않음.

### 주기 동기화 — `POST /api/calendar/sync`

`/api/import/calendar`는 1회성(이벤트 ID 중복 무시)이고, 주기 동기화는 이 엔드포인트를 쓴다.
브리지 토큰(`x-stayops-bridge`)이 필요하다.

```bash
# gog 로 읽은 이벤트(JSON)를 그대로 밀어 넣는다. window 안에서 사라진 예약만 취소한다.
node scripts/push-calendar.js --file events.json --window 2026-12-01,2027-02-01 \
  --url http://127.0.0.1:3000 --token-file /home/ubuntu/.stayops-bridge-token
```

- 요청: `{ events:[{id,summary,start,end}], window:{from,to}, dryRun?, removeMock?, missThreshold? }`
  (`start`/`end`는 `"2026-12-11"` 문자열 또는 gog의 `{date}`·`{dateTime}` 객체 둘 다 가능)
- 결과: `created` / `updated`(바뀐 필드·이전 값) / `cancelled` / `unchanged` / `excluded` 카운트와 목록.
- 안전 규칙(`lib/calsync.js`):
  - 손대는 대상은 `source='calendar'` + `calendarEventId`가 있는 예약뿐(수기·샘플 제외).
  - 취소는 **window 안에 걸친** 예약만. window 밖 예약은 목록에 없어도 그대로 둔다(`cancelledOutsideWindow`).
  - 이벤트를 하나도 못 읽으면(빈 배열) 아무것도 취소하지 않는다.
  - **연속 누락 가드(2026-12-12, 505호 오탐 재발 방지)** — 전체 목록에서 1회 빠진 것은 일시적 누락으로 보고
    유지한다(`missed`, `booking.calendarMissCount=1`). **연속 `missThreshold`회(기본 2회, `STAYOPS_CAL_MISS_THRESHOLD`로 조정)**
    빠져야 취소하고, 다시 목록에 나타나면 카운터를 0으로 되돌린다(`missReset`).
  - **당일 보호 폐지(2026-12-17, 태경님 "투숙 중 예약이라도 취소되면 취소야")** — 오늘 체크인·체크아웃·투숙 중
    예약도 다른 예약과 똑같이 연속 `missThreshold`회 누락되면 `cancelled`로 취소한다. 캘린더에서 일정을 지운 것이면
    투숙 중이어도 그게 취소다. (`cancelHeld`는 응답 모양 호환용 빈 배열로만 남는다.)
  - `dryRun:true`는 계산만 하고 저장하지 않는다.
  - `removeMock:true`는 샘플 예약(`source='mock'`)을 지운다(실데이터 전환 1회용).
  - 응답에는 `missed`·`cancelHeld`·`missThreshold`·`today`가 함께 온다. 웹훅 상태(`webhook-sync/status`)의
    `last`에도 최근 보류·누락 목록이 남는다.
- 상태: `GET /api/calendar/sync/status` — 캘린더 예약 수·취소 수·샘플 수·마지막 동기화 시각.
- 토큰은 서버 환경변수 `/etc/stayops.env`(640)와 실행기 쪽 파일에만 두고 저장소에 넣지 않는다.

### 캘린더 가져오기 — 실무 제목 포맷

태경이 구글 캘린더에 쓰는 제목 그대로 가져온다. `POST /api/import/calendar`에
`{ events: [{ id, title, start, end }] }`를 보내면 된다.

```
[호실][타입/대실]-[이름]([채널])([도/차]) [시간]
306디럭스-황선민(때)도 / 307대실-전혜수(야)도 15-20 / 509미니-양승재(때)차
508대실-박민국(꿀)차 15-20 / 301미니-daeseop kim(아)도
미배정: 미니-윤승주(때)차 / 디럭스-정효진(때)도
```

- 채널 코드: `(때)`여기어때, `(야)`놀, `(아)`아고다, `(꿀)`꿀스테이, `(네)`네이버, `(현)`현금, `(카)`카드.
  `(도)`도보, `(차)`차량. `15-20`은 대실 시간대(15시–20시).
- **채널 표기가 없는 현장·전화 예약**은 제목/이름에 `카드`가 있으면 **카드(card)**, 그 외는 **현금(cash)**으로 읽는다
  (`303디럭스-카드5만` → 카드). 옛 `직접/전화`(manual) 채널은 없어졌고, 저장된 manual/direct 예약도 불러올 때 자동으로 카드/현금으로 바뀐다(`lib/store.js`).
- `301,302,303,305,306,307,308,309 / 501,502,503,505,506,507,508,509`로 시작하는 이벤트만 객실 예약으로 가져오고 (304호·504호는 없는 호실이라 제외),
  그 외(노르·해밀·개인 일정 등)는 제외한다. 같은 이벤트를 두 번 가져오면 건너뛴다.
- 같은 날짜·같은 호실에 숙박이 2건 이상 겹치면 저장하고 `overbooked: true`로 표시한다
  (자동 거부하지 않음). `GET /api/status`의 `overbookedCount`와 예약 목록의 배지로 확인.
- 미배정 예약은 `POST /api/bookings/:id/assign-room { roomId }`로 호실을 지정한다.
  지정하면 캘린더 제목 앞에 호실이 붙는다 (예: `301미니-윤승주(때)차`).
- **제목은 앞 3자리 호실만 바꾼다.** `305미니-차유미(때)차 3257. 미리주차` → `509미니-차유미(때)차 3257. 미리주차`
  처럼 손님이 덧붙인 뒷부분은 한 글자도 건드리지 않는다 (`lib/calendar.js` `titleForRoom`).
  제목 전체를 파싱값으로 재조립하면 뒷부분이 변형되므로(실제 사고: `...미리주(현)차`) 쓰지 않는다.

### 캘린더 반영 — 즉시(Apps Script) + 30분 백업 + 실행취소

태경님 확정(2026-12-12): **1분 지연은 없앴다.** 예약 추가·방 배정·방 이동·맞바꾸기·입실 취소·연장·실행취소가
**모두 즉시** 구글 캘린더에 반영된다(`CAL_DELAY_MS = 0`). 요청을 처리하는 자리에서 바로 `lib/calwebhook.js`로
사장님 계정의 Google Apps Script 웹앱에 보내고, 응답의 `calendarUpdate.status`로 실제 결과를 알려 준다.

| status | 뜻 |
| --- | --- |
| `sent` | 구글 캘린더에 즉시 반영됨 (`sentAt`·`eventId`) |
| `local` | 연결된 캘린더 일정이 없어 로컬 제목만 바뀜 |
| `pending` | 웹훅이 없거나 실패 — 30분 백업이 마무리 (`lastError`) |
| `none` | 바뀐 것이 없음 |

1. **실시간 반영** — Apps Script 웹앱에 `{ secret, eventId, newSummary }`를 POST
   (Apps Script는 302로 응답하므로 `redirect: 'follow'`). `{ ok: true }`면 `done`, `resultNote: 'apps-script-realtime'`.
2. **백업(30분)** — 워크스페이스 `scripts/stayops/flush-calendar-writes.py`가 pending을 읽어
   `gog calendar update <calendarId> <eventId> --summary '<새 제목>'`로 고친다.
3. **실행취소** — `POST /api/bookings/undo`가 직전 배정/이동/맞바꾸기/연쇄이동을 즉시 원상 복구한다(`undoHistory`, 최근 20건).
   - 이미 반영(done)됐으면 **되돌림 쓰기를 바로 넣고 그 자리에서 즉시 보낸다** — 다시 기다리지 않는다.
   - 응답의 `calendar.note`가 "이미 반영된 N건을 즉시 원래대로 되돌렸습니다"로 나온다.
   - 보기: `GET /api/bookings/undo` → `count`/`last`/`calendarDelayed`. `/api/status`에도 `undoCount`·`calendarDelaySec`(0)·`calendarMode`(`instant`).

`STAYOPS_CAL_DELAY_MS`는 **테스트 전용** 스위치다(운영 기본 `0` = 즉시, 값을 주면 그만큼 미룬다).
즉시 큐를 훑는 타이머(`STAYOPS_CAL_FLUSH_TICK_MS`)는 실패한 pending 재시도용으로 남아 있다.

웹훅 설정(위가 우선, 파일은 `chmod 600` · git 커밋 금지):

```
STAYOPS_CAL_WEBHOOK_URL / STAYOPS_CAL_WEBHOOK_SECRET   환경변수
STAYOPS_CAL_WEBHOOK_CONFIG=<경로>                       파일 경로 지정
<state.json 폴더>/data/.cal-webhook.json                { "url": "...", "secret": "..." }
~/.config/stayops-cal.json                             { "url": "...", "secret": "..." }
```

- 설정이 없으면 실시간 단계를 건너뛰고 30분 백업만 돈다. `STAYOPS_CAL_WEBHOOK_DISABLED=1`이면 끈다.
- Apps Script 구현본은 저장소 `apps-script/Code.gs`에 있다(제목 수정·연장 일정 upsert/delete·**새 일정 create**).
  사장님 계정의 Apps Script 프로젝트에 붙여 넣고 웹앱으로 배포한 뒤, 그 URL/secret을 위 설정에 넣으면 된다.
  동작 확인은 실제 예약을 건드리지 않는 `python3 scripts/stayops/probe-webhook.py`(존재하지 않는 `test_nonexistent`).

### `+ 예약 추가` → 구글 캘린더에 새 일정 (태경님 2026-12-12)

화면의 `+ 예약 추가`(`POST /api/bookings`)는 예약을 저장하는 그 자리에서 해밀스테이 캘린더에
**종일 일정을 바로 만들고**, 돌려받은 `eventId`를 예약의 `calendarEventId`에 저장한다.
그래서 이후 방 배정·이동·연장·입실 취소도 같은 일정을 고친다(새 일정을 또 만들지 않는다).

| 항목 | 값 |
| --- | --- |
| 제목 | 제목 포맷 그대로 — 호실이 있으면 `305디럭스-김수기(현)`, 미배정이면 `디럭스-김손님(카)` |
| 날짜 | 체크인 ~ 체크아웃 종일 일정(대실은 체크인 하루) |
| 표식 | 설명(description)에 `[STAYOPS_BOOKING:<예약ID>]` |
| 응답 | `calendarCreate: { status: 'sent', eventId, title, date, endDate, allDay: true, note }` |

- Apps Script 계약: `{ secret, action:'create', summary, date, endDate, allDay: true, key:<예약ID>, description }` → `{ ok:true, eventId, title, created:true }`.
  (eventId를 안 돌려주는 옛 스크립트면 성공으로 치지 않고 `pending`으로 남긴다 — 지어내지 않는다.)
- **중복 생성 방지 2단** — ① Code.gs는 설명의 `[STAYOPS_BOOKING:<예약ID>]`/`key`로 같은 예약의 일정을 먼저 찾고,
  있으면 제목만 고쳐 `created:false`로 돌려준다(응답 유실 후 재시도해도 일정이 두 개 생기지 않음).
  ② eventId를 저장하기 전에 인바운드 동기화가 그 일정을 먼저 보면, 표식으로 예약을 찾아 일정만 연결한다
  (`linked`, 중복 예약 생성 금지).
- 입구 검증: 체크인·체크아웃이 실제 달력 날짜가 아니면(예: `2027-02-30`) `400 bad_date`로 막는다.
  `2027-03-01T15:00:00`처럼 시각이 붙어 오면 날짜만 잘라 저장한다.
- 웹훅이 없거나 실패하면 `calendarCreate.status: 'pending'`으로 남고, 30분 백업이 같은 표식으로 일정을 만든다.
- 아직 만들어지지 않은 예약의 제목이 바뀌면(방 배정 등) 대기 중인 create 쓰기의 제목도 같이 고쳐 둔다 —
  백업이 옛 호실 제목으로 일정을 만드는 일을 막는다.

### 호실 연장 → 구글 캘린더 '노란색' 일정 (태경님 요구, 2026-12-11)

호실 연장을 저장하면(`POST /api/bookings/:id/extension { minutes, payment }`) 구글 캘린더에
**노란색 종일 일정**이 그 예약의 **입실일(그 영업일)**에 적힌다. — 예: 금요일 입실(12/11~12/12) 숙박의
연장은 토요일(12/12)이 아니라 금요일(12/11)에 적힌다(태경님 정정, 2026-12-12).

| 항목 | 값 |
| --- | --- |
| 제목 | `{호실}호 연장 {기간} {결제상태}` — `301호 연장 1시간 30분 결제필요`, `305호 연장 3시간 결제완료`, `501호 연장 5시간 결제필요` |
| 색 | `colorId '5'` (Banana = 노란색). 실제 '해밀스테이' 캘린더의 기존 연장 일정(`306-1:30 연장`, `501연장-1시간 연장, 결제완료`, `508연장-1만 연장완료`)이 모두 5번이라 같은 색으로 맞췄다 |
| 날짜 | 입실일 종일 일정(대실도 입실일). `{date:'YYYY-MM-DD'}`를 보내면 그 날로 적는다 — 화면은 보고 있는 날(주간 달력에서 고른 날)을 보낸다 |
| 표식 | 설명(description)에 `[STAYOPS_EXT:<예약ID>]` — Apps Script·백업이 같은 일정을 찾아 고치거나 지우는 열쇠 |

동작 규칙(예약 제목 쓰기와 같은 **즉시** 큐를 쓴다):

- 큐 항목은 `kind: 'extension'`, `action: 'upsert' | 'delete'`, `colorId: '5'`, `date`, `summary`, `marker`를 가진다.
- **결제필요 → 결제완료**나 기간 변경은 같은 노란 일정을 **고쳐 쓴다**(`eventId` 재사용). 처음 만들 때는 `eventId`가 없고,
  Apps Script가 만들어서 돌려준 `eventId`를 `booking.extension.calendarEventId`에 저장한다.
- **연장 취소**(`{ cancel: true }`)는 `deleteExtension`으로 그 노란 일정을 **지운다**.
- **실행취소** — 아직 안 나간 연장 쓰기는 `cancelled`(구글에 요청 없음), 이미 반영된 쓰기는 되돌림 쓰기를 새로 넣는다
  (처음 만든 일정이면 삭제, 연장 취소를 되돌리면 다시 만들기, 결제상태 변경을 되돌리면 이전 제목으로).
- **호실 이동** — 연장이 걸린 예약의 호실을 배정·이동·맞바꾸면 연장 일정 제목도 새 호실로 다시 쓴다
  (`301호 연장 …` → `507호 연장 …`).
- 같은 예약의 연장을 다시 저장하면 아직 안 나간 이전 연장 쓰기는 `superseded`로 닫힌다.
- 응답의 `calendar`에 `title`·`date`·`colorId`·`color: '노란색'`·`status`(`sent`/`pending`)·`scheduledAt`·`delaySec`·`note`가 들어간다.
- Apps Script `doPost` 계약: `{ secret, action:'upsertExtension', eventId?, key:<예약ID>, date, summary, colorId:'5' }` → `{ ok:true, eventId, title, created }`,
  `{ secret, action:'deleteExtension', eventId?, key }` → `{ ok:true, deleted:true }`. `action`이 없으면 예전처럼
  `{ eventId, newSummary }` 제목 수정이다(예약 본체 일정은 색을 건드리지 않는다).
- 30분 백업(`scripts/stayops/flush-calendar-writes.py`)도 같은 일을 한다:
  `eventId`가 있으면 `gog calendar update --event-color 5 --all-day --from/--to`, 없으면 그 날짜에서 표식으로 찾아 고치고,
  없으면 `gog calendar create --event-color 5 --description '[STAYOPS_EXT:…]'`, 삭제는 `gog calendar delete`.
- **오인 방지** — 캘린더 → StayOps 동기화는 `^000호 연장…`(및 `508연장-…`, `306-1:30 연장`) 같은 연장 표시 일정을
  예약으로 만들지 않는다(`lib/calendar.js` `isExtensionTitle`, `lib/calsync.js` `normalizeEvent`). 대실 `307대실-우나현(연장)15-20`은 진짜 예약이라 그대로 읽는다.

### 미배정 예약 삭제(휴지통) → 구글 캘린더 일정까지 (태경님 2026-12-12)

`미배정` 칸 바로 아래 휴지통에 미배정 예약 카드를 끌어다 놓으면 확인 창을 거쳐 지운다.

- `DELETE /api/bookings/:id` — **미배정(roomId 없음)·확정** 예약만 지운다. 호실에 앉은 예약은 먼저
  `[입실 취소]`(`POST /api/bookings/:id/unassign-room`)로 미배정으로 빼야 한다(409 `assigned`).
  이미 취소·삭제된 예약은 404/409(`not_confirmed`)다.
- 기록은 배열에서 지우지 않고 `status:'cancelled' · deleted:true · deletedReason:'unassigned-delete'`로 남긴다 —
  구글 일정 삭제가 아직 반영되지 않았어도 캘린더 → StayOps 동기화가 예약을 다시 만들지 못하게 하는 묘비다
  (`lib/calsync.js` `reconcile`의 `suppressed`). 화면 목록·집계에서는 빠진다.
- 연결된 구글 캘린더 일정은 `kind:'delete'` 쓰기로 지운다. Apps Script 계약은 **이미 배포된 웹앱과 호환되는**
  `{ secret, action:'deleteExtension', eventId, key:<예약ID>, date }`를 그대로 쓴다(Code.gs는 `action:'delete'`도 같은 동작으로 받는다).
  `eventId`가 없으면(수기 예약) 로컬에서만 지우고(`calendarUpdate.status:'none'`), 웹훅이 없으면 `pending` → 30분 백업.
- 그 예약으로 대기 중이던 제목·연장 쓰기는 `cancelled`(`superseded(미배정 삭제)`)로 닫는다.

### 캘린더 변경 → StayOps 실시간 (반대 방향, Apps Script 캘린더 트리거)

구글 캘린더에서 일정이 추가·수정·삭제되면 **피클을 거치지 않고** 몇 초 안에 StayOps 예약에 반영된다.

1. Apps Script(`haemil`, 사장님 계정)에 설치형 트리거 `onCalendarChange`를 단다.
   `apps-script/Code.gs`에 그 함수가 들어 있다 — `SETUP.STAYOPS_URL`·`SETUP.SECRET`을 채우고
   편집기에서 **`installInboundTrigger()`를 한 번 실행**하면 설치형 트리거가 달린다(중복 방지).
   (직접 달려면 `ScriptApp.newTrigger('onCalendarChange').forUserCalendar('<캘린더 ID>').onEventUpdated().create()`.)
   캘린더가 바뀔 때만 발동하며, 트리거 안에서 그 캘린더의 이벤트 목록(지난 60일~앞 550일, 60일씩 나눠 읽기)을 읽어
   `POST https://<stayops>/api/calendar/webhook-sync` 로 보낸다(`X-Stayops-Cal-Secret` 헤더).
   `SETUP.STAYOPS_URL`이 비어 있으면 아무 것도 보내지 않는다(트리거를 잘못 달아도 안전).
   `inboundStatus()`를 실행하면 URL·secret·달린 트리거를 한 번에 확인할 수 있다.
   **인버운드용으로 고친 Code.gs는 Apps Script에 다시 붙여 넣고 [배포 관리]에서 새 버전으로 배포해야 반영된다.**
2. StayOps는 `/api/calendar/sync` 와 **같은 파서·기준**(`lib/calsync.js` `reconcile`)으로
   새 예약 생성 / 바뀐 예약 갱신 / 사라진 예약 취소를 한다. 캘린더에 없는 게 아니라
   "이번 목록에 없다"는 것만으로 취소하므로 구간(window) 밖 예약은 건드리지 않는다.
   `mode: 'changes'` 로 보내면 목록에 없는 예약을 취소하지 않는다.
3. **호실 보호** — 캘린더 쓰기가 아직 구글에 반영되지 않았거나(`delayed`/`pending`/`sending`)
   또는 방금 반영된(기본 10분, `STAYOPS_CAL_ROOM_GUARD_MS`) 예약은 **호실만 덮어쓰지 않는다**.
   드래그로 옮긴 방이 구버전 캘린더 제목 때문에 되돌아가는 일을 막는다. 응답의 `roomProtected`에 남는다.
4. **연속 누락 가드 (505호 오탐 재발 방지, 2026-12-12)** — 전체 목록에서 **1회** 빠진 것은 유지하고,
   **연속 2회(기본)** 빠져야 취소한다(`calendarMissCount`, 다시 나타나면 0으로 리셋).
   **오늘 체크인·체크아웃·투숙 중** 예약도 예외 없이 같은 규칙을 따른다(2026-12-17 당일 보류 폐지).

```
POST /api/calendar/webhook-sync
X-Stayops-Cal-Secret: <secret>          (또는 Authorization: Basic base64(user:secret), 본문 secret)
{ "events": [{ "id", "summary", "start": "2026-12-20", "end": "2026-12-21" }],
  "window": { "from": "2026-10-12", "to": "2028-06-15" },
  "source": "apps-script", "trigger": "onCalendarChange" }
→ { ok: true, counts: { created, updated, cancelled, unchanged, roomProtected, missed, cancelHeld }, missed: [...], cancelHeld: [...], missThreshold: 2, today, ... }
GET  /api/calendar/webhook-sync/status   (브리지 토큰) — 마지막 수신 요약·이력 10건·보호 목록
```

- secret은 아웃바운드와 같은 값(`data/.cal-webhook.json`의 `secret`)을 쓰고, `STAYOPS_CAL_WEBHOOK_SECRET`이 있으면 그것을 쓴다. 설정이 없으면 503.
- 이벤트 ID는 Calendar API(`abc123`)와 CalendarApp(`abc123@google.com`)의 접미사 차이를 떼고 비교한다(같은 일정을 두 번 만들지 않음).
- `status: 'cancelled'` 이벤트는 목록에서 빠진 것으로 보고 예약을 취소한다.
- Caddy 앞단 Basic Auth가 있으면 이 경로(`/api/calendar/webhook-sync`)만 예외로 두고, 인증은 위 secret 헤더가 맡는다.

### 예약이 아닌 캘린더 일정(점검·청소·비품) — '캘린더 일정' 카드 (태경님 2026-12-12)

구글 캘린더에는 예약 일정만 있는 게 아니다. 점검·청소·비품·메모성 일정도 있다.
지금까지 `lib/calsync.js` `reconcile` 은 그런 일정을 `excluded` 로 세기만 하고 버렸다.
이제 **예약관리 화면 메모 카드 바로 위 '캘린더 일정' 카드**에 그 날짜 것만 보인다.

- 분류는 `lib/calevents.js` 한 곳에서만 한다(브라우저·서버·테스트가 같은 기준):
  - **일반 일정으로 담는다**: 제목이 예약 형식이 아닌 것(`보일러 점검`, `전체 청소(외주)`, `비품 주문` 등).
  - **뺀다**: ① 예약 일정(`parseCalendarTitle` 이 읽는 제목 — `306디럭스-황선민(때)도`),
    ② 호실 연장 표시 일정(`301호 연장 1시간 30분 결제필요` — `isExtensionTitle`),
    ③ StayOps가 만든 일정(설명의 `[STAYOPS_BOOKING:` · `[STAYOPS_EXT:` 표식).
- 담는 값: `{ id, title, date, endDate, startTime, endTime, allDay, location, description }`.
  시각은 KST 기준이다(`+09:00` 은 그대로, `Z`·다른 오프셋은 Asia/Seoul 로 바꾼다).
- 날짜 맞춤: 종일 일정은 구글 규칙대로 **`date <= 선택일 < endDate`**(끝나는 날은 제외).
  시간 일정은 시작한 날에만 세운다. 정렬은 **종일 먼저 → 시작 시각 순**.
- 저장: `state.json` 의 `generalEvents`(`{ at, window, events }`). 캘린더 동기화가 올 때마다 갱신되고,
  서버를 다시 켜도 마지막으로 읽은 일정이 남는다. 구간(window) 안의 날짜는 이번 목록이 진실이라
  사라진 일정은 지우고, 구간 밖·오래된(기본 120일) 일정은 정리한다.
- API
  - `GET /api/status?date=YYYY-MM-DD` → `generalEvents` · `generalEventsDate` · `generalEventsCount` · `generalEventsTotal` · `generalEventsSyncedAt`
  - `GET /api/calendar-events?date=YYYY-MM-DD` → `{ ok, date, count, events:[…], syncedAt, total, window }`
  - `POST /api/calendar/sync` · `POST /api/calendar/webhook-sync` 응답에 `generalEvents: { saved, skipped, total, at }`
    (`dryRun` 이면 `preview` 만 — 저장하지 않는다). 인버운드 이벤트에 `location`·`description` 이 있으면 그대로 보여 준다.
- 화면: 카드 머리에 날짜·건수 배지(`12/12 · 2건`), 행마다 `종일` 또는 `14:00~15:00` 배지 + 제목(+ 장소).
  그 날 일정이 없으면 `등록된 일반 일정이 없습니다` 한 줄. **주간 달력에서 날짜를 누르면
  호실 카드판·미배정·이 카드가 모두 그 날짜로 즉시 바뀌고, 화면도 카드판으로 따라간다.**
- 확인: `node --test test/general-events.test.js`,
  화면 E2E는 `PLAYWRIGHT_MODULE=<playwright 경로> node scripts/e2e-general-events.mjs --out <PNG 폴더>`.

## 영업일 기준 = 오전 11:00 · 호실 카드 2단 (태경님 요구, 2026-12-12)

### 영업일은 자정이 아니라 매일 11:00 KST에 넘어간다

숙소 영업은 퇴실 11시에 한 단이 끝나기 때문이다. 00:00~10:59에 앱을 열면 **아직 어제 영업일**이 이어진다.

| 시각(KST) | 영업일 |
| --- | --- |
| 2026-12-12 10:59:59 | 2026-12-11 |
| 2026-12-12 11:00:00 | 2026-12-12 |

- 계산은 `public/business-day.js` 한 곳에서만 한다(브라우저·서버·테스트가 같은 함수).
  `businessToday(now)`는 UTC+9 고정 오프셋으로 계산해 실행 환경 `TZ`와 무관하게 같은 값을 준다.
- `GET /api/status`의 `today`(그리고 `businessDayStartHour: 11`), 예약·재고·채널·가격 API의 날짜 기본값,
  `rule-4`(당일 특가)의 '당일' 판정이 모두 이 영업일을 쓴다.
- 화면의 초기 기준일, `[이번주]`(오늘로 돌아가기), 일간 일정도 영업일 기준이다.
  달력에서 다른 날짜를 직접 누르면 그 날짜를 그대로 본다.
- 앱을 켜 둔 채 11:00이 지나면 1분 안에 새 영업일로 넘어간다(`checkBusinessDay`).

### 호실 카드 — 예약 한 건 = 칸 한 장 (위 대실 · 아래 숙박)

한 방에 `대실`과 `숙박`이 함께 있으면 **칸 두 장**으로 위아래로 세운다. 계산은 `public/room-card.js`.

| 칸 | 보이는 것 | 예 |
| --- | --- | --- |
| 윗칸 = 대실 | `대실` 배지 · 대실 채널 · 대실 시간 · 대실 손님 이름 | `대실` `야놀자` · `홍길동 15-20` |
| 아랫칸 = 숙박 | 상품 배지(디럭스 · 미니룸↑ · 디럭스-연박(2박)) · 숙박 채널 · 숙박 손님 이름 | `디럭스-연박(2박)` `아고다` · `김*수` · `연장 1시간 30분 (12:30) · 결제필요` |

- **각 칸이 따로 움직인다.** 칸마다 자기 `data-booking-id`와 드래그·클릭 핸들러를 가져서
  대실만 또는 숙박만 다른 방으로 끌어 옮길 수 있다(예전에는 카드 한 장이라 둘이 같이 움직였다).
  연장 바는 숙박에만 걸리므로 숙박 칸 안에 붙는다.
- **배지는 그 칸의 예약 것으로만.** 대실 칸에는 `대실` 배지만, 숙박 칸에는 `디럭스-연박(2박)` 같은
  상품 배지만 붙는다(숙박 배지가 대실 위에 뜨지 않는다). 호실 번호는 묶음의 첫 칸 좌상단에 한 번.
- **세로 균형** — `.board{align-items:center}`로 같은 행의 1단 카드를 세로 가운데에 맞춘다.
  2단 묶음(`.room-group.two-tier`, `min-height: calc(var(--rc-slot) * 2 + 4px)`)이 위 반틈·아래 반틈씩
  자리 잡고, 행 높이는 가장 높은 카드가 정하므로 아래 행과 겹치지 않는다.
- **드롭 대상은 '방 하나'** — 빈 방 카드·예약 칸·칸 묶음이 모두 `data-room`을 갖고 같은 판정
  (`dropStateFor` → `handleDropOn`)을 쓴다. 같은 종류(숙박↔숙박, 대실↔대실)의 예약이 있는 방에
  놓으면 두 방을 맞바꾸고, 빈 방이면 그 방으로 옮긴다.
- **미배정 → 손님 있는 방 = 겹쳐 쌓기(2단·3단)** (태경님 2026-12-12). 미배정 카드를 이미 투숙 중인 방에
  끌어다 놓으면 `"이미 손님이 있어요"`로 막지 않고 **그 방에 겹쳐** 넣는다(맞바꾸지 않는다).
  - 화면: `dropStateFor`가 `'stack'`(초록 테두리·`겹쳐 넣기`)을 돌려 주고 `assignRoom(id, roomId, {stack:true})`,
    서버: `POST /api/bookings/:id/assign-room` + `{ roomId, stack: true }` → `stacked:true, stackCount:N`.
  - 3단 이상이면 칸 묶음이 `.room-group.multi-tier`(`min-height: calc(var(--rc-slot) * 3 + 8px)`)로 서고,
    각 칸은 자기 `data-booking-id`로 따로 끌려 다른 방으로 빠지거나 `입실 취소`된다.
  - 겹친 예약끼리도 **객실 타입 제약은 그대로** — 미니룸(309·509)에 디럭스 예약은 겹쳐 넣을 수 없다(서버 409 `type_mismatch`).
  - 실행취소는 그때 함께 있던 손님과의 겹침을 허용한다(`stackPartners`) — 그 사이 **새로 들어온** 예약과 겹칠 때만 막는다.
- **호실 카드 → 미배정 칸 = 미배정으로 빼기** (태경님 2026-12-12). 방에 배정된 손님 카드를 맨 위
  `미배정` 칸(`#unassignedCard`)에 끌어다 놓으면 `POST /api/bookings/:id/unassign-room`으로 그 방에서 빼고,
  캘린더 제목의 앞 호실 번호도 즉시 떼며 미배정 목록으로 되돌린다(`입실 취소`와 같은 동작 · 실행취소 가능).
  끌고 있는 동안 미배정 칸이 `.can-unassign`(연한 초록 파선), 칸 위에 올라가면 `.drop-unassign`(진한 초록 +
  안내 말풍선 `여기에 놓으면 이 방에서 빠져 미배정으로 돌아갑니다`)로 보인다. 마우스·터치 모두 같은 배선을 쓴다.
- **대실+숙박은 '방 이동' 경고가 아니다.** 대실은 당일 시간대 이용이고, 숙박과 겹쳐도
  카드·주간 달력·일간 일정 어디에도 이동 경고를 붙이지 않는다(서버 `findConflict`와 같은 규칙).
  경고는 **숙박+숙박이 실제로 겹칠 때만**이다.
- **대실은 종료 시각이 지나도 윗칸에 그대로 둔다.** 카드는 예약 목록을 그대로 비추는 화면이므로,
  구글 캘린더에서 취소·삭제되어 예약이 빠졌을 때만 칸이 사라진다. 연장도 마찬가지다.

### 호실 연장 칩 바 · 미배정 휴지통 · 드래그 안내 (태경님 2026-12-12)

- **연장 3칸은 1줄 3등분** — `.extend-row-time{grid-template-columns:repeat(3,minmax(0,1fr))}`.
  칸 안은 2줄: 윗줄 `1시간 30분`·`3시간`·`5시간`, 아랫줄 `(12:30)`·`(14:00)`·`(16:00)`(`.ext-lbl` + `small.ext-time`).
  절대 두 줄로 접히지 않는다(`white-space:nowrap`, 넘치면 말줄임).
- **바로 아래 좌우 네모 버튼** — `[연장 취소]`(좌) · `[입실 취소]`(우), 2열 격자에 `border-radius:9px`.
  누르면 칩이 선택되고(진한 강조), 그다음 호실 카드를 누르면 연장 취소·입실 취소가 실행된다(기존 탭 동작 그대로).
- **미배정 아래 휴지통** — `#trashZone`(`🗑️ 여기로 끌어다 놓으면 미배정 예약 삭제`). 미배정 카드를 끌면
  붉은 파선으로 깨고(`can-drop`), 위에 올리면 진한 빨간 파선(`drop-trash`), 놓으면 확인 창(`#trashModal`)을 띄운다.
  삭제 자체는 `DELETE /api/bookings/:id`가 한다(아래 항목) — 확인 없이는 지우지 않는다.
- **드래그 진동 · 놓을 수 있는 호실 점선** — `HAPTIC.grab`(`[0,80,40,120]`)으로 잡히는 순간 두 번 세게 울리고,
  드래그가 시작되면 `paintDropHints()`가 놓을 수 있는 모든 방(미배정 카드뿐 아니라 **이미 배정된 방(2단 대실·숙박 포함)**)에
  점선을 칠한다(`test/ui-drop-hints.test.js`).
- `+1실 열기` 배너·버튼(옛 `#closeBar`·`#extraOpenBtn`, 화면에서만 동작하던 mock)은 **완전히 제거**했고,
  조기 퇴실로 15실 미만이 되어도 `1실 열기` 작업을 자동으로 만들지 않는다(채널 열기는 사장이 직접).

### 호실 카드판 머리 — 선택 날짜 채널별 건수

- `12/11 (금) · 오늘 · 빈 방 1` 아래, 타입별 잔여 위에 **그 날짜에 예약이 들어온 채널별 건수**를
  `야놀자 6` · `여기어때 6` · `아고다 2`처럼 보여 준다. **0건 채널은 숨긴다**(빈 날은 줄 자체가 없다).
- 잔여 문구는 **0실 이하 = '마감'**, 1실 = '마감 임박', 타입별 칩의 2실 = '주의'
  (`public/board-meta.js` `remainStatus`).
- 상단 헤더에 있던 채널 상태 칩 줄과 `마감 · 열기 · 동기화` 빠른 버튼은 **[예약 · 작업] 탭의
  '채널 관리' 카드**로 옮겼다(같은 요소·같은 동작). 타입·채널 필터는 없앴고, `＋예약 추가`는
  미배정 줄 오른쪽으로 옮겼다.

### 주간 달력 카드 하단 — 접이식 [오늘 일정 보기 · N건]

- `[오늘 일정]`은 **주간 달력 카드 하단(날짜 스트립 바로 아래)** 접이식 바 하나다
  (태경님 2026-12-12: 메모 아래에서 달력 바로 아래로 다시 올렸다). 기본은 접혀 있어
  호실 카드판을 밀지 않고, 누를 때만 그 아래로 선택한 날짜의 예약·미배정·연장이
  **원문 캘린더 제목 그대로**, 한 글자도 잘리지 않고 펼쳐진다(계산은 `public/daily-view.js`).
- 바에 그 날짜 건수가 함께 보인다(`오늘 일정 보기 · 14건`). 스크롤로 날짜가 바뀌면
  바의 건수와 펼친 목록도 그 날짜로 같이 바뀐다.

### 날짜 스트립 — 가운데 고정 선택 프레임 · 스냅 스크롤 · 주간 범위

- 스트립 가운데에 **노란 선택 프레임**(`.wcal-frame`, `pointer-events:none`)이 고정돼 있다.
  날짜 칸은 `scroll-snap-align: center`, 스트립은 `scroll-snap-type: x mandatory`라
  한 칸씩 딱 맞춰 멈춘다. 첫날·마지막 날도 가운데 올 수 있게 `.weekgrid`에 양쪽 패딩을 준다.
- 스크롤이 멈추면(140ms) 가운데 프레임 안에 들어온 날짜가 자동으로 선택되고
  호실 카드판·오늘 일정이 함께 그 날로 바뀐다(`selectDayAtStripCenter`).
  날짜 칸을 직접 누르면 그 칸이 가운데로 **부드럽게** 굴러가며 선택된다(`centerSelectedDay(true)`).
- 월 바(파란 바) 오른쪽에 **주간 범위**(`2026년 12월 (12.08 ~ 12.14)`)를 보여 준다.
  범위는 가운데 놓인 날짜 기준 7일이고, 스크롤하는 동안 하루씩 실시간으로 따라 움직인다.
- 보조 문구(`좌우로 끝없이 넘기기`)와 `기준일 …` 요약 줄은 없앴다 — 핵심 정보만 남긴다.

## 최종 색상 규칙 · 주간 달력 밀도 (태경님 확정, 2026-12-12)

### 채널 색 6종

채널 칩 · 범례 · 호실 카드 배지 · 일간 일정/미배정 배지 · 주간 달력 칩 색막대가 모두 같은 색을 쓴다
(`server.js` `CONFIG.channels` → 범례·칩, `public/style.css` → 배지, `public/app.js` `CH_BRAND` → 유입 칩).

| 채널 | id | 색 |
| --- | --- | --- |
| 여기어때 | `yeogi` | **#E53935** (빨강) |
| 야놀자(놀) | `nol` | **#1E88E5** (파랑) |
| 꿀스테이 | `kkulstay` | **#EAB308** (노랑 · 글자는 진한 갈색) |
| 네이버 | `naver` | **#03C75A** (초록) |
| 아고다 | `agoda` | **#7E57C2** (보라) |
| 현금 / 카드 | `cash` / `card` | **#6B7280** (회색 · 글자로 구분) |

옛 채널 `직접/전화`(manual)는 없어졌다 — 파서·저장·화면 어디에도 나오지 않는다.

### 호실 칸 배경 3종

| 칸 | 배경 | 규칙 |
| --- | --- | --- |
| **연장** | 노랑(머스타드, 기존 유지) | **최우선** — 연박이어도 연장이 이긴다 (`#roomBoard .room-card.extended`) |
| **대실** | 연한 파랑(기존 유지) | `.room-card.occupied.dayuse` |
| **연박(2박 이상)** | 연한 연두 `#DCFCE7` · 테두리 `#86EFAC` | `#roomBoard .room-card.occupied.tone-long` |
| 일반 1박 | 기본 흰·크림 | — |

색 판단은 `public/room-card.js` `cellTone(booking)` **한 곳**에서만 한다(`ext` > `dayuse` > `long` > `single`).

### 주간 달력은 정확히 7일(일주일)이 한 화면 (태경님 2026-12-12)

- 날짜 칸 폭은 고정 px이 아니라 **컨테이너 폭의 1/7**이다 — `--wcal-cell: calc(100% / 7)`(CSS 기본값).
  화면(`app.js syncWeekCellWidth()`)이 칸 사이 gap 6개를 뺀 정확한 px을 같은 변수에 다시 넣는다:
  `(달력 폭 − gap × 6) / 7`. gap은 CSS에서 읽으므로 기본 3px·좁은 화면 2px 모두 그대로 맞는다.
- **가운데 고정 선택 프레임(`.wcal-frame` 너비)·양쪽 패딩(`calc(50% - var(--wcal-cell) / 2)`)·스냅 지점**이
  모두 같은 변수를 써서 7칸과 정확히 일치한다(스크롤을 멈추면 가운데 칸이 선택된다).
- 회전·창 크기 변경(`resize`/`orientationchange`, 120ms 디바운스)과 달력 탭으로 돌아올 때 다시 맞춘다.
- **390px(폴드 접힘)에서도 7일이 꽉 찬다** — 한 칸이 약 47px이라 요일 8px · 날짜 11px · 건수(`숙16·대1`) 7.5px로 줄인다.
  이 좁은 폰 규칙은 `@media (max-width:640px)` 블록 **뒤**의 `@media (max-width:480px)` 블록에 있다
  (같은 선택자면 나중 규칙이 이기므로 순서가 중요하다 — 테스트로 지킨다).
- **얇은 색칩 글씨 = 9px + 한 줄 말줄임** — `.wchip`(그리고 `.wc-room`·`.wc-name`)에
  `font-size: 9px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`.
  호실 번호(`wc-room`, `flex:none`)는 늘 보이고 이름만 남는 만큼 보여 주고 넘치면 `…` —
  한 칸에 `303 김승우` / `307 대실` 수준으로 어느 날이든 같은 분량이 깔끔하게 들어간다(구글 캘린더 월간 뷰와 같다).
  밤 수(`2박`)·이동 태그는 좁은 화면(≤640px)에서 숨긴다.
- **펼친 달력은 구글 캘린더식 컴팩트 요약**: 한 칸에 얇은 1줄 칩(왼쪽 색막대 = 채널 색)을 **최대 6개**(`WEEK_CHIP_MAX`),
  넘으면 **`··· (+N)`** 한 줄로 접는다. `··· (+N)`을 누르면 그 날짜가 선택되고 아래 **[오늘 일정 보기]**가 펼쳐진다
  (전체 제목·미배정·연장까지 한 글자도 안 자르고 본다).

## 파트너 계정 + 채널 열기/닫기 (설정 탭)

- 설정 탭에서 채널별 파트너센터 계정(ID/비밀번호)을 입력하면 서버 로컬 `data/state.json`에만 저장된다.
  비밀번호는 API 응답·로그에 절대 평문으로 나가지 않고, 조회하면 `passwordSet: true` + `passwordMasked: '********'` 형태로만 보인다.
  `PATCH /api/settings`로는 계정을 바꿀 수 없고, 전용 엔드포인트 `PATCH /api/settings/partners`로만 바꾼다.
- 채널 실행 준비(`configured`)는 **비밀번호 없이도** 성립한다. 다음 중 하나면 실행 작업을 만들 수 있다:
  ① 금콩 브라우저 브리지가 그 채널의 로그인 세션을 보고함(`hasSession: true`, 실제 조작은 브리지가 한다),
  ② 설정 탭에 저장한 파트너 계정 아이디(`loginId`, 비밀번호는 선택),
  ③ `settings.channelAccounts` / `settings.channels`의 비밀번호가 아닌 식별자(예: 아고다 파트너 ID `84905909`, 네이버 `bizes/878582`).
  `GET /api/channels/status`의 `configuredSource`가 어느 근거인지(`bridge-session` / `partner-account` / `channel-identifier`) 알려준다.
- 채널 열기/닫기 버튼은 `POST /api/channels/:id/open|close`를 부른다. 준비 근거가 전혀 없을 때만 409로 안내하고,
  있으면 실행 작업을 큐에 만든다. `confirm: true`(또는 마감은 `autoCloseChannels` 토글)면 브리지 대기(`pending_bridge`),
  아니면 승인 대기(`needs_approval`), `dryRun: true`면 모의 실행(`done`, `applied: false`)로 기록된다.
  실제 조작은 파트너센터를 자동 브라우저로 조작하는 금콩 브라우저 브리지가 수행한다.
  오라클 1GB 서버에서 Chromium을 돌리면 메모리가 모자라서, 실행기 위치는 설정에서 바꾼다:
  `oracle`(비권장) / `motel-pc`(모텔 PC) / `haemil-server`(haemil 전용 서버) / `custom`(직접 입력 호스트).
  자세한 채널별 필요 값은 `DESIGN.md` §5.3과 `GET /api/sync/spec`의 `openClose` 참조.

## 5개 채널 실행 큐 + 브리지 (실연동 파이프라인)

서버는 **작업(Job)만** 만들고, 실제 파트너센터 조작은 세션을 가진 **금콩 브라우저 브리지**가 한다.
(오라클·haemil 1GB 서버에서 Chromium을 돌리지 않는다. 쿠키·비밀번호는 서버에 저장하지 않고,
브리지는 "세션 보유 여부"만 보고한다.)

- 어댑터: `lib/channels/{agoda,yeogi,nol,kkulstay,naver}.js` — 채널별 실제 화면 주소·단계(plan)만 정의.
  실행 함수는 없다. `lib/channels/index.js`가 레지스트리, `lib/channels/queue.js`가 작업 큐다.
- 작업 상태: `needs_approval`(사장 승인 대기) → `pending_bridge`(브리지가 가져갈 수 있음)
  → `claimed`(lease) → `running` → `done` / `failed`. lease가 만료되면 다시 `pending_bridge`로 돌아간다.

### API

| 메서드·경로 | 인증 | 설명 |
|---|---|---|
| `GET /api/channels/status?date=` | 없음 | 5개 채널 배지용: `hasSession`·`lastSyncAt`·`todayClosed`·`pendingJobs`·`needsApproval`·`lastError`, `autoCloseChannels`, `bridge.connected` |
| `POST /api/channels/close-today` | 없음 | `{ date?, channels?, dryRun?, confirm? }` — 5개(또는 지정) 마감 작업 생성 |
| `POST /api/channels/open-today` | 없음 | `{ date?, channels?, confirm? }` — 1실 열기 작업 생성 |
| `POST /api/channels/sync` | 없음 | `{ date?, channels? }` — 파트너센터 현황 읽기 작업 생성 |
| `POST /api/channels/:id/sync` | 없음 | 채널 하나 동기화 |
| `GET /api/channels/jobs?status=&limit=` | 없음 | 최근 작업 목록(화면 표시용) |
| `GET /api/channels/queue?status=&limit=` | 브리지 | 브리지가 가져갈 작업 목록 |
| `POST /api/channels/jobs/:id/claim` | 브리지 | `{ bridgeId?, leaseMs? }` → `{ leaseToken, leaseUntil, plan }` |
| `POST /api/channels/jobs/:id/heartbeat` | 브리지 | `{ leaseToken }` — 실행 중 lease 연장 |
| `POST /api/channels/jobs/:id/complete` | 브리지 | `{ leaseToken, ok, applied, evidence:{url,title,text,screenshotPath}, error }` |
| `POST /api/channels/bridge/heartbeat` (=`/presence`) | 브리지 | `{ bridgeId, channel, hasSession, lastSyncAt }` |

브리지 인증은 헤더 `x-stayops-bridge: <STAYOPS_BRIDGE_TOKEN>`이다. 환경변수가 비어 있으면
claim·complete·heartbeat·queue 는 모두 **401**로 거절한다(실수로 열리지 않게).

### 안전장치

- 실제 실행 작업은 `confirm: true`(사람이 버튼으로 승인) 또는 설정 `autoCloseChannels: true`일 때만 `pending_bridge`로 들어간다.
  그 전에는 `needs_approval`로만 남는다.
- `dryRun: true`는 브리지로 넘기지 않고 `done`(applied:false, 모의 실행)으로만 기록한다.
- 15실 도달 시: `autoCloseChannels`가 켜져 있으면 5개 채널 마감이 `pending_bridge`, 꺼져 있으면 `needs_approval`.
  조기 퇴실로 15실 미만이 되면 `open-today`를 **승인 대기**로만 만든다(자동 실행 금지).
- 브리지는 dry-run 작업을 받지 않는다. 실제 클릭은 `approved` 작업만.
- **공통 입력 검증**(2026-12-12) — 5개 어댑터는 `lib/channels/validate.js` 한 곳의 같은 규칙을 쓴다
  (`validate(action, ctx)`). 잘못된 날짜·같은 달이 아닌 날짜·없는 타입·범위 밖 금액/객실 수는
  작업을 만들지 않고 `skipped[{reason:'invalid', code, error}]`로 돌려주며, 모두 잘못이면 API가 **400**으로 답한다.
- **실행기 안전**(`bridge/worker.js`) — `validateJob`이 알 수 없는 action·잘못된 날짜·bulk 계획 누락을 실행 전에 걸러
  **실패로 닫고**, `--sessions`로 '세션 없음'을 보고한 채널은 **claim조차 하지 않는다**(세션 있는 실행기가 처리).
  드라이버가 던진 오류도 '실패'로 큐에 닫아 lease 만료까지 매달리지 않는다.
- **로그인 진단**(`lib/channels/executor/guards.js`) — 캐파·2단계 인증(OTP)·계정 잠김 문구를 읽어
  `captcha_required` / `otp_required` / `account_locked` / `bad_credentials` / `login_failed`로 나눠 안내한다.
  캐파·OTP는 자동으로 풀지 않고 실행기 PC에서 직접 로그인하도록 멈춘다(비밀번호를 반복해 넣다 잠그는 일 방지).
- **로그인 폼 실제 제출**(2026-12-12) — 네이버(`nid.naver.com/nidlogin.login`)는 로그인 버튼이
  `<button type="button">` + JS 핸들러(`#loginBtn_row`, 숨은 `#loginBtn_column`)라서, 페이지 스크립트의
  합성 클릭(`dispatchEvent(new MouseEvent('click'))`)으로는 **폼이 제출되지 않았다**(아이디·비밀번호가 채워진 채
  `login_failed`). `helpers.submitLoginForm`이 **CDP 실제 마우스 클릭(`Input.dispatchMouseEvent`) →
  `#pw` 포커스 + Enter(`Input.dispatchKeyEvent`) → `btn.click()` / `form.requestSubmit()` 폴백** 순서로 제출하고,
  실패 증거는 페이지 본문 없이 `clicked`(누른 버튼)·`afterUrl`(클릭 후 주소)·`errorText`(오류 요소 글자) 세 가지만 남긴다.

- **집 PC 원격 크롬(아웃바운드 역터널, 2026-12-12)** — 데이터센터 IP 때문에 봇 검사에 막히는 채널을 위해,
  집 PC 에서 크롬을 띄우고 그 CDP 를 **집 PC → 서버 아웃바운드 WSS 한 줄**로 넘긴다(`agent/home-pc-agent.mjs`,
  서버 `lib/home-agent/*`). 집 PC 는 들어오는 포트를 새로 열지 않고, 서버는 `/json/version`·`/json/list` 읽기와
  `/devtools/...` 탭 중계만 시킬 수 있다. 토큰(`STAYOPS_HOME_AGENT_TOKEN`)이 없으면 터널을 열지 않는다.
  실행기는 `STAYOPS_HOME_AGENT_ENABLED=1|require` 로 집 PC 크롬을 고르고, 화면은 `집 PC 연결됨/끊김` 배지를
  SSE 로 바로 반영한다. 자세한 설치·Caddy Basic Auth 예외·프런트 PC 24시간 한 줄 설치: [`docs/home-pc-agent.md`](docs/home-pc-agent.md).

### 아고다·네이버 내부 API 우선('자체 CMS 방식', 2026-12-19)

아고다(`lib/channels/executor/sites/agoda.js`)·네이버(`lib/channels/executor/sites/naver.js`)는 이제
**화면 클릭보다 먼저** 로그인된 크롬 안에서 내부 JSON API 를 쓴다(`lib/channels/executor/internal-api.js`).

1. **응답 캡처(설정 없이 바로 동작)** — 실행기가 페이지를 열 때 `fetch`/`XMLHttpRequest` 가 받은 JSON 응답을
   `window.__stayopsApi.log` 에 남긴다(`Page.addScriptToEvaluateOnNewDocument` 로 새 문서에도 심음 — 요청 30건·본문
   120KB 상한). 달력이 스스로 불러온 JSON 에서 날짜별 판매상태·잔여·요금·판매수를 찾아 `days` 로 옮긴다
   (`source:'internal-api'`). 찾지 못하면 지금까지의 DOM 스크래핑으로 폴백한다(`source:'executor'`/`'public-page'`).
2. **직접 엔드포인트(선택)** — 템플릿을 넣으면 페이지 안 `fetch(credentials:'include')` 로 직접 부른다.
   - 파일: `data/channels/agoda-api.json` · `data/channels/naver-api.json` (GitHub 미포함)
   - 또는 환경변수 `STAYOPS_AGODA_API` · `STAYOPS_NAVER_API` (같은 JSON 문자열)

   ```json
   {
     "read":   { "url": "https://portal.agoda.com/.../calendar?month={{month}}", "method": "GET" },
     "update": {
       "url": "https://portal.agoda.com/.../availability", "method": "PUT", "batch": true,
       "body": { "dates": "{{dates}}", "status": "{{closed}}", "allotment": "{{allotment}}", "rate": "{{price}}" }
     }
   }
   ```

   자리표시자: `{{date}}`(첫 날짜) `{{dates}}`(배열) `{{from}}` `{{to}}` `{{month}}` `{{open}}` `{{closed}}`
   `{{allotment}}`/`{{remaining}}` `{{price}}` `{{stock}}`(네이버=마감이면 0) `{{propertyId}}`(아고다 84905909)
   `{{bizes}}`/`{{itemId}}`(네이버 878582·4979160). `update` 에 `"batch": true` 면 날짜를 한 번에 보내고,
   없으면 날짜마다 한 번씩 보낸다. 쓰기 뒤에는 반드시 다시 읽어 확인하고 그때만 `applied: true` 다.

- 응답 분류: `401`·로그인 리다이렉트 → `session_expired`, 캡차 문구 → `captcha_required`,
  보안 확인 → `bot_challenge`, 404/405 → `endpoint_missing`(→ DOM 폴백), 5xx/무응답 → `api_unavailable`.
- 세션 유지(`lib/channels/keepalive.js`): 기본 주기 **40분**(`STAYOPS_KEEPALIVE_MS` 로 변경, 30~45분 권장).
  close/open·bulk-apply 같은 **쓰기 작업이 대기 중이면 비켜 주고**(`write_queued`), 같은 주기 안의 최근 실패는
  건너뛴다(`recent_error`). 인증·보안 차단 채널은 절대 자동 재시도하지 않는다.
  상태·채널별 건강은 `POST /api/channels/keepalive` 응답의 `health` 와 `GET /api/channels/keepalive` 로 본다
  (`state`: `due|fresh|blocked|session_expired|no_session|pending|write_queued|error`, `transport`: `home-agent|local-executor`).

### 브리지 실행 순서(금콩)

1. `POST /api/channels/bridge/heartbeat`로 채널별 `hasSession` 보고
2. `GET /api/channels/queue?status=pending_bridge`로 작업 확인
3. `POST /api/channels/jobs/:id/claim` → `plan.steps`대로 브라우저 조작(사람처럼 클릭)
4. 화면 캡처 저장 후 `POST /api/channels/jobs/:id/complete`에 `evidence`와 함께 결과 보고

### 브리지 실행기 — `bridge/worker.js`

서버가 만든 작업을 실제로 가져가 처리하는 실행기다. 외부 의존성 없이 Node 18+에서 바로 돈다.

```bash
cd stayops
STAYOPS_URL=http://127.0.0.1:3000 \
STAYOPS_BRIDGE_TOKEN=$(cat /workspace/.secrets/stayops-bridge-token) \
node bridge/worker.js --once            # 한 번만: presence → queue → claim → complete
node bridge/worker.js --interval 30     # 30초마다 반복
node bridge/worker.js --status          # 채널 상태·대기 작업만 출력
```

- 하는 일: ① `POST /api/channels/bridge/heartbeat`(채널별 `hasSession` 포함) →
  ② `GET /api/channels/queue?status=pending_bridge` → ③ `POST .../claim` →
  ④ `POST .../heartbeat` → ⑤ 실행 → ⑥ `POST .../complete`(evidence 포함).
- **안전 기본값(안전 모드)**: 이 워커에는 브라우저 세션·쿠키가 없다.
  그래서 `close-today`/`open-today` 같은 **실제 마감·열기 작업은 claim하지 않고 큐에 그대로 둔다**
  (`summary.skipped`에 `safe-mode`로 기록). 외부 채널 사이트의 만실/마감 버튼은 누르지 않는다.
- `sync`(읽기 전용) 작업만 가져가며, 결과는 `applied:false, evidence.simulated:true`
  ("브라우저 세션이 없어 파트너센터를 읽지 않았습니다")로 정직하게 기록한다.
- 실제 클릭은 `--allow-live` **와** `--driver <모듈>` 이 둘 다 있을 때만 일어난다.
  드라이버는 브라우저 프로필을 가진 실행기(이 저장소 밖)에서 구현하고 다음 계약을 지킨다:

  ```js
  // driver.js — --driver ./driver.js --allow-live 로만 로드된다.
  module.exports = {
    // job: { channel, channelName, action, date, plan:{url,steps,confirmation} }
    // ctx: { sessions }  → { ok, applied, evidence:{url,title,text,screenshotPath}, error }
    async execute(job, ctx) { /* 사람처럼 클릭, 캡처, evidence 반환 */ },
  };
  ```
- 환경변수: `STAYOPS_URL`, `STAYOPS_BRIDGE_TOKEN`(또는 `--token-file`),
  `STAYOPS_BRIDGE_SESSIONS=agoda=1,yeogi=1`(채널별 세션 보유 보고),
  `STAYOPS_BRIDGE_ALLOW_LIVE=1`(`--allow-live`와 같음).
- 테스트: `test/bridge-worker.test.js` — 토큰 없음(큐 무접촉)·sync 왕복·안전 모드 skip·드라이버 완료.
  실제 외부 사이트는 테스트에서도 열지 않는다.

### 네이버 bizes 번호 차이 (같이 볼 것)

| 화면 | 주소 | bizes | 비고 |
|---|---|---|---|
| 스마트플레이스(업체) 파트너센터 | `partner.booking.naver.com/bizes/878582` | **878582** | 업체정보·예약·리뷰·고객·통계 탭. 로그인한 계정의 업체 번호 |
| 예약 화면 미리보기(손님용) | `booking.naver.com/booking/3/bizes/844793` | **844793** | 파트너센터 「예약」 탭에서 열리는 공개 예약 화면 |

두 번호는 같은 숙소의 다른 화면이다(스마트플레이스 업체 번호 878582 / 예약 상품 번호 844793).
예약 재고·마감은 **파트너센터 `878582`의 「예약」 탭**에서 다루고, 브리지 `sync`·`close`는
`plan.steps`에 적힌 대로 대상 화면을 열어 **실제 bizes를 evidence.text에 기록**해 어느 쪽이
재고를 가지는지 매번 확인한다. (`lib/channels/naver.js` 참고)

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
| 채널 닫기/열기 | `POST /api/channels/:id/open|close` dry-run (스텁) | 파트너센터 계정 + Playwright 실행기 연결 |
| Google Calendar | 제목 파서 + 가져오기 + 호실 배정 훅, API 제목 업데이트는 스텁 | Google Calendar API OAuth + 캘린더 ID + 리프레시 토큰 |
| 아고다 | Gmail 메일/포털 스펙 정리, 파싱 스텁 | Gmail OAuth 토큰 또는 포털 세션 쿠키 |
| 경쟁가 | **여기어때 실시간 수집**(`lib/competitors.js`) — 경쟁 10곳 거리(m)·평일/금·토/당일 판매가, 하루 4회(11:00·16:00·19:00·22:00 KST) + [지금 가격 새로고침] | 야놀자·아고다 등 채널 추가 수집(어댑터) · 수집 주기 조정 |

## 검증 (테스트)

```bash
TZ=Asia/Seoul npm test   # 63개 파일 636개 테스트 — API·재배정·시뮬레이션·영속화·동기화 상태·캘린더 파서/가져오기/호실 배정·16실/304·504 거부·계정 마스킹·채널 개폐·호실판·타입 자동 배정·15개 차단·오버부킹·
                          #   경쟁가 하루 4회 수집 스케줄(STAYOPS_COMPETITOR_TIMES)·경쟁사 만실 인상 규칙(6시간 신선도·상한·미리보기 전용)·
                          #   연장 노란 일정·실행취소·캘린더 인바운드·메모·일간 일정·2단 카드·현금/카드 금액·입실 취소·
                          #   즉시 캘린더 반영(instant-calendar) · 직접 채널 폐지(channel-cash-card) · 최종 색상/주간 달력 밀도(ui-final-colors)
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
- `lib/calsync.js` — 주기 동기화(추가/갱신/취소, window·dryRun 안전 규칙)
- `bridge/worker.js` — 브리지 실행기(presence→queue→claim→heartbeat→complete, 안전 모드 기본)
- `scripts/push-calendar.js` — gog 이벤트 JSON을 `/api/calendar/sync`로 보내는 도우미
- `lib/adapters.js` — Google Calendar + OTA 5사 어댑터 인터페이스/스텁 + 채널별 필요 값 스펙 + Playwright 실행기(`BrowserExecutor`) 진입점
- `test/api.test.js`, `test/calendar.test.js`, `test/settings.test.js` — API 테스트 (Node 내장 `node:test`만 사용)
- `data/state.json` — 실행 시 자동 생성되는 영속 상태 (Git 제외 권장)
- `public/index.html`, `public/app.js`, `public/style.css` — 프론트엔드
- `public/business-day.js` — 영업일(11:00 KST) 계산 (브라우저·서버·테스트 공용)
- `public/room-card.js` — 호실 카드 개별 칸(대실 칸·숙박 칸) 구성 + 숙박끼리만 '방 이동' 판정
- `public/daily-view.js` — 접이식 [오늘 일정 보기 · N건] 패널의 일정 행 계산
