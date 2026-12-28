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
| **대기 화면** (기본) | 아이패드·폴드7에서 켜 두는 액자 모드. 왼쪽에 큰 시계·**대구 실시간 날씨(기온·하늘·최저/최고·미세먼지 등급)**·**D-day(처음엔 「금콩이 만나는 날」 2027-05-31)**·**오늘 일정 + 이번 주(오늘 포함 7일) 일정**·돌아가는 육아 타이머 요약. 이번 주 일정은 `내일`·`12/13(일)` 같은 날짜 배지로 오늘 카드 아래에 이어지고, 일정이 많으면 목록만 부드럽게 넘깁니다. `사진 액자` 탭을 고르면 **사진이 화면 전체를 차지하는 액자 모드**로 바뀌고, 사진 아래 한 줄에 **시계·오늘 일정 1~2줄·활성 알림(수유·세탁 등)·`일정 모드` 버튼**만 남습니다. 사진을 터치하면 제어판이 열리고, 왼쪽 위 작은 **`사진 수정`** 버튼을 누르면 제어판의 **`액자 사진`** 섹션으로 바로 스크롤해 사진 올리기·숨김·삭제·넘김 간격을 관리할 수 있습니다. 오늘 일정은 **타임트리와 자동 동기화**할 수 있고, 타임트리에서 온 일정에는 작은 `TimeTree` 배지가 붙습니다. 일정 모드에서 왼쪽을 한 번 터치하면 제어판이 열리고, 60초 무조작이거나 `액자 모드`를 누르면 돌아옵니다 |
| 상단 바 | 실시간 시계(초 단위)·날짜, 대구 날씨(아이콘·기온·미세먼지), 연결 상태 배지, **야간 저자극 모드** 토글, `액자 모드` 버튼, **`몬치치`** 버튼(거실 무대 `/monchhichi-homehub/`로 이동) |
| 날씨 | Open-Meteo(예보)·Open-Meteo Air Quality(미세먼지)를 서버가 15~30분 캐시로 받아 옵니다. 키가 필요 없고, 통신이 막히면 마지막 값을 조용히 유지합니다 |
| 빠른 모드 | 거실 · 안방 · 현관 · 외출 · 차량 (한 번에 씬 실행) |
| **육아 타이머** | 신생아 집에서 자주 누르는 다섯 프리셋 — **수유 · 수면 · 기저귀 · 유축·이유식 · 목욕** 순서. 맨 위 **부모 요약 카드**(깬 지·마지막 수유·마지막 기저귀·오늘 분유량/수면/기저귀 횟수)와 `방금 취소` 버튼, 다음 예정까지 남은 시간과 경과 시간을 크게 표시, 시작/멈춤·계속/기록/리셋(한 번에 0:00으로, 실수면 `방금 취소`로 복구), 돌아가는 중 `5·10·15분 전부터` 보정 칩, 임박·도착·초과 색상과 몬치치 알림. 기록 시트에서 모유 좌/우, 분유·유축 ml, 기저귀 소변/대변/둘 다, 과거 시점(방금·5·10·15분 전)을 고릅니다. 타일 아래 **오늘의 실행 기록** — 0시~24시 시간축 위에 항목별 점(순간 기록)·막대(수면·목욕 같은 길이 기록)를 그리고 그 아래 표로 오늘 횟수·총 시간·분량·마지막 기록을 한눈에 봅니다(오늘 실행된 예약도 함께) |
| 직접 제어 | 거실 조명(밝기 슬라이더), LG webOS TV(전원/볼륨/음소거/입력/앱), 거실 에어컨(전원/온도/모드), 세탁기(상태/진행률/시작·멈춤), 데스크톱 PC(WOL) |
| **TV 집 안 직접 제어 (WOL + webOS)** | TV 켜기는 `TV_MAC`으로 UDP 매직 패킷을 보내 **폰 없이** 켜고, 끄기·볼륨·음소거·입력·앱 실행은 `TV_IP`+`TV_WEBOS_KEY`(TV가 허용해 준 페어링 키)로 **webOS에 직접** 보냅니다. 직결이 없거나 실패하면 링콩이 LG ThinQ 앱에서 누르는 릴레이로 내려갑니다 — 응답의 `transport`(`webos`/`relay`)로 화면이 구분합니다. 어느 길도 없으면 켜짐/꺼짐을 바꾸지 않고 이유를 말합니다 |
| **아이패드 충전 컷** | 배터리 잔량을 받아 **80% 이상이면 스마트 플러그를 끄고, 30% 이하이면 다시 켭니다**(사이는 그대로). 플러그는 홈브레인 콘센트·링콩 릴레이 어댑터로 조작하고, 자동/수동 이력을 남깁니다. 조작하지 못했으면 `ok:false`로 정직하게 기록하고 "껐어요"라고 하지 않습니다 |
| **ThinQ 실시간 가전 세부 제어** | 공식 API로 읽은 집 안 가전 카드. **에어컨(5대)** — 현재/목표 온도, ±1℃·직접 설정(18~30℃), 운전 모드(냉방·제습·송풍·자동), 바람 세기(약·중·강·자동). **세탁기·건조기·식기세척기·스타일러** — 운전 상태·코스·남은 시간 실시간 카운트다운, **스타일러·세탁기·건조기는 기기가 실제로 지원하는 코스만 골라 `<select>` + `적용`/`시작` 한 쌍**으로 실행(지원 코스가 없거나 원격 제어가 꺼져 있으면 상태 문구만), **운전이 끝나면 화면 위 완료 배너 + 알림음 + 한국어 음성 안내**(자동 재생이 막히면 배너·몬치치 말풍선으로만 알림). **냉장고** — 냉장·냉동 현재/목표 온도, 칸별 ±1℃, 문 열림 경고. 지원 기기는 **어제·이번 달 전력 사용량(kWh)** 표시, 미지원 모델은 조용히 숨김. ThinQ 실기기가 연결되면 위 '직접 제어'의 가상 에어컨·세탁기 카드는 중복이라 자동으로 빠집니다 |
| **ThinQ 앱 기기** | 공식 API에 없는 TV·일반조명 9개(거실1~4, 침실1-1·1-2·2·3-1·3-2)·난방 4개(거실·침실1·2·3)·세대 환기시스템·주방 가스밸브. 누르면 **링콩이 폰의 LG ThinQ 앱을 열어 그 이름을 눌러** 조작하고, 결과가 와야 카드가 바뀝니다. 가스밸브는 잠그기만 됩니다 |
| **홈브레인 12개 기기(조명·콘센트·난방)** | 다산지앤지 홈브레인 클라우드에 서버가 직접 붙어 **세대 조명·콘센트·난방을 실시간으로 읽고 켜고 끕니다**(공기계·앱 조작 없음). 제어판에는 **거실·방1~3 × 조명·콘센트·난방 12칸**이 방마다 한 묶음으로 늘 같은 자리에 놓이고, 칸마다 켜기·끄기 스위치가 있습니다 — 등록되지 않은 칸은 `미등록`으로 남아 어느 방의 무엇이 비었는지 보이고, 12칸 밖의 기기(서재 등)는 `그 밖의 기기`로 따로 모입니다. 조명은 방 전체/전등별, 콘센트는 구멍(유닛)별, 난방은 켜기·끄기 + **±1℃ 설정 온도 + 외출·예약·온수 모드**입니다. 음성으로도 `"거실 불 켜줘"`·`"방1 콘센트 꺼줘"`·`"안방 난방 켜줘"`·`"방2 난방 22도"`가 됩니다(`안방`은 이 단지 도면의 방2). 계정·비밀번호·단지 코드는 서버 환경변수에만 두고 화면에는 나가지 않으며, 설정이 없으면 이 섹션은 `미설정`으로 조용히 비워집니다 |
| **⏰ 시간 예약(루틴)** | 제어판의 예약 섹션에서 기기(공식 ThinQ 6종·ThinQ 앱 기기 11종)·동작·시각(`HH:MM`)·반복(매일·요일별·한 번만)을 골라 추가합니다. 목록에 다음 실행 시각·마지막 실행 결과가 보이고, 일시정지/다시 켜기·삭제가 됩니다. 실행은 **화면이 아니라 서버 스케줄러(30초마다)** 가 하므로 액자 모드·Safari 절전과 상관없이 돌아가고, 같은 분에 두 번 실행되지 않습니다(`lastRunKey` 저장). 공식 ThinQ 기기는 서버가 직접, TV·조명·난방·환기·가스밸브는 링콩 릴레이로 실행합니다. 가스밸브 열기는 예약으로도 만들 수 없습니다 |
| 링콩 대리 제어 | 현대차(시동/공조/문잠금), 홈브레인 · 이마주 · 노크타운(호출/상태 확인). 명령 후 결과가 올 때까지 카드에 `링콩 대기 중` 표시 |
| 우측 패널 | 몬치치 마스코트 + 상태별 말풍선(대기·듣는 중·실행 중·알림·완료·오류), 태경비서방 최근 알림 |
| 하단 | 마이크 버튼(ko-KR Web Speech API) + 텍스트 명령 입력 + 음성 안내(TTS) 음소거 토글. 인식 중간 결과와 **신뢰도**를 실시간 표시하고, 흐릿하게 들리면 실행 대신 `다시 말씀해 주세요 (들은 말: …)`로 되묻습니다. 마이크가 없는 브라우저(iOS Safari 등)에서도 누를 수 있는 **빠른 명령 칩**이 있습니다 |
| **"금콩아" 상시 호출** | 마이크를 누르지 않아도 **"금콩아"**라고 부르면 **"네, 말씀하세요"**로 답하고, 이어 말하는 명령을 바로 실행합니다. `금콩아 거실 에어컨 꺼줘`처럼 호출어와 명령을 한 번에 말해도 됩니다. `금콩·금공아·금공·김콩아·김콩·근콩아·근콩·긍콩아·금코아·금통아·콩아·하이 금콩·오케이 금콩·금콩이야·금 콩 아` 같은 오인식·띄어쓰기도 알아듣습니다. 대기 화면 오른쪽에 브라우저가 실제로 받아쓴 **"들린 글자"** 1줄을 작게 보여 줍니다(제어판 토글로 끔). 제어판 **"금콩아" 상시 호출** 토글(기본 켜짐, `localStorage` `homehub.wake`)과 대기 화면 오른쪽 위 작은 상태 배지로 켜고 끕니다. 브라우저 정책 때문에 **첫 화면을 한 번 터치한 뒤** 마이크가 열리고, 홈허브가 말하는 동안에는 인식을 잠깐 끊어(에코 방지) 발화가 끝나면 다시 듣습니다. 직접 마이크 버튼을 누르면 잠깐 멈췄다가 그 듣기가 끝나면 복귀하고, 화면을 벗어나면 멈추고 돌아오면 다시 켭니다. 권한 거부·미지원은 안내만 남기고 스스로 되살리지 않습니다 |
| **음성 안내 목소리** | 제어판에서 몬치치가 읽어 주는 목소리를 고릅니다 — `선희`(밝은 여성·기본) / `인준`(차분한 남성) / `브라우저 기본`, `테스트` 버튼으로 미리 듣기. 서버가 Edge 신경망 음성으로 MP3를 만들어 주고(1~300자·짧은 문장 캐시), 통신이 막히면 브라우저 음성으로 조용히 내려갑니다 |

