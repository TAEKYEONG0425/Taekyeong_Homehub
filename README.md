# 태경 홈허브 (taekyeong-homehub)

거실 홈허브 웹앱입니다. 폰(360px부터)과 태블릿 가로 화면 어디서든 열어, 시계·날씨·빠른 모드·육아 타이머·기기 제어 카드·몬치 마스코트·태경비서방 알림을 한 화면에 모았습니다.

- 테마: **후보 A — 모던 클린 화이트** (밝은 거실, 깔끔한 카드, 부드러운 그림자, 큰 터치 영역)
- 대상: **폰 360~480px → 태블릿 768~1366px** 반응형. 카드 1열→2·3·5열 자동 전환, 버튼 최소 44px
- 외부 라이브러리·CDN 없음. `index.html` 하나와 `style.css`, `app.js`, `assets/monchhichi.png` 만으로 동작
- API 키·토큰·방 열쇠는 코드에 넣지 않았습니다 (백엔드가 헤더를 직접 붙이는 구조)

## 실행

```bash
cd Taekyeong_Homehub
node server.mjs
# 같은 Wi-Fi의 폰·태블릿에서 http://<컴퓨터 IP>:8787 접속
```

외부 패키지가 없어 `npm install` 없이 바로 실행됩니다(Node 18+). 프론트엔드 파일은 서버가 루트에서 그대로 서빙합니다.

> 음성 인식(Web Speech API)은 `https://` 또는 `localhost` 에서만 마이크가 열립니다. 폰 주소창에서 `http://<IP>:8787`로 열면 마이크가 막힐 수 있으니, 그때도 **텍스트 입력·타이머 버튼**은 그대로 동작합니다. HTTPS로 서빙하거나 홈 화면에 추가하면 전체 화면으로 쓸 수 있습니다.

백엔드 없이 정적 서버(`python3 -m http.server 8080`)로만 열어도 **데모 모드**로 바로 동작합니다. `/api/status` 가 응답하면 자동으로 실기기 모드로 전환됩니다.

## 화면 구성

| 영역 | 내용 |
| --- | --- |
| **대기 화면** (기본) | 아이패드·폴드7에서 켜 두는 액자 모드. 왼쪽에 큰 시계·**대구 실시간 날씨(기온·하늘·최저/최고·미세먼지 등급)**·**D-day**·**오늘 일정**·돌아가는 육아 타이머 요약. `사진 액자` 탭을 고르면 **사진이 화면 전체를 차지하는 액자 모드**로 바뀌고, 사진 아래 한 줄에 **시계·오늘 일정 1~2줄·활성 알림(수유·세탁 등)·`일정 모드` 버튼**만 남습니다. 사진을 터치하면 제어판이 열리고, 왼쪽 위 작은 **`사진 수정`** 버튼을 누르면 제어판의 **`액자 사진`** 섹션으로 바로 스크롤해 사진 올리기·숨김·삭제·넘김 간격을 관리할 수 있습니다. 오늘 일정은 **타임트리와 자동 동기화**할 수 있고, 타임트리에서 온 일정에는 작은 `TimeTree` 배지가 붙습니다. 일정 모드에서 왼쪽을 한 번 터치하면 제어판이 열리고, 60초 무조작이거나 `액자 모드`를 누르면 돌아옵니다 |
| 상단 바 | 실시간 시계(초 단위)·날짜, 대구 날씨(아이콘·기온·미세먼지), 연결 상태 배지, **야간 저자극 모드** 토글, `액자 모드` 버튼 |
| 날씨 | Open-Meteo(예보)·Open-Meteo Air Quality(미세먼지)를 서버가 15~30분 캐시로 받아 옵니다. 키가 필요 없고, 통신이 막히면 마지막 값을 조용히 유지합니다 |
| 빠른 모드 | 거실 · 안방 · 현관 · 외출 · 차량 (한 번에 씬 실행) |
| **육아 타이머** | 수유·분유 · 수면·낮잠 · 기저귀 · 목욕 · 이유식·유축. 맨 위 **부모 요약 카드**(깬 지·마지막 수유·마지막 기저귀·오늘 분유량/수면/기저귀 횟수)와 `방금 취소` 버튼, 다음 예정까지 남은 시간과 경과 시간을 크게 표시, 시작/멈춤·계속/기록/리셋, 돌아가는 중 `5·10·15분 전부터` 보정 칩, 임박·도착·초과 색상과 몬치치 알림. 기록 시트에서 모유 좌/우, 분유·유축 ml, 기저귀 소변/대변/둘 다, 과거 시점(방금·5·10·15분 전)을 고릅니다 |
| 직접 제어 | 거실 조명(밝기 슬라이더), LG webOS TV(전원/볼륨/음소거/입력), 거실 에어컨(전원/온도/모드), 세탁기(상태/진행률/시작·멈춤), 데스크톱 PC(WOL) |
| **ThinQ 실시간 가전 세부 제어** | 공식 API로 읽은 집 안 가전 카드. **에어컨(5대)** — 현재/목표 온도, ±1℃·직접 설정(18~30℃), 운전 모드(냉방·제습·송풍·자동), 바람 세기(약·중·강·자동). **세탁기·건조기·식기세척기·스타일러** — 운전 상태·코스·남은 시간 실시간 카운트다운, **스타일러·세탁기·건조기는 기기가 실제로 지원하는 코스만 골라 `<select>` + `적용`/`시작` 한 쌍**으로 실행(지원 코스가 없거나 원격 제어가 꺼져 있으면 상태 문구만), **운전이 끝나면 화면 위 완료 배너 + 알림음 + 한국어 음성 안내**(자동 재생이 막히면 배너·몬치치 말풍선으로만 알림). **냉장고** — 냉장·냉동 현재/목표 온도, 칸별 ±1℃, 문 열림 경고. 지원 기기는 **어제·이번 달 전력 사용량(kWh)** 표시, 미지원 모델은 조용히 숨김. ThinQ 실기기가 연결되면 위 '직접 제어'의 가상 에어컨·세탁기 카드는 중복이라 자동으로 빠집니다 |
| **ThinQ 앱 기기** | 공식 API에 없는 TV·일반조명 9개(거실1~4, 침실1-1·1-2·2·3-1·3-2)·난방 4개(거실·침실1·2·3)·세대 환기시스템·주방 가스밸브. 누르면 **링콩이 폰의 LG ThinQ 앱을 열어 그 이름을 눌러** 조작하고, 결과가 와야 카드가 바뀝니다. 가스밸브는 잠그기만 됩니다 |
| **⏰ 시간 예약(루틴)** | 제어판의 예약 섹션에서 기기(공식 ThinQ 6종·ThinQ 앱 기기 11종)·동작·시각(`HH:MM`)·반복(매일·요일별·한 번만)을 골라 추가합니다. 목록에 다음 실행 시각·마지막 실행 결과가 보이고, 일시정지/다시 켜기·삭제가 됩니다. 실행은 **화면이 아니라 서버 스케줄러(30초마다)** 가 하므로 액자 모드·Safari 절전과 상관없이 돌아가고, 같은 분에 두 번 실행되지 않습니다(`lastRunKey` 저장). 공식 ThinQ 기기는 서버가 직접, TV·조명·난방·환기·가스밸브는 링콩 릴레이로 실행합니다. 가스밸브 열기는 예약으로도 만들 수 없습니다 |
| 링콩 대리 제어 | 현대차(시동/공조/문잠금), 홈브레인 · 이마주 · 노크타운(호출/상태 확인). 명령 후 결과가 올 때까지 카드에 `링콩 대기 중` 표시 |
| 우측 패널 | 몬치치 마스코트 + 상태별 말풍선(대기·듣는 중·실행 중·알림·완료·오류), 태경비서방 최근 알림 |
| 하단 | 마이크 버튼(ko-KR Web Speech API) + 텍스트 명령 입력 + 음성 안내(TTS) 음소거 토글. 인식 중간 결과와 **신뢰도**를 실시간 표시하고, 흐릿하게 들리면 실행 대신 `다시 말씀해 주세요 (들은 말: …)`로 되묻습니다. 마이크가 없는 브라우저(iOS Safari 등)에서도 누를 수 있는 **빠른 명령 칩**이 있습니다 |
| **음성 안내 목소리** | 제어판에서 몬치치가 읽어 주는 목소리를 고릅니다 — `선희`(밝은 여성·기본) / `인준`(차분한 남성) / `브라우저 기본`, `테스트` 버튼으로 미리 듣기. 서버가 Edge 신경망 음성으로 MP3를 만들어 주고(1~300자·짧은 문장 캐시), 통신이 막히면 브라우저 음성으로 조용히 내려갑니다 |

