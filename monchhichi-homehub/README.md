# 몬치치 2D 거실 무대 — 홈 IoT 허브 프로토타입

몬치치가 직접 움직이는 2D 거실 무대 앱. 김태경의 홈 IoT 허브(Taekyeong_Homehub, Oracle 서버)에 심기 위해 만든 **순수 정적 웹** 프로토타입입니다.

- 빌드 도구 없음: `index.html` + `app.js` + `style.css` (+ `assets/motions/`)
- GitHub 접근이 없어 ZIP으로 전달합니다. 압축을 풀고 `index.html`을 열면 됩니다.
- 같은 서버에 올리면 상대 경로 `/api/…`로 기존 서버 API를 그대로 호출합니다.
- **화면은 거실 무대만 보입니다.** 개발자용 배너·탭·로그 패널은 화면에 없습니다. (개발자용 설명은 이 README에만 있습니다.)

## 캐릭터 이미지 슬롯 — 중요

캐릭터는 그림을 그려 넣지 않습니다. 실제 몬치치 PNG를 아래 슬롯에 같은 파일명으로 덮어쓰면 바로 적용됩니다.

```
assets/motions/
├── idle.png      # 대기 장면
├── washer.png    # 세탁기 종료 장면
├── dryer.png     # 건조기 종료 장면
├── baby.png      # 아기 수유 장면
├── tv.png        # TV 조작 장면
├── ac.png        # 에어컨 바람 장면
└── motions.json  # 모션 팩 매니페스트 (각 모션의 image 필드가 위 PNG를 가리킵니다)
```

지금 들어 있는 PNG 파일은 **투명 빈 자리 표시용**입니다. PNG가 없거나 비어 있으면 화면에는 얼굴 없는 중립 도형만 보입니다. 캐릭터를 직접 그린 그림은 들어 있지 않습니다.

새 모션팩을 추가하려면: PNG를 `assets/motions/`에 넣고 `motions.json`에 항목을 추가하면 등록됩니다. 각 모션의 `steps`는 `{ at, pose, image?, text, ms, show?, hide? }` 형태입니다.

- `at`: `washer` / `dryer` / `crib` / `tv` / `ac` / `center` — 몬치치가 이동할 위치
- `pose`: `idle` / `busy` / `happy`
- `image`: 해당 단계에 쓸 PNG (없으면 모션의 image 사용)
- `show` / `hide`: 바구니·개어진 빨래·분유·리모컨 같은 소품 표시/숨김

## 설치 (홈 허브에 심기)

1. 이 ZIP을 풀어 나온 `monchhichi-homehub/` 폴더 통째로 홈 허브 서버의 정적 파일 디렉토리에 복사합니다.
2. 브라우저에서 해당 경로의 `index.html`을 엽니다. 예: `https://<허브 도메인>/monchhichi-homehub/` (정확한 경로는 서버 설정에 따릅니다.)
3. 서버 API가 같은 오리진에 있으면 자동으로 실제 서버 데이터로 동작합니다. API에 닿지 않으면 조용히 내부 데이터로 동작합니다. (화면에는 표시되지 않습니다.)

## 필수 장면 4종 (전부 몬치치 직접 모션)

| # | 장면 | 트리거 | 몬치치 모션 |
|---|------|--------|-------------|
| 1 | 세탁기 종료 | `GET /api/thinq/events` washer finished | 세탁기에서 빨래 꺼내 건조기에 넣기 + 음성 안내 |
| 2 | 건조기 종료 | `GET /api/thinq/events` dryer finished | 빨래 개기 + 완료 알림 |
| 3 | 아기 수유 / 이유식 | `GET /api/baby` 수유 타이머 | 베이비 몬치치에게 분유·밥 먹이기 |
| 4 | TV / 에어컨 조작 | `POST /api/command` tv / ac | 리모컨으로 TV 켜기/끄기, 에어컨 바람 쐬기 |

대기(idle) 모션도 포함돼 있습니다. 화면 하단 버튼으로 각 장면을 직접 눌러 데모할 수 있습니다.

## API 사용처