## 「금콩아」 상시 호출 (Always-on Wake Word)

거실 아이패드(Safari)나 폰에서 마이크 버튼을 매번 누르지 않아도 됩니다.

```
금콩아                       → "네, 말씀하세요" 하고 11초 동안 명령을 기다립니다
금콩아 거실 에어컨 꺼줘        → 대답 없이 바로 실행합니다
금콩아 분유 120ml 먹였어       → 타이머 기록까지 한 번에
```

- 호출어 판별은 `lib/wake.mjs`(`detectWake`)가 맡습니다. 문장 **맨 앞**에서만 찾으므로 "몬치치한테 금콩아라고 말해" 같은 말에는 반응하지 않고, `금고 열어줘`·`금공사`처럼 비슷한 다른 낱말도 호출어로 보지 않습니다.
- 켜고 끄기: 제어판 **음성 안내 목소리** 아래 **`"금콩아" 상시 호출`** 토글(기본 켜짐, `localStorage` `homehub.wake`), 또는 대기 화면 오른쪽 위 **상태 배지**(금콩아 대기 · 듣는 중 · 잠깐 멈춤 · 마이크 권한 필요).
- 브라우저는 **첫 터치 전에는 마이크를 열어 주지 않습니다.** 토글이 켜져 있으면 첫 화면 터치(`pointerdown`)에서 자동으로 듣기 시작합니다.
- **에코 방지**: 홈허브가 TTS로 말하는 동안에는 인식을 끊고, 발화가 끝나면 다시 듣습니다. TTS가 끝났다는 신호를 못 받아도 20초 뒤에는 스스로 다시 듣습니다.
- **직접 마이크 버튼과 공존**: 마이크를 누르면 상시 호출은 잠깐 쉬고, 그 듣기가 끝나면 다시 켜집니다.
- 화면을 벗어나면 멈추고 돌아오면(`visibilitychange`·`pageshow`·`focus`) 다시 켭니다. 권한 거부·미지원은 안내만 남기고 스스로 재시작하지 않습니다(무한 재시작 방지, 재시작 간격은 최대 15초까지 늘어납니다).
- 마이크는 `https://` 또는 `localhost`에서만 열립니다 — 오라클 배포 주소(`https://home.…sslip.io`)나 홈 화면에 추가한 앱에서 쓰세요.