## 음성·텍스트 명령 예시

```
분유 타이머 시작해 / 수유 멈춰 / 수유 리셋 / 수유 80ml 먹였어
아기 분유 120ml 먹였어 / 부뉴 백이십 미리 먹였어 (오인식도 보정)
모유 왼쪽 먹였어 / 유축 팔십 미리 / 기저귀 응가 갈았어 / 기저귀 둘 다 갈았어
10분 전부터 잤어 / 지금 깼어 / 낮잠 한 시간 반 잤어 / 5분 전부터 수유 시작해
마지막 수유 언제야? / 오늘 분유 몇 미리 먹었어? / 아기 얼마나 잤어? / 기저귀 몇 번 갈았어?
방금 거 취소해 줘
타이머 상태 알려줘
거실 조명 켜줘 / 조명 꺼 / 조명 밝기 40% / 침실2 불 켜
거실 난방 켜 / 침실1 난방 꺼 / 환기 켜 / 주방 가스밸브 잠가
TV 켜줘 / 티비 볼륨 20 / TV 볼륨 올려 / TV 음소거 / TV 넷플릭스
에어컨 24도 / 에어컨 꺼줘 / 에어컨 제습 모드
거실 에어컨 24도로 맞춰 줘 / 안방 에어컨 제습으로 틀어 줘 / 침실2 에어컨 송풍으로 해 줘
에어컨 바람 세게 / 에어컨 바람 약하게 / 에어컨 바람 자동 / 에어컨 한 도 올려 / 두 도 내려
세탁기 얼마나 남았어? / 건조기 끝났어? / 식기세척기 상태 알려 줘 / 스타일러 얼마나 남았어?
냉장고 몇 도야? / 냉장실 3도로 해 줘 / 냉동실 영하 19도로
세탁기 전기 얼마나 썼어? / 냉장고 전력 알려 줘
세탁기 돌려줘 / 세탁 멈춰 / 세탁기 울로 돌려 / 건조기 열풍 건조로 시작해
지금 몇 시야? / 몇 시야 / 지금 시간 알려줘 (서버 시계로 바로 답 — 외부 API·AI 0원)
오늘 며칠이야? / 무슨 요일이야? / 날짜 알려줘
PC 켜줘
현대차 시동 걸어 / 차 시동 꺼 / 차 문 잠가 / 차 문 열어 / 차량 공조 22도
홈브레인 불러줘 / 이마주 상태 확인 / 노크타운 호출
외출 모드 / 안방 모드 / 차량 모드
매일 아침 7시 40분에 티비 켜줘 예약 / 밤 11시에 거실 불 꺼줘 예약
내일 오전 8시에 거실 에어컨 켜줘 예약 / 평일 아침 7시에 난방 켜줘 예약
매주 월수금 저녁 8시에 세대 환기시스템 꺼줘 예약 / 매일 7시 30분에 주방 가스밸브 잠가줘 예약
```

## 음성 안내 목소리 (TTS)

몬치치는 화면의 브라우저 음성 대신 **서버가 만든 자연스러운 한국어 음성**으로 먼저 읽어 줍니다.

