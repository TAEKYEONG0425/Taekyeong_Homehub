# 5개 예약처 실시간 현황 · 실행기 (2026-12-12)

채널 관리 화면이 **파트너센터에서 실제로 읽어 온 값**을 보여 주고, 같은 화면에서 열기·닫기·금액·객실 수를
**실제로 반영**할 수 있게 만든 구조입니다. 화면(프런트)은 이 문서의 API만 알면 됩니다.

## 1. 한눈에

```
[화면]  GET /api/channels/live-status?date=2026-12-13   ← 현황(몇 실·얼마에 열려 있는지)
        POST /api/channels/live-status/refresh          ← "현황 새로고침"
        POST /api/channels/calendar/apply               ← 날짜×예약처×객실 일괄 적용(기존)
              ↓ (작업 큐)
[haemil 서버]  stayops-bridge.service  →  bridge/worker.js
              ↓
[실행기]  lib/channels/executor  →  headless Chrome(CDP)  →  파트너센터 5곳
```

- 실행기는 **작업마다 브라우저를 띄우고 닫습니다**(1GB 서버 보호). 동시에 1~2개만 처리합니다.
- 결과는 `evidence`로 서버에 남고, 읽은 값(`evidence.live`)은 자동으로 `state.channelLive`에 반영됩니다.

## 2. GET /api/channels/live-status

`date`(없으면 영업일 오늘), `month`(없으면 date의 달), `channels`(쉼표 목록, 선택).

```json
{
  "ok": true, "date": "2026-12-13", "month": "2026-12",
  "staleAfterSec": 1800,
  "types": [{ "id": "deluxe", "name": "디럭스" }, { "id": "mini", "name": "미니룸" }, { "id": "dayuse", "name": "대실" }],
  "channels": [{
    "id": "yeogi", "name": "여기어때", "kind": "ota",
    "capabilities": { "read": true, "open": true, "close": true, "price": "beta", "allotment": "beta", "dayuse": false, "multiDate": true },
    "status": "live",                 // live | stale | unknown | error
    "hasSession": true,               // null = 아직 확인 못 함
    "at": "2026-12-12T02:46:00.000Z",
    "error": null, "source": "executor", "url": "https://ad.goodchoice.kr/reservation/calendar/stay/2026-12",
    "types": {
      "deluxe": { "supported": true, "open": true, "state": "판매", "price": 51000, "remaining": 3, "sold": 0, "products": 2 },
      "mini":   { "supported": true, "open": true, "state": "판매", "price": 47000, "remaining": 1, "sold": 0, "products": 1 },
      "dayuse": { "supported": false }        // '-' 로 표시
    },
    "products": [ { "name": "디럭스", "type": "deluxe", "state": "판매", "open": true, "price": 51000, "remaining": 3, "sold": 0 } ],
    "summary": { "openTypes": 2, "closedTypes": 0, "openProducts": 3, "closedProducts": 0,
                 "remaining": 4, "allotment": 0, "sold": 0,
                 "minPrice": 47000, "maxPrice": 51000,
                 "prices": [{ "type": "mini", "label": "미니룸", "price": 47000 }],
                 "unsupported": ["dayuse"], "unknown": [] }
  }],
  "monthDays": { "2026-12-13": { "yeogi": { "open": 3, "closed": 0, "remaining": 4, "at": "…" } } },
  "totals": { "remaining": 4, "openTypes": 2, "closedTypes": 0, "live": 1, "stale": 0, "unknown": 4, "sessionExpired": 0 }
}
```

표시 규칙(화면이 그대로 따르면 됨)

| 값 | 의미 | 화면 |
|---|---|---|
| `status: live` | 30분 안에 실제로 읽음 | 초록 점 `연결됨` |
| `status: stale` | 값은 있으나 30분 지남 | 회색 점 + `11:26 기준` |
| `status: unknown` | 아직 읽은 값 없음 | `—` (추측 금지) |
| `status: error` | 마지막 조회 실패 | `error` 문구 그대로 + `다시 시도` |
| `types[x].supported === false` | 플랫폼에 그 상품이 없음 | `—` |
| `types[x].supported === null` | 아직 모름 | `—` |
| `summary.openTypes` / `remaining` | **몇 타입이·몇 실이 열려 있는지** | `3실 열림` |
| `summary.minPrice~maxPrice` | **얼마에 열려 있는지** | `47,000 ~ 51,000원` |
| `products[].state` | 원문 상태(판매/마감/매진/미설정/Closed…) | 배지 그대로 |

## 3. POST /api/channels/live-status/refresh