### 알아듣는 호출어 (유사 발음)

| 종류 | 예 |
| --- | --- |
| 제대로 | `금콩아` · `금콩` · `금콩이` · `금콩이야` · `금콩야` |
| ㅋ·ㄱ이 새거나 세게 들림 | `금공아` · `금공` · `금꽁아` · `끔콩아` · `큼콩아` · `금코아` · `금고아` |
| ㄱ이 ㄴ으로 들림 | `김콩아` · `김공아` · `김콩` · `근콩아` · `근콩` · `긍콩아` |
| 받침이 바뀜 | `금통아` |
| 이름을 다 못 듣고 "콩아"만 | `콩아` (낱말 경계를 봐서 `콩나물`·`콩 아이스크림`에는 반응하지 않음) |
| 앞에 인사·감탄 | `하이 금콩` · `오케이 금콩` · `어, 금콩아` · `저기 금콩아` |
| 음절 사이 띄어쓰기 | `금 콩 아` · `금 콩` |

### 대기 화면의 "들린 글자"

대기 화면 오른쪽 상태 배지 아래에 **브라우저가 실제로 받아쓴 글자**가 작은 1줄로 붙습니다(예: `들린 글자  금공아`). “금콩아”가 무엇으로 찍히는지 아이패드 Safari·Chrome에서 바로 눈으로 확인하려는 것입니다. 제어판 **`"금콩아" 상시 호출`** 카드의 **`대기 화면에 들린 글자 보기`** 체크로 끌 수 있고(`localStorage` `homehub.heard`), 사진 액자·제어판에서는 배지와 함께 숨습니다.

## 2단계 — 명령 목소리를 Gemini에 직통 (`/api/voice-audio`)

호출어를 듣는 평소 대기는 지금처럼 **브라우저 무료 인식(0원)** 이고, **명령할 때 딱 한 번만** 녹음을 Gemini에 넘깁니다. 사투리·억양·TV 소리가 섞여도 훨씬 잘 듣습니다.

```
"금콩아"            → 브라우저 인식이 호출어를 듣고 "네, 말씀하세요"
(대답이 끝난 뒤)     → 그 명령만 3~5초 녹음(말이 끝나면 1.1초 무음에 일찍 멈춤)
                    → POST /api/voice-audio { audioBase64, mimeType }
                    → Gemini가 전사 + 의도 파악 → 정해진 명령은 기존 실행기가 그대로 실행
```