- 목소리: `ko-KR-SunHiNeural`(선희 · 밝은 여성, 기본) / `ko-KR-InJoonNeural`(인준 · 차분한 남성) / `browser`(브라우저 기본)
- 제어판 **음성 안내 목소리**에서 고르면 `localStorage`(`homehub.ttsVoice`)에 기억하고, `테스트` 버튼으로 미리 들어 볼 수 있습니다.
- 서버는 외부 패키지 없이(Edge TTS는 WebSocket) `lib/tts.mjs`에서 합성합니다. 1~300자, 6초 제한, 짧은 문장 LRU 캐시, 같은 문장 동시 요청은 1회만, 분당 요청 상한이 있습니다.
- 통신이 막히거나 서버가 `503`을 주면 화면은 기존 `speechSynthesis`(가능한 가장 자연스러운 한국어 음성)로 조용히 내려갑니다. 연속으로 말할 때는 앞 재생을 끊어 겹치지 않습니다.
- 합성을 끄려면 `HOMEHUB_TTS=0` — 바로 브라우저 음성만 씁니다. 설정·환경변수는 [`docs/API.md`](docs/API.md) 6절과 13절에 있습니다.

## 백엔드 연동

`app.js` 상단 `CONFIG` 만 고치면 됩니다.

```js
const CONFIG = {
  apiBase: '',            // 같은 오리진이면 그대로, 다른 서버면 'http://192.168.0.x:8080'
  endpoints: {
    status: '/api/status',
    command: '/api/command',
    weather: '/api/weather',
    office: '/api/office',
    timers: '/api/timers',
    voice: '/api/voice',
  },
  targets: { light: 'light.living_room', /* ... */ },
};
```

계약(요청·응답 예시)은 [`docs/API.md`](docs/API.md) 참고.

- `GET /api/status` — 연결 확인 + 기기 상태·날씨·알림·타이머 초기 동기화 (60초마다 재확인)
- `POST /api/command` — 기기 조작 (`route` 로 홈어시스턴트 / ThinQ / WOL / 링콩 에이전트 / 씬 구분)
- `GET /api/timers` — 육아 타이머 5종 상태·기록과 `baby` 부모 요약 (30초마다 갱신, 화면은 1초마다 경과/남은 시간 계산)
- `POST /api/timers/:id/start|pause|reset|log|backdate|undo` — 시작·일시정지·리셋·기록(모유 좌/우, 분유 ml, 기저귀 구분, 과거 시점)·시간 보정·방금 기록 취소. `:id`에 `all`을 쓰면 가장 최근 기록을 되돌립니다
- `POST /api/timers/:id/query` — `{ metric: 'last_feeding' | 'today_feeding' | 'sleep_total' | 'awake' | 'diaper_today' | 'summary' }`로 실제 기록에 근거한 한국어 문장을 받습니다
- `GET /api/baby` — 지난 시간·깨시·오늘 합계(분유·유축 ml, 수유 횟수, 수면 시간, 기저귀 소변/대변)
- `GET /api/timers/alerts` — 임박(15분 이내)·도착·초과 알림과 몬치치 대사
- `POST /api/voice { text }` — 한국어 명령 파싱+실행. 응답의 `speech`를 TTS로 읽고, `results[].pending`이면 링콩 결과를 기다립니다
- `GET /api/tts?text=…&voice=…` · `POST /api/tts { text, voice }` — 읽어 줄 문장을 자연스러운 한국어 신경망 음성(Edge Neural TTS) MP3(`audio/mpeg`)로. 1~300자, 짧은 문장은 서버 캐시, 실패하면 화면은 브라우저 음성으로 폴백합니다
- `GET /api/weather` — 대구 실시간 날씨·미세먼지 (`?refresh=1`로 캐시 건너뛰기)
- `GET /api/office` — 태경비서방 최근 알림 (30초마다 갱신)
- `GET /api/timetree/status` — 타임트리 연동 상태·캘린더 목록·마지막 동기화 (쿠키는 마스킹)
- `POST /api/timetree/config` — 연동 방식·주기·캘린더·쿠키·ICS 저장
- `POST /api/timetree/sync` (별칭 `POST /api/schedule/sync`) — 지금 동기화. 실패해도 캐시 일정 유지
- `GET /api/thinq` (별칭 `/api/thinq/devices`, `?refresh=1`) — LG ThinQ Connect 공식 API로 실제 등록 가전 목록과 상태 요약(현재·목표 온도, 운전 모드, 바람 세기, 코스, 남은 시간, 문 열림) + 최근 완료 이벤트
- `GET /api/thinq/events` — 세탁기·건조기·식기세척기·스타일러가 작동 중에서 끝났을 때 남긴 완료 알림(최근 30분)
- `GET /api/thinq/energy` — 지원 기기의 어제·이번 달 전력 사용량(kWh). 미지원 모델은 조용히 뺍니다
- `POST /api/thinq/devices/:deviceId/power` — `{ on: true | false }` 실제 전원 제어(기기가 지원하는 방향만)
- `POST /api/thinq/devices/:deviceId/temperature` — `{ temperature: 18~30 }` 에어컨 목표 온도
- `POST /api/thinq/devices/:deviceId/mode` — `{ mode: "COOL" | "AIR_DRY" | "FAN" | "AUTO" }` 에어컨 운전 모드(냉방·제습·송풍·자동)
- `POST /api/thinq/devices/:deviceId/wind` — `{ wind: "LOW" | "MID" | "HIGH" | "AUTO" }` 에어컨 바람 세기(약·중·강·자동)
- `POST /api/thinq/devices/:deviceId/refrigeration` — `{ location: "냉장실" | "냉동실", temperature }` 냉장고 칸별 목표 온도
- `POST /api/thinq/devices/:deviceId/control` — 원본 제어 본문(허용 그룹만). `THINQ_TOKEN`은 서버 환경변수에만 둡니다