```json
{ "channels": ["yeogi", "nol"], "date": "2026-12-13" }
```
→ `sync` 작업을 큐에 넣고 바로 응답합니다(실제 읽기는 실행기가 20초 안에 처리). 같은 날짜·같은 동작의
대기 작업이 있으면 중복 생성하지 않습니다.

## 4. GET /api/channels/sessions

채널별 로그인 상태: `hasSession`(null=모름), `sessionAt`, `sessionSource`(executor|bridge),
`lastError`, `capabilities`. `lastError`에 "세션 만료"가 있으면 화면에
`설정 → 채널 파트너 계정에서 비밀번호를 다시 넣어 주세요` 안내를 띄웁니다.

## 5. 채널별 자동 반영 범위 (2026-12-12 기준)

| 채널 | 읽기 | 열기/닫기 | 금액 | 객실 수 | 방식 |
|---|---|---|---|---|---|
| 여기어때 | ✅ 실제 화면 확인(숙박+대실) | ✅ 달력 아래 [판매]/[마감] · 대실 탭(/hire/)에서도 같은 버튼 | 🔶 beta(판매설정 화면) | 🔶 beta(판매설정 화면 잔여객실수) | 탭(숙박 stay / 대실 hire) → 날짜(label[for=dayNN]) → 버튼 |
| 놀 (NOL) | ✅ 실제 화면 확인 | ✅ [일괄 마감]/[일괄 판매] | ⏳ 미지원 | ⏳ 미지원 | 달력 칸 글자 파싱 + 버튼 조작 |
| 꿀스테이 | 🔶 beta(숙박+대실 탭) | ✅ [숙박 마감]/[숙박 판매] · [대실 마감]/[대실 판매] | 🔶 beta | 🔶 beta | 숙박/대실 탭 → 날짜 선택 → 버튼. 설정 창은 후보 셀렉터 |
| 네이버 | ✅ 공개 달력 | 🔶 beta (재고 0 = 마감) | 🔶 beta | 🔶 beta | 예약상품 → 일정/가격 → [재고수정] (기간·재고) |
| 아고다 | 🔶 beta | ✅ Open/Closed + [Save] | 🔶 beta(Sell inclusive rate) | ✅ Remaining availability | ARI 달력 → 날짜 → 우측 패널 → Save |

`capabilities`가 false인 항목은 **실행 전에 막고** 이유를 그대로 돌려줍니다(거짓 성공 없음).
쓰기는 실행 후 **다시 읽어 확인**하고, 확인된 경우에만 `applied: true`가 됩니다.
값이 `'beta'` 인 항목은 실행은 되지만 화면 구조가 아직 확정되지 않아, 요소를 못 찾으면
`ui_changed`/`needs_check` + 그때 화면의 버튼·입력칸 글자(`evidence`)로 멈춥니다 — 현장에서 한 번 보면 셀렉터를 맞출 수 있습니다.

> 2026-12-13 여기어때 대실을 켰습니다 — 파트너센터 달력 탭이 「숙박」(stay)·「대실」(hire)이고
> 대실 달력 주소는 `/reservation/calendar/hire/YYYY-MM` 입니다(화면 코드로 확인).
> 읽기(sync)는 숙박 달력과 대실 달력을 **함께** 읽어 같은 날짜에 `deluxe`·`mini`·`dayuse` 상품을 모두 채웁니다.
> 대실 탭을 못 열면 숙박 값을 대실로 둔갑시키지 않고 `tabs.dayuse='dayuse_unavailable'` + 경고를 남깁니다.
> 꿀스테이도 같은 방식으로 대실 탭을 함께 읽습니다.
>
> 2026-12-12 세 채널 어댑터(아고다·꿀스테이·네이버)를 켜면서 `open`·`close` 가 false 인 채널이 없어졌습니다.
> 그래서 카드에 붙던 **“마감·열기 자동 반영은 아직 미지원 — 계획만 저장”** 안내는 더 이상 나오지 않습니다
> (`public/app.js` 의 조건은 `caps.open === false && caps.close === false`).

## 6. 운영

```bash
# 세션 상태 확인(5곳)
cd /home/ubuntu/stayops && node scripts/channel-login.js --check
# 한 채널 로그인(설정에 저장된 아이디/비번 사용)
node scripts/channel-login.js --login yeogi
# 한 달 현황 읽기(JSON)
node scripts/channel-login.js --read yeogi --month 2026-12
# 실행기 상태
systemctl status stayops-bridge; tail -f /home/ubuntu/stayops/bridge.log
```