- **비용**: 대기 중에는 호출 0회. 명령 한 번에 Gemini 호출 한 번뿐입니다. 키(`GEMINI_API_KEY`)가 없으면 `GET /api/config`의 `voice.audio.enabled`가 `false`라서 화면은 **녹음 자체를 하지 않고** 예전 브라우저 인식 + `/api/voice`로 그대로 돕니다.
- **형식**: Chrome은 `audio/webm;codecs=opus`, iOS Safari는 `audio/mp4`. 서버는 `audio/webm`·`audio/mp4`·`audio/mpeg`·`audio/ogg`·`audio/wav`만 받고(파라미터는 떼고 비교), 원본 4MB(`HOMEHUB_VOICE_AUDIO_MAX_KB`)를 넘으면 `413`입니다.
- **폴백**: `MediaRecorder`가 없는 브라우저, 마이크 재오픈 실패, 오프라인, 키 없음, Gemini 실패(429·시간 초과·네트워크) 어느 경우에도 **브라우저 인식으로 조용히 되돌아가** 명령을 계속 받습니다.
- **안전**: 오디오는 저장하지 않고 처리 중에만 씁니다. 정해진 명령은 기존 파서·실행기가 실행하므로 가스밸브·차량 같은 위험 동작 규칙이 그대로 적용되고, Gemini의 잡담 답변은 **말로만** 읽어 줍니다(명령 실행 없음).
- 자세한 규격·오류 코드는 [`docs/API.md`](docs/API.md) 6절 `POST /api/voice-audio`에 있습니다.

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
거실 불 켜줘 / 방1 콘센트 꺼줘 / 안방 난방 켜줘 / 방3 조명 꺼줘 (홈브레인 계정 설정 시 서버가 직접 제어)
거실 난방 켜 / 침실1 난방 꺼 / 환기 켜 / 주방 가스밸브 잠가
방2 난방 22도로 해줘 / 거실 난방 외출 모드로 해줘 (홈브레인)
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
- `GET /api/macrodroid/config` · `POST /api/macrodroid/config` — 매크로드로이드(MacroDroid Pro) 웹훅 설정. Device ID·역방향 토큰은 마스킹만 나가고 `data/macrodroid.json`에만 저장합니다
- `GET /api/tv` — 거실 TV 연결 상태(WOL 준비·webOS IP/페어링 여부·지금 상태·앱 목록). 페어링 키 값은 나가지 않습니다
- `POST /api/ipad/battery` — 아이패드 잔량 보고 `{ level: 0~100, charging? }`. 규칙(80% 이상 끄기·30% 이하 켜기)을 바로 돌립니다
- `GET /api/ipad/charge` · `POST /api/ipad/charge` — 충전 컷 상태 / 수동 조작(`on`·`off`·`auto`)·기준 변경(`offAt`·`onAt`)·켜고 끄기(`enabled`)
- `GET /api/ipad/charge/history` — 자동/수동 플러그 이력(최근 50건, `?limit=`·`?order=asc`)
- `POST /api/macrodroid/test` — `{ key: "tv_on" }` 특정 매크로를 폰으로 한 번 쐈어 보기
- `POST /api/macrodroid/event` — 폰 → 홈허브 역방향 이벤트. `X-Macrodroid-Secret` 토큰이 맞을 때만 받습니다

응답이 없거나 4xx·5xx면 화면은 **데모 모드**로 내려가 로컬 시뮬레이션으로 계속 동작하고, 상단 배지가 `데모 모드`로 바뀝니다.

## 백엔드 (Node.js)

외부 의존성 0개, Node 표준 모듈만 씁니다.

```text
server.mjs                 HTTP 서버 (포트 8787)
lib/app.mjs                라우팅·정적 서빙·CORS
lib/commands.mjs           /api/command 실행기 (ha·thinq·thinqapp·wol·agent·scene·timer)
lib/ha.mjs                 Home Assistant REST 어댑터 (상태 확인·기기 목록·제어, 미설정 시 조용히 안내)
lib/ha-router.mjs          하이브리드 AI 라우팅 — HA·홈브레인 기기 목록과 동작 검증
lib/thinq.mjs              LG ThinQ Connect 공식 API 어댑터 — 기기 목록·상태·전원 제어(PAT는 서버 환경변수)
lib/homebrain.mjs          다산지앤지 홈브레인 클라우드 — 세대 조명·콘센트·난방 조회·제어(계정은 서버 환경변수)
lib/timers.mjs             육아 타이머 계산·기록
lib/dday.mjs               대기 화면 D-day 목록·날짜 계산
lib/schedule.mjs           오늘 일정 저장·정렬·타임트리 병합
lib/schedule-write.mjs     홈허브 일정 → 타임트리 종일 일정 쓰기(한 길)
lib/timetree.mjs           타임트리(TimeTree) 동기화 — 웹 세션·ICS 파싱·자동 주기·종일 일정 생성
lib/photos.mjs             디지털 액자 사진 저장·검증(data/frame-photos/, 0600)
lib/voice-parser.mjs       한국어 음성·자연어 파서
lib/wake.mjs               "금콩아" 호출어 파서(오인식·띄어쓰기) — 화면과 테스트가 같이 씀
lib/ai-chat.mjs            하이브리드 AI 대화 — 못 알아들은 자유 질문만 Gemini/OpenAI(키는 서버에만)
lib/wol.mjs                 WOL 어댑터 — PC(WOL_MAC)·TV(TV_MAC) 매직 패킷
lib/webos.mjs              LG webOS TV LAN 제어 — SSAP 요청·페어링·앱 실행, 실패 시 릴레이 지시문
lib/charge.mjs             아이패드 충전 컷 — 80%/30% 규칙·상태·자동/수동 이력
lib/smartplug.mjs          스마트 플러그 어댑터 틀 — 홈브레인 콘센트·링콩 릴레이·없음
lib/relay.mjs              링콩 릴레이 큐 + NORR 방
lib/macrodroid.mjs         매크로드로이드 웹훅 — Device ID·매크로 이름·역방향 토큰(서버에만), SSRF 방어 발신
lib/thinq-app.mjs          ThinQ 앱 전용 기기(TV·조명·난방·환기·가스밸브) — 릴레이 명령·지시문·안전
lib/office.mjs             NORR 방 읽기/쓰기 (없으면 홈허브 활동 기록)
lib/mascot.mjs             몬치치 대사·상태
monchhichi-homehub/        몬치치 2D 거실 무대(정적 웹) — /monchhichi-homehub/로 서빙, 같은 서버 API에 붙는다
monchhichi-responses.json  상황별 대사
test/*.test.mjs            API·타이머·음성·릴레이 테스트
docs/API.md                프론트 계약 + 확장 규격
scripts/deploy-oracle.sh   오라클 VM 원클릭 배포 (클론·env·systemd·Caddy·상태 확인)
deploy/homehub.service     systemd 템플릿 (메모리 상한 180M)
deploy/Caddyfile.snippet   https 역프록시 블록 템플릿
docs/oracle-deploy.md      오라클 배포 실행법·문제 해결
```