| API | 용도 |
|-----|------|
| `GET /api/status` | 전체 상태 조회 (가전, 타이머, 몬치치 상태). 시작 시 + 60초마다 새로고침 |
| `GET /api/thinq` | LG ThinQ 가전 상태 (세탁기/건조기/에어컨 등) |
| `GET /api/thinq/events` | ThinQ 완료 이벤트 폴링 (15초마다). 세탁기/건조기 종료 이벤트가 오면 해당 장면 자동 실행 |
| `GET /api/timers` | 타이머 목록 조회 (상태 새로고침 시 함께 조회) |
| `GET /api/baby` | 아기 수유/수면/기저귀 타이머 조회 (상태 새로고침 시 함께 조회, 수유 시간 도래 시 수유 장면 트리거 기준) |
| `POST /api/command` | 가전/기기 제어 명령. 본문 예: `{"device":"tv","action":"toggle"}`, `{"device":"ac","action":"set_temp","value":24}` |
| `POST /api/voice` | AI 대화 (Gemini) + 자연어 명령. 본문: `{"text":"…"}`. 응답의 `answer` 또는 `text` 필드를 표시 |
| `GET /api/tts?text=...` | 한국어 음성 (Edge TTS). 장면 음성 안내와 음성 답변 재생에 사용. 실패 시 브라우저 음성합성으로 대체 |

## API 필드 가정 (미검증 — 실제 서버 확인 필요)

실제 Oracle 서버의 API 응답 필드를 확인할 수 없었기 때문에, 아래는 **가정**입니다. 실제 필드명과 다르면 `app.js`의 `renderState()`와 `pollEvents()` 부분만 고치면 됩니다.

```json
GET /api/status → {
  "appliances": {
    "washer": { "state": "idle|running|done", "remainingMin": 0 },
    "dryer":  { "state": "idle|running|done", "remainingMin": 0 },
    "tv":     { "power": "on|off" },
    "ac":     { "power": "on|off", "temp": 24, "mode": "cool|heat|fan|dry" }
  },
  "timers": [ { "name": "수유", "dueInMin": 30 } ],
  "baby": { "lastFeed": "2시간 전", "nextFeed": "30분 후", "sleep": "낮잠 중" },
  "monchhichi": { "mood": "happy", "level": 3, "xp": 120 }
}

GET /api/thinq/events → { "events": [ { "type": "washer_done", "device": "washer", "event": "done" } ] }
  또는 배열 형태 [ { "type": "washer_done" } ] — 두 형태 모두 처리합니다.

POST /api/voice → 요청 {"text": "..."} / 응답 {"answer": "..."} 또는 {"text": "..."}
GET /api/tts?text=... → 음성 오디오 (바이너리) 응답 가정
POST /api/command → 요청 {"device": "tv|ac|washer|dryer", "action": "toggle|start|set_temp", "value": 24}
```

## 파일 목록

```
monchhichi-homehub/
├── index.html                  # 거실 무대 + 하단 버튼/음성 입력 (화면은 무대만)
├── app.js                      # 모션 레지스트리, PNG 슬롯 로딩, API 클라이언트, 장면 플레이어, 폴링
├── style.css                   # 무대/몬치치/가전 스타일 및 애니메이션
├── README.md                   # 이 파일
└── assets/motions/
    ├── motions.json            # 모션 팩 매니페스트 (5개: idle + 필수 4종, image 필드 포함)
    ├── idle.png                # 투명 빈 슬롯 — 실제 몬치치 PNG로 교체
    ├── washer.png              # 투명 빈 슬롯 — 실제 몬치치 PNG로 교체
    ├── dryer.png               # 투명 빈 슬롯 — 실제 몬치치 PNG로 교체
    ├── baby.png                # 투명 빈 슬롯 — 실제 몬치치 PNG로 교체
    ├── tv.png                  # 투명 빈 슬롯 — 실제 몬치치 PNG로 교체
    └── ac.png                  # 투명 빈 슬롯 — 실제 몬치치 PNG로 교체
```

## 다음 단계 (본 서버 합칠 때)

1. 실제 몬치치 PNG 6장을 위 슬롯 파일명으로 덮어씁니다.
2. 실제 `/api/status` 등의 응답 필드를 확인해 위 "가정"과 다르면 `app.js`만 수정합니다.
3. `/api/thinq/events`가 SSE/롱폴링을 지원하면 폴링 간격을 해당 방식으로 교체합니다.