- 세션 저장: `data/browser/<채널>/` (Chrome 프로필, 서버 로컬 · GitHub 미포함)
- 증거 캡처: `data/evidence/<작업ID>-<채널>-{read,write,session}.png`
- 현황 저장: `data/state.json` 의 `channelLive`
- 실행기 상한: `MemoryMax=700M` (1GB VM 보호), 20초 주기, 한 번에 2건

## 7. 남은 일

1. **파트너 비밀번호 입력** — 설정 탭에서 5곳 비밀번호를 넣으면 실행기가 스스로 로그인해 세션을 유지합니다.
   (아고다는 이메일 인증 방식 확인 필요)
2. 네이버·아고다·꿀스테이 **쓰기**는 화면 구조 확인 후 순차로 켭니다.
3. 화면(프런트)은 이 API로 현황 카드 + 일괄 적용 표를 그리면 됩니다 — 시안: `preview/channel-manager-preview.html`

## 8. 수동 확인 (사장님이 haemil 실행기에서 한 번 해 주셔야 하는 것 · 2026-12-12)

세 채널 모두 **자동 로그인을 켜지 않았습니다**(사람만 넘을 수 있는 관문이 있어서). 실행기 PC의 브라우저 프로필에서
한 번 직접 로그인하면 그 세션이 유지되고, 이후로는 StayOps 가 그 프로필로 읽기·쓰기를 합니다.

| 채널 | 한 번 해 주실 일 | 왜 자동으로 못 하나 |
|---|---|---|
| 아고다 | `portal.agoda.com` 로그인 → **이메일로 온 보안 로그인 링크** 클릭 | 비밀번호만으로 끝나지 않음(이메일 인증). `ycs.agoda.com` 은 `portal.agoda.com` 으로 넘어갑니다 |
| 네이버 | `partner.booking.naver.com` 로그인 → **새 기기 로그인 알림/캡차** 통과 | 기기 인증·캡차는 자동으로 풀지 않습니다 |

## 9. 내부 API 우선('자체 CMS 방식') · 세션 유지 (2026-12-19)

### 읽기·쓰기 순서

1. **캡처한 JSON 응답**(`lib/channels/executor/internal-api.js`) — 페이지가 `fetch`/`XMLHttpRequest` 로 받은
   JSON 을 `window.__stayopsApi.log` 에 남기고, 날짜별 재고·요금·판매상태를 찾아 `days` 로 옮긴다.
   성공하면 응답 `source: 'internal-api'` 로 표시된다(아고다·네이버).
2. **직접 내부 API**(선택) — `data/channels/<id>-api.json` 또는 `STAYOPS_AGODA_API`·`STAYOPS_NAVER_API` 에
   `read`/`update` 템플릿(`{{dates}}`, `{{open}}`, `{{allotment}}`, `{{price}}`…)을 넣으면 페이지 안
   `fetch(credentials:'include')` 로 직접 부른다. 반영 뒤 반드시 다시 읽어 확인하고 그때만 `applied: true`.
3. **DOM 폴백** — 캡처·설정으로 못 읽으면 지금까지의 DOM 스크래핑·클릭 경로 그대로.

### 차단 코드

`session_expired`(401/로그인 리다이렉트) · `captcha_required`(자동입력 방지) · `otp_required`(2단계) ·
`bot_challenge`(Cloudflare) · `account_locked` · `endpoint_missing`(→ DOM 폴백) · `api_unavailable`.

### 자동 세션 유지(keep-alive)

- 기본 주기 **40분** (`STAYOPS_KEEPALIVE_MS`, 최소 60초 · 30~45분 권장), 최근 읽음 기준 **약 26.7분**(주기의 2/3).
- 정상 세션이 확인된 채널만 `sync` 를 넣는다. 인증·보안 차단 코드 채널은 제외(절대 자동 재시도 안 함).
- **쓰기 작업(close/open·bulk-apply)이 대기 중이면 비켜 준다** (`write_queued`) — 마감·열기를 막지 않는다.
- 같은 주기 안의 최근 실패는 건너뛴다(`recent_error`).
- `POST /api/channels/keepalive`(브리지 토큰) → 응답의 `health.channels[]`:
  `{ channel, state, run, reason, code, nextAt }` (`state`: due|fresh|blocked|session_expired|no_session|pending|write_queued|error),
  `health.transport`: `home-agent`(집 PC 크롬) | `local-executor`(서버 로컬 크롬).