응답이 없거나 4xx·5xx면 화면은 **데모 모드**로 내려가 로컬 시뮬레이션으로 계속 동작하고, 상단 배지가 `데모 모드`로 바뀝니다.

## 백엔드 (Node.js)

외부 의존성 0개, Node 표준 모듈만 씁니다.

```text
server.mjs                 HTTP 서버 (포트 8787)
lib/app.mjs                라우팅·정적 서빙·CORS
lib/commands.mjs           /api/command 실행기 (ha·thinq·thinqapp·wol·agent·scene·timer)
lib/ha.mjs                 Home Assistant REST 어댑터 (미설정 시 시뮬레이션)
lib/thinq.mjs              LG ThinQ Connect 공식 API 어댑터 — 기기 목록·상태·전원 제어(PAT는 서버 환경변수)
lib/timers.mjs             육아 타이머 계산·기록
lib/dday.mjs               대기 화면 D-day 목록·날짜 계산
lib/schedule.mjs           오늘 일정 저장·정렬·타임트리 병합
lib/schedule-write.mjs     홈허브 일정 → 타임트리 종일 일정 쓰기(한 길)
lib/timetree.mjs           타임트리(TimeTree) 동기화 — 웹 세션·ICS 파싱·자동 주기·종일 일정 생성
lib/photos.mjs             디지털 액자 사진 저장·검증(data/frame-photos/, 0600)
lib/voice-parser.mjs       한국어 음성·자연어 파서
lib/ai-chat.mjs            하이브리드 AI 대화 — 못 알아들은 자유 질문만 Gemini/OpenAI(키는 서버에만)
lib/relay.mjs              링콩 릴레이 큐 + NORR 방
lib/thinq-app.mjs          ThinQ 앱 전용 기기(TV·조명·난방·환기·가스밸브) — 릴레이 명령·지시문·안전
lib/office.mjs             NORR 방 읽기/쓰기 (없으면 홈허브 활동 기록)
lib/mascot.mjs             몬치치 대사·상태
monchhichi-responses.json  상황별 대사
test/*.test.mjs            API·타이머·음성·릴레이 테스트
docs/API.md                프론트 계약 + 확장 규격
```

### 이번에 더한 것

- **시간 예약(루틴)** — "매일 아침 7시 40분에 티비 켜줘 예약"처럼 말하거나 제어판에서 골라 정해진 시각에 가전을 켜고 끕니다. 서버가 30초마다 확인해 실행하므로 아이패드가 액자 모드여도, Safari가 탭을 재워도 돌아가고, `lastRunKey`(`YYYY-MM-DD HH:MM`)를 `state.json`에 남겨 같은 분에 두 번 실행되지 않습니다(재시작 뒤에도). 한 번만(once, 실행 후 자동 꺼짐)·매일(daily)·요일별(weekdays)을 지원하고, 공식 ThinQ 기기는 서버가 직접, ThinQ 앱 기기는 링콩 릴레이로 실행합니다. 가스밸브 열기는 만들 때도 실행할 때도 막습니다. (`GET·POST /api/routines`, `PATCH·DELETE /api/routines/:id`)