### 이번에 더한 것

- **📱 매크로드로이드(MacroDroid Pro) 연동** — TV·월패드(조명/난방)는 LG ThinQ 공식 API에 없어서 지금까지는 링콩이 폰의 LG ThinQ 앱을 열어 눌렀습니다. 이제 폰에서 MacroDroid Pro를 쓰면, 홈허브가 정해 둔 매크로를 **웹훅 한 번**으로 실행합니다(`https://trigger.macrodroid.com/<deviceId>/<identifier>`). 말로 하거나 버튼·장면·시간 예약으로 TV 켜기/끄기·유튜브·조명·난방을 시키면 링콩 릴레이와 나란히 매크로 신호가 나가고, `toggle`처럼 결과가 달라질 수 있는 동작은 부르지 않습니다. 제어판의 **📱 매크로드로이드 연동** 카드에서 Device ID를 넣고 매크로 이름을 바꾸거나 줄마다 **테스트 쏘기**로 확인하며, 폰에서 홈허브로 알림을 보내는 역방향은 토큰(`X-Macrodroid-Secret`)이 맞을 때만 받습니다. Device ID·토큰은 `data/macrodroid.json`에만 저장되고 화면에는 `••••••abcd`로만 보이며, 발신 주소는 위 형식만 만들어지도록 두 번 검사합니다(임의 URL·사설 IP 차단). 폰을 바꿀 때는 MacroDroid의 Export/Import Device ID로 주소를 그대로 옮길 수 있습니다. (`lib/macrodroid.mjs`, `GET·POST /api/macrodroid/config`, `POST /api/macrodroid/test`, `POST /api/macrodroid/event`)

- **몬치치 거실 무대** — 상단 바의 작은 `몬치치` 버튼으로 `/monchhichi-homehub/`에 들어가면 거실이 화면 전체로 펼쳐지고, 실제 몬치치 사진이 세탁기·건조기·아기 침대·TV·에어컨 사이를 오가며 집안일을 합니다. 세탁기·건조기 운전이 끝나면(`/api/thinq/events`) 빨래를 꺼내고 개는 장면을, 수유 시간이 되면(`/api/status`의 `timerAlerts`) 분유 주는 장면을 저절로 연출하고, 아래 단추로 실제 기기를 조작합니다(TV `thinqapp`, 에어컨·세탁기·건조기 `thinq`). 서버는 `monchhichi-homehub/` 폴더만 허용 확장자로 내보내고(`..` 탈출·README는 404), 루트 화면·타이머·ThinQ·「금콩아」 호출은 그대로입니다.

- **「금콩아」 상시 호출** — 마이크를 누르지 않아도 **"금콩아"**라고 부르면 **"네, 말씀하세요"**로 답하고 이어지는 명령을 바로 실행합니다. 호출어 판별은 `lib/wake.mjs`(순수 함수, `node --test`)가 맡고, 화면(`app.js`의 `Wake`)은 Web Speech API와 브라우저 정책(첫 터치 전 마이크 금지, TTS 에코, 탭 전환)만 다룹니다. `금콩·금공아·금공·김콩아·김콩·근콩아·근콩·긍콩아·금코아·금통아·콩아·하이 금콩·오케이 금콩·금콩이야·금 콩 아` 같은 오인식·띄어쓰기를 알아듣고, `금콩아 거실 에어컨 꺼줘`처럼 한 번에 말해도 됩니다. 문장 맨 앞에서만 찾아 `금고 열어줘`·`금공사`·`콩나물`·"몬치치한테 금콩아라고 말해"에는 반응하지 않습니다. 대기 화면에는 브라우저가 실제로 받아쓴 **"들린 글자"** 1줄이 작게 붙어(제어판 토글, `localStorage` `homehub.heard`) 무엇으로 들리는지 바로 확인할 수 있습니다. 제어판 토글(기본 켜짐, `localStorage` `homehub.wake`)·대기 화면 상태 배지로 켜고 끄며, 홈허브가 말하는 동안에는 인식을 끊어 내 목소리를 다시 듣지 않고, 직접 마이크 버튼·탭 전환과도 부딪히지 않습니다. 서버는 같은 파일을 `/lib/wake.mjs`로 내보내 화면과 테스트가 한 규칙을 씁니다.

