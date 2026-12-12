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
| 여기어때 | ✅ 실제 화면 확인 | ✅ 달력 아래 [판매]/[마감] | 🔶 beta(판매설정 창) | 🔶 beta | 달력 칸 글자 파싱 + 버튼 조작 |
| 놀 (NOL) | ✅ 실제 화면 확인 | ✅ [일괄 마감]/[일괄 판매] | ⏳ 미지원 | ⏳ 미지원 | 달력 칸 글자 파싱 + 버튼 조작 |
| 꿀스테이 | 🔶 beta | ❌ | ❌ | ❌ | 달력 글자 패턴(구조 재확인 필요) |
| 네이버 | ⏳ 로그인 필요 | ❌ | ❌ | ❌ | 공개 달력도 로그인 요구(12-12 확인) |
| 아고다 | 🔶 beta | ❌ | ❌ | ❌ | 이 서버에서 portal.agoda.com DOM 미수신 |

`capabilities`가 false인 항목은 **실행 전에 막고** 이유를 그대로 돌려줍니다(거짓 성공 없음).
쓰기는 실행 후 **다시 읽어 확인**하고, 확인된 경우에만 `applied: true`가 됩니다.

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