- **사진 액자 모드 개편** — `사진 액자`를 고르면 왼쪽 패널 폭과 몬치치 자리를 내주고 **사진이 화면 전체(100dvh)를 차지**합니다. 사진 아래 한 줄에 지금 시계·오늘 일정 최대 2줄(남으면 `외 N개`)·활성 알림(임박/도착/초과 타이머, 돌아가는 타이머)·`일정 모드` 전환 버튼만 남습니다. 이전/다음은 사진 좌우 화살표로, 사진이 한 장이면 숨습니다.
- **액자 사진 잘림·덜 뜨는 문제 수정** — 세로 사진이나 비율이 다른 사진을 올리면 액자에 위쪽만 크게 잘려 보이고(‘사진이 안 보이고 밑에 조금만’), 몇 번 다시 올려도 그대로이던 문제를 고쳤습니다. 원인은 CSS였습니다 — 액자 모드에서 `.frame`의 높이가 flex로 정해져 `height: auto`가 되는데, 사진의 `height: 100%`가 그 높이에 풀리지 않아 사진이 **제 원래 비율 높이**(세로 사진은 액자보다 몇 배)로 커졌고, `overflow: hidden`이 위쪽만 남겼습니다. 지금은 사진을 액자에 `position: absolute; inset: 0`으로 딱 맞추고 `object-fit: contain`으로 **자르지 않고 다 보여 줍니다**. 남는 자리는 같은 사진을 흐리게 깐 배경(`#frame-backdrop`)이 채워 액자가 비어 보이지 않고, 사진을 못 읽으면(지워졌거나 끊긴 파일) 그 사진을 건너뛰고 다음 사진을 보여 줍니다. 다음 사진은 미리 받아 두어 넘길 때 빈 화면이 보이지 않습니다.
- **끊긴 사진 업로드 차단** — 업로드가 중간에 끊겨 파일 끝(JPEG `FFD9`·PNG `IEND`·WebP RIFF 길이)이 없는 사진은 저장하지 않고 `400 { code: "incomplete_image" }`로 되돌려 보냅니다. 예전에는 앞부분만 저장되어 액자에 사진이 반쯤만 그려지고, 다시 올려도 같은 자리에 깨진 파일이 남았습니다. 아이폰 HEIC처럼 화면에서 열 수 없는 사진은 보내기 전에 “JPG로 저장해서 올려 달라”고 알려 줍니다.
- **사진 올리기 터치 버그 수정** — `사진 올리기`를 눌러 파일 선택창을 열 때 `<input type="file">`의 `click()`이 `.standby`까지 버블링되어 제어판이 같이 열리던 문제를 막았습니다(input의 click 전파 차단 + `closest('button, a, input, label, select, textarea, [data-act], [data-no-control]')` 가드). 사진 액자 모드에서는 **사진 자체를 터치할 때만** 제어판으로 들어가고, 하단 바·모드 전환·이전/다음은 모드만 바꿉니다.
- **사진 관리는 제어판으로** — 액자 화면에 붙어 있던 `사진 올리기`/`사진 관리`/`넘기는 간격`/목록을 제어판의 **`액자 사진`** 섹션으로 옮겼습니다. 액자 화면에는 관리 목록이 없고, 사진이 없을 때만 가운데에 `사진 올리기` 하나가 보입니다.
- **액자 왼쪽 위 `사진 수정` 버튼** — 액자(사진 화면) 왼쪽 위에 작은 반투명 알약 버튼(`#frame-edit-btn`, `rgba(20, 24, 28, .42)` + `backdrop-filter: blur(8px)`, 흰 글씨)을 두었습니다. 누르면 제어판으로 넘어가 **`액자 사진` 섹션으로 부드럽게 스크롤하고 `사진 올리기`에 초점**을 줘서, 액자를 보다가 한 번에 사진을 더하거나 뺄 수 있습니다. 사진을 덮은 `#frame-open`(z-index 1)보다 위(z-index 3)에 있고 형제라서, 사진을 눌러 제어판이 열리는 동작과 겹치지 않습니다(`[data-act]`라 `#standby-left` 빈 곳 가드에도 걸리지 않음). 사진이 0장(`#frame-empty`)일 때도 사진을 가리지 않습니다.
- **몬치치 시간대·날씨 포즈 9장** — `assets/poses/`에 물 마시기(06~10) · 책 읽기(10~12, 14~16) · 점심(12~14) · 운동(16~18) · 저녁(18~20) · 쉬기(20~23) · 자기(23~06) · 추운 날 잠바(기온 ≤ 10℃, 특히 06~11시·영하 권·곧 외출 일정) · 비/눈 우산(비·눈·이슬비·소나기) 포즈를 넣고, 서울 시간(`Asia/Seoul`, 서머타임 없음)과 `/api/status` 날씨로 골라 보여 줍니다. 흰 배경은 투명하게 따서 미니 거실에 앉히고, `assets/monchhichi.png`는 원본 폴백, `assets/monchhichi-cutout.png`는 기본·터치 반응용으로 남겼습니다. 포즈에 맞춰 말풍선도 `물 한 잔 챙겨 마셔요` · `오늘 꽤 추워요! 따뜻한 잠바 꼭 챙겨 입고 나가세요 🧥` · `밖에 비 오네요, 우산 챙겨서 나가세요 ☔`처럼 추천 멘트를 건넵니다(타이머 알림 → 돌아가는 타이머 → 세탁 완료 → 2시간 안 일정 → 포즈 멘트 순). 몬치치를 톡 치면 기본 포즈로 반응하고 5초 뒤 상황 포즈로 돌아갑니다.
- **타임트리 일정 자동 동기화** — 대기 화면 '오늘의 일정'을 타임트리와 맞춥니다. 오라클에 타임트리 웹 로그인 쿠키(`_session_id`)를 한 번 저장하면 15분마다 자동으로 읽어 오고, 세션이 만료되면 `재연결 필요`만 조용히 표시하며 마지막 캐시 일정은 그대로 둡니다. ICS 주소·`.ics` 파일 방식도 지원합니다. 쿠키는 `data/timetree-session.json`(0600)에만 저장하고 API 응답에는 마스킹해서 내보냅니다.
- **타임트리 양방향(쓰기)** — 대기 화면에서 **말로** 일정을 등록하거나 `+ 추가`로 적으면 타임트리에도 **종일 일정**으로 올라갑니다(`all_day`, 시간대 없음). 올릴 달력은 제어판에서 고르고 기본은 1번(규리 님과 공유하는) 달력입니다. 타임트리가 응답하지 않으면 홈허브 일정은 그대로 두고 사유만 알려 줍니다.
- **대기 화면(디지털 액자)** — 켜 두면 나오는 스탠드바이 화면. 왼쪽에 시계·대구 날씨·D-day·오늘 일정·육아 타이머 요약, `사진 액자` 탭에 사진 슬라이드쇼. 오른쪽은 몬치치의 미니 거실(낮/밤/알림 분위기, 숨쉬기·흔들림 모션)과 상황별 말풍선.
- **터치 전환** — 대기 화면 왼쪽을 한 번 탭하면 **몬치치는 그대로 둔 채** 왼쪽만 기존 제어판(빠른 모드·육아 타이머 5종·가전 제어)으로 펼쳐지고, 60초 무조작 또는 상단 `액자 모드` 버튼으로 대기 화면에 돌아옵니다.
- **D-day 위젯·오늘 일정** — 대기 화면에서 바로 추가·수정·삭제. 서버(`data/state.json`)에 저장되어 재시작해도 남고, D-day 라벨은 홈허브 시간대 기준으로 계산합니다.
- **디지털 액자 사진** — 여러 장 한 번에 올리기(긴 변 1600px로 줄여 업로드)·넘기기·숨김·삭제, 넘기는 간격 10~30초 선택. 서버는 `data/frame-photos/`에만 0600으로 저장하고 파일 이름을 직접 만들어 경로 순회를 막습니다. 매직 바이트로 JPG·PNG·WebP만 받고(5MB·60장 제한), 413/415/403 규칙도 그대로입니다. 예전 `data/frame/` 사진은 서버가 뜰 때 옮겨 이어 씁니다.
- **사파리 백그라운드 대응** — 타이머는 `startedAt`·`lastRecordedAt`에서 매번 다시 계산하고, `visibilitychange`·`pageshow`·`focus`로 돌아올 때 `GET /api/status`·`/api/standby`와 즉시 맞춥니다. 슬라이드쇼·알림도 복귀 시 바로 다시 잡습니다.
- **새 몬치치** — 받은 원본을 `assets/monchhichi.png`로 교체하고, 미니 거실에 자연스럽게 앉히려고 흰 배경만 투명하게 딴 `assets/monchhichi-cutout.png`를 함께 넣었습니다(원본은 그대로 보관).
- **육아 타이머 UI** — 상단에 5개 타이머 타일. `/api/timers`를 30초마다 동기화하고 1초마다 남은 시간·경과를 다시 계산합니다. 시작/멈춤·계속, 기록(수유량 ml 칩+메모 시트), 리셋(오터치 방지 2단계). 임박·도착·초과는 색과 말풍선·TTS로 알립니다.
- **한국어 음성 인식 + TTS** — 마이크(ko-KR Web Speech) → `POST /api/voice` → 응답 `speech`를 몬치치 말풍선과 `speechSynthesis`로 읽어 줍니다. 음소거 토글, HTTPS/미지원 환경은 텍스트 입력 폴백.
- **링콩 pending 표시** — 차량·에이전트 명령이 큐에 들어가면 카드가 바로 되돌아가지 않고 `링콩 대기 중`으로 유지되며, `/api/status`와 오피스 알림으로 결과를 감지해 확정 상태로 바꿉니다.
- **육아 타이머** — 수유·수면·기저귀·목욕·이유식. 시작·일시정지·리셋·기록, `nextDueAt`과 임박/도착/초과 알림, `data/state.json` 영속화. (`/api/timers`, `/api/timers/:id/start|pause|reset|log`, `/api/timers/alerts`)
- **음성 명령** — `POST /api/voice { text }` 한 번으로 파싱+실행, 몬치치 TTS용 `speech` 반환. 웹 브라우저 Web Speech(`ko-KR`)와 링콩 「금콩아」가 같은 규격을 씁니다.
- **하이브리드 AI 대화(Gemini · OpenAI 폴백)** — 정해진 명령(가전·타이머·일정·예약·모드)은 기존 파서·실행기가 그대로 처리해 **외부 AI 호출 0회(0원)**. 파서가 못 알아들은 자유 질문(`"오늘 비 오는데 아기랑 뭐 할까?"`)만 `HOMEHUB_GEMINI_API_KEY`(또는 `GEMINI_API_KEY`)·`HOMEHUB_OPENAI_API_KEY`(또는 `OPENAI_API_KEY`)가 있을 때 Gemini(`gemini-3.5-flash-lite`)/OpenAI(`gpt-4o-mini`)에 묻고, 대구 날씨·오늘 일정 제목·켜진 가전·육아 타이머 요약을 곁들여 **1~3문장 한국어 답**을 `speech`로 돌려줍니다(`usedAi: true`). AI의 답은 말일 뿐이라 어떤 기기도 실행하지 않으며(가스밸브·차량 등 위험 동작 금지), 키 미설정·429·5xx·8초 초과면 기존 "못 알아들었어요" 안내로 매끄럽게 폴백합니다. 키는 응답·로그에 나가지 않고 `/api/config`·`/api/status`는 `{ configured, provider, model }`만 알립니다. (`lib/ai-chat.mjs`)
- **링콩 릴레이** — 홈브레인·이마주·노크타운·현대차 명령을 큐에 넣고, NORR 방(`@링콩 [HOMEHUB_CMD] …`) 또는 `/api/relay/pending`·`/api/relay/result`로 주고받습니다.
- **ThinQ 앱 기기 릴레이** — 공식 API에 없는 TV·조명·난방·환기·가스밸브는 `route: "thinqapp"`으로 큐에 넣고, 폰의 링콩(v4.4.4)이 `params.text` 지시문대로 LG ThinQ 앱을 열어 그 기기 이름을 누릅니다. HA를 연결하지 않았을 때 `ha`의 조명·TV도 이 길로 갑니다. 가스밸브 열기는 서버가 400으로 막습니다.
- **몬치치** — `/api/mascot`과 `monchhichi-responses.json`(타이머 알림 대사 포함).
- **정적 서빙** — `/` → `index.html`, `/style.css`, `/app.js`, `/assets/*`. 서버 코드·상태 파일은 노출하지 않습니다.