- **음성 2단계 — 명령 목소리를 Gemini에 직통** — 평소 호출어 대기는 브라우저 무료 인식(0원)이고, "네, 말씀하세요"가 끝난 뒤 **명령만** 3~5초 녹음(말이 끝나면 1.1초 무음에 일찍 멈춤, Chrome `audio/webm`·iOS Safari `audio/mp4`)해 `POST /api/voice-audio`로 보냅니다. 서버는 `GEMINI_API_KEY`가 있으면 `inlineData`로 소리를 넘겨 **전사 + 의도 파악**을 한 번에 받고, 정해진 가전·일정·타이머 명령은 기존 파서·실행기가 그대로 실행합니다(위험 동작 규칙 포함). 키가 없거나 `MediaRecorder` 미지원·마이크 실패·오프라인이면 녹음하지 않고 예전 브라우저 인식 + `/api/voice`로 조용히 폴백합니다. 오디오는 저장하지 않으며 형식(MIME)·크기(기본 4MB)를 서버에서 먼저 검사합니다. (`app.js`의 `VoiceAudio`, `lib/ai-chat.mjs`의 `understandAudio`, `POST /api/voice-audio`, `GET /api/config`의 `voice.audio`)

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
- **D-day 위젯·오늘 일정 + 이번 주 일정** — 대기 화면에서 바로 추가·수정·삭제. 처음 켜면 「금콩이 만나는 날」(`2027-05-31`)이 기본 D-day로 담기고(이미 저장한 D-day는 덮어쓰지 않음), 오늘 카드 아래에 오늘 포함 앞으로 7일(D+0~D+6) 일정이 `내일`·`12/13(일)` 날짜 배지로 이어집니다. 서버(`data/state.json`)에 저장되어 재시작해도 남고, D-day 라벨은 홈허브 시간대 기준으로 계산합니다.
- **디지털 액자 사진** — 여러 장 한 번에 올리기(긴 변 1600px로 줄여 업로드)·넘기기·숨김·삭제, 넘기는 간격 10~30초 선택. 서버는 `data/frame-photos/`에만 0600으로 저장하고 파일 이름을 직접 만들어 경로 순회를 막습니다. 매직 바이트로 JPG·PNG·WebP만 받고(5MB·60장 제한), 413/415/403 규칙도 그대로입니다. 예전 `data/frame/` 사진은 서버가 뜰 때 옮겨 이어 씁니다.
- **사파리 백그라운드 대응** — 타이머는 `startedAt`·`lastRecordedAt`에서 매번 다시 계산하고, `visibilitychange`·`pageshow`·`focus`로 돌아올 때 `GET /api/status`·`/api/standby`와 즉시 맞춥니다. 슬라이드쇼·알림도 복귀 시 바로 다시 잡습니다.
- **새 몬치치** — 받은 원본을 `assets/monchhichi.png`로 교체하고, 미니 거실에 자연스럽게 앉히려고 흰 배경만 투명하게 딴 `assets/monchhichi-cutout.png`를 함께 넣었습니다(원본은 그대로 보관).
- **육아 타이머 UI** — 상단에 5개 타이머 타일. `/api/timers`를 30초마다 동기화하고 1초마다 남은 시간·경과를 다시 계산합니다. 시작/멈춤·계속, 기록(수유량 ml 칩+메모 시트), 리셋(오터치 방지 2단계). 임박·도착·초과는 색과 말풍선·TTS로 알립니다.
- **한국어 음성 인식 + TTS** — 마이크(ko-KR Web Speech) → `POST /api/voice` → 응답 `speech`를 몬치치 말풍선과 `speechSynthesis`로 읽어 줍니다. 음소거 토글, HTTPS/미지원 환경은 텍스트 입력 폴백.
- **링콩 pending 표시** — 차량·에이전트 명령이 큐에 들어가면 카드가 바로 되돌아가지 않고 `링콩 대기 중`으로 유지되며, `/api/status`와 오피스 알림으로 결과를 감지해 확정 상태로 바꿉니다.
- **육아 타이머** — 수유·수면·기저귀·목욕·이유식. 시작·일시정지·리셋·기록, `nextDueAt`과 임박/도착/초과 알림, `data/state.json` 영속화. (`/api/timers`, `/api/timers/:id/start|pause|reset|log`, `/api/timers/alerts`)
- **음성 명령** — `POST /api/voice { text }` 한 번으로 파싱+실행, 몬치치 TTS용 `speech` 반환. 웹 브라우저 Web Speech(`ko-KR`)와 링콩 「금콩아」가 같은 규격을 씁니다.
- **하이브리드 AI 대화(Gemini · OpenAI 폴백)** — 정해진 명령(가전·타이머·일정·예약·모드)은 기존 파서·실행기가 그대로 처리해 **외부 AI 호출 0회(0원)**. 파서가 못 알아들은 자유 질문(`"오늘 비 오는데 아기랑 뭐 할까?"`)만 `HOMEHUB_GEMINI_API_KEY`(또는 `GEMINI_API_KEY`)·`HOMEHUB_OPENAI_API_KEY`(또는 `OPENAI_API_KEY`)가 있을 때 Gemini(`gemini-3.5-flash-lite`)/OpenAI(`gpt-4o-mini`)에 묻고, 대구 날씨·오늘 일정 제목·켜진 가전·육아 타이머 요약을 곁들여 **1~3문장 한국어 답**을 `speech`로 돌려줍니다(`usedAi: true`). AI의 답은 말일 뿐이라 어떤 기기도 실행하지 않으며(가스밸브·차량 등 위험 동작 금지), 키 미설정·429·5xx·8초 초과면 기존 "못 알아들었어요" 안내로 매끄럽게 폴백합니다. 키는 응답·로그에 나가지 않고 `/api/config`·`/api/status`는 `{ configured, provider, model }`만 알립니다. (`lib/ai-chat.mjs`)
- **Home Assistant 연동** — `HA_BASE_URL`·`HA_TOKEN`이 있으면 `GET /api/ha/health`·`GET /api/ha/devices`·`POST /api/ha/control`로 연결 확인·기기 카드(도메인별)·제어를 제공합니다. HA가 연결됐을 때만 하이브리드 AI 프롬프트에 짧은 HA·홈브레인 기기 목록을 함께 넣어 AI가 `homebrain`·`ha` 동작을 고르고, 서버가 목록·허용 목록·범위를 검증한 뒤 실행합니다. 설정 전에는 화면에 `설정 전` 안내만 보이고 기존 동작은 그대로입니다. (`lib/ha.mjs`·`lib/ha-router.mjs`)
- **링콩 릴레이** — 홈브레인·이마주·노크타운·현대차 명령을 큐에 넣고, NORR 방(`@링콩 [HOMEHUB_CMD] …`) 또는 `/api/relay/pending`·`/api/relay/result`로 주고받습니다.
- **ThinQ 앱 기기 릴레이** — 공식 API에 없는 TV·조명·난방·환기·가스밸브는 `route: "thinqapp"`으로 큐에 넣고, 폰의 링콩(v4.4.4)이 `params.text` 지시문대로 LG ThinQ 앱을 열어 그 기기 이름을 누릅니다. HA를 연결하지 않았을 때 `ha`의 조명·TV도 이 길로 갑니다. 가스밸브 열기는 서버가 400으로 막습니다.
- **몬치치** — `/api/mascot`과 `monchhichi-responses.json`(타이머 알림 대사 포함).
- **정적 서빙** — `/` → `index.html`, `/style.css`, `/app.js`, `/assets/*`. 서버 코드·상태 파일은 노출하지 않습니다.