- 로그인 세션 만료(`session_expired`)는 사람이 다시 로그인해야 풀리므로 자동 유지를 시도하지 않는다.
- `GET /api/channels/keepalive` → 마지막 실행 시각·생성 수·채널별 health.
| 꿀스테이 | `pms.coolstay.co.kr/motel-biz-pc/login` 로그인(아이디/비밀번호) | 비밀번호 로그인은 되지만 점주 계정 확인이 필요할 수 있음 |
| (공통) | 실행기 화면에서 `node scripts/channel-login.js --check` 로 5곳 세션 확인 | 세션이 만료되면 `session_expired` 로 멈추고 화면에 안내가 뜹니다 |

처음 쓰기를 켠 뒤 한 번은 **파트너센터에서 직접 결과를 눈으로 확인**해 주세요.
아고다는 객실이 `Bookable` 이 되려면 **객실 Open + Remaining availability + 요금제 Open(요금)** 세 가지가 모두 필요합니다.
StayOps 는 요금제까지 켜지 못하면 재조회에서 `applied:false` 로 남기고 그 이유를 보여 줍니다.

### 실행기에서 바로 확인하는 명령

```bash
cd /home/ubuntu/stayops
node scripts/channel-login.js --check                       # 5곳 세션
node scripts/channel-login.js --read agoda  --month 2026-12  # 아고다 한 달 읽기
node scripts/channel-login.js --read kkulstay --month 2026-12
node scripts/channel-login.js --read naver  --month 2026-12  # 공개 달력(로그인 없이)
```

### 8-1. 로그인 막힘 대응 (2026-12-12 haemil sync 테스트에서 잡은 두 건)

**① 여기어때 — "아이디를 입력해주세요." 에서 멈춤 (고침)**

- 원인: `ad.goodchoice.kr/login` 에는 숨은 ‘휴대폰 인증’ 폼(`input#phone_number`, `display:none`)이 먼저 있어,
  예전 셀렉터(`input[type="text"]`)가 **숨은 폰번호 칸**에 아이디를 넣고 있었습니다. 비밀번호만 들어가서 서버가 아이디를 못 받았습니다.
- 실제 칸: `<input name="uid" placeholder="아이디를 입력해주세요">` / 비밀번호: `<input type="password">`
- 고침: `lib/channels/executor/login-form.js` 가 **보이는 칸만** 후보로 두고 `name`(`uid`·`id`·`email`) →
  `placeholder`(“아이디/이메일”) → 비밀번호 바로 앞 칸 순서로 고른 뒤, **넣은 값을 다시 읽어** 확인합니다.
  안 들어가면 `id_not_filled` 로 멈춰 비밀번호 반복 입력(계정 잠김)을 피합니다.

**② 놀 — Cloudflare Turnstile “Performing security verification” 에서 멈춤**

- `partner.yanolja.com` 로그인은 `account.yanolja.biz` 로 넘어가고, 데이터센터 IP·헤드리스 브라우저에는 Turnstile 이 뜹니다.
- 이제 `guards.js` 가 이를 **`bot_challenge`** 로 따로 진단합니다(비밀번호 오류·캡차와 구분). 이 경우 아이디/비밀번호를 다시 넣지 않습니다.
- 세 가지 길 중 하나로 풀면 됩니다.
  1. **세션 재사용(권장)** — 사장님 PC 브라우저에서 `account.yanolja.biz` 까지 로그인한 뒤 쿠키를 내보내(Playwright `storageState` JSON 또는 쿠키 편집기 JSON) 실행기에 넣습니다.
     ```bash
     node scripts/channel-login.js --import-state nol --file ./nol-state.json
     # → data/sessions/nol.json (권한 600). 다음 실행부터 실행기가 이 쿠키를 먼저 넣고 시작합니다.
     ```
  2. **헤드풀(xvfb)** — `STAYOPS_HEADLESS=0` 으로 화면 있는 크롬을 띄웁니다. haemil(1GB)은 X 서버가 없으므로 `xvfb-run` 으로:
     ```bash
     sudo apt-get install -y xvfb        # 한 번만
     STAYOPS_HEADLESS=0 xvfb-run -a node bridge/worker.js --allow-live --driver bridge/driver-local.js
     ```
     (`--disable-blink-features=AutomationControlled`, `navigator.webdriver` 숨김, Windows Chrome UA·ko-KR 은 자동 적용)
  3. **기기 신뢰** — 실행기 화면에서 한 번 직접 로그인하고 ‘로그인 유지’를 켜면 그 프로필 쿠키가 남습니다.
- 같은 방식이 다른 채널에도 적용됩니다: `STAYOPS_STORAGE_STATE` 에 **디렉터리**를 주면 `<채널>.json` 을 찾습니다.

## 9. 화면 — 채널 관리 카드형 (2026-12-12 확정 시안)