### 환경변수 (필요한 것만)

```bash
PORT=8787 HA_URL=http://homeassistant.local:8123 HA_TOKEN=... node server.mjs
# LG ThinQ Connect 공식 API — PAT만 있으면 실제 가전 조회·제어 (connect-pat.lgthinq.com에서 발급)
THINQ_TOKEN=thinqpat_... node server.mjs
# 타임트리 연동 (설정은 제어판에서 저장하거나 아래 환경변수로 위치를 바꿈)
TIMETREE_SYNC_ON_START=1 TIMETREE_TIMEOUT_MS=12000 node server.mjs
# 링콩 릴레이
NORR_URL=https://... NORR_ROOM=... NORR_KEY=... HOMEHUB_RELAY_KEY=... node server.mjs
# 시간 예약(루틴) — 기본 30초마다 확인, 예약 시각이 지난 뒤 2분까지는 실행
# HOMEHUB_ROUTINE_TICK_MS=30000 HOMEHUB_ROUTINE_GRACE_MS=120000
# PC WOL
WOL_MAC=AA:BB:CC:DD:EE:FF node server.mjs
# 날씨 — 기본은 대구 신암동(35.887, 128.626) 실시간 조회
WEATHER_LAT=35.887 WEATHER_LON=128.626 WEATHER_CACHE_TTL_MINUTES=20 node server.mjs
# 통신 없이 값을 직접 지정하려면(수동 지정이면 외부 호출 안 함)
WEATHER_TEMP=3 WEATHER_COND=맑음 WEATHER_ICON=clear WEATHER_DUST=보통 node server.mjs
# 하이브리드 AI 대화 — 파서가 못 알아들은 자유 질문만 (정해진 명령은 호출 0회)
# GEMINI_API_KEY=... (또는 HOMEHUB_GEMINI_API_KEY) · OPENAI_API_KEY=... (또는 HOMEHUB_OPENAI_API_KEY)
# HOMEHUB_AI_PROVIDER=auto 셋 다 기본 — gemini | openai로 고정할 수도 있음
# HOMEHUB_GEMINI_MODEL=gemini-3.5-flash-lite HOMEHUB_OPENAI_MODEL=gpt-4o-mini HOMEHUB_AI_TIMEOUT_MS=8000
```

