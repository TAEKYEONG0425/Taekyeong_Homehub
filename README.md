# 태경 홈허브 (taekyeong-homehub)

거실 아이패드 가로 화면에 띄워 두는 **홈허브 웹앱**입니다. 시계·날씨·빠른 모드·기기 제어 카드·몬치 마스코트·태경비서방 알림을 한 화면에 모았습니다.

- 테마: **후보 A — 모던 클린 화이트** (밝은 거실, 깔끔한 카드, 부드러운 그림자, 큰 터치 영역)
- 대상: iPad 가로 1024~1366px 터치 우선, 좁은 화면(휴대폰) 대응 포함
- 외부 라이브러리·CDN 없음. `index.html` 하나와 `style.css`, `app.js`, `assets/monchhichi.png` 만으로 동작
- API 키·토큰·방 열쇠는 코드에 넣지 않았습니다 (백엔드가 헤더를 직접 붙이는 구조)

## 실행

```bash
cd Taekyeong_Homehub
node server.mjs
# iPad에서 http://<컴퓨터 IP>:8787 접속
```

외부 패키지가 없어 `npm install` 없이 바로 실행됩니다(Node 18+). 프론트엔드 파일은 서버가 루트에서 그대로 서빙합니다.

> 음성 인식(Web Speech API)은 `https://` 또는 `localhost` 에서만 마이크가 열립니다. 실제 사용 시에는 HTTPS로 서빙하거나, 아이패드 홈 화면에 추가해 전체 화면으로 쓰세요.

백엔드 없이 정적 서버(`python3 -m http.server 8080`)로만 열어도 **데모 모드**로 바로 동작합니다. `/api/status` 가 응답하면 자동으로 실기기 모드로 전환됩니다.

## 화면 구성

| 영역 | 내용 |
| --- | --- |
| 상단 바 | 실시간 시계(초 단위)·날짜, 대구 날씨(아이콘·기온·미세먼지), 연결 상태 배지 |
| 빠른 모드 | 거실 · 안방 · 현관 · 외출 · 차량 (한 번에 씬 실행) |
| 직접 제어 | 거실 조명(밝기 슬라이더), LG webOS TV(전원/볼륨/음소거/입력), 거실 에어컨(전원/온도/모드), 세탁기(상태/진행률/시작·멈춤), 데스크톱 PC(WOL) |
| 링콩 대리 제어 | 현대차(시동/공조/문잠금), 홈브레인 · 이마주 · 노크타운(호출/상태 확인) |
| 우측 패널 | 몬치 마스코트 + 상태별 말풍선(대기·듣는 중·실행 중·완료·오류), 태경비서방 최근 알림 |
| 하단 | 마이크 버튼(Web Speech API) + 텍스트 명령 입력 |

## 음성·텍스트 명령 예시

```
거실 조명 켜줘 / 조명 꺼 / 조명 밝기 40%
TV 켜줘 / 티비 볼륨 20 / TV 볼륨 올려 / TV 음소거 / TV 넷플릭스
에어컨 24도 / 에어컨 꺼줘 / 에어컨 제습 모드
세탁기 돌려줘 / 세탁 멈춰
PC 켜줘
현대차 시동 걸어 / 차 시동 꺼 / 차 문 잠가 / 차 문 열어 / 차량 공조 22도
홈브레인 불러줘 / 이마주 상태 확인 / 노크타운 호출
외출 모드 / 안방 모드 / 차량 모드
```

## 백엔드 연동

`app.js` 상단 `CONFIG` 만 고치면 됩니다.

```js
const CONFIG = {
  apiBase: '',            // 같은 오리진이면 그대로, 다른 서버면 'http://192.168.0.20:8080'
  endpoints: {
    status: '/api/status',
    command: '/api/command',
    weather: '/api/weather',
    office: '/api/office',
  },
  targets: { light: 'light.living_room', /* ... */ },
};
```

계약(요청·응답 예시)은 [`docs/API.md`](docs/API.md) 참고.

- `GET /api/status` — 연결 확인 + 기기 상태·날씨·알림 초기 동기화 (60초마다 재확인)
- `POST /api/command` — 모든 조작이 이 엔드포인트로 나갑니다 (`route` 로 홈어시스턴트 / ThinQ / WOL / 링콩 에이전트 / 씬 구분)
- `GET /api/weather` — 대구 날씨 (없으면 `/api/status.weather`, 그것도 없으면 샘플 표시)
- `GET /api/office` — 태경비서방 최근 알림 (30초마다 갱신)

응답이 없거나 4xx·5xx면 화면은 **데모 모드**로 내려가 로컬 시뮬레이션으로 계속 동작하고, 상단 배지가 `데모 모드`로 바뀝니다.

## 백엔드 (Node.js)

외부 의존성 0개, Node 표준 모듈만 씁니다.