태경 님이 확정한 `stayops-shots/spacious-clean.png` 그대로 구현했습니다(390px 세로 스크롤).

```
[날짜 카드]   12월 13일 (일)                    [달력] [기간 일괄 변경]
              11  12  [13]  14  15  16  17     ← 오늘부터 7일, 선택 날짜는 다크 필
              만실 마감 6남음 …                  ← 남은 실수 / 만실 / 마감(15실 자동 차단)
전체 판매     디럭스 8/14 · 미니룸 1/2 · 대실 5건
              [전체 마감]  [전체 1개 열기]  [동기화]   ← 맨 위 빠른 버튼
[여기어때]    판매중  ●———                                  ← 브랜드 색 배지 + 스위치
  디럭스   3판 / 4남   [-|+]   70,000원
  미니룸   1판 / 1남   [-|+]   55,000원
  대실     2판 / 5남   [-|+]   30,000원
[야놀자] …  [아고다] … (대실 미지원)  [네이버] …  [꿀스테이] …
```

**값의 출처** (화면은 이 순서로만 채웁니다)

| 자리 | 1순위 | 2순위 | 3순위 |
|---|---|---|---|
| 판매중/마감 | `live-status`의 `types.*.open` | `channelCalendar`의 `open` (`계획` 배지) | 실행기가 적용한 마감(`channels/status`의 `todayClosed`) |
| `M남` | `live-status`의 `remaining` | 저장한 `allotment − 우리 원장 판매` (`계획`) | `–` |
| `N판` | `live-status`의 `sold` | 우리 원장(예약의 채널·타입·날짜) 판매 건수 | `–` |
| 금액 | `live-status`의 `price` | `channelCalendar`의 `price` (`계획`) | 객실 타입 기본가 |

- 모르는 값은 `–`이고 0으로 꾸미지 않습니다. 카드 아래에 마지막 오류(예: `로그인 세션이 만료되었습니다.`)를 그대로 보여 줍니다.

**누르면 하는 일** — 모두 `POST /api/channels/calendar/apply` (그 날짜·그 예약처만, `confirm:true`)

| 조작 | 저장 내용 | 비고 |
|---|---|---|
| `[-]` / `[+]` | `{ <type>: { open: n>0, allotment: n } }` | 기준값 = 저장한 `allotment`(없으면 예약처 잔여) ± 1 |
| 금액 버튼 | `{ <type>: { price } }` | 판매 상태는 건드리지 않음 |
| 예약처 스위치 | 3타입 `{ open }` | 채널 전체 열기/닫기 |
| `[전체 마감]` | `POST /api/channels/close-today` (5곳) | 확인창 → 모의 실행 가능 |
| `[전체 1개 열기]` | `POST /api/channels/open-today` (5곳) | 예약처마다 1실 |
| `[기간 일괄 변경]` | 시트에서 날짜 여럿 × 5곳 × 3타입 | 시작일~종료일·평일/금/토·달력 |

## 10. 15실 매진 자동 마감 (2026-12-12 켜짐)

- 날짜별 **확정 숙박 예약**(미배정 포함, 대실 제외)이 **15건 이상**이 되는 순간 `refreshAutoBlocks()`가
  5개 예약처 `close-today` 작업을 큐에 넣고 `state.channelBlocks`에 기록합니다.
- 경로: 예약 추가(`POST /api/bookings`) · 예약 수정(`PATCH`) · 연장/조기퇴실 · 구글 캘린더 웹훅(`POST /api/calendar/webhook-sync`)
  — 어느 길로 15실이 되어도 같은 함수를 지납니다.
- 같은 날짜·채널에 이미 미완료 마감 작업이 있으면 **중복 등록하지 않습니다**.
- 설정 `autoCloseChannels: true`면 **브리지 대기**(실행기가 바로 실행), 꺼져 있으면 **승인 대기**로만 남습니다.
  2026-12-12 `haemil`에서는 **켜 두었습니다**(태경 님 \"15개에서 매진되는 순간 자동으로 전체 닫히면\"). 켜는 순간 이미 쌓여 있던
  `rule-5` 승인 대기 마감 작업은 브리지 대기로 올라갑니다.
- 15실 미만으로 줄면(취소·조기 퇴실) 차단 기록만 `active:false`로 풀고, **채널 열기는 자동으로 하지 않습니다**(사장이 직접).
- 테스트: `test/auto-close-15.test.js` — 14실 무동작 · 15실 5채널 등록 · 16실 중복 없음 · 웹훅 경로 · 토글 승격 · 토글 ON 즉시 브리지 대기.