전체 목록은 [`docs/API.md`](docs/API.md) 14절 참고. 비밀값은 `.env`(커밋 금지)나 실행 환경에만 둡니다.

### 테스트

```bash
node --test test/*.test.mjs
```

상태·명령·타이머·음성·AI 대화(Gemini/OpenAI 폴백)·릴레이·영속화·보안·대기 화면(D-day·일정·사진·액자 모드)·타임트리 연동(SSRF 방어·캘린더 정리·양방향 쓰기 포함)·프론트 검사 **323개 테스트**. 실제 HTTP 서버를 임의 포트로 띄워 확인하고, 프론트는 가짜 DOM 하네스로 `app.js`를 실제로 실행합니다.

## 타임트리 일정 연동 (오라클 1회 설정)

거실 대기 화면의 '오늘의 일정'을 타임트리와 자동으로 맞춥니다. 제어판의 **타임트리 일정 연동** 카드에서 방식을 고르면 됩니다.

| 방식 | 필요한 것 | 세션이 만료되면 |
| --- | --- | --- |
| **타임트리 로그인 쿠키** | 타임트리 웹의 `_session_id` 쿠키 값 (한 번) | `재연결 필요`만 표시 · 캐시 일정 유지 |
| **ICS 주소 · 파일** | `.ics` 주소 또는 올린 파일 | 없음 |

1. 개인 PC·폰에서 타임트리에 로그인하고, 개발자도구 → Application → Cookies → `https://timetreeapp.com` 에서 `_session_id` 값을 복사합니다.
2. 제어판 → `타임트리 일정 연동` → 방식을 `타임트리 로그인 쿠키`로 바꾸고 쿠키를 붙여 넣은 뒤 **설정 저장**을 누릅니다. 저장하면 바로 한 번 맞춰 보고 캘린더 목록이 나타납니다.
3. 읽을 캘린더만 체크하고 다시 저장합니다. 기본 주기는 15분이고, **지금 동기화**로 언제든 바로 맞출 수 있습니다.
4. 「일정을 올릴 달력」을 고릅니다(기본: 고른 달력 중 첫 번째 = 1번 공유 달력). 이 달력에 홈허브에서 만든 일정이 **종일**로 올라갑니다.

서버 쪽에서는 다음 파일만 생깁니다(모두 `data/`라 git 제외).

```text
data/timetree-config.json   방식·캘린더·주기·마지막 동기화·마지막 오류
data/timetree-session.json  로그인 쿠키(0600, 응답에는 ••••로만)
data/timetree-upload.ics    올린 ICS 파일(쓸 때만)
```

- 같은 일정은 `source: "timetree"`로 저장되고, 손으로 넣은 일정은 건드리지 않습니다. 타임트리 일정은 홈허브에서 고칠 수 없고(타임트리 앱에서 고침) 삭제·수정 시도는 안내 토스트만 띄웁니다.
- **홈허브에서 만든 일정은 타임트리에도 올라갑니다.** `POST /api/v1/calendar/{id}/event`로 `all_day: true`(그 날 UTC 자정, 시간대 없음) 일정을 만들고, 응답으로 받은 일정을 화면에 바로 반영합니다. 같은 `externalId`라 다음 동기화와 중복되지 않습니다. 올린 일정도 타임트리 일정이라 고치고 지우는 건 타임트리 앱에서 합니다.
- 캘린더 선택을 끄거나 연동을 끄면 그 캘린더의 타임트리 일정은 저장 즉시 사라집니다(수동 일정은 그대로). 빈 캘린더 목록은 '전체'라는 뜻이라 하나도 지우지 않습니다.
- **ICS 주소는 안쪽 주소로 나가지 않습니다(SSRF 차단).** `http:`/`https:`만 받고, `localhost`·`*.local`·`*.internal`·사설/루프백/링크로컬 IP(127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, `::1`, `fc00::/7`, `fe80::/10` 등)는 저장 단계에서 400으로 거절합니다. 동기화 직전에는 이름을 실제 IP까지 풀어(`dns.lookup all`) 하나라도 안쪽이면 요청하지 않고, 리다이렉트는 `redirect: 'manual'`로 매 홉을 같은 검사에 통과시키며 최대 3홉까지만 따라갑니다. 이 차단은 환경변수로 풀리지 않습니다(테스트만 로컬 가짜 ICS 서버용 허용 목록을 주입).
- API·curl 예시(오라클에서 바로 연결)는 [`docs/API.md`](docs/API.md) 11절에 있습니다.

## 수정 지점