### 환경변수 (필요한 것만)

```bash
PORT=8787 HA_BASE_URL=http://homeassistant.local:8123 HA_TOKEN=... node server.mjs
# LG ThinQ Connect 공식 API — PAT만 있으면 실제 가전 조회·제어 (connect-pat.lgthinq.com에서 발급)
THINQ_TOKEN=thinqpat_... node server.mjs
# 타임트리 연동 (설정은 제어판에서 저장하거나 아래 환경변수로 위치를 바꿈)
TIMETREE_SYNC_ON_START=1 TIMETREE_TIMEOUT_MS=12000 node server.mjs
# API 인증 — 화면/쓰기 키와 릴레이 키는 분리해서 둘 다 설정 (값은 서버 환경에만)
# HOMEHUB_API_KEY를 설정하면 태블릿·폰에서 처음 한 번 같은 값을 입력한다(localStorage 보관).
# HOMEHUB_RELAY_KEY가 없으면 릴레이 API는 401로 닫힌다. HOMEHUB_API_KEY가 없으면 API가 열린 채로 시작 로그에 경고가 남는다.
HOMEHUB_API_KEY=... HOMEHUB_RELAY_KEY=... node server.mjs
# 링콩 릴레이
NORR_URL=https://... NORR_ROOM=... NORR_KEY=... HOMEHUB_RELAY_KEY=... node server.mjs
# 시간 예약(루틴) — 기본 30초마다 확인, 예약 시각이 지난 뒤 2분까지는 실행
# HOMEHUB_ROUTINE_TICK_MS=30000 HOMEHUB_ROUTINE_GRACE_MS=120000
# LG TV — 켜기(WOL)와 webOS 직접 제어(끄기·볼륨·앱)
TV_MAC=AA:BB:CC:DD:EE:FF TV_IP=192.168.0.x node server.mjs
# TV 화면에서 "허용"을 누른 뒤 받은 페어링 키(비밀값 — .env에만)
TV_WEBOS_KEY=... node server.mjs
# 아이패드 충전 컷 — 80% 이상 끄기 · 30% 이하 켜기, 플러그는 홈브레인 콘센트(거실 2번)
IPAD_CHARGE_PLUG=homebrain IPAD_CHARGE_PLUG_ROOM=living IPAD_CHARGE_PLUG_UNIT=2 node server.mjs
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
# 2단계 음성 명령 — 호출어 뒤 명령만 Gemini로 (GEMINI_API_KEY가 있을 때만 화면이 녹음)
# HOMEHUB_VOICE_AUDIO_MAX_KB=4096 HOMEHUB_VOICE_AUDIO_TIMEOUT_MS=15000 HOMEHUB_VOICE_AUDIO_MAX_SECONDS=5
# 다산지앤지 홈브레인 — 조명·콘센트·난방 직접 제어 (아이디·비밀번호·단지 코드는 .env에만)
# HOMEBRAIN_ACCOUNT=... HOMEBRAIN_PASSWORD=... HOMEBRAIN_APT_NUM=... node server.mjs
# 비밀번호 대신 미리 만든 SHA-256 hex를 쓰려면 HOMEBRAIN_PASSWORD_SHA256=...
# 동·호수를 함께 보내야 하는 단지만 HOMEBRAIN_DONG=... HOMEBRAIN_HO=...
```

전체 목록은 [`docs/API.md`](docs/API.md) 14절(홈브레인은 18절) 참고. 비밀값은 `.env`(커밋 금지)나 실행 환경에만 둡니다.

### 테스트

```bash
node --test test/*.test.mjs
```

상태·명령·타이머·음성·AI 대화(Gemini/OpenAI 폴백)·릴레이·영속화·보안·대기 화면(D-day·일정·사진·액자 모드)·이번 주 7일 일정·타임트리 연동(SSRF 방어·캘린더 정리·양방향 쓰기 포함)·몬치치 거실 무대(서빙·path traversal·실제 API 연동)·음성 2단계(호출어 유사 발음·들린 글자·오디오 전사)·TV(WOL·webOS·릴레이 폴백)·아이패드 충전 컷(80%/30% 규칙·어댑터·이력)·프론트 검사 **487개 테스트**. 실제 HTTP 서버를 임의 포트로 띄워 확인하고, 프론트는 가짜 DOM 하네스로 `app.js`를 실제로 실행합니다.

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

## 배포 (오라클 VM)

거실 홈허브를 오라클 VM(`168.110.12.217`)에 올려 `https://home.168-110-12-217.sslip.io` 로 띄우는 원클릭 스크립트가 있습니다.

```bash
bash scripts/deploy-oracle.sh --dry-run   # 먼저 미리 보기(변경 없음)
sudo bash scripts/deploy-oracle.sh        # 코드 pull → env·systemd·Caddy → 상태 확인
```

