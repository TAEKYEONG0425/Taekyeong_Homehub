# 몬치치 2D 거실 무대 — 홈허브 거실 화면

몬치치가 직접 움직이는 2D 거실 무대. 홈허브 서버(`Taekyeong_Homehub`)가 `/monchhichi-homehub/`로
그대로 내보내고, 무대는 같은 서버의 API에 붙어 실제 집 상태로 움직인다.

- 빌드 도구 없음: `index.html` + `app.js` + `style.css` (+ `assets/motions/`)
- 여는 곳: `http(s)://<허브 주소>/monchhichi-homehub/` (끝 슬래시까지 — 상대 경로가 무대 폴더 안에서 풀린다)
- 홈허브 화면(루트 `/`)은 그대로다. 상단 바의 작은 `몬치치` 단추로 이 무대에 오고, 무대 왼쪽 위 `← 홈허브`로 돌아온다.

## 캐릭터 이미지 — 실제 몬치치 사진

`assets/motions/`의 PNG는 저장소 원본을 캐릭터 경계로 잘라 640px 높이로 줄인 사본이다.
파일명만 같은 이름으로 바꿔 넣으면 무대에 바로 반영된다.

| 무대 파일 | 원본 | 쓰는 장면 |
|---|---|---|
| `idle.png` | `assets/monchhichi-cutout.png` | 대기 |
| `washer.png` | `assets/poses/monchhichi-workout.png` | 세탁기 종료 — 빨래 꺼내기 |
| `dryer.png` | `assets/poses/monchhichi-read.png` | 건조기 종료 — 빨래 개기 |
| `baby.png` | `assets/poses/monchhichi-lunch.png` | 아기 수유·이유식 |
| `tv.png` | `assets/poses/monchhichi-relax.png` | TV 조작 |
| `ac.png` | `assets/poses/monchhichi-water.png` | 에어컨 바람 |

원본 포즈가 6종이 아니라서 "빨래 꺼내기"처럼 전용 포즈가 없는 장면은 가장 가까운 자세를 쓴다
(운동하는 자세 → 빨래를 드는 모습, 책 읽는 자세 → 빨래를 개는 모습). PNG가 없거나 못 읽으면
얼굴 없는 중립 도형만 보인다 — 그림을 대신 그리지 않는다.

`motions.json`은 모션 팩 매니페스트다. 각 모션의 `image`가 위 PNG를 가리키고,
`steps`는 `{ at, pose, image?, text, ms, show?, hide? }` 형태다.

- `at`: `washer` / `dryer` / `crib` / `tv` / `ac` / `center` — 몬치치가 이동할 위치
- `pose`: `idle` / `busy` / `happy`
- `show` / `hide`: 바구니·개어진 빨래·분유·리모컨 같은 소품 표시/숨김

새 모션은 이 파일에 항목을 추가하면 등록된다(내장 목록에 같은 id가 있으면 내장이 이긴다).

## 실제 서버 API 연동

| API | 무대에서 하는 일 |
|---|---|
| `GET /api/status` | 30초마다. `devices.tv.on`·`devices.ac.on/temp/mode`·`devices.washer.status/progress`로 TV·에어컨·세탁기를 그리고, `baby`로 베이비 몬치치 문구를, `timerAlerts`로 수유 시간을 본다 |
| `GET /api/thinq` | 30초마다. `cards[]`에서 `kind: 'washer'`·`kind: 'dryer'`를 찾아 실제 ThinQ 상태 문구(`stateText`)와 `summary.finished`(완료)를 문에 반영한다. ThinQ 토큰이 없으면 "ThinQ 미연결"로 정직하게 적는다 |
| `GET /api/thinq/events` | 10초마다. `events[]`의 `kind: 'washer'/'dryer'` 완료 알림으로 세탁기·건조기 장면을 연출한다. 같은 알림은 id로 한 번만(브라우저에 기억), 30분이 지난 알림은 다시 연출하지 않는다 |
| `POST /api/command` | 실제 기기 제어. `{route,target,action,params}` 규격 그대로 보낸다 — TV `thinqapp:tv toggle`, 에어컨 `thinq:climate.living_aircon turn_on/turn_off`, 세탁기·건조기 `thinq:sensor.living_washer/dryer start` |
| `POST /api/voice` | "몬치치에게 말 걸기" → 응답의 `speech`를 화면에 쓰고 읽어 준다 |
| `POST /api/tts` | 그 대답을 소리로. 서버 음성이 꺼져 있거나 실패하면 브라우저 음성으로 내려간다 |

서버에 닿지 않으면 화면 아래 상태 줄에 "서버에 닿지 않아요 — 화면 연출만 돼요"라고만 적고,
장면 버튼은 그대로 돌아간다. 응답에 없는 값을 지어내지 않는다.

## 장면 4종

| # | 장면 | 트리거 | 몬치치 모션 |
|---|------|--------|-------------|
| 1 | 세탁기 종료 | `/api/thinq/events` · `kind: washer` | 세탁기에서 빨래 꺼내 건조기에 넣기 |
| 2 | 건조기 종료 | `/api/thinq/events` · `kind: dryer` | 빨래 개기 + 완료 알림 |
| 3 | 아기 수유·이유식 | `/api/status` · `timerAlerts` 수유 `due`/`overdue` | 베이비 몬치치에게 분유 먹이기 |
| 4 | TV · 에어컨 | `/api/command` 성공(릴레이 대기 아님) | 리모컨으로 켜고 바람 쐬기 |

아래 단추 두 줄: 위는 **장면 연출**(언제든 눌러 보기), 아래는 **실제 기기 조작**이다.
조작 결과는 서버가 보낸 문구를 그대로 띄운다 — TV는 폰(링콩)이 LG ThinQ 앱을 눌러야 해서
"폰이 실행하면 알려 줄게요"처럼 대기 상태로 돌아올 수 있다.

## 서버 쪽 연결(정적 서빙)

`lib/app.mjs`의 `stageFile()`이 `/monchhichi-homehub/` 아래만, 허용 확장자(`.html .css .js .json .png .webp .jpg .svg .ico .mp3 .wav .woff2`)만 내보낸다.
`..`로 폴더를 벗어나는 주소는 404이고, `README.md`는 열리지 않는다.
`/monchhichi-homehub`(끝 슬래시 없음)는 `/monchhichi-homehub/`로 302 이동한다.