| 무엇 | 어디 |
| --- | --- |
| 대기 화면 구성·문구·전환 시간 | `index.html` 의 `#standby`, `app.js` 의 `CONFIG.idleReturnMs`(60초)·`setPanel()` |
| 사진 액자 모드 배치(전체 화면·하단 바) | `index.html` 의 `#standby-photo`·`#frame-footer`, `style.css` 의 `body.frame-photo`·`.frame-footer`, `app.js` 의 `setStandbyTab()`·`renderFrameBrief()` |
| 제어판 `액자 사진` 섹션 | `index.html` 의 `#frame-control`, `app.js` 의 `renderFrameManage()` |
| 몬치치 포즈·추천 멘트 | `app.js` 의 `MONCH_POSES`·`POSE_ADVICE`·`poseIdForHour()`·`monchPoseFor()`, `assets/poses/*.png` |
| D-day·오늘 일정 서버 규칙 | `lib/dday.mjs`, `lib/schedule.mjs`, `docs/API.md` 10절 |
| 타임트리 연동(방식·주기·캘린더·ICS·올릴 달력) | `lib/timetree.mjs`, `lib/schedule-write.mjs`, `lib/config.mjs`(`timetree*`), `docs/API.md` 11절 |
| 디지털 액자 사진 규칙(한도·종류·0600) | `lib/photos.mjs`, `lib/config.mjs`(`frameDir`·`frameMaxBytes`·`frameSlideshowSec`), `docs/API.md` 10절 |
| 날씨(실시간·캐시·등급) | `lib/weather.mjs`, `lib/config.mjs` 中 `weather`, `docs/API.md` 3절 |
| 대기 화면 색·방 분위기·몬치치 모션 | `style.css` 의 `.standby-*`, `.room-*`, `@keyframes monch-*` |
| 육아 타이머 항목·간격·분량 칩 | `app.js` 의 `TIMER_DEFS` (서버 `lib/timers.mjs` 와 같은 id·라벨) |
| 타이머 타일 생김새·색·1열/2열/5열 | `style.css` 의 `.timer-*`, `.baby`, 반응형 `@media` |
| 음성 인식 언어·TTS 속도·음소거 | `app.js` 의 `initVoice()`, `TTS` |
| 기기 목록·표시 이름·아이콘 | `app.js` 의 `lightCard()`, `tvCard()`, `acCard()`, `washerCard()`, `pcCard()`, `carCard()` |
| 에이전트 3종 이름·설명 | `app.js` 의 `AGENTS` |
| 빠른 모드 5종 동작 | `app.js` 의 `SCENES` |
| 색·간격·둥근 모서리 | `style.css` 의 `:root` 변수 |
| 마스코트 이미지 | `assets/monchhichi.png` (받은 원본) · `assets/monchhichi-cutout.png` (기본·터치 반응용 투명 배경) · `assets/poses/monchhichi-*.png` (시간대·날씨 포즈 9장, 없거나 깨지면 기본 컷아웃 → 인라인 SVG로 자동 대체) |

## 검증

- `node --test test/*.test.mjs` **179개 통과** (기존 166 + 타임트리 양방향 쓰기 13)
- 타임트리 쓰기: `+ 추가`·음성이 종일 스키마(`all_day`·UTC 자정 `start_at=end_at`·`attendees`·`label_id`)로 POST, 기본 대상 달력=1번, 설정한 달력·라벨 반영, CSRF 422 재시도, 401 시 재연결 필요+로컬 보존, 연동 꺼짐이면 바깥 요청 없음, 다음 동기화와 중복 없음, 음성 날짜·이름 분리 검사 통과
- 타임트리: ICS 파싱(종일·UTC·여러 날·RRULE/EXDATE), ICS 주소·업로드 동기화, 수동 일정 보존·추가/수정/삭제 반영, 세션 모드(청크 이어받기·캘린더 선택), 세션 만료 시 `재연결 필요`·캐시 유지, 설정 검증 400, 403/413/415, 쿠키·ICS 주소 마스킹, 대기 화면 TimeTree 배지 검사 통과
- SSRF: 루프백·사설·링크로컬·IPv4 매핑 IPv6·10진수 표기·다른 프로토콜 400, DNS가 사설 IP로 풀리면 요청 안 함, 리다이렉트 매 홉 검사·3홉 제한·정상 리다이렉트 추적 검사 통과
- 캘린더 정리: 선택 해제·연동 끔·session→ics 전환 시 그 캘린더 일정 즉시 삭제(재기동 후에도 유지), 수동 일정 보존, 빈 목록=전체 유지 검사 통과
- 대기 화면: D-day·일정·사진 API와 사진 업로드 보안(415·413·403·경로 순회), 가짜 DOM에서 액자↔제어판 전환·타이머 요약·사진 슬라이드쇼·복귀 동기화 검사 통과
- `app.js` Node/QuickJS 구문 검사 통과
- `index.html` 태그 균형, `app.js`가 참조하는 DOM id 존재, `data-act` 분기 일치 검사 통과
- 가짜 DOM에서 앱 부팅 → 타이머 5개 렌더 → 시작·일시정지·기록·리셋 상태 전이 스모크 통과
- 서버 `lib/timers.mjs` 와 프론트 `TIMER_DEFS` 의 id·라벨·아이콘·간격 일치 검사 통과
- `style.css` 중괄호 균형·반응형 브레이크포인트(1180/900/620/480px) 검사 통과
- 시크릿·특정 LAN IP 미포함, `192.168.0.x` 일반 예시 확인
- 기존 보안·상태 테스트(`test/security.test.mjs` 포함)도 함께 통과

## 보안

- 저장소에 비밀값이 없습니다. `.env`, 키, 방 열쇠(`amk_...`)를 커밋하지 마세요.
- 백엔드가 인증 헤더를 들고 있고, 프론트엔드는 같은 오리진의 API만 호출합니다.
- 상태를 바꾸는 요청은 `Content-Type: application/json`만 받습니다(아니면 415). 본문은 200KB까지이고, 넘으면 연결을 끊지 않고 413 JSON으로 답합니다. 예외는 사진 업로드 하나로 `image/*` 원본을 받되, 출처 검사·매직 바이트 검사·용량 제한(기본 5MB)을 그대로 둡니다.
- CORS에 `Access-Control-Allow-Origin: *`를 쓰지 않습니다. 같은 호스트와 `ALLOWED_ORIGINS`에 적은 출처만 허용하고, 교차 출처 POST(`Sec-Fetch-Site: cross-site` 또는 허용되지 않은 `Origin`)는 403입니다. (LAN CSRF 차단)
- 서버는 `index.html`·`style.css`·`app.js`·`assets/*`만 정적으로 내보내고, `server.mjs`·`lib/`·`data/`·`docs/`는 404입니다.
- 집 밖에 노출할 때는 리버스 프록시 인증(또는 VPN) 뒤에 두세요. 릴레이 API는 `HOMEHUB_RELAY_KEY`로 보호합니다.