```text
server.mjs                 HTTP 서버 (포트 8787)
lib/app.mjs                라우팅·정적 서빙·CORS
lib/commands.mjs           /api/command 실행기 (ha·thinq·wol·agent·scene·timer)
lib/ha.mjs                 Home Assistant REST 어댑터 (미설정 시 시뮬레이션)
lib/timers.mjs             육아 타이머 계산·기록
lib/voice-parser.mjs       한국어 음성·자연어 파서
lib/relay.mjs              링콩 릴레이 큐 + NORR 방
lib/office.mjs             NORR 방 읽기/쓰기 (없으면 홈허브 활동 기록)
lib/mascot.mjs             몬치치 대사·상태
monchhichi-responses.json  상황별 대사
test/*.test.mjs            API·타이머·음성·릴레이 테스트
docs/API.md                프론트 계약 + 확장 규격
```

### 이번에 더한 것

- **육아 타이머** — 수유·수면·기저귀·목욕·이유식. 시작·일시정지·리셋·기록, `nextDueAt`과 임박/도착/초과 알림, `data/state.json` 영속화. (`/api/timers`, `/api/timers/:id/start|pause|reset|log`, `/api/timers/alerts`)
- **음성 명령** — `POST /api/voice { text }` 한 번으로 파싱+실행, 몬치치 TTS용 `speech` 반환. 아이패드 Web Speech(`ko-KR`)와 링콩 「금콩아」가 같은 규격을 씁니다.
- **링콩 릴레이** — 홈브레인·이마주·노크타운·현대차 명령을 큐에 넣고, NORR 방(`@링콩 [HOMEHUB_CMD] …`) 또는 `/api/relay/pending`·`/api/relay/result`로 주고받습니다.
- **몬치치** — `/api/mascot`과 `monchhichi-responses.json`(타이머 알림 대사 포함).
- **정적 서빙** — `/` → `index.html`, `/style.css`, `/app.js`, `/assets/*`. 서버 코드·상태 파일은 노출하지 않습니다.

### 환경변수 (필요한 것만)

```bash
PORT=8787 HA_URL=http://homeassistant.local:8123 HA_TOKEN=... node server.mjs
# 링콩 릴레이
NORR_URL=https://... NORR_ROOM=... NORR_KEY=... HOMEHUB_RELAY_KEY=... node server.mjs
# PC WOL
WOL_MAC=AA:BB:CC:DD:EE:FF node server.mjs
# 날씨
WEATHER_PLACE=대구 WEATHER_TEMP=3 WEATHER_COND=맑음 WEATHER_ICON=clear WEATHER_DUST=보통 node server.mjs
```

전체 목록은 [`docs/API.md`](docs/API.md) 10절 참고. 비밀값은 `.env`(커밋 금지)나 실행 환경에만 둡니다.

### 테스트

```bash
node --test test/*.test.mjs
```

상태·명령·타이머·음성·릴레이·영속화 36개 테스트. 실제 HTTP 서버를 임의 포트로 띄워 확인합니다.

## 수정 지점

| 무엇 | 어디 |
| --- | --- |
| 기기 목록·표시 이름·아이콘 | `app.js` 의 `lightCard()`, `tvCard()`, `acCard()`, `washerCard()`, `pcCard()`, `carCard()` |
| 에이전트 3종 이름·설명 | `app.js` 의 `AGENTS` |
| 빠른 모드 5종 동작 | `app.js` 의 `SCENES` |
| 색·간격·둥근 모서리 | `style.css` 의 `:root` 변수 |
| 마스코트 이미지 | `assets/monchhichi.png` (없거나 깨지면 인라인 SVG로 자동 대체) |

## 검증

- `app.js` 문법 검사(QuickJS 파서) 통과
- 카드 9종 렌더 파이프라인 스모크 테스트 통과 (가짜 DOM)
- 명령 파서 29개 문장 테스트 통과
- `style.css` 파서 검사 오류 0
- 카드 HTML 태그 균형 검사 통과, 코드에서 참조하는 DOM id 44개 모두 존재
- 백엔드 `node --test test/*.test.mjs` 42개 통과 (2회 연속)

## 보안

- 저장소에 비밀값이 없습니다. `.env`, 키, 방 열쇠(`amk_...`)를 커밋하지 마세요.
- 백엔드가 인증 헤더를 들고 있고, 프론트엔드는 같은 오리진의 API만 호출합니다.
- 상태를 바꾸는 요청은 `Content-Type: application/json`만 받습니다(아니면 415). 본문은 200KB까지이고, 넘으면 연결을 끊지 않고 413 JSON으로 답합니다.
- CORS에 `Access-Control-Allow-Origin: *`를 쓰지 않습니다. 같은 호스트와 `ALLOWED_ORIGINS`에 적은 출처만 허용하고, 교차 출처 POST(`Sec-Fetch-Site: cross-site` 또는 허용되지 않은 `Origin`)는 403입니다. (LAN CSRF 차단)
- 서버는 `index.html`·`style.css`·`app.js`·`assets/*`만 정적으로 내보내고, `server.mjs`·`lib/`·`data/`·`docs/`는 404입니다.
- 집 밖에 노출할 때는 리버스 프록시 인증(또는 VPN) 뒤에 두세요. 릴레이 API는 `HOMEHUB_RELAY_KEY`로 보호합니다.