- `scripts/deploy-oracle.sh` — 클론·갱신, `/etc/homehub/homehub.env`(0600, `HOMEHUB_RELAY_KEY` 자동 생성·기존 키 유지), `homehub.service` 설치, Caddy 블록 안전 추가, `/api/health` 확인
- `deploy/homehub.service`, `deploy/Caddyfile.snippet` — systemd·Caddy 템플릿 (1GB VM 메모리 상한 180M)
- 자세한 실행법·문제 해결: [`docs/oracle-deploy.md`](docs/oracle-deploy.md)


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
| 타이머 리셋 규칙(0:00·예정 알림까지 지움) | `lib/timers.mjs` 의 `resetTimer()`, `app.js` 의 `resetTimerNow()`·`timerView()` |
| 오늘의 실행 기록(타임라인·요약 표) | `lib/today-timeline.mjs`(서버 계산), `app.js` 의 `localTodayTimeline()`·`renderTodayTimeline()`, `index.html` 의 `#baby-daylog`, `style.css` 의 `.daylog-*` |
| 타이머 타일 생김새·색·1열/2열/5열 | `style.css` 의 `.timer-*`, `.baby`, 반응형 `@media` |
| 음성 인식 언어·TTS 속도·음소거 | `app.js` 의 `initVoice()`, `TTS` |
| 기기 목록·표시 이름·아이콘 | `app.js` 의 `lightCard()`, `tvCard()`, `acCard()`, `washerCard()`, `pcCard()`, `carCard()` |
| 에이전트 3종 이름·설명 | `app.js` 의 `AGENTS` |
| 빠른 모드 5종 동작 | `app.js` 의 `SCENES` |
| 색·간격·둥근 모서리 | `style.css` 의 `:root` 변수 |
| 마스코트 이미지 | `assets/monchhichi.png` (받은 원본) · `assets/monchhichi-cutout.png` (기본·터치 반응용 투명 배경) · `assets/poses/monchhichi-*.png` (시간대·날씨 포즈 9장, 없거나 깨지면 기본 컷아웃 → 인라인 SVG로 자동 대체) |

## 검증

- `node --test test/*.test.mjs` **341개 통과** (기존 323 + 리셋 회귀 9 + 오늘 타임라인 6 + 프론트 리셋/되돌리기/그래프 3)
- 타이머 리셋 회귀: 기록·시작이 있던 타이머를 한 번 눌러 리셋하면 `running=false`·`elapsedMs=0`·`startedAt=null`·`lastRecordedAt=null`이 되고, 재조회·서버 재시작 뒤에도 `00:00` 정지로 남으며 초과/예정 알림이 다시 뜨지 않음, 되돌리기로 복구, 기록 남기고 리셋(`record`)은 예정 재계산, 오늘 기록은 보존 — 검사 통과
- 오늘의 실행 기록: `Asia/Seoul` 자정 축, 어제 기록 제외, 순간 기록(점)·길이 기록(막대)·진행 중 막대, 예약 실행 행, `/api/baby`·`/api/timers` 응답 반영, 리셋 뒤에도 그래프 유지 — 검사 통과
- 프론트 리셋: `timer:reset`을 **한 번** 누르면 데모 모드에서 바로 `00:00`·대기·알림 없음이 되고 `방금 취소`가 켜지는지 검사 통과
- Chromium(아이패드 가로 1024×768·폴드7 390×844)에서 타이머 시작 → 리셋 한 번 → `00:00`·알림 없음·새로고침 후 유지, 오늘 그래프/표 렌더·가로 넘침 없음 확인
- 타임트리 쓰기: `+ 추가`·음성이 종일 스키마(`all_day`·UTC 자정 `start_at=end_at`·`attendees`·`label_id`)로 POST, 기본 대상 달력=1번, 설정한 달력·라벨 반영, CSRF 422 재시도, 401 시 재연결 필요+로컬 보존, 연동 꺼짐이면 바깥 요청 없음, 다음 동기화와 중복 없음, 음성 날짜·이름 분리 검사 통과
- 타임트리: ICS 파싱(종일·UTC·여러 날·RRULE/EXDATE), ICS 주소·업로드 동기화, 수동 일정 보존·추가/수정/삭제 반영, 세션 모드(청크 이어받기·캘린더 선택), 세션 만료 시 `재연결 필요`·캐시 유지, 설정 검증 400, 403/413/415, 쿠키·ICS 주소 마스킹, 대기 화면 TimeTree 배지 검사 통과
- SSRF: 루프백·사설·링크로컬·IPv4 매핑 IPv6·10진수 표기·다른 프로토콜 400, DNS가 사설 IP로 풀리면 요청 안 함, 리다이렉트 매 홉 검사·3홉 제한·정상 리다이렉트 추적 검사 통과
- 캘린더 정리: 선택 해제·연동 끔·session→ics 전환 시 그 캘린더 일정 즉시 삭제(재기동 후에도 유지), 수동 일정 보존, 빈 목록=전체 유지 검사 통과
- 대기 화면: D-day·일정·사진 API와 사진 업로드 보안(415·413·403·경로 순회), 가짜 DOM에서 액자↔제어판 전환·타이머 요약·사진 슬라이드쇼·복귀 동기화, 이번 주 7일 일정 경계(D+0~D+6, D+7 제외)·날짜 배지 검사 통과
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
- `HOMEHUB_API_KEY`를 설정하면 `/api/*` 전체(공개 `GET /api/health`, 릴레이·NORR·매크로 이벤트처럼 자기 인증이 있는 라우트 제외)가 `X-Homehub-Key` 헤더 또는 인증 쿠키를 요구합니다. 사진·TTS처럼 헤더를 못 붙이는 요청은 헤더 인증 성공 시 내려주는 HttpOnly 쿠키(HMAC 파생값, 30일)로 이어집니다. 키 비교는 `timingSafeEqual`, 같은 IP에서 1분에 10번 틀리면 잠깐 429입니다.
- 릴레이 API는 `HOMEHUB_RELAY_KEY`가 없으면 401로 닫힙니다(fail-closed). NORR 수신도 방 키·릴레이 키가 둘 다 없으면 401입니다.
- 집 밖에 노출할 때는 리버스 프록시 인증(또는 VPN) 뒤에 두세요. LAN 평문 HTTP에서는 키가 그대로 오가므로, 외부 노출 시 HTTPS가 필요합니다.
