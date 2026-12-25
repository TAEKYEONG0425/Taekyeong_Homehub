# 홈허브 백엔드 연동 계약

프론트엔드(`app.js`)가 기대하는 최소 API입니다. 인증(방 열쇠·API 키)은 **백엔드가 붙입니다.** 프론트엔드에는 비밀값이 없습니다.

공통: JSON, `Content-Type: application/json` 요청 시. 실패는 HTTP 4xx/5xx 또는 `{"ok": false, "message": "..."}`.

### 요청 보안 규칙

- 상태를 바꾸는 요청(POST 등)은 `Content-Type`에 `application/json`이 있어야 합니다. 아니면 `415 { "ok": false, "message": "..." }`.
  예외는 사진 업로드(`POST /api/photos`) 하나로, `image/jpeg` · `image/png` · `image/webp` 원본 바이트를 받습니다. 이 경로도 출처(`Origin`/`Sec-Fetch-Site`) 검사는 똑같이 하고, 파일 내용(매직 바이트)이 진짜 사진일 때만 저장합니다.
- JSON 본문은 200KB까지입니다. 넘으면 연결을 끊지 않고 `413 { "ok": false, "message": "요청이 너무 커요. (최대 200KB)" }`를 돌려줍니다. 사진은 별도 한도(기본 5MB, `HOMEHUB_PHOTO_MAX_KB`)입니다.
- 교차 출처 POST는 막습니다. `Sec-Fetch-Site: cross-site`이거나 `Origin`이 허용 목록·같은 호스트가 아니면 `403`.
- CORS에 `Access-Control-Allow-Origin: *`를 쓰지 않습니다. `ALLOWED_ORIGINS`에 적은 출처와, `Host` 헤더와 같은 호스트의 `Origin`만 그 값을 그대로 돌려줍니다.
- `Origin`이 없는 curl·스크립트와 `Sec-Fetch-Site`가 `same-origin`/`same-site`/`none`인 요청은 허용합니다.

---

## 1. `GET /api/status`

연결 확인 + 초기 상태 동기화. 60초마다 다시 호출합니다.

```json
{
  "ok": true,
  "devices": {
    "light":  { "on": true, "brightness": 70 },
    "tv":     { "on": true, "volume": 18, "muted": false, "input": "HDMI 1" },
    "ac":     { "on": false, "temp": 24, "mode": "냉방" },
    "washer": { "status": "running", "progress": 35 },
    "pc":     { "status": "off" },
    "car":    { "engine": false, "locked": true, "climate": false, "temp": 22 },
    "app":    { "light.bedroom2": { "on": true }, "heat.living": { "on": false }, "gas": { "on": false } }
  },
  "appDevices": [
    { "id": "light.bedroom2", "label": "침실2 조명", "kind": "light", "names": ["침실2 일반조명"], "state": { "on": true } }
  ],
  "agents": {
    "homebrain": { "online": true, "last": "23:40 호출" },
    "imaju":     { "online": true },
    "nocktown":  { "online": true }
  },
  "weather": {
    "place": "대구", "temp": 3, "cond": "맑음", "icon": "clear", "dust": "보통"
  },
  "ai": { "configured": true, "provider": "gemini", "model": "gemini-3.5-flash-lite" },
  "office": {
    "messages": [
      { "text": "현관 센서 배터리 교체 필요", "time": "22:10" }
    ]
  }
}
```

- 모든 필드는 선택입니다. 없는 값은 프론트엔드 기본값/직전 값 유지.
- `washer.status`: `idle` | `running` | `paused` | `done`
- `pc.status`: `off` | `booting` | `online`
- `weather.icon`: `clear` | `partly` | `cloudy` | `rain` | `snow` (없으면 `cond` 한글 문구로 추론)
- `office.messages`는 문자열 배열도 허용합니다.
- `devices.app`·`appDevices`는 ThinQ 앱에만 있는 기기(TV·조명·난방·환기·가스밸브)의 **마지막 확인된** 상태입니다. 링콩이 결과를 보내기 전에는 바뀌지 않습니다.
- `ai`는 하이브리드 AI 대화 설정 상태입니다. **키 값은 절대 나가지 않고** `configured`(키가 있는지) · `provider`(`gemini` \| `openai` \| `null`) · `model`만 담깁니다. `/api/config`의 `ai`도 같은 모양입니다.

## 2. `POST /api/command`

카드 조작·음성 명령·씬 실행이 모두 이곳으로 나갑니다.

```json
{
  "route": "ha",
  "target": "light.living_room",
  "action": "turn_on",
  "params": { "brightness_pct": 70 }
}
```

응답(선택):

```json
{ "ok": true, "message": "거실 조명을 켰어요", "devices": { "light": { "on": true, "brightness": 70 } } }
```

`devices`(또는 `state`)를 돌려주면 화면이 그 값으로 보정됩니다.

- 정해진 명령의 응답에는 `usedAi: false`가 늘 붙습니다 — 외부 AI를 부르지 않았다는 표시입니다.

### route 별 요청

| route | target | action | params |
| --- | --- | --- | --- |
| `ha` | `light.living_room` | `turn_on` / `turn_off` | `brightness_pct` 0–100 |
| `ha` | `media_player.living_tv` | `turn_on` / `turn_off` | – |
| `ha` | `media_player.living_tv` | `volume_set` | `volume_level` 0–1, `muted` |
| `ha` | `media_player.living_tv` | `volume_mute` | `muted` |
| `ha` | `media_player.living_tv` | `select_source` | `source` (`HDMI 1`, `HDMI 2`, `Netflix`, `YouTube`) |
| `thinq` | `climate.living_aircon` | `turn_on` / `turn_off` | `temperature`, `mode` |
| `thinq` | `climate.living_aircon` | `set_temperature` | `temperature` 16–30 |
| `thinq` | `climate.living_aircon` | `set_hvac_mode` | `mode` (`냉방`/`제습`/`송풍`/`자동`) |
| `thinq` | `sensor.living_washer` | `start` / `pause` | `course`(코스 이름·값, 없으면 지금 코스로 START) |
| `wol` | `switch.desk_pc` | `wake` | – |
| `wol` | `tv` (`media_player.living_tv`·`tv_on` 등) | `wake` / `turn_on` | – (TV_MAC이 있으면 매직 패킷 전송) |
| `webos` (별칭 `tv`) | `tv` (`media_player.living_tv`·`tv_on`·`tv_off` 등) | `turn_off` · `volume_set` · `volume_step` · `volume_mute` · `select_source` · `launch_app` (`tv_off`·`tv_volume`·`tv_app`도 같은 뜻) | `volume`(0~100) / `volume_level`(0~1) · `delta` · `muted` · `source`(`HDMI 1`·`Netflix`·`YouTube`) · `app`(`netflix`·`youtube`·`disney`·`wavve`·`tving`·`watcha`·`coupang`·`browser` 또는 webOS 앱 id) · `ssap`(앱 id 직접 지정) |
| `agent` | `vehicle.primary` | `engine_start` / `engine_stop` | – |
| `agent` | `vehicle.primary` | `climate_on` / `climate_off` | `temperature` |
| `agent` | `vehicle.primary` | `lock` / `unlock` | – |
| `agent` | `homebrain` / `imaju` / `nocktown` | `call` / `status` | – |
| `thinqapp` | `tv` · `light.living` / `light.bedroom1`~`3` · `heat.living` / `heat.bedroom1`~`3` · `vent` · `gas` | `turn_on` / `turn_off` (`gas`는 `turn_off`만) | TV만 `volume_set`·`volume_step`·`volume_mute`·`select_source`, 조명은 `brightness_pct` |
| `homebrain` | `homebrain.light.living` · `homebrain.light.bedroom1`~`3` · `homebrain.socket.<방>` · `homebrain.heating.<방>` (방은 `living`/`bedroom1`~`3`/`room_num`) | 조명·콘센트 `turn_on` / `turn_off` / `toggle`, 난방 `turn_on` / `turn_off` / `set_temperature` / `set_mode` | `unit`(유닛 번호 — 콘센트·조명 칸), 난방 `temperature` 5–40℃, `mode`(`off`·`heating`·`away`·`timer`·`schedule`·`hotwater`·`locked`) |
| `scene` | – | – | `scene`: `living` / `bedroom` / `entry` / `away` / `car` |
| `system` | `weather` | `get` | – |
| `system` | `clock` | `now` / `today` | – (서버 시계 `Asia/Seoul`, 외부 API·AI 0회) |

씬(`scene`)은 백엔드가 기기 그룹으로 확장하는 것을 전제로 합니다. 프론트엔드도 미리 로컬 상태를 맞춰 두지만, 최종 권위는 백엔드 응답입니다.

- 프론트엔드(`app.js`)는 씬을 `{ "route": "scene", "scene": "living", "params": {} }` 처럼 `target` 없이 보냅니다. 백엔드는 `scene`(최상위)과 `params.scene` 둘 다 받습니다.
- 에이전트 호출은 `{ "route": "agent", "agent": "homebrain", "action": "call" }` 처럼 `target` 대신 `agent` 필드로 올 수 있습니다. 백엔드는 `agent`를 `homebrain`/`imaju`/`nocktown`/`vehicle.primary`로 해석합니다.
- `ha`의 TV는 `toggle`도 받습니다.
- 세탁기 `pause`는 이미 멈춰 있어도 `ok: true`로 답합니다(프론트가 데모 모드로 내려가지 않도록).
- 씬 확장: `sleep`(취침 — 불·TV·에어컨 모두 끄기)을 추가로 지원합니다. 음성 "취침""잘 자"가 씁니다.
- **HA를 연결하지 않았을 때** `ha`의 `light.living_room`·`media_player.living_tv`는 가상 상태를 바꾸지 않고 `thinqapp`(`light.living`·`tv`)으로 넘어갑니다 — 응답에 `pending: true`와 `commandId`가 오고, 실제 상태는 링콩이 결과를 보내야 바뀝니다. (`docs/API.md` 8-C)
- **TV 켜기**는 `TV_MAC`이 있으면 HA 유무와 상관없이 WOL로 실제 전원을 켭니다(`route: ha, target: media_player.living_tv, action: turn_on`도 같은 길).
- **TV 끄기·볼륨·앱**은 순서가 있습니다. ① `TV_IP` + `TV_WEBOS_KEY`(페어링 키)가 있으면 webOS로 **직접** 보내고 응답에 `transport: "webos"`가 붙습니다. ② 없거나 실패하면 링콩 릴레이(`pending: true`, `transport: "relay"`, 실패 시 `lan.code`)로 내려갑니다. 두 길 모두 안 되면 200으로 성공했다고 하지 않습니다. (19절)

## 3. `GET /api/weather`

대구(신암동) 실시간 날씨입니다. 외부 키가 필요 없는 **Open-Meteo**(예보)와 **Open-Meteo Air Quality**(미세먼지)를
서버가 대신 불러 15~30분(기본 20분) 캐시하고, `data/weather.json`(0600)에 남겨 재시작해도 화면이 비지 않습니다.

```json
{
  "ok": true,
  "place": "대구",
  "temp": 5.2, "cond": "이슬비", "icon": "rain",
  "high": 7.7, "low": 4.8,
  "dust": "좋음", "pm10": 4.4, "pm25": 3.1, "pm10Grade": "좋음", "pm25Grade": "좋음",
  "updatedAt": "2026-12-09T17:52:55.545Z", "source": "live", "stale": false
}
```

- `icon`: `clear` · `partly` · `cloudy` · `rain` · `snow` (WMO 코드를 화면 아이콘으로 옮긴 값).
- `dust`: 미세먼지·초미세먼지 중 **더 나쁜 쪽** 등급(`좋음`·`보통`·`나쁨`·`매우나쁨`). 각각의 등급은 `pm10Grade`·`pm25Grade`.
- `source`: `live`(방금 받은 실시간) · `cache`(마지막 값) · `env`(직접 지정) · `default`(값 없음).
- `stale: true`면 통신이 막혀 마지막 값을 보여 주는 중이라는 뜻입니다(화면은 그대로 유지).
- `GET /api/weather?refresh=1`은 캐시를 건너뛰고 새로 받습니다.
- 기본 좌표는 `35.887, 128.626`. `WEATHER_LAT`·`WEATHER_LON`으로 지역을 바꾸고, `WEATHER_PLACE`로 화면 이름을 바꿉니다.
- `WEATHER_TEMP`·`WEATHER_COND`·`WEATHER_DUST` 등 값을 직접 주면 그 값을 쓰고 **통신하지 않습니다**(수동 지정).
- 캐시 시간은 `WEATHER_CACHE_TTL_MINUTES`(기본 20, 5~60분으로 자름).

## 4. `GET /api/office`

```json
{ "messages": [ { "text": "[taekyeong-homehub] 빌드 완료", "time": "23:40" } ] }
```

30초마다 호출합니다. 최근 12개만 표시합니다.

---

## 데모 모드

`/api/status` 가 응답하지 않으면 프론트엔드는 스스로 데모 모드로 전환합니다.

- 상단 배지: `데모 모드`
- 눈에 보이는 모든 조작은 로컬 상태로 즉시 반영되고, 잠시 뒤 `완료` 말풍선과 `· 데모` 토스트
- PC는 7초 뒤 온라인, 세탁기는 2초마다 2% 진행 같은 간단한 시뮬레이션 포함
- 백엔드가 살아나면 60초 주기 재확인에서 자동으로 실기기 모드로 복귀

---

# 백엔드 확장 규격 (v0.1)

기존 1~4절 계약은 그대로 두고, 육아 타이머·음성·몬치치·링콩 릴레이를 더했습니다. 모든 응답은 JSON이고, 실패는 HTTP 4xx/5xx 또는 `{ "ok": false, "message": "..." }` 입니다.

## 5. 육아 타이머

### 항목과 기본 간격

| id | label | 짧은 이름 | 아이콘 | 기본 간격 | 분량 칩(ml) |
| --- | --- | --- | --- | --- | --- |
| `feeding` | 수유 | 수유 | 🍼 | 180분 | 40·60·80·100·120·160 |
| `sleep` | 수면 | 수면 | 😴 | 150분 | – |
| `diaper` | 기저귀 | 기저귀 | 🧷 | 120분 | – |
| `solid` | 유축·이유식 | 유축 | 🥛 | 180분 | 30·50·80·100·120 |
| `bath` | 목욕 | 목욕 | 🛁 | 1440분 | – |

신생아 집에서 자주 누르는 순서(수유 → 수면 → 기저귀 → 유축·이유식 → 목욕)로 다섯 개입니다.
id는 예전 그대로라 저장된 기록과 API 호출이 그대로 살아납니다(`solid`는 원래 `이유식·유축`이었고 짧은 이름만 `유축`으로 바뀌었습니다).
`amounts`(분량 칩)는 `GET /api/config`의 `timers[].amounts`로도 내려갑니다.

간격은 `TIMER_INTERVALS="feeding=180,sleep=150"` 또는 `TIMER_FEEDING_MINUTES=180` 같은 환경변수로 바꿉니다.

### 타이머 상태 객체

```json
{
  "id": "feeding",
  "label": "수유",
  "short": "수유",
  "icon": "🍼",
  "intervalMinutes": 180,
  "running": true,
  "startedAt": "2026-12-09T02:10:00.000Z",
  "elapsedMs": 1860000,
  "lastRecordedAt": "2026-12-09T01:20:00.000Z",
  "nextDueAt": "2026-12-09T04:20:00.000Z",
  "dueInMs": 2940000,
  "status": "running",
  "undoable": true,
  "undoAction": "log",
  "undoAt": "2026-12-09T01:20:00.000Z",
  "history": [
    { "kind": "log", "at": "2026-12-09T01:20:00.000Z", "durationMs": null, "note": "분유", "amountMl": 80, "mode": "formula", "side": null, "diaper": null },
    { "kind": "start", "at": "2026-12-09T02:10:00.000Z", "durationMs": null, "note": null, "amountMl": null }
  ]
}
```

- `elapsedMs`는 돌아가는 중이면 지금까지의 시간을 더해 계산해 줍니다.
- `nextDueAt`은 `(lastRecordedAt ?? startedAt) + intervalMinutes`입니다.
- `status`: `running` | `paused` | `idle`
- `history[].kind`: `start` | `pause` | `log` | `record` | `backdate` (최근 10개를 응답, 내부로는 30개 보관)
- `history[].mode`: `breast` | `formula` | `pumped` | `null`, `side`: `left` | `right` | `null`, `diaper`: `pee` | `poop` | `both` | `null`
- `undoable`·`undoAction` — 방금 기록 한 번을 되돌릴 수 있는지. 서버를 다시 띄우면 `false`로 초기화됩니다.
- 상태는 `data/state.json`에 저장되어 서버를 다시 띄워도 이어집니다.

### 부모 요약 객체 (`baby`)

`/api/timers`·`/api/status`·`/api/standby`·`/api/baby`·`/api/voice` 응답에 함께 실립니다. '오늘'은 홈허브 시간대 자정 기준입니다.

```json
{
  "now": 1765430400000,
  "date": "2026-12-10",
  "awake": { "sleeping": false, "sinceAt": "2026-12-10T00:30:00.000Z", "awakeMs": 5400000, "text": "깬 지 1시간 30분" },
  "lastFeeding": { "at": "2026-12-09T23:50:00.000Z", "agoMs": 7800000, "amountMl": 120, "mode": "formula", "side": null, "text": "분유 120ml · 2시간 10분 전" },
  "lastSleep": { "at": "2026-12-10T00:30:00.000Z", "agoMs": 5400000, "durationMs": 5400000, "text": "09:30에 끝남 · 1시간 30분 전" },
  "lastDiaper": { "at": "2026-12-10T01:10:00.000Z", "agoMs": 1800000, "kind": "poop", "text": "대변 · 30분 전" },
  "sinceLast": { "feeding": { "at": "...", "agoMs": 7800000, "text": "2시간 10분 전" }, "sleep": { "...": "..." } },
  "today": {
    "date": "2026-12-10",
    "feeding": { "count": 4, "totalMl": 480, "formulaMl": 360, "pumpedMl": 120, "breastCount": 2, "leftCount": 1, "rightCount": 1 },
    "sleep": { "count": 3, "totalMs": 12600000, "longestMs": 7200000, "text": "모두 3시간 30분 · 3번" },
    "diaper": { "pee": 4, "poop": 2, "both": 1, "total": 7 },
    "solid": { "count": 1, "totalMl": 80 }
  },
  "summary": "깬 지 1시간 30분 · 마지막 수유 2시간 10분 전 · 오늘 분유·유축 480ml · 기저귀 7번"
}
```

- `awake` — 수면 타이머가 돌면 `sleeping: true`와 `awakeMs: 0`, 아니면 마지막 수면 기록(깬 시각) 이후 경과.
- `totalMl`은 분유·모유(ml로 남긴 경우)·유축 분량의 합계입니다.
- `sleep.totalMs`는 기록된 수면 길이(`durationMs`)의 합계입니다 — 타이머 없이 "낮잠 한 시간 반 잤어"로 남긴 길이도 들어갑니다.

### `GET /api/timers`

```json
{ "ok": true, "timers": [ ... ], "timersById": { "feeding": { ... } }, "alerts": [ ... ], "baby": { ... } }
```

### `POST /api/timers/:id/start` · `pause` · `reset` · `log` · `backdate` · `undo` · `query`

- `start` — 시작 또는 재개. 이미 돌고 있으면 `already: true`. 본문 `{ "backdateMinutes": 5 }`이면 5분 전부터 시작한 것으로 잡습니다.
- `pause` — 일시정지. 흐른 시간은 `elapsedMs`에 남습니다.
- `reset` — 리셋. 본문 없이 부르면 **처음 상태**로 되돌립니다: `running=false`, `startedAt=null`, `elapsedMs=0`, `lastRecordedAt=null`(다음 예정·초과 알림도 함께 사라집니다). 남긴 `history`는 오늘 요약·타임라인이 쓰므로 지우지 않고, 응답의 `timer.undoable`로 되돌리기(`undo`)가 가능합니다. 본문 `{ "record": true, "note": "...", "amountMl": 80 }`이면 지금까지의 시간을 기록으로 남기고 다음 예정 시각을 새로 잡습니다(`clearedSchedule: false`).
- `log` — 즉시 1회 기록. 본문은 모두 선택:
  - `note` (200자), `amountMl` (0 이상)
  - `mode`: `breast` | `formula` | `pumped`, `side`: `left` | `right`
  - `diaper`: `pee` | `poop` | `both`
  - `durationMinutes`: 수면·목욕처럼 "얼마나 했는지"를 남길 때
  - `backdateMinutes`: 그만큼 전 시각의 기록으로 남깁니다(0~720분). 돌고 있던 타이머는 그 시점에 마감합니다.
- `backdate` — 돌고 있는 타이머의 시작을 `{ "minutes": 5 }`만큼 앞당깁니다(0~720분).
- `undo` — 방금 한 기록 한 번을 취소합니다. `:id`가 `all`이면 가장 최근 것. 되돌릴 것이 없으면 **409** + `{ "ok": false, "code": "nothing_to_undo" }`.
- `query` — 본문 `{ "metric": "last_feeding" | "today_feeding" | "last_sleep" | "sleep_total" | "awake" | "diaper_today" | "summary" }`로 실제 기록에 근거한 자연스러운 한국어 문장을 `speech`로 돌려줍니다.

응답: `{ "ok": true, "message": "수유 타이머를 시작했어요.", "speech": "...", "timer": { ... }, "timers": [ ... ], "timerAlerts": [ ... ], "baby": { ... }, "mascot": { ... }, "devices": { ... } }`

### `GET /api/baby`

지난 시간·깨시·오늘 합계(부모 요약 객체)와 함께, 오늘 실행 기록의 축 데이터 `timeline`을 돌려줍니다. `/api/timers` 응답에도 같은 `timeline`이 실립니다.

```json
{
  "timeline": {
    "date": "2026-12-11",
    "dayStartMs": 1796914800000,
    "dayEndMs": 1797001200000,
    "nowMs": 1796945400000,
    "summary": "수유 3번 220ml · 수면 1시간 35분 · 기저귀 3번",
    "empty": false,
    "rows": [
      {
        "id": "feeding", "label": "수유", "short": "수유", "icon": "🍼",
        "count": 3, "totalMs": 0, "totalMl": 220, "breastCount": 1, "pee": 0, "poop": 0,
        "detail": "3번 · 220ml · 모유 1",
        "points": [{ "at": "2026-12-10T21:31:00.000Z", "ms": 1796938260000, "label": "06:31", "text": "수유 분유 120ml" }],
        "spans": []
      },
      {
        "id": "sleep", "label": "수면", "short": "수면", "icon": "😴",
        "count": 1, "totalMs": 5700000, "totalMl": 0, "detail": "1번 · 1시간 35분",
        "points": [{ "at": "2026-12-10T16:52:00.000Z", "ms": 1796921520000, "label": "01:52", "text": "수면 1시간 35분" }],
        "spans": [{ "startMs": 1796915820000, "endMs": 1796921520000, "ongoing": false, "text": "1시간 35분 · 00:17~01:52" }],
        "lastMs": 1796921520000
      }
    ]
  }
}
```

- `rows[]`는 오늘 기록이 있는 항목만(수유·수면·기저귀·유축·목욕 + 오늘 실행된 예약이 있으면 `routine`). 0~24시 축의 백분율 위치는 화면이 `dayStartMs`·`dayEndMs`로 계산합니다.
- `points` — 순간 기록(점). `spans` — `durationMs`가 있는 기록(막대)과 돌아가는 타이머(`ongoing: true`, `endMs`=지금).
- '오늘'은 홈허브 시간대 자정 기준이고, 리셋해도 이미 남긴 기록은 그래프에 그대로 남습니다.

### `GET /api/timers/alerts`

```json
{
  "ok": true,
  "count": 1,
  "alerts": [
    {
      "id": "feeding",
      "label": "수유",
      "icon": "🍼",
      "level": "soon",
      "minutes": 12,
      "nextDueAt": "2026-12-09T04:20:00.000Z",
      "message": "수유 시간이 12분 남았어요.",
      "speech": "곧 수유 시간이에요. 12분 남았어요.",
      "mascot": "수유 시간이 곧 와요! 12분 남았어 🍼",
      "mascotSituation": "timer_soon"
    }
  ],
  "mascot": { "name": "몬치치", "text": "..." },
  "generatedAt": "2026-12-09T04:08:00.000Z"
}
```

- `level`: `soon`(기본 15분 이내) / `due`(도착) / `overdue`(5분 넘게 지남). `minutes`는 초과일 때 음수.
- 알림이 있으면 `GET /api/status`·`GET /api/mascot`의 `mascot`도 그 대사를 먼저 합니다(저장 상태는 바꾸지 않음).
- `GET /api/status`에 `timers`, `timersById`, `timerAlerts`가 함께 실립니다.

## 6. 음성 명령

`POST /api/voice` — 파싱과 실행을 한 번에 합니다. 태블릿·폰 Web Speech API(`ko-KR`)와 링콩 앱 「금콩아」가 같은 규격을 씁니다.

```json
{ "text": "분유 타이머 시작해" }
```

```json
{
  "ok": true,
  "handled": true,
  "text": "분유 타이머 시작해",
  "intents": ["timer.start"],
  "commands": [{ "route": "timer", "target": "feeding", "action": "start", "params": {} }],
  "results": [{ "ok": true, "message": "수유 타이머를 시작했어요.", "speech": "...", "pending": false, "commandId": null }],
  "speech": "수유 타이머를 시작했어요.",
  "devices": { "light": { "on": false, "brightness": 70 }, "ac": { "on": false, "temp": 24, "mode": "냉방" } },
  "timers": [ ... ],
  "timerAlerts": [ ... ],
  "mascot": { "state": "timer_start", "mood": "cheer", "text": "타이머 시작! 같이 잘 세어 볼게 ⏱️" }
}
```

- 못 알아들으면 HTTP 200 + `{ "ok": false, "handled": false, "heard": "들은 그대로", "hint": "예: …", "speech": "무슨 말인지 못 알아들었어요. 다시 말씀해 주세요. (들은 말: …)" }` — 프론트는 `speech`를 읽어 주고 데모 모드로 내려가지 않습니다.
- 파서는 한국어 숫자(`백이십`·`한 시간 반`·`이십오 분`·`팔십 미리`)를 숫자로 바꾸고, 흔한 STT 오인식(`부뉴`·`기저기`·`응아`·`수연`·`모욕`·`유측`·`좌측/우측`)을 바로잡습니다.
- 상대 시각과 취소를 받습니다: `"10분 전부터 잤어"`(`backdateMinutes`), `"지금 깼어"`, `"방금 거 취소해 줘"`(`timer.undo`).
- 조회 질문은 실제 기록으로 답합니다: `"마지막 수유 언제야?"`, `"오늘 분유 몇 미리 먹었어?"`, `"아기 얼마나 잤어?"`, `"기저귀 몇 번 갈았어?"` → `timer.query` + `speech`.
- `speech`는 몬치치 TTS용 짧은 한국어 문장입니다.
- 여러 명령은 `,`·`그리고`·`~하고`로 나눠 순서대로 실행합니다. (`"거실 불 켜고 티비도 켜"` → 2개)

| 말 | 해석 |
| --- | --- |
| 분유 타이머 시작해 / 수유 멈춰 / 수유 리셋 | `timer` start · pause · reset |
| 방금 아기 낮잠 잤어 / 기저귀 갈았어 / 수유 80ml 먹였어 | `timer` log (`amountMl`) |
| 거실 불 꺼 / 불 40퍼센트로 켜 / 침실2 불 켜 | `thinqapp` light `turn_off` · `turn_on` (LG ThinQ 앱 릴레이) — **홈브레인 계정이 설정된 집은 켜기·끄기가 `homebrain` light로 직접**, 밝기만 `thinqapp` |
| 거실 난방 켜 / 침실1 난방 꺼 / 환기 켜 | `thinqapp` heat · vent — 홈브레인 설정 시 난방 켜기·끄기는 `homebrain` heating |
| 거실 불 켜줘 / 방1 콘센트 꺼줘 / 안방 난방 켜줘 | `homebrain` light · socket · heating — 방 이름은 `거실`·`방1`~`3`·`안방(=방2)`·`3번 방`·`침실N` |
| 방2 난방 22도로 해줘 / 거실 난방 외출 모드로 | `homebrain` heating `set_temperature` · `set_mode` |
| 주방 가스밸브 잠가 | `thinqapp` gas `turn_off` (열기는 400으로 막음) |
| 티비 볼륨 20 / 음소거 / 넷플릭스 틀어줘 | `ha` media_player (HA 없으면 `thinqapp` tv) |
| 에어컨 24도로 해 줘 / 에어컨 제습 / 에어컨 꺼 | `thinq` climate |
| 세탁기 돌려 / 세탁 멈춰 | `thinq` washer |
| 세탁기 울로 돌려 / 건조기 열풍 건조로 시작 | `thinq` washer · dryer `start` (`course`) — 프로필에서 확인한 코스만 |
| 지금 몇 시야 / 몇 시야 / 지금 시간 알려줘 | `system` clock `time.now` (서버 시계, 외부 API 0회) |
| 오늘 며칠이야 / 무슨 요일이야 / 날짜 알려줘 | `system` clock `date.today` (서버 시계, 외부 API 0회) |
| 컴퓨터 켜줘 | `wol` wake |
| 차 시동 걸어 / 차 문 잠가 / 차 공조 22도 | `agent` vehicle (링콩) |
| 홈브레인 불러 / 노크타운 상태 | `agent` call · status |
| 취침 모드 / 안방 모드 / 외출 / 귀가 / 거실 모드 | `scene` (sleep · bedroom · away · entry · living) |
| 타이머 상태 알려줘 / 수유 언제 했어 | `timer` status |
| 오늘 날씨 어때 | `system` weather |
| 노르에 다녀왔어 알려줘 | `norr` post |
| 내일 병원 일정 추가해줘 / 모레 회의 일정 등록 / 12월 25일 성탄절 일정 넣어줘 | `schedule` add (타임트리에 종일 일정) |

- 일정은 `일정`·`스케줄`·`캘린더`·`달력` 같은 말과 `추가`·`등록`·`넣어`·`잡아` 같은 동사를 **둘 다** 말했을 때만 받습니다(`"오늘 일정 알려줘"`·`"일정 지워줘"`는 일정 추가가 아닙니다). 날짜는 `오늘·내일·모레·글피·N일 뒤·M월 D일·D일·(다음 주) X요일`을 알아듣고, `"오후 3시"` 같은 시각은 일정 이름에서 빼고 **종일**로 넣습니다.

### 자유 질문 — 하이브리드 AI 대화(Gemini · OpenAI 폴백)

정해진 명령(가전 제어, 남은 시간·온도 조회, 일정 추가, 육아 타이머, 시간 예약, 모드 전환)은 위 표대로 **파서·실행기가 그대로 처리하고 외부 AI를 부르지 않습니다(호출 0회, 0원)**. 파서가 알아듣지 못한 자유 질문·복합 문장만 서버가 Gemini 또는 OpenAI에 묻습니다.

```json
{ "text": "오늘 비 오는데 아기랑 뭐 할까?" }
```

```json
{
  "ok": true,
  "handled": true,
  "usedAi": true,
  "ai": { "provider": "gemini", "model": "gemini-3.5-flash-lite" },
  "text": "오늘 비 오는데 아기랑 뭐 할까?",
  "intents": ["ai.chat"],
  "commands": [],
  "results": [],
  "speech": "비 오는 날엔 아기랑 거실에서 그림책을 보는 게 어때요? 창밖 빗소리도 들려 줘요.",
  "devices": { ... }, "timers": [ ... ], "timerAlerts": [ ... ], "mascot": { ... }
}
```

- 모델에는 **안전한 요약만** 함께 보냅니다: 지금 시각, 대구 현재 날씨(기온·하늘·최저/최고·미세먼지), 오늘 일정 제목(최대 8개), 켜져 있는 가전 이름, 육아 타이머 경과(최대 4개). 기기 토큰·API 키·전화번호·저장된 사진은 보내지 않습니다.
- 답은 몬치치 말투의 **한국어 1~3문장, TTS용 한 줄, 최대 240자**로 다듬어 `speech`에 담습니다(줄바꿈·마크다운·이모지 제거).
- **AI의 답은 말일 뿐입니다.** 응답에 명령이 섞여도 `commands`는 늘 비어 있고 아무 기기도 움직이지 않습니다. 가스밸브·차량·도어락 같은 위험 동작은 어떤 경우에도 자동 실행하지 않습니다.
- 키가 없거나 실패하면 기존 안내로 폴백합니다: `{ "ok": false, "handled": false, "usedAi": false, "aiCode": "ai_timeout", "speech": "무슨 말인지 못 알아들었어요…" }` — 화면은 이 `speech`를 읽고 데모 모드로 내려가지 않습니다.

| 환경변수 | 기본 | 설명 |
| --- | --- | --- |
| `HOMEHUB_AI_PROVIDER` | `auto` | `auto`는 설정된 키로 자동 선택(Gemini 먼저, 없으면 OpenAI). `gemini`·`openai`로 고정할 수 있고, 고정한 키가 없으면 다른 쪽으로 넘어가지 않고 `configured: false`입니다. |
| `HOMEHUB_GEMINI_API_KEY` / `GEMINI_API_KEY` | – | Gemini 키. `HOMEHUB_` 쪽이 우선 |
| `HOMEHUB_OPENAI_API_KEY` / `OPENAI_API_KEY` | – | OpenAI 키. `HOMEHUB_` 쪽이 우선 |
| `HOMEHUB_GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini 모델. 요청 본문에 `thinkingConfig`는 넣지 않음(`3.5-flash-lite`가 400 INVALID_ARGUMENT로 거절) |
| `HOMEHUB_OPENAI_MODEL` | `gpt-4o-mini` | OpenAI 모델 |
| `HOMEHUB_AI_TIMEOUT_MS` | `8000` | 한 질문의 제한 시간(200ms~20초) |
| `HOMEHUB_AI_CHAT` | `1` | `0`이면 키가 있어도 AI 대화를 쓰지 않음 |

| `aiCode` | 뜻 |
| --- | --- |
| `ai_not_configured` | 키가 없거나 `HOMEHUB_AI_CHAT=0` — 호출 자체를 하지 않음 |
| `ai_timeout` | 제한 시간(기본 8초) 초과 |
| `ai_rate_limited` | `429` — 잠시 뒤 다시 |
| `ai_unavailable` | `5xx`·네트워크 오류·fetch 불가 |
| `ai_rejected` | `401`·`403`·`400` — 키·모델 설정 확인 필요 |
| `ai_bad_response` / `ai_empty` | 응답을 읽지 못함 / 빈 답 |

- Gemini는 `x-goog-api-key` 헤더로, OpenAI는 `Authorization: Bearer` 헤더로 키를 보냅니다(주소 창·쿼리에 키를 넣지 않음). 키는 응답·로그·에러 문구에 나가지 않고, 모델이 답에 키를 섞어 보내면 `••••`로 지웁니다. `GET /api/config`·`/api/status`의 `ai`는 `{ configured, provider, model }` 세 값뿐입니다.
- 검증: `test/ai-chat.test.mjs` — 정해진 명령 AI 0회, 자유 질문만 호출, 키 미설정·429·5xx·타임아웃·네트워크 오류 폴백, 위험 답변 미실행, 키 미노출, Gemini/OpenAI 선택.

### `POST /api/voice-audio` — 2단계: 명령 목소리를 Gemini에 그대로 넘기기

「금콩아」라고 부른 **뒤에 말한 명령만** 녹음해 보내면, Gemini가 **전사 + 의도 파악**을 한 번에 합니다. 정해진 명령이면 위 `POST /api/voice`와 **똑같은 파서·실행기**가 그대로 실행합니다(위험 동작 규칙 포함).

```json
{ "audioBase64": "GkXfo59Ch...", "mimeType": "audio/webm;codecs=opus" }
```

```json
{
  "ok": true,
  "handled": true,
  "usedAi": true,
  "mode": "audio",
  "transcript": "금콩아 분유 120미리 먹였어",
  "heard": "금콩아 분유 120미리 먹였어",
  "ai": { "provider": "gemini", "model": "gemini-3.5-flash-lite" },
  "text": "분유 120ml 먹였어",
  "intents": ["timer.log"],
  "commands": [{ "route": "timer", "target": "feeding", "action": "log", "params": { "amountMl": 120 } }],
  "results": [{ "ok": true, "message": "…", "speech": "…", "pending": false, "commandId": null }],
  "speech": "분유 120ml 기록했어요.",
  "devices": { ... }, "timers": [ ... ], "timerAlerts": [ ... ], "mascot": { ... }
}
```

- **검사 순서**: ① 허용 형식(`audio/webm`·`audio/mp4`·`audio/mpeg`·`audio/ogg`·`audio/wav`, `;codecs=` 같은 파라미터는 떼고 비교) → ② base64 형식 → ③ 크기(기본 4MB, `HOMEHUB_VOICE_AUDIO_MAX_KB`) → ④ 키·프로바이더.
- 형식별 실패는 `fallback: "voice"`와 함께 돌려줘 화면이 **기존 브라우저 인식(`/api/voice`)으로 조용히 내려가게** 합니다.

| 상태 | `code` | 뜻 |
| --- | --- | --- |
| `400` | `voice_audio_type` | 허용하지 않는 `mimeType`(없거나 `audio/x-m4a` 같은 것) |
| `400` | `voice_audio_empty` · `voice_audio_bad_base64` | 녹음이 비었거나 base64가 아님 |
| `400` | `voice_audio_too_small` | 256바이트 미만 — 몇 바이트짜리 머리말만 온 경우 |
| `413` | `voice_audio_too_large` | 원본이 상한(기본 4MB)을 넘음 |
| `429` | `voice_audio_rate_limited` | 한 클라이언트가 1분에 20번을 넘김(`Retry-After: 60`) — 비용이 새지 않게 막음 |
| `503` | `voice_audio_unconfigured` | Gemini 키가 없다 — 화면은 녹음하지 않고 브라우저 인식만 씀 |
| `200` | `ai_timeout` · `ai_rate_limited` · `ai_unavailable` … | Gemini 실패 — `fallback: "voice"`로 화면 인식 폴백 |
| `200` | `voice_audio_unparsed` | 소리는 받았지만 무슨 말인지 못 알아들음 — `speech`로 다시 말해 달라고 함 |

- Gemini 요청: `contents[0].parts = [{ inlineData: { mimeType, data } }, { text: 상황 + 지시 }]`, `generationConfig.maxOutputTokens: 320`. 모델은 `HOMEHUB_GEMINI_MODEL`(기본 `gemini-3.5-flash-lite`)을 그대로 쓰고 `thinkingConfig`는 넣지 않습니다.
- Gemini는 `{"transcript":"…","command":"…","reply":"…"}` 한 줄로 답합니다. `command`가 비어 있으면 `transcript`를 명령으로 한 번 더 읽고, 그것도 명령이 아니고 `reply`가 있으면 그 답을 `speech`로 읽어 줍니다 — **AI가 말한 명령을 스스로 실행하지는 않습니다.**
- `GET /api/config`의 `voice.audio`가 화면에 알려 주는 값: `{ endpoint, enabled, maxBytes, maxSeconds, mimeTypes, minBytes }`. `enabled`는 **Gemini 키가 있고 프로바이더가 Gemini일 때만** `true`입니다(키 없으면 화면은 녹음 자체를 하지 않음 = 비용 0원).
- 오디오는 어디에도 저장하지 않고 요청 처리 중에만 씁니다. 본문·키는 로그·응답에 남기지 않습니다.
- 검증: `test/voice-audio.test.mjs` — MIME·base64·크기 검사, `inlineData` 본문, 전사+명령 실행(타이머·에어컨), 잡담 답변, 못 알아들음, 키 없음·429·네트워크·시간 초과 폴백, 키 미노출, CSRF·415.

| 환경변수 | 기본 | 설명 |
| --- | --- | --- |
| `HOMEHUB_VOICE_AUDIO_MAX_KB` | `4096` | 오디오 원본 상한(256KB~8MB) |
| `HOMEHUB_VOICE_AUDIO_TIMEOUT_MS` | `15000` | Gemini 오디오 요청 제한 시간(2~30초) |
| `HOMEHUB_VOICE_AUDIO_MAX_SECONDS` | `5` | 화면이 녹음을 멈추는 최대 시간(3~5초). 말이 끝나면 더 일찍 멈춤 |

### `GET /api/tts?text=…&voice=…` · `POST /api/tts` — 읽어 주는 목소리(MP3)

몬치치가 읽어 주는 문장을 **자연스러운 한국어 신경망 음성**으로 돌려줍니다(Edge Neural TTS). 본문은 MP3 원본이고, 실패하면 화면이 브라우저 음성으로 조용히 내려갑니다.

```bash
curl -s -o hello.mp3 "https://home.example/api/tts?text=%EB%B6%84%EC%9C%A0%20120ml%20%EB%A8%B9%EC%98%80%EC%96%B4&voice=ko-KR-SunHiNeural"
curl -s -o hello.mp3 -H 'Content-Type: application/json' \
  -d '{"text":"분유 120ml 먹였어","voice":"ko-KR-InJoonNeural"}' https://home.example/api/tts
```

| 항목 | 값 |
| --- | --- |
| 응답 | `200` · `audio/mpeg` (24kHz 48kbps mono MP3), `Cache-Control: private, max-age=300` |
| 캐시 표시 | `X-TTS-Cache: hit \| miss` — 서버 LRU(기본 60문장 / 30분) |
| 목소리 | `ko-KR-SunHiNeural`(선희 · 밝은 여성, 기본) · `ko-KR-InJoonNeural`(인준 · 차분한 남성) |
| 글자 수 | 1~300자 (넘으면 `413`) |
| 실패 | `503` + `{"ok":false,"code":"tts_failed"}` — 화면은 `speechSynthesis`로 폴백 |

| 코드 | 뜻 |
| --- | --- |
| `400` | `text`가 비었거나( `tts_text_required` ) 모르는 목소리(`tts_voice_invalid`) |
| `413` | 300자를 넘음 — `maxChars`를 함께 돌려줍니다 |
| `415` | `POST`인데 `Content-Type`이 `application/json`이 아님 |
| `429` | 한 클라이언트가 1분에 너무 많이 부탁함(`Retry-After: 60`) |
| `503` | 합성 실패·시간 초과(6초) 또는 연속 실패로 잠시 쉬는 중(`tts_unavailable`) — 브라우저 음성으로 폴백하는 신호 |

- 서버는 외부 패키지 없이 Edge TTS WebSocket에 직접 붙습니다(오라클 1GB VM에서도 가볍게). 바깥으로 나가는 주소는 `HOMEHUB_TTS_ENDPOINT` 하나뿐이고, 사용자 입력으로 바뀌지 않습니다.
- 같은 문장이 겹치면 합성은 한 번만 돌고(in-flight dedupe), 짧은 문장은 캐시에서 바로 나갑니다.
- 연속으로 세 번 실패하면 **1분 동안 바로 `503`**을 돌려줍니다(`tts_unavailable`) — Edge가 막힌 곳에서 안내마다 6초씩 기다리지 않고 브라우저 음성으로 바로 내려가게. 성공하면 원래대로 돌아옵니다.
- 화면(제어판 **음성 안내 목소리**)에서 목소리를 고르면 `localStorage`(`homehub.ttsVoice`)에 기억하고, `테스트` 버튼으로 미리 들어 볼 수 있습니다. `browser`를 고르면 `/api/tts`를 부르지 않고 브라우저 음성만 씁니다.
- `GET /api/config`의 `tts`에 목소리 목록·글자 수 상한이 함께 옵니다.

## 7. 몬치치

`GET /api/mascot`

```json
{
  "ok": true,
  "mascot": {
    "name": "몬치치",
    "state": "completed",
    "situation": "completed",
    "mood": "proud",
    "expression": "cheer",
    "badge": "완료",
    "text": "짠! 부탁한 일 깔끔하게 끝났어 ✨",
    "line": "짠! 부탁한 일 깔끔하게 끝났어 ✨",
    "updatedAt": "2026-12-09T04:08:00.000Z"
  },
  "alerts": [ ... ],
  "pendingRelayCount": 0
}
```

- 대사·표정은 `monchhichi-responses.json`의 `situations`에서 고릅니다. (`idle`, `listening`, `executing`, `relay_waiting`, `completed`, `error`, `unparsed`, `sleep_mode`, `away_mode`, `timer_*`, `weather`)
- 타이머 알림이 있으면 `state`·`text`가 그 알림으로 바뀝니다(저장된 상태는 유지).

## 8. 링콩 릴레이 · NORR

공식 API가 없는 앱(홈브레인·이마주·노크타운·현대차 블루링크)은 홈허브가 명령을 큐에 넣고, 공기계 링콩이 가져가 실행한 뒤 결과를 돌려줍니다.

### A. NORR 방 (링콩 v4.1.0과 바로 호환)

홈허브 → 방 (`POST {NORR_URL}/api/rooms/{room}/messages`, `X-Mailbox-Key: {NORR_KEY}`):

```text
@링콩 [HOMEHUB_CMD] {"id":"cmd_001","route":"agent","target":"vehicle.primary","action":"engine_start","params":{"temperature":24}}
```

링콩 → 방:

```text
[HOMEHUB_RES] {"id":"cmd_001","ok":true,"message":"시동을 켰습니다.","state":{"engine":true,"locked":true,"climate":false,"temp":24}}
```

- 홈허브는 방을 쓰지 않고, 링콩이 올린 결과를 받으려면 `POST /api/norr/incoming`으로 그 글을 넘깁니다.

```json
{ "text": "[HOMEHUB_RES] {\"id\":\"cmd_001\",\"ok\":true,\"message\":\"시동을 켰습니다.\"}" }
```

응답 `{ "ok": true, "applied": 1, "ignored": 0 }`. `{ "messages": [ { "text": "..." } ] }` 또는 `{ "message": { "text": "..." } }`도 받습니다.

### B. 전용 릴레이 API

`GET /api/relay/pending` — 헤더 `X-Homehub-Key: {HOMEHUB_RELAY_KEY}` 또는 `Authorization: Bearer {key}` (키를 설정했을 때만 검증)

```json
{
  "ok": true,
  "commands": [
    { "id": "cmd_001", "route": "agent", "target": "homebrain", "action": "call", "params": { "text": "거실 에어컨 켜줘" }, "created_at": "2026-12-09T02:05:00.000Z", "createdAt": "2026-12-09T02:05:00.000Z" }
  ]
}
```

`POST /api/relay/result`

```json
{ "id": "cmd_001", "ok": true, "message": "거실 에어컨을 켰습니다.", "state": { "online": true, "last": "2026-12-09T02:05:12.000Z" } }
```

- `state`는 `vehicle.primary`면 `engine`·`locked`·`climate`·`temp`, 에이전트면 `online`·`last`, TV·조명·난방·환기·가스밸브면 `on`으로 반영됩니다. 없으면 `action`으로 추정합니다.
- 결과가 오면 큐에서 빠지고, 몬치치 대사·오피스 기록이 갱신됩니다.
- 30분(`HOMEHUB_RELAY_TTL_MINUTES`) 동안 응답이 없으면 만료 처리합니다.
- `GET /api/relay/pending?peek=1`은 전달 표시를 남기지 않습니다.

### C. ThinQ 앱 기기 — LG ThinQ 앱을 대신 눌러 달라고 부탁한다

LG ThinQ Connect 공식 API는 백색가전 10대만 내려줍니다. 사용자가 ThinQ 앱(`김태경 홈`)에 월패드로 묶은 아래 기기는 **앱 화면에만** 있어서, 홈허브는 명령을 릴레이 큐에 넣고 폰의 링콩이 LG ThinQ 앱을 열어 그 이름을 누릅니다.

| target | 앱에서 누를 이름 | 되는 동작 |
| --- | --- | --- |
| `tv` | `TV` | 켜기·끄기·전환·볼륨·음소거·입력(HDMI/Netflix/YouTube) |
| `light.living` | 거실1·2·3·4 일반조명 | 켜기·끄기·전환 (+ `brightness_pct` 힌트) |
| `light.bedroom1` | 침실1-1·1-2 일반조명 | 같음 |
| `light.bedroom2` | 침실2 일반조명 | 같음 |
| `light.bedroom3` | 침실3-1·3-2 일반조명 | 같음 |
| `heat.living` / `heat.bedroom1`~`3` | 거실 난방 / 침실1~3 난방 | 켜기·끄기·전환 |
| `vent` | 세대 환기시스템 | 켜기·끄기·전환 |
| `gas` | 주방 가스밸브 | **잠그기(닫기)만** — `turn_on`은 400 `unsafe_action` |

**링콩 v4.4.4와의 계약** (`HomeHubRelay`·`HomeHubRelayClient`가 실제로 읽는 모양):

```json
{
  "id": "cmd_012", "route": "agent", "target": "light.bedroom2", "action": "turn_on",
  "params": {
    "app": "LG ThinQ", "packageName": "com.lgeha.nuts",
    "device": "침실2 일반조명", "names": ["침실2 일반조명"],
    "text": "홈 화면에서 'LG ThinQ' 앱을 찾아 열고, '침실2 일반조명' 차례로 눌러 전원을 켜 줘."
  }
}
```

- 폰은 `params.text`(없으면 `params.speech`)를 그대로 `AgentEngine` 지시문으로 씁니다. 폰에는 앱을 코드로 여는 도구가 없어(`Tools.kt`) **홈 화면에서 아이콘을 찾아 누르는 말**까지 지시문에 적습니다(400자 이내).
- `target`은 `tv`·`light.*`·`heat.*`·`vent`·`gas`이고, `action`은 `lock`·`unlock` 같은 폰의 안전 가드 대상이 아닙니다(가스도 `turn_off`).
- 결과(`POST /api/relay/result`)가 `ok: true`일 때만 그 동작으로 상태를 추정해 카드에 반영합니다. 응답은 `"링콩 릴레이로 LG ThinQ 앱에 {기기} 제어 명령을 보냈어요. ({동작})"`입니다.
- 음성: "침실2 불 켜"·"거실 불 꺼"·"거실 난방 켜"·"침실1 난방 꺼"·"환기 켜"·"주방 가스밸브 잠가"가 이 경로로 옵니다. "에어컨 난방"은 월패드 난방이 아니라 에어컨 모드(`thinq`)입니다.

## 9. 그 밖의 확장

- `POST /api/command`에 `route: "timer"`도 받습니다. (`{ "route":"timer", "target":"feeding", "action":"log", "params":{ "amountMl":80 } }`)
- `GET /api/health` — `{ ok, version, uptimeMs, time }`
- `GET /api/config` — 연동 상태(비밀값 제외)와 타이머 항목·음성 예시·빠른 명령 칩(`voice.chips`)·야간 모드 시간대(`nightMode`)
- `GET /api/devices` — 예전 초안 호환용 기기 목록
- `GET /api/app-devices` — ThinQ 앱에만 있는 기기 목록(이름·동작·지금 상태). `/api/status`의 `appDevices`와 같습니다.
- `GET /api/status` 확장 필드: `timers`, `timersById`, `timerAlerts`, `baby`, `mascot`, `relay.pending`, `standby`, `integrations`, `appDevices`, `devices.app`
- 정적 파일은 서버 루트에서 `index.html`, `style.css`, `app.js`, `assets/*`만 내보냅니다. `server.mjs`·`lib/`·`data/`·`docs/`는 노출되지 않습니다.

## 10. 대기 화면 — D-day · 오늘 일정 · 디지털 액자

거실 아이패드의 대기(스탠드바이) 화면이 쓰는 API입니다. 왼쪽 카드(시계·날씨·D-day·오늘 일정·타이머 요약)와
디지털 액자 사진이 모두 여기서 옵니다. 화면은 `GET /api/standby`를 2분마다, 그리고 탭/화면으로 돌아올 때마다 다시 부릅니다.

### `GET /api/standby`

```json
{
  "ok": true,
  "time": "2026-12-09T14:50:00.000Z",
  "date": "2026-12-09",
  "dday": [
    { "id": "dday_1a2b3c", "title": "푸꾸옥 여행", "date": "2027-01-29", "note": "규리랑 같이",
      "diffDays": 51, "label": "D-51", "daysText": "51일 남음", "isDday": false, "createdAt": "...", "updatedAt": "..." }
  ],
  "schedule": {
    "date": "2026-12-09",
    "events": [
      { "id": "evt_9f8e7d", "title": "디지털 리뷰 미팅", "date": "2026-12-09", "time": "16:00", "note": null, "icon": null }
    ],
    "days": 7,
    "from": "2026-12-09",
    "to": "2026-12-15",
    "upcomingEvents": [
      { "id": "evt_9f8e7d", "title": "디지털 리뷰 미팅", "date": "2026-12-09", "time": "16:00",
        "dayDate": "2026-12-09", "dayOffset": 0, "dayLabel": "오늘", "weekday": "수", "ongoing": false },
      { "id": "evt_5a4b3c", "title": "어린이집 하원", "date": "2026-12-10", "time": "17:30",
        "dayDate": "2026-12-10", "dayOffset": 1, "dayLabel": "내일", "weekday": "목", "ongoing": false }
    ]
  },
  "photos": [
    { "id": "p_4c5d6e", "name": "가족사진", "mime": "image/jpeg", "bytes": 25995, "width": 1200, "height": 800,
      "visible": true, "addedAt": "...", "src": "/api/photos/p_4c5d6e/file" }
  ],
  "slideshow": { "intervalSec": 12, "minSec": 10, "maxSec": 30, "count": 1 },
  "weather": { "place": "대구", "temp": 5.2, "cond": "이슬비", "icon": "rain", "high": 7.7, "low": 4.8,
               "dust": "좋음", "pm10Grade": "좋음", "pm25Grade": "좋음", "source": "live", "stale": false }
}
```

- `date`·D-day의 `diffDays`/`label`은 홈허브 시간대(`HOMEHUB_TIMEZONE`, 기본 `Asia/Seoul`)에서 계산합니다. `D-DAY` / `D-51` / `D+3`.
- D-day는 다가오는 날이 먼저(가까운 순), 지난 날은 뒤에(최근 순) 정렬됩니다.
- `GET /api/status`의 `standby` 필드도 같은 모양입니다(사진 바이트는 싣지 않음).
- `schedule.events`는 **오늘치만**(기존 그대로)이고, `schedule.upcomingEvents`가 **오늘(D+0)부터 D+6까지 7일**입니다. `GET /api/status`에는 같은 목록이 `upcomingEvents`로도 한 번 더 실립니다.
- `upcomingEvents` 항목에는 `dayDate`(묶인 날), `dayOffset`(0~6), `dayLabel`(`오늘`·`내일`·`12/13(일)`), `weekday`(`일`~`토`), `ongoing`(이번 주 전에 시작한 여러 날 일정)이 붙습니다. 날짜순, 같은 날은 시각순이고 종일 일정은 그 날 맨 뒤입니다.
- 여러 날 일정은 7일 목록에 **한 번만** 들어가고, 이미 시작한 일정은 `오늘`로 묶입니다.

### D-day

처음 켠 홈허브에는 **「금콩이 만나는 날」(`2027-05-31`, 👶)** 이 기본으로 담겨 있습니다. 이미 저장된 D-day가 있으면 덮어쓰지 않고, 목록이 비어 있을 때(예전 `data/state.json`의 `dday: []`) 한 번만 채웁니다. 사용자가 그 기본 D-day를 지우면 다시 켜도 되살아나지 않습니다(`ddayAutoSeeded`).

| 메서드·경로 | 본문 | 설명 |
| --- | --- | --- |
| `GET /api/dday` | – | `{ ok, items: [...] }` |
| `POST /api/dday` | `{ title, date: "YYYY-MM-DD", note?, icon? }` | 추가. 최대 24개 |
| `POST /api/dday/:id` | `{ title?, date?, note?, icon? }` | 수정 |
| `POST /api/dday/:id/delete` | – | 삭제 |

- `title`은 60자, `note`는 120자까지. 이름이 없거나 날짜가 실제 달력에 없으면 `400`.
- 응답은 `{ ok, item, items, message }`이고 `items`가 정렬된 전체 목록입니다. `data/state.json`에 저장됩니다.

### 오늘 일정

| 메서드·경로 | 본문 | 설명 |
| --- | --- | --- |
| `GET /api/schedule` | – | 오늘 일정 + 이번 주 `{ ok, date, events, days, from, to, upcomingEvents }` |
| `GET /api/schedule?date=YYYY-MM-DD` | – | 그 날 일정(없으면 오늘) `{ ok, date, events }` |
| `POST /api/schedule` | `{ title, date?, time?: "HH:MM", note?, icon? }` | 추가. `date`를 비우면 오늘. 타임트리 세션 연동 중이면 **타임트리에 종일 일정으로도 올림** |
| `POST /api/schedule/:id` | `{ title?, date?, time?, note?, icon? }` | 수정 |
| `POST /api/schedule/:id/delete` | – | 삭제 |

- 시각이 있는 일정이 먼저, `HH:MM` 오름차순. 시각이 없으면 '종일'로 표시합니다.
- 오늘 포함 앞으로 7일(D+0~D+6, 홈허브 시간대 자정 기준)은 `upcomingEvents`로 함께 옵니다. D+7부터는 빠지고, 기존 `events`(오늘치)는 그대로입니다. 추가·수정·삭제·동기화 응답에도 같은 목록이 다시 계산되어 실립니다.
- 여러 날 일정(`endDate`)은 그 기간의 어느 날 조회에도 들어갑니다.
- 저장할 때 `source`가 붙습니다. 손으로 넣으면 `manual`, 타임트리에서 동기화하면 `timetree`(+`externalId`·`sourceRef`·`allDay`·`endDate`·`endTime`)입니다. 타임트리 일정은 홈허브에서 수정·삭제하면 `409 timetree_readonly`로 안내합니다(타임트리 앱에서 고칩니다).
- **타임트리로도 씁니다(11절).** 타임트리 로그인 쿠키 연동(`mode: "session"`)이 켜져 있으면 `POST /api/schedule`과 음성 일정이 타임트리에도 **종일 일정**으로 올라갑니다. 올라간 일정은 `source: "timetree"`로 바뀌므로 화면에 `TimeTree` 배지가 붙고, 홈허브에서는 고치거나 지울 수 없습니다(타임트리 앱에서 고칩니다 — 다음 동기화가 그대로 반영). 올리지 못하면 손일정(`manual`) 그대로 두고 `warning`으로 사유만 알립니다.
- 180일이 지난 일정은 저장할 때 정리하고, 최대 200개를 유지합니다.

### 디지털 액자 사진

| 메서드·경로 | 본문 | 설명 |
| --- | --- | --- |
| `GET /api/frame/photos` | – | `{ ok, photos, slideshow, limit, maxBytes }` |
| `POST /api/frame/photos?name=...` | **원본 바이트** (`Content-Type: image/jpeg\|image/png\|image/webp`) | 업로드. 201. 한 번에 한 장 |
| `GET /api/frame/photos/:id/file` | – | 사진 파일 그대로(올바른 `Content-Type`). 404면 없음 |
| `DELETE /api/frame/photos/:id` | – | 삭제(파일도 함께) |
| `POST /api/frame/photos/:id` | `{ visible?: boolean, name?: string }` | 슬라이드쇼에 보일지/이름 |
| `POST /api/frame/photos/:id/delete` | – | 삭제(예전 프런트 호환) |
| `GET /api/frame/settings` | – | `{ ok, slideshow: { intervalSec, minSec, maxSec, count } }` |
| `POST /api/frame/settings` | `{ intervalSec: 10~30 }` | 사진 넘기는 간격 저장. 범위를 벗어나면 10~30으로 자름 |

- 예전 이름 `GET·POST /api/photos`, `GET /api/photos/:id/file`, `POST /api/photos/:id/delete`도 같은 동작으로 남아 있습니다.
- 사진 파일은 `data/frame-photos/` 아래에만 저장하고(`data/`는 git에서 제외), 파일 이름은 서버가 만든 `<id>.<ext>`입니다. 사용자가 준 이름은 화면 표시용으로만 씁니다. 그래서 `../` 같은 경로가 파일 시스템에 닿지 않습니다.
- 사진 파일은 `0600`, 폴더는 `0700`으로 만듭니다(집 안 가족 사진을 다른 사용자에게 열지 않음).
- 예전 `data/frame/`에 있던 사진은 서버가 뜰 때 `data/frame-photos/`로 옮겨 이어서 씁니다(원본은 지우지 않음).
- 사진이 여러 장이면 `slideshow.intervalSec`(기본 12초, 10~30초) 간격으로 부드럽게 넘어갑니다. 사진이 없으면 기본 액자(`assets/monchhichi.png`) 그대로입니다.
- 매직 바이트로 JPG·PNG·WebP인지 확인하고(아니면 `415`), 기본 5MB(`HOMEHUB_PHOTO_MAX_KB`)를 넘으면 `413`, 최대 60장(`HOMEHUB_PHOTO_LIMIT`)을 넘으면 `400`입니다.
- 업로드가 중간에 끊겨 **파일 끝이 없는 사진**은 저장하지 않습니다(`400 { code: "incomplete_image" }`). 저장되면 액자에 사진이 반쯤만 그려져 '로딩이 덜 된' 것처럼 보이기 때문입니다. JPEG는 마지막 `FFD9`, PNG는 `IEND`, WebP는 RIFF 길이로 확인합니다.
- 저장할 때 사진 종류와 가로·세로를 함께 남깁니다(`width`·`height`). JPG·PNG·WebP 모두 읽습니다.
- `visible: false`인 사진은 `GET /api/standby`의 `slideshow.count`에서 빠지고 화면 슬라이드쇼에도 나오지 않습니다.
- 프론트엔드는 올리기 전에 긴 변 1600px·JPEG 품질 0.82로 줄여서 보냅니다(큰 태블릿 사진 대비). 화면에서 열지 못하는 사진(아이폰 HEIC 등)은 보내기 전에 'JPG로 저장해서 올려 달라'고 알려 줍니다.
- 액자 화면은 사진을 **자르지 않고**(`object-fit: contain`) 액자 안에 다 보여 주고, 남는 자리는 같은 사진을 흐리게 깐 배경(`#frame-backdrop`)으로 채웁니다. 사진을 못 읽으면(지워졌거나 끊긴 파일) 그 사진을 건너뛰고 다음 사진을 보여 줍니다.

## 11. 타임트리(TimeTree) 일정 동기화

대기 화면 **오늘의 일정**을 타임트리와 자동으로 맞춥니다. 두 가지 방식이 있고, 한 번 고르면 `data/`에 저장되어 재시작해도 이어집니다.

| 방식 | 무엇을 읽나 | 세션이 만료되면 |
| --- | --- | --- |
| `session` | 타임트리 웹 로그인 쿠키(`_session_id`)로 `GET /api/v1/calendars`, `GET /api/v1/calendar/{id}/events/sync` 호출 · 홈허브 일정을 `POST /api/v1/calendar/{id}/event`로 **종일 일정 생성** | 화면에 `재연결 필요`만 표시(캐시 유지) |
| `ics` | ICS(.ics) 구독 주소 또는 올린 `.ics` 파일 | 없음(주소가 바뀌면 새로 넣기) |
| `off` | 사용 안 함(기본) | – |

- 외부 패키지 없이 Node 내장 `fetch`만 씁니다(오라클 1GB RAM에서도 부담 없게 캘린더 20개·400건·페이지 8장 상한).
- 저장 위치(모두 `data/` 안이라 git에 올라가지 않습니다):
  - `data/timetree-config.json` — 방식·캘린더 선택·주기·마지막 동기화·마지막 오류
  - `data/timetree-session.json` — 세션 쿠키(파일 권한 `0600`)
  - `data/timetree-upload.ics` — 올린 ICS 파일
- **비밀값은 응답에 싣지 않습니다.** 세션은 `session.masked`(`_session_id=••••`), ICS 주소는 `ics.urlMasked`(호스트만)로만 나갑니다.
- 동기화는 `source: "timetree"` 일정만 추가·수정·삭제합니다. 손으로 넣은 일정(`source: "manual"`)은 건드리지 않습니다. 세션 만료·네트워크 오류가 나도 **마지막으로 받아 둔 캐시 일정은 그대로** 남습니다.
- 고르지 않은 캘린더의 일정은 남기지 않습니다. `calendars`에서 빼거나 `mode`를 `off`로 저장하면 그 캘린더(또는 이전 방식)의 타임트리 일정이 **저장 즉시** 정리됩니다(`removedEvents`로 몇 건 지웠는지 알려 줌). 수동 일정은 그대로이고, 빈 `calendars`는 '전체'라는 뜻이라 아무것도 지우지 않습니다.
- **ICS 주소로 안쪽 주소를 찌를 수 없습니다(SSRF 차단).** `http:`/`https:`만 허용하고 `localhost`·`*.localhost`·`*.local`·`*.internal`·사설/루프백/링크로컬 IP(127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, `::1`, `fc00::/7`, `fe80::/10` 등)는 저장 단계에서 `400 blocked_ics_url`로 거절합니다. 동기화 직전에는 `dns.lookup(host, { all: true })`로 모든 IP를 확인해 하나라도 안쪽이면 요청하지 않고, 리다이렉트는 `redirect: 'manual'`로 매 홉을 같은 검사에 통과시키며 최대 3홉만 따라갑니다. 이 차단은 환경변수로 풀리지 않습니다(테스트만 로컬 가짜 ICS 서버용 허용 목록을 주입).
- 범위는 오늘 -7일 ~ +120일이고, 종일·여러 날(`endDate`)·반복(ICS `RRULE`의 DAILY/WEEKLY/MONTHLY/YEARLY, `COUNT`·`UNTIL`·`BYDAY`·`EXDATE`)을 읽습니다. 타임트리 웹 API가 주는 반복 일정 인스턴스는 그대로 받습니다.
- 자동 동기화는 기본 **15분** 간격(`setInterval().unref()`)이며, 서버를 켤 때 한 번 시도합니다(`TIMETREE_SYNC_ON_START=0`으로 끌 수 있음).

### 홈허브 → 타임트리 쓰기 (종일 일정)

홈허브에서 **말로** 일정을 등록하거나 `+ 추가`로 적으면(`POST /api/schedule`, `/api/voice`의 `schedule`) 타임트리에도 그 일정을 올립니다. 시간대는 넣지 않고 **항상 종일(all-day)** 입니다.

- 쓰기 요청: `POST /api/v1/calendar/{calendarId}/event` (단수 `event`). 타임트리 웹이 쓰는 그대로입니다.
- 본문: `all_day: true`, `start_at = end_at = 그 날 UTC 자정(ms)`(예: 2026-12-10 → `1796860800000`), `start_timezone`·`end_timezone: "UTC"`, `category: 1`, `type: 0`, `label_id`(대상 달력의 첫 라벨), `attendees: [내 사용자 id]`, `recurrences: []`, `alerts: []`, `attachment: { virtual_user_attendees: [] }`, `note`.
- `attendees`는 `GET /api/v1/user`의 내 id이고, `x-csrf-token`은 `GET /calendars/{id}/events/new`의 `<meta name="csrf-token">` 값입니다(10분 캐시, `422`면 새로 받아 한 번 더).
- **대상 달력**: 설정 `writeCalendar`(제어판 「일정을 올릴 달력」) → 없으면 읽기로 고른 달력 중 **첫 번째**. 태경 님 설정에서는 1번 규리 님과 공유하는 달력(`98714789`, `purpose: lover`)입니다.
- 따로 `syncNow`를 돌리지 않고도 올린 일정을 받은 응답으로 **그 캘린더의 한 건만** 바로 반영합니다(`upsertTimetreeEvent`). 전체 동기화가 원본을 다시 받아 와도 같은 `externalId`라 중복이 생기지 않습니다.
- 실패했을 때: 홈허브 손일정은 그대로 남기고 응답에 `warning`을 싣습니다(`401/403`이면 `needsReconnect: true`). 연동이 꺼져 있으면 타임트리는 부르지 않습니다.
- 올린 일정은 `source: "timetree"`가 되므로 홈허브에서 고치거나 지울 수 없습니다(`409 timetree_readonly`). 타임트리 앱에서 고치면 다음 동기화(15분)가 반영합니다.

### `GET /api/timetree/status`

```json
{
  "ok": true,
  "mode": "session",
  "enabled": true,
  "intervalMinutes": 15,
  "label": "연동됨",
  "needsReconnect": false,
  "session": { "saved": true, "savedAt": "2026-12-10T00:10:00.000Z", "cookieName": "_session_id", "masked": "_session_id=••••" },
  "ics": { "kind": "url", "configured": false, "urlMasked": null, "savedAt": null },
  "calendars": [{ "id": "123456789", "name": "우리 가족", "selected": true }],
  "selectedCalendars": ["123456789"],
  "write": { "ready": true, "auto": true, "calendarId": "123456789", "calendarName": "우리 가족" },
  "lastSyncAt": "2026-12-10T00:30:00.000Z",
  "lastSyncText": "12월 10일 09:30",
  "lastAttemptAt": "2026-12-10T00:30:00.000Z",
  "lastResult": { "ok": true, "added": 0, "updated": 1, "removed": 0, "total": 2, "at": "...", "reason": "auto" },
  "lastError": null,
  "count": 2,
  "next": [{ "id": "evt_...", "title": "예방접종", "date": "2026-12-11", "time": "09:30", "allDay": false, "source": "timetree", "diffDays": 1 }]
}
```

- `label`: `연동됨` / `재연결 필요`(세션 401·403) / `연결 문제`(최근 오류) / `동기화 전` / `연동 안 함`.
- `write`: 홈허브에서 만든 일정을 올릴 수 있는지(`ready`), 자동 선택인지(`auto`), 올릴 달력(`calendarId`·`calendarName`)입니다.
- `count`는 캐시해 둔 타임트리 일정 수, `next`는 다가오는 일정 3개(D-day 후보)입니다.
- `GET /api/status`와 `GET /api/standby`에도 같은 요약(`timetree`)이 실립니다.

### `POST /api/timetree/config`

```json
{
  "mode": "session",
  "intervalMinutes": 15,
  "calendars": ["123456789"],
  "sessionCookie": "_session_id=...",
  "icsUrl": "",
  "syncNow": true
}
```

| 필드 | 설명 |
| --- | --- |
| `mode` | `session` · `ics` · `off` |
| `intervalMinutes` | 5~720, 기본 15 |
| `calendars` | 읽을 캘린더 id 배열(최대 20). 비우면 전체 |
| `writeCalendar` | 홈허브에서 만든 일정을 올릴 달력 id. 빈 문자열이면 고른 달력 중 첫 번째(1번 공유 달력) |
| `sessionCookie` (또는 `session`, `sessionId`) | `_session_id=...` 형태 그대로. 저장만 하고 응답에는 싣지 않음. `clearSession: true`로 지움 |
| `icsUrl` | http(s) ICS 주소. 안쪽 주소(루프백·사설·링크로컬)는 400. 응답에는 `ics.urlMasked`로만 표시 |
| `icsText` | `.ics` 파일 내용(200KB까지). 보내면 `data/timetree-upload.ics`에 저장하고 `icsSource: "upload"`로 바꿈 |
| `syncNow` | `true`면 저장 직후 한 번 동기화 |

- 응답: `{ ok, message, warning, timetree, calendars, sync, removedEvents, date, events }`. `events`는 오늘 일정입니다.
- 잘못된 값은 `400 { ok:false, code, message }` (`invalid_mode` · `invalid_interval` · `invalid_ics_url` · `blocked_ics_url` · `ics_missing` · `invalid_calendars` · `invalid_session` · `invalid_ics` · `invalid_write_calendar` · `unknown_write_calendar`).
- 세션을 저장하면 캘린더 목록을 바로 읽어 `calendars`에 채웁니다(읽기 실패 시 `warning`).

### `POST /api/timetree/sync` — 별칭 `POST /api/schedule/sync`

즉시 수동 동기화. 두 경로는 같은 동작입니다(금콩 요청으로 `/api/schedule/sync`를 함께 둠).

```json
{ "ok": true, "message": "타임트리 일정을 맞췄어요. (새로 1 · 고침 0 · 지움 0)", "counts": { "added": 1, "updated": 0, "removed": 0, "total": 2 }, "timetree": { }, "date": "2026-12-10", "events": [ ] }
```

- 연동이 꺼져 있거나(`disabled`), 세션이 만료됐거나(`auth`), 주소에 연결하지 못하면(`network`) **HTTP 200 + `{ ok:false, code, message, needsReconnect }`**로 안내하고 기존 일정은 그대로 둡니다. 화면은 `message`를 그대로 보여 줍니다.
- ICS 주소가 안쪽 주소로 풀리거나(`blocked_ics_url`) · 리다이렉트가 3홉을 넘거나(`blocked_ics_url`) · 이름을 못 찾으면(`ics_dns`)도 같은 모양으로 거절하고, 그 주소로는 **요청을 보내지 않습니다**.
- `auth`면 `needsReconnect: true`가 되고, 제어판·오늘 일정 머리에 `TimeTree · 재연결 필요`만 조용히 뜹니다.

### 오라클에서 타임트리 세션 연결하기 (금콩용)

1. 개인 PC·폰 브라우저에서 <https://timetreeapp.com> 에 Apple/Google(`xorud8584000@gmail.com`)로 로그인합니다.
2. 개발자도구 → **Application(저장공간) → Cookies → `https://timetreeapp.com`** 에서 `_session_id` 값을 복사합니다. (Safari는 설정 → 고급 → 웹 개발자 기능을 켜고 Web Inspector → 저장공간 → 쿠키)
3. 오라클 VM의 홈허브에 그대로 저장하고 한 번 동기화합니다.

```bash
curl -X POST http://127.0.0.1:8787/api/timetree/config \
  -H 'Content-Type: application/json' \
  -d '{"mode":"session","sessionCookie":"_session_id=붙여넣은값","intervalMinutes":15,"syncNow":true}'
```

4. 캘린더 목록과 상태를 확인하고, 필요한 캘린더만 고릅니다.

```bash
curl -s http://127.0.0.1:8787/api/timetree/status
curl -X POST http://127.0.0.1:8787/api/timetree/config \
  -H 'Content-Type: application/json' \
  -d '{"calendars":["캘린더id"]}'
```

5. ICS를 쓰려면 `.ics` 주소나 파일을 넣습니다.

```bash
curl -X POST http://127.0.0.1:8787/api/timetree/config \
  -H 'Content-Type: application/json' \
  -d '{"mode":"ics","icsUrl":"https://.../basic.ics","syncNow":true}'
# 파일로 올릴 때 (내용을 JSON 문자열로)
# {"mode":"ics","icsText":"BEGIN:VCALENDAR..."}
```

- `_session_id`는 HttpOnly 쿠키라 `document.cookie`에는 안 보입니다. 브라우저 저장공간 화면에서 값만 복사하세요. 노출이 걱정되면 타임트리에서 로그아웃해 기존 세션을 끊고 다시 로그인해 새 값을 넣습니다.
- TimeTree 웹 API는 공식 API가 아니라 웹 내부 API입니다. 응답 모양이 바뀌면 `lastError`에 `HTTP n`·`응답을 읽지 못했어요` 같은 문구가 남고, 그때는 ICS 방식으로 우회할 수 있습니다.
- 세션 파일은 `data/timetree-session.json`(0600)에만 있습니다. 백업·이전할 때 이 파일과 `data/timetree-config.json`을 함께 옮기면 됩니다.

## 12. LG ThinQ Connect(공식 API) — 실기기 조회·제어

LG ThinQ Connect의 공식 REST API(`https://api-kic.lgthinq.com`)를 그대로 씁니다. OAuth 흐름 없이 PAT(Personal Access Token)만 있으면 됩니다.

- 발급: <https://connect-pat.lgthinq.com> 에서 ThinQ 계정으로 로그인 → 새 토큰(범위는 쓰려는 기기) → `thinqpat_…`
- 서버 환경변수(오라클은 `/home/ubuntu/.config/homehub.env`, `chmod 600`): `THINQ_TOKEN`, 필요하면 `THINQ_URL`(기본 `https://api-kic.lgthinq.com`), `THINQ_COUNTRY`(기본 `KR`), `THINQ_CLIENT_ID`(기본 `taekyeong-homehub`). 토큰은 로그·응답·저장소에 넣지 않습니다.

| 엔드포인트 | 하는 일 |
| --- | --- |
| `GET /api/thinq` (=`/api/thinq/devices`, `?refresh=1`) | 기기 목록 + 각 기기 상태 요약(현재·목표 온도, 모드, 바람, 코스, 남은 시간, 문 열림) + 최근 완료 이벤트(서버 20초 캐시, `refresh=1`은 즉시) |
| `GET /api/thinq/status` | 연동 여부·연결 대수만(상태 폴링용, `/api/status`의 `thinq`와 같음) |
| `GET /api/thinq/events` | 운전 완료 알림 이벤트(최근 30분, 최신부터). 화면은 `id`로 중복을 걸러 한 번만 알립니다 |
| `GET /api/thinq/energy` | 지원 기기의 어제·이번 달 전력 사용량(Wh·kWh). 미지원 모델은 `unsupported`에만 넣고 화면은 숨깁니다 |
| `GET /api/thinq/devices/{deviceId}` | 그 기기의 원본 `state` + 요약 + 전원 지원 여부 |
| `GET /api/thinq/devices/{deviceId}/energy` | 그 기기의 전력 사용량. 미지원 모델은 200 + `supported:false` |
| `POST /api/thinq/devices/{deviceId}/power` | `{"on": true}` / `{"on": false}` — 기기가 지원하는 방향만 보냄 |
| `POST /api/thinq/devices/{deviceId}/temperature` | `{"temperature": 24}` — 에어컨 목표 온도(18~30℃) |
| `POST /api/thinq/devices/{deviceId}/mode` | `{"mode": "COOL"}` — 운전 모드 `COOL`(냉방)·`AIR_DRY`(제습)·`FAN`(송풍)·`AUTO`(자동) |
| `POST /api/thinq/devices/{deviceId}/wind` | `{"wind": "LOW"}` — 바람 세기 `LOW`(약)·`MID`(중)·`HIGH`(강)·`AUTO`(자동) |
| `POST /api/thinq/devices/{deviceId}/refrigeration` | `{"location": "냉장실", "temperature": 3}` — 냉장 1~7℃·냉동 -23~-15℃ |
| `POST /api/thinq/devices/{deviceId}/control` | `{"operation": {"airConOperationMode": "POWER_ON"}}` 같은 원본 제어(허용 그룹만, 냉장고 `temperature`는 배열 허용) |
| `GET /api/thinq/devices/{deviceId}/profile` | 그 기기 프로필에서 읽은 **지원 코스** `courses: [{ key, group, value, label }]` + `canStart`. 프로필이 없거나 실패하면 빈 배열(오류 아님) |
| `POST /api/thinq/devices/{deviceId}/course` | `{"group":"washerCourse","key":"currentCourse","value":"WOOL"}` 또는 `{"value":"울"}` — 프로필과 대조해 확인된 코스만 LG로 보냄(START 가능 기기는 `operation`도 함께) |

```bash
curl -s http://127.0.0.1:8787/api/thinq | jq '.count, .onlineCount, .devices[] | {alias, typeLabel, stateText, power}'
curl -s http://127.0.0.1:8787/api/thinq/energy | jq '.devices[] | {alias, yesterdayKwh, thisMonthKwh}'
curl -X POST http://127.0.0.1:8787/api/thinq/devices/<deviceId>/temperature \
  -H 'Content-Type: application/json' -d '{"temperature": 24}'
```

- 기기 종류별 전원 지원(실계정 프로필로 확인): 에어컨·스타일러 켜기/끄기, 세탁기·건조기 끄기만, 식기세척기·냉장고 조회만. 켜기가 없는 기기는 코스로 시작합니다.
- **코스 드롭다운(스타일러·세탁기·건조기)**: `GET /devices/{id}/profile`의 `property`에서 **쓰기 가능(`mode`에 `w`)한 enum 중 코스·모드 성격**(그룹/키에 `course`·`jobMode`)만 골라 `device.courses`로 내려 줍니다. 응답 모양 세 가지(기본·칸별 리스트·기기별 리스트)를 모두 펼쳐 읽고, 프로필은 기기별 **30분 캐시**합니다. 프로필 조회가 실패하면 코스만 빈 배열이고 나머지 화면은 그대로입니다. 화면은 코스가 있을 때만 `<select>` + `적용`(START를 지원하면 `시작`) 한 쌍을 보여 주고, 코스가 없거나 `remoteControlEnabled: false`면 상태 문구만 남깁니다.
- **에어컨(5대)**: 현재 온도·목표 온도(`temperature.currentTemperature/targetTemperature`), 모드(`airConJobMode.currentJobMode`), 바람 세기(`airFlow.windStrength`)를 읽고 바꿉니다. 전원을 켜면서 모드·온도를 함께 보낼 수 있습니다(음성 "안방 에어컨 제습으로 틀어 줘").
- **세탁기·건조기·식기세척기·스타일러**: `runState.currentState`, 코스(`jobMode.currentJobMode` 등), 남은 시간(`timer.remainHour/remainMinute`), 문 상태를 읽습니다. 이전 폴링에서 **작동 중**이었다가 **완료(`END`·`COMPLETE`·`POWER_OFF`)**로 바뀌면 완료 이벤트를 한 번 남기고, 홈허브가 배너·알림음·TTS로 알립니다. 연결이 끊긴 기기(416/1222)는 완료로 오인하지 않습니다.
- **냉장고**: `temperature[]`의 칸별 현재·목표 온도와 `doorStatus`(문 열림)를 읽고, 냉장 1~7℃·냉동 -23~-15℃ 범위에서 칸별 목표 온도를 바꿉니다.
- **전력 사용량**: `GET /devices/energy/{id}/profile`이 `energyUsage`를 광고하는 기기만 `/usage`(DAILY·MONTHLY)를 읽습니다. LG도 하루 한 번만 갱신하므로 서버가 6시간 캐시하고, 미지원 모델(`1221 NOT_SUPPORTED_PRODUCT`)은 오류 없이 숨깁니다.
- 상태가 배열로 오는 기기(세탁기)는 첫 항목을 씁니다. 416 + `code 1222`("Not connected device")는 `offline`으로 표시하고 나머지 기기는 그대로 보여 줍니다.
- 음성·`POST /api/command`도 `THINQ_TOKEN`이 있으면 같은 어댑터로 실기기에 보냅니다: `{"route":"thinq","target":"climate.living_aircon","action":"turn_off"}`, `target`에 `thinq.<deviceId>`나 기기 별칭(예: `건조기`)도 됩니다.
- 캐시: 기기 목록 120초, 상태 스냅샷 20초(env로 조정). `/api/status`는 캐시만 돌려주고 뒤에서 새로 읽어 LG 쪽 요청이 몰리지 않게 합니다.
- **TV·일반조명·난방·환기·가스밸브는 이 API에 없습니다**(실계정 10대 모두 백색가전). 앱에만 있는 기기는 8-C의 링콩 릴레이(`thinqapp`)로 조작합니다.

## 13. 시간 예약(루틴) — 정해진 시각에 가전 켜고 끄기

서버가 시계를 보고 실행합니다. 화면(아이패드)이 액자로 돌아가거나 Safari가 탭을 재워도 약속한 시각에 실행됩니다. 확인 주기는 기본 **30초**(`HOMEHUB_ROUTINE_TICK_MS`)이고, 예약 시각이 지난 뒤 **2분**(`HOMEHUB_ROUTINE_GRACE_MS`)까지는 한 번 실행합니다(서버가 잠깐 멈췄다 와도 놓치지 않게).

- **중복 실행 방지** — `state.routines[].lastRunKey`에 `'YYYY-MM-DD HH:MM'`을 남기고 `state.json`에 저장합니다. 같은 분에 두 번 확인해도, 서버를 다시 켜도 같은 예약이 두 번 실행되지 않습니다.
- **반복**
  - `once` — `date`(`YYYY-MM-DD`) + `time`(`HH:MM`). 실행하면 `enabled:false`로 스스로 꺼집니다.
  - `daily` — 매일 `time`.
  - `weekdays` — `days`(0=일 … 6=토) 중 고른 요일 + `time`.
- **실행 경로** — 공식 ThinQ 기기는 서버가 ThinQ로 직접 보내고(`route:"thinq"`), ThinQ 앱에만 있는 기기(TV·조명·난방·환기·가스밸브)는 링콩 릴레이 큐에 넣습니다(`route:"thinqapp"`, 폰이 `params.text` 지시문대로 LG ThinQ 앱을 누름). 둘 다 `POST /api/command`와 같은 실행기를 거칩니다.
- **안전** — 주방 가스밸브는 **닫기(잠그기)만**. `turn_on`은 만들 때 400(`unsafe_action`)으로 거부하고, 저장 파일이 손으로 바뀌어 들어와도 실행 단계에서 다시 막습니다(폰에 명령이 가지 않음).

| 엔드포인트 | 하는 일 |
| --- | --- |
| `GET /api/routines` | 예약 목록 + 예약할 수 있는 기기 목록(`targets`) + 시간대·한도 |
| `POST /api/routines` | 예약 추가(201) |
| `PATCH /api/routines/:id` (별칭 `POST /api/routines/:id`) | 이름·시각·반복·`enabled` 등을 고침. `{"enabled": false}`로 일시정지 |
| `DELETE /api/routines/:id` (별칭 `POST /api/routines/:id/delete`) | 예약 삭제 |

예약 객체:

```json
{
  "id": "rt_1a2b3c4d5e6f",
  "name": "아침에 티비 켜기",
  "route": "thinqapp",
  "target": "tv",
  "action": "turn_on",
  "params": {},
  "type": "daily",
  "date": null,
  "time": "07:40",
  "days": [],
  "enabled": true,
  "lastRunKey": "2026-12-10 07:40",
  "lastRunAt": "2026-12-09T22:40:05.000Z",
  "lastResult": { "ok": true, "message": "링콩 릴레이로 LG ThinQ 앱에 TV 제어 명령을 보냈어요. (TV 켜기)" },
  "runCount": 3,
  "targetLabel": "TV",
  "actionLabel": "켜기",
  "repeatText": "매일 07:40",
  "nextRunAt": "2026-12-10T22:40:00.000Z"
}
```

- `targets`의 각 기기는 `{ route, target, label, icon, kind, actions:[{ action, label, options? }] }`입니다. 화면은 이 목록으로 기기·동작 선택 칸을 그립니다.
- `params`는 동작에 필요한 값만: 에어컨 `temperature`(16~30)·`mode`(냉방·제습·송풍·자동·난방)·`wind`(약·중·강·자동), 조명 `brightness_pct`.
- `GET /api/status`의 `routines`에도 같은 목록이 실려 처음 화면이 한 번에 그려집니다.

```bash
curl -s http://127.0.0.1:8787/api/routines | jq '.routines[] | {name, repeatText, enabled, lastRunAt}'
curl -X POST http://127.0.0.1:8787/api/routines -H 'Content-Type: application/json' \
  -d '{"route":"thinqapp","target":"light.living","action":"turn_off","type":"daily","time":"23:00"}'
curl -X POST http://127.0.0.1:8787/api/routines/rt_1a2b3c4d5e6f -H 'Content-Type: application/json' -d '{"enabled": false}'
curl -X DELETE http://127.0.0.1:8787/api/routines/rt_1a2b3c4d5e6f
```

말로도 만듭니다(`POST /api/voice`) — 문장에 **예약·매일·평일·주말·매주** 같은 말과 시각이 함께 있어야 예약으로 읽습니다.

```
매일 아침 7시 40분에 티비 켜줘 예약        → thinqapp tv · turn_on · daily 07:40
밤 11시에 거실 불 꺼줘 예약                → thinqapp light.living · turn_off · daily 23:00
내일 오전 8시에 거실 에어컨 켜줘 예약      → thinq climate.living_aircon · turn_on · once 내일 08:00
평일 아침 7시에 난방 켜줘 예약             → thinqapp heat.living · turn_on · weekdays 1~5 07:00
매주 월수금 저녁 8시에 세대 환기시스템 꺼줘 예약
매일 7시 30분에 주방 가스밸브 잠가줘 예약
```

## 14. 매크로드로이드(MacroDroid Pro) 웹훅 — 폰 매크로로 TV·월패드 실행

TV·일반조명·난방은 LG ThinQ 공식 API에 없어서 지금까지는 링콩(폰)이 LG ThinQ 앱 화면을 눌렀다. MacroDroid Pro를 쓰는 폰에서는 같은 일을 **정해진 웹훅 매크로 한 번**으로 끝낼 수 있다. 홈허브 서버가 부르는 주소는 오직 다음 한 가지다.

```
https://trigger.macrodroid.com/<deviceId>/<identifier>?value=...
```

- `deviceId`는 영문·숫자·`-`·`_` 6~80자, `identifier`는 영문·숫자·`.`·`-`·`_` 1~64자만 통과시킨다. 만들어진 주소를 한 번 더 검사해 호스트(`trigger.macrodroid.com`)·`https`·경로 두 칸이 아니면 **fetch하지 않는다**(SSRF·임의 URL·사설 IP 차단).
- 설정은 `data/macrodroid.json`에만 저장한다. `deviceId`·역방향 이벤트 토큰은 응답·화면에 원문으로 나가지 않고 `configured`와 마스킹(`••••••abcd`)만 나간다. **새로 만든 토큰만** 그 응답 한 번에 `webhookSecretValue`로 보여 준다.
- 발신은 `fetch` GET + `redirect: 'error'`다. 실패해도 명령 자체는 실패시키지 않고 `macrodroid: { fired, ok, status, message }`로만 알려 준다.

### `GET /api/macrodroid/config`

```json
{
  "ok": true,
  "configured": true,
  "deviceIdMasked": "••••••7d4d",
  "urlTemplate": "https://trigger.macrodroid.com/<deviceId>/<identifier>",
  "macros": [
    { "key": "tv_on", "label": "TV 켜기", "action": "TV 전원 켜기", "identifier": "homehub_tv_on", "enabled": true },
    { "key": "light_off", "label": "조명 끄기", "action": "거실 조명 끄기", "identifier": "homehub_light_off", "enabled": true }
  ],
  "webhookSecret": { "configured": true, "masked": "••••••K9xz" },
  "eventEndpoint": "/api/macrodroid/event",
  "eventHeader": "X-Macrodroid-Secret",
  "updatedAt": "2026-12-11T04:12:31.000Z",
  "lastTest": { "key": "tv_on", "identifier": "homehub_tv_on", "ok": true, "status": 200, "at": "…" },
  "lastEvent": { "event": "return_home", "value": "현관", "at": "…" },
  "recent": []
}
```

### `POST /api/macrodroid/config`

넘기지 않은 항목은 그대로 둔다.

| 필드 | 뜻 |
|---|---|
| `deviceId` | 저장(형식이 틀리면 `400 invalid_config`). `""`이면 연결 해제 |
| `macros` | `{ "tv_on": "homehub_tv_on", "light_off": "" }` — 이름을 바꾸거나 `""`로 그 매크로만 끔 |
| `rotateSecret: true` | 역방향 이벤트 토큰을 새로 만든다(응답에 `webhookSecretValue` 한 번) |
| `webhookSecret` | 직접 정한 토큰(12자 이상). 응답에 되돌려 주지 않는다 |
| `clearSecret: true` | 토큰 삭제 |

기본 매크로 이름: `homehub_tv_on` · `homehub_tv_off` · `homehub_youtube` · `homehub_light_on` · `homehub_light_off` · `homehub_heating_on` · `homehub_heating_off` · `homehub_custom`.

### `POST /api/macrodroid/test`

`{ "key": "tv_on" }` 또는 `{ "identifier": "내_매크로", "params": { "value": "테스트" } }`.

| 경우 | 응답 |
|---|---|
| Device ID 미설정 | `400 { "ok": false, "code": "not_configured" }` |
| 모르는 key · 틀린 identifier | `400 { "code": "unknown_macro" \| "invalid_identifier" \| "no_identifier" }` |
| 웹훅을 쐈음 | `200 { "ok": <웹훅 응답이 2xx인지>, "status": 200, "identifier": "homehub_tv_on", "message": "…" }` |

`key`는 위 8개 중 하나만 받는다.

### `POST /api/macrodroid/event` — 폰 → 홈허브(역방향)

`X-Macrodroid-Secret` 헤더가 저장된 토큰과 같아야 한다(타이밍 안전 비교). 토큰이 없으면 `401 missing_secret`, 틀리면 `401 bad_secret` — 열린 입구를 만들지 않는다.

```json
{ "event": "return_home", "value": "현관" }
```

맞으면 `200 { "ok": true, "event": { "event": "return_home", "value": "현관", "at": "…" }, "receivedAt": "…" }`를 돌려주고 태경비서방 기록(`/api/office`)에 한 줄 남긴다.

### 어느 명령이 어느 매크로로 가나

| 기기(`target`) | 동작 | 매크로 `key` |
|---|---|---|
| `tv` · `media_player.living_tv` | `turn_on` / `turn_off` | `tv_on` / `tv_off` |
| `tv` · `media_player.living_tv` | `select_source` + `source: YouTube` | `tv_youtube` |
| `light.*` (`light.living`, `light.living_room`, …) | `turn_on` / `turn_off` | `light_on` / `light_off` |
| `heat.*` | `turn_on` / `turn_off` | `heating_on` / `heating_off` |

- `POST /api/command`(직접 제어·음성·시간 예약)과 `scene`(거실·안방·취침·귀가·외출) 모두에서 함께 나간다. 링콩 릴레이·HA·ThinQ 동작은 그대로 유지된다(설정하지 않으면 아무것도 달라지지 않는다).
- `toggle`은 지금 상태를 모르므로 부르지 않는다 — 두 번 실행되면 반대로 될 수 있다. `vent`·`gas`도 기본 매크로에 없다.
- 쿼리로 넘기는 변수는 `value`·`text`·`volume`·`brightness`·`source`·`room`·`message`뿐이고(그 밖의 키는 버림), 값은 200자로 자르고 퍼센트 인코딩한다. MacroDroid는 **이미 있는 변수만** 채우므로 폰에 변수를 만들어 두어야 한다.

### 폰(MacroDroid)에서 할 일

1. MacroDroid → **Add Macro** → Triggers의 Connectivity에서 **Webhook (URL)** 을 고르고 식별자(예: `homehub_tv_on`)를 넣는다. 화면에 나오는 주소의 앞부분이 Device ID다.
2. Actions에 TV를 켜는 동작(예: HTTP 요청·Intent·IR)을 넣는다.
3. 홈허브 제어판의 **📱 매크로드로이드 연동** 카드에 Device ID를 붙여 넣고 **설정 저장** → 각 줄의 **테스트 쏘기**로 폰이 반응하는지 확인한다.
4. 폰에서 홈허브로 알림을 보내려면 **역방향 이벤트 토큰 만들기** → `POST https://<홈허브 주소>/api/macrodroid/event` 에 `X-Macrodroid-Secret: <토큰>` 헤더와 `{ "event": "return_home" }` 본문.
5. 폰을 바꿀 때는 MacroDroid의 **Export Device ID / Import Device ID**로 옮기면 웹훅 주소가 그대로 유지된다(앱을 지웠다 깔면 Device ID가 바뀐다).

## 15. 환경변수

| 이름 | 기본 | 설명 |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | 서버 주소 |
| `HOMEHUB_DATA_DIR` | `data` | 상태·캐시 파일 폴더 |
| `HA_BASE_URL` / `HA_TOKEN` | – | Home Assistant REST API 주소·장기 액세스 토큰(예전 `HA_URL`도 호환). 있으면 HA 기기 카드·제어·하이브리드 AI 라우팅이 켜지고, 없으면 `설정 전`으로 조용히 안내 |
| `HA_TIMEOUT_MS` / `HA_CACHE_TTL_MS` | `4000` / `10000` | HA 요청 제한 시간·기기 목록 캐시(1초~2분) |
| `THINQ_TOKEN` | – | LG ThinQ Connect PAT. 있으면 실제 기기 조회·제어 |
| `THINQ_URL` | `https://api-kic.lgthinq.com` | ThinQ API 주소 |
| `THINQ_COUNTRY` / `THINQ_CLIENT_ID` | `KR` / `taekyeong-homehub` | `x-country`·`x-client-id` 헤더 |
| `THINQ_API_KEY` | LG 공개 키 | `x-api-key`(비밀값 아님) |
| `THINQ_TIMEOUT_MS` | `8000` | ThinQ 요청 제한 시간 |
| `THINQ_SNAPSHOT_TTL_MS` / `THINQ_DEVICE_TTL_MS` | `20000` / `120000` | 상태·기기 목록 캐시 |
| `THINQ_ENERGY_TTL_MS` | `21600000`(6시간) | 전력 사용량 캐시 — LG가 하루 한 번 갱신 |
| `THINQ_EVENT_TTL_MS` | `1800000`(30분) | 완료 알림을 화면이 가져갈 때까지 남기는 시간 |
| `THINQ_PROXY_URL` | – | 예전 홈허브→홈허브 프록시를 쓸 때만 |
| `WOL_MAC` / `WOL_BROADCAST` / `WOL_PORT` | – / `255.255.255.255` / `9` | 있으면 UDP 매직 패킷 실제 전송 |
| `TV_MAC` | – | 거실 TV MAC. 있으면 WOL로 진짜 전원을 켠다 |
| `TV_IP` | – | TV의 집 안 IP. webOS 직접 제어의 대상 |
| `TV_WOL_BROADCAST` / `TV_WOL_PORT` / `TV_WOL_TIMEOUT_MS` | `WOL_*` 값 | TV 전용 WOL 설정(안 주면 PC 값 사용) |
| `TV_WEBOS` | `1` | `0`이면 webOS 직접 제어를 쓰지 않는다 |
| `TV_WEBOS_PORT` | `3001` | webOS WebSocket 포트 |
| `TV_WEBOS_KEY` | – | TV가 허용해 준 페어링 키(**비밀값**, 응답·로그에 나가지 않음) |
| `TV_WEBOS_SECURE` | `0` | `1`이면 `wss://`(TLS)로 접속 |
| `TV_WEBOS_TIMEOUT_MS` | `4000` | webOS 응답 제한 시간(0.5~15초) |
| `IPAD_CHARGE_ENABLED` | `1` | 충전 컷 규칙 사용 |
| `IPAD_CHARGE_OFF_AT` / `IPAD_CHARGE_ON_AT` | `80` / `30` | 이 잔량 이상이면 플러그 끄기 / 이하이면 켜기 |
| `IPAD_CHARGE_PLUG` | `none` | 플러그 어댑터: `none` \| `homebrain` \| `relay` |
| `IPAD_CHARGE_PLUG_ROOM` / `IPAD_CHARGE_PLUG_UNIT` | `living` / – | 홈브레인 콘센트의 방·유닛 번호 |
| `IPAD_CHARGE_PLUG_NAME` | `아이패드 충전 플러그` | 화면·릴레이 지시문에 쓰는 플러그 이름 |
| `WEATHER_PLACE` / `WEATHER_TEMP` / `WEATHER_COND` / `WEATHER_ICON` / `WEATHER_DUST` / `WEATHER_HIGH` / `WEATHER_LOW` | 대구/3/맑음/clear/보통/8/-2 | 날씨 값 |
| `NORR_URL` / `NORR_ROOM` / `NORR_KEY` | – | NORR 방 연동(셋 다 있어야 동작) |
| `HOMEHUB_RELAY_KEY` | – | 릴레이 API 키(설정 시 검증) |
| `HOMEHUB_RELAY_TTL_MINUTES` | `30` | 릴레이 명령 만료 |
| `TIMER_INTERVALS` / `TIMER_<ID>_MINUTES` | – | 타이머 간격 재정의 |
| `TIMER_SOON_MINUTES` | `15` | '곧' 알림 기준 |
| `HOMEHUB_PHOTO_MAX_KB` | `5120` | 디지털 액자 사진 한 장 최대 크기(KB) |
| `HOMEHUB_PHOTO_LIMIT` | `60` | 보관할 사진 수 |
| `HOMEHUB_FRAME_SLIDESHOW_SEC` | `8` | 사진 넘김 간격(초) |
| `PC_BOOT_MS` | `8000` | PC 부팅 표시 시간 |
| `ALLOWED_ORIGINS` | – | 추가로 허용할 출처(쉼표 구분, 예: `https://ipad.home.example`). 같은 호스트는 자동 허용. `*`는 무시 |
| `HOMEHUB_CORS_ORIGIN` | – | 예전 이름. `ALLOWED_ORIGINS`와 같이 읽음(`*`는 무시) |
| `TIMETREE_API_BASE` | `https://timetreeapp.com/api` | 타임트리 웹 API 주소(바뀌면 여기서 교체) |
| `TIMETREE_TIMEOUT_MS` | `12000` | 타임트리·ICS 요청 제한 시간 |
| `TIMETREE_SYNC_ON_START` | `1` | 서버를 켤 때 한 번 동기화할지 |
| `HOMEHUB_TIMETREE_CONFIG_FILE` / `HOMEHUB_TIMETREE_SESSION_FILE` / `HOMEHUB_TIMETREE_ICS_FILE` | `data/timetree-config.json` / `data/timetree-session.json` / `data/timetree-upload.ics` | 저장 위치 재정의 |
| `HOMEHUB_ROUTINE_TICK_MS` | `30000` | 시간 예약을 몇 초마다 확인할지(5초~5분) |
| `HOMEHUB_ROUTINE_GRACE_MS` | `120000` | 예약 시각이 지난 뒤 이만큼까지는 실행(30초~15분) |
| `HOMEHUB_TTS` | `1` | `0`이면 음성 합성 끔(`/api/tts` → 503, 화면은 브라우저 음성) |
| `HOMEHUB_TTS_VOICE` | `ko-KR-SunHiNeural` | 기본 목소리 |
| `HOMEHUB_TTS_MAX_CHARS` | `300` | 한 번에 읽을 글자 수(40~600) |
| `HOMEHUB_TTS_TIMEOUT_MS` | `6000` | 합성 제한 시간(1~20초) |
| `HOMEHUB_TTS_CACHE` / `HOMEHUB_TTS_CACHE_TTL_MINUTES` | `60` / `30` | 문장 캐시 개수·유지 시간 |
| `HOMEHUB_TTS_RATE_PER_MINUTE` | `60` | 한 클라이언트 분당 요청 상한(0이면 제한 없음) |
| `HOMEHUB_TTS_ENDPOINT` | Edge 읽기 API | 테스트·자체 프록시용 주소 재정의 |
| `HOMEHUB_TTS_GEC_VERSION` | `2-143.0.3650.75` | Edge 토큰 형식·클라이언트 버전. 앞의 `2-`가 Sec-MS-GEC v2를 뜻한다(2026-10부터 v2만 허용, `1-`이면 403) |
| `HOMEHUB_AI_CHAT` | `1` | `0`이면 자유 질문 AI 대화를 끔(`/api/voice`는 기존 안내로) |
| `HOMEHUB_AI_PROVIDER` | `auto` | `auto` \| `gemini` \| `openai` — 하이브리드 AI 대화 프로바이더 |
| `HOMEHUB_GEMINI_API_KEY` / `GEMINI_API_KEY` | – | Gemini 키(서버에만). 있으면 자유 질문을 Gemini로 |
| `HOMEHUB_OPENAI_API_KEY` / `OPENAI_API_KEY` | – | OpenAI 키(서버에만). Gemini 키가 없으면 자유 질문을 OpenAI로 |
| `HOMEHUB_GEMINI_MODEL` / `HOMEHUB_OPENAI_MODEL` | `gemini-3.5-flash-lite` / `gpt-4o-mini` | AI 모델 이름 |
| `HOMEHUB_AI_TIMEOUT_MS` | `8000` | 자유 질문 한 건의 제한 시간(200~20000ms) |
| `HOMEHUB_VOICE_AUDIO_MAX_KB` | `4096` | `/api/voice-audio` 오디오 원본 상한(256KB~8MB) |
| `HOMEHUB_VOICE_AUDIO_TIMEOUT_MS` | `15000` | Gemini 오디오 요청 제한 시간(2~30초) |
| `HOMEHUB_VOICE_AUDIO_MAX_SECONDS` | `5` | 화면이 녹음을 멈추는 최대 시간(3~5초) |
| `HOMEHUB_MACRODROID_CONFIG_FILE` | `data/macrodroid.json` | 매크로드로이드 Device ID·매크로 이름·역방향 토큰 저장 위치 |
| `HOMEHUB_MACRODROID_TIMEOUT_MS` | `6000` | 웹훅 발신 제한 시간(1~20초) |

## 16. 정적 화면 — 거실 무대(`/monchhichi-homehub/`)

`monchhichi-homehub/` 폴더는 화면 한 벌(index.html·app.js·style.css·assets/)로, 서버가 같은 출처에서 그대로 내보낸다.

| 주소 | 응답 |
|---|---|
| `GET /monchhichi-homehub/` | `index.html` (`text/html`). 끝 슬래시가 없으면(`/monchhichi-homehub`) 302로 이 주소로 보낸다 — 상대 경로(`style.css`·`app.js`·`assets/…`)가 무대 폴더 안에서 풀리려면 끝 슬래시가 필요하다 |
| `GET /monchhichi-homehub/app.js` · `style.css` | 화면 스크립트·스타일 |
| `GET /monchhichi-homehub/assets/motions/*.png` · `motions.json` | 몬치치 캐릭터 사진과 모션 팩 매니페스트 |

- 허용 확장자만 내보낸다: `.html .css .js .mjs .json .png .webp .jpg .jpeg .svg .ico .mp3 .wav .woff2`. `README.md` 같은 문서는 404.
- `..`·`%2e%2e`로 폴더를 벗어나는 주소는 404다(path traversal 차단). 루트 `/`의 정적 허용 목록(`STATIC_NAMES`)과 `assets/` 규칙은 그대로다.
- 무대는 **별도의 새 API를 두지 않고** 위 1~15의 기존 API만 쓴다: `GET /api/status`(기기·`baby`·`timerAlerts`) · `GET /api/thinq`(`cards[]`의 `kind`, `summary.finished`) · `GET /api/thinq/events`(`kind` 워셔/드라이어 완료) · `POST /api/command`(`{route,target,action,params}`) · `POST /api/voice`(응답 `speech`) · `POST /api/tts`.
- 루트 홈허브 화면 상단 바의 `몬치치` 링크가 이 화면으로 가고, 무대 왼쪽 위 `← 홈허브`가 루트로 돌아온다.

## 17. 테스트

```bash
node --test test/*.test.mjs
```

`test/`에는 상태·명령·타이머·음성·AI 대화(Gemini/OpenAI 폴백)·릴레이·영속화·보안·대기 화면(D-day·일정·사진)·타임트리 연동·ThinQ 어댑터·시간 예약(루틴)·매크로드로이드 웹훅·TTS·TV(WOL·webOS·릴레이 폴백)·아이패드 충전 컷·프론트 검사가 있고, 실제 HTTP 서버를 포트 0으로 띄워 확인합니다. NORR 연동·ThinQ API·Edge TTS·AI 대화·webOS는 가짜 서버(목업 fetch·가짜 WebSocket)로 검증합니다 — 테스트는 실제 Gemini/OpenAI·실제 TV에 붙지 않습니다. 프론트는 `test/helpers.mjs`의 가짜 DOM 하네스로 `app.js`를 실제로 실행해 확인합니다.

## 18. 다산지앤지 홈브레인 — 조명·콘센트·난방 직접 제어

홈브레인 앱(`com.dasnagng.homebrain`)이 쓰는 **클라우드 REST API**에 서버가 직접 붙어 세대 조명·콘센트·난방을 읽고 제어합니다.
공기계 링콩이 LG ThinQ 앱을 누르던 길(8-C)과 달리, 이 경로는 폰 없이 서버만으로 동작합니다.

- 계정·비밀번호·단지 코드는 **환경변수로만** 받습니다. 응답·화면·로그에는 계정·토큰·동·호수를 싣지 않습니다.
- 설정이 없으면 `configured: false`로 **아무 요청도 보내지 않습니다**(ThinQ·HA와 같은 태도).
- 비밀번호는 평문 대신 **UTF-8의 SHA-256 소문자 hex**로 만들어 보냅니다(앱과 같은 방식). `HOMEBRAIN_PASSWORD_SHA256`을 주면 그 값을 그대로 씁니다.

### `GET /api/homebrain`

```json
{
  "ok": true,
  "configured": true,
  "mode": "live",
  "aptName": "…",
  "rooms": [{ "room_num": 1, "name": "거실", "key": "living" }],
  "lights": [{ "room": 1, "key": "living", "name": "거실", "on": true, "count": 2,
               "units": [{ "unit": 1, "on": false }, { "unit": 2, "on": true }] }],
  "sockets": [{ "room": 1, "key": "living", "name": "거실", "on": true, "count": 2,
                "units": [{ "unit": 1, "on": false, "power": 0 }] }],
  "heating": [{ "room": 1, "key": "living", "name": "거실", "unit": 1, "on": false,
                "mode": 0, "modeName": "off", "modeLabel": "난방 OFF",
                "target": 22, "current": 21, "error": "" }],
  "capabilities": { "light": 1, "wall_socket": 1, "heating": 1, "cooling": 0 },
  "syncedAt": "2026-12-14T01:00:00.000Z",
  "deviceCount": 6
}
```

- `syncedAt`은 마지막으로 홈브레인과 통신한 시각입니다. 서버는 `HOMEBRAIN_CACHE_TTL_MS`(기본 15초) 동안 캐시하고, `?refresh=1`이면 다시 읽습니다.
- `rooms[].key`는 음성·UI가 쓰는 이름(`living`·`bedroom1`~`3`·`room<번호>`)입니다. 방 이름은 홈브레인이 주는 이름을 그대로 씁니다. `안방`·`부부방`·`큰방`은 이 단지 도면의 `bedroom2`(방2)로 읽습니다.
- 실패해도 HTTP 200으로 `ok:false` + `message`를 돌려 화면이 조용히 안내합니다.

### 화면 — 홈브레인 12개 기기 보드

제어판의 **홈브레인 12개 기기** 섹션은 위 응답을 `거실·방1~3 × 조명·콘센트·난방` **12칸**으로 고정해 그립니다(방마다 한 묶음, 칸마다 켜기·끄기 스위치).

- 홈브레인에 등록되지 않은 칸은 **미등록**으로 자리만 지키고 스위치를 그리지 않습니다(어느 방의 무엇이 비었는지 한눈에 보이게).
- 12칸 밖의 기기(서재·주방처럼 이름이 다른 방)는 **그 밖의 기기** 묶음으로 따로 보여 줍니다.
- 조명은 방 전체 스위치 + 전등별 스위치, 콘센트는 구멍(유닛)별 스위치, 난방은 스위치 + ±1℃ + 외출·예약·온수 모드입니다.
- 모든 제어는 `POST /api/command`(`route: homebrain`)로 가고, 화면은 `X-Homehub-Key` 헤더를 붙입니다(키는 그 기기의 localStorage에만).

### `POST /api/homebrain/control`

```json
{ "type": "heating", "room": "bedroom1", "unit": 1, "action": "set_temperature", "temperature": 24 }
```

- `type`: `light` | `socket` | `heating`
- `room`: `living` | `bedroom1`~`3` | `room_num`(숫자). 이름이 먼저 맞고, 없으면 이 단지 기준 번호(거실 1 · 방1 2 · 방2 3 · 방3 4)로 찾습니다.
- `unit`: 콘센트 구멍·조명 칸 번호. 콘센트·난방은 **유닛이 하나면 생략 가능**, 여러 개면 `unit_required`와 `choices`를 돌려줍니다.
- `action`: 조명·콘센트 `turn_on` / `turn_off` / `toggle`, 난방 `turn_on` / `turn_off` / `set_temperature` / `set_mode`
- 응답은 `POST /api/command`와 같은 모양(`ok`·`message`·`speech`·`devices`…)에 `kind`·`room`·`unit`·`temperature`(·`mode`)가 붙습니다.

`POST /api/command`로도 같은 일을 합니다: `{ "route": "homebrain", "target": "homebrain.light.living", "action": "turn_on" }`.

### 홈브레인 API로 실제 보내는 요청 (앱 APK에서 확인)

| 동작 | 요청 |
| --- | --- |
| 로그인 | `POST /account/login2` — `account`·`password`(SHA-256 hex)·`apt_num`·`self_account=1`·`profile_num`·(설정 시)`dong`·`ho` |
| 토큰 갱신 | `POST /account/refresh` — `Authorization` 헤더 + `profile_num` |
| 지원 기능 | `GET /remote` → `{ light, wall_socket, heating, cooling }` |
| 조명·콘센트·난방 상태 | `GET /remote/light` · `GET /remote/wall_socket` · `GET /remote/heating` |
| 조명 켜기·끄기 | `PUT /remote/light/{room_num}[/{light_num}]` — `onoff=0\|1` |
| 콘센트 켜기·끄기 | `PUT /remote/wall_socket/{room_num}/{wall_socket_num}` — `onoff=0\|1` |
| 난방 켜기·끄기·모드 | `PUT /remote/heating/{room_num}/{unit_num}` — `mode=<0~6>` |
| 난방 온도 | `PUT /remote/heating/{room_num}/{unit_num}` — `temperature=<℃>` |

난방 모드 값(앱 화면 문구 그대로): `0` 난방 OFF · `1` 난방중 · `2` 외출 모드 · `3` 타이머 모드 · `4` 예약 모드 · `5` 온수 모드 · `6` 난방 잠금.

### 환경변수

| 이름 | 기본 | 설명 |
| --- | --- | --- |
| `HOMEBRAIN_ACCOUNT` | – | 홈브레인 앱 아이디 |
| `HOMEBRAIN_PASSWORD` | – | 평문 비밀번호(서버가 SHA-256 hex로 만들어 보냄) |
| `HOMEBRAIN_PASSWORD_SHA256` | – | 이미 만든 SHA-256 hex(있으면 평문보다 우선) |
| `HOMEBRAIN_APT_NUM` | – | 단지 코드 |
| `HOMEBRAIN_DONG` / `HOMEBRAIN_HO` | – | 동·호수를 함께 보내는 단지용(없으면 빼고 보냄) |
| `HOMEBRAIN_PROFILE_NUM` | `0` | 가족 프로필 번호 |
| `HOMEBRAIN_API_BASE` | `https://api.dasangng.co.kr` | 서버 주소(테스트·프록시용) |
| `HOMEBRAIN_USER_AGENT` | `Android_109` | 앱이 보내는 User-Agent |
| `HOMEBRAIN_TIMEOUT_MS` | `8000` | 요청 제한 시간(1~30초) |
| `HOMEBRAIN_CACHE_TTL_MS` | `15000` | 상태 캐시(5초~5분) |

## 19. 거실 LG TV — WOL로 켜기 + webOS LAN 직접 제어

TV는 LG ThinQ Connect 공식 API 목록에 없습니다. 지금까지는 링콩(폰)이 LG ThinQ 앱을 열어 손으로 눌렀죠(8-C).
이제 서버가 집 안에서 **직접** 켜고 끕니다. 세 길을 순서대로 씁니다.

| 순서 | 하는 일 | 필요한 설정 | 응답 표시 |
| --- | --- | --- | --- |
| ① 켜기 | UDP 매직 패킷(WOL) | `TV_MAC` | `simulated: false`, `wol: { sent: true }` |
| ② 끄기·볼륨·앱 | webOS SSAP(`ws://TV_IP:3001`) | `TV_IP` + `TV_WEBOS_KEY` | `transport: "webos"`, `pending` 없음 |
| ③ 폴백 | 링콩이 LG ThinQ 앱에서 누름 | `HOMEHUB_RELAY_KEY`(+NORR) | `transport: "relay"`, `pending: true`, `commandId` |

어느 길도 없으면 **켜짐/꺼짐을 바꾸지 않고** `simulated: true`로 이유를 말합니다(예전 HA 시뮬레이션처럼 "껐어요"라고 하지 않습니다).

### `GET /api/tv`

연결 상태 — **페어링 키 값은 나가지 않고** 여부만 나갑니다.

```json
{
  "ok": true,
  "tv": {
    "configured": true, "paired": true, "enabled": true,
    "ipConfigured": true, "port": 3001, "mode": "live",
    "wol": { "configured": true, "mac": "AA:BB:CC:DD:EE:FF" },
    "state": { "on": false, "volume": 12, "muted": false, "input": "HDMI 1" },
    "actions": ["turn_on","turn_off","volume_set","volume_step","volume_mute","select_source","launch_app"],
    "apps": [{ "id": "netflix", "label": "넷플릭스" }]
  }
}
```

### `POST /api/command` — TV

```json
{ "route": "webos", "target": "tv", "action": "turn_off" }
{ "route": "webos", "target": "tv", "action": "volume_set", "params": { "volume": 18 } }
{ "route": "webos", "target": "tv", "action": "volume_step", "params": { "delta": -5 } }
{ "route": "webos", "target": "tv", "action": "launch_app", "params": { "app": "netflix" } }
{ "route": "wol", "target": "tv", "action": "wake" }
```

- 동작 이름은 `tv_on`·`tv_off`·`tv_volume`·`tv_app`도 같은 뜻으로 받습니다. `target: "tv_off"`처럼 동작을 target에 담아 보내도 읽습니다.
- `target`은 `tv` 하나로 통일하되 `media_player.living_tv`·`switch.living_tv`도 받습니다.
- 응답의 `transport`(`webos`|`relay`)로 화면이 "바로 됐다 / 폰이 곧 한다"를 구분합니다. 폰이 결과를 보내면 `devices.tv`가 그때 바뀝니다.
- webOS 직결이 실패하면 `lan: { ok: false, code }`가 함께 오고 `code`는 `webos_pairing`·`webos_error`·`connect_failed`·`timeout`·`transport_unavailable` 중 하나입니다.

### webOS 첫 페어링 (한 번만)

1. `TV_IP`를 넣고 서버를 켭니다(같은 와이파이).
2. TV 화면에 "허용" 창이 뜨면 리모컨으로 **허용**을 누릅니다.
3. TV가 돌려준 client-key를 `TV_WEBOS_KEY`에 넣고 서버를 다시 켭니다. 다음부터는 창이 뜨지 않습니다.
   (키를 넣기 전에는 서버가 소켓을 열지 않습니다 — 창이 계속 뜨는 것을 막기 위해서입니다.)

## 20. 아이패드 홈허브 충전 컷 — 배터리 80%에서 플러그 끄기

거실 아이패드는 대기 화면으로 세워 두느라 밤새 꽂혀 있습니다. 잔량을 받아 **80% 이상이면 플러그를 끄고,
30% 이하이면 다시 켭니다**(사이는 그대로 — 경계에서 켜고 끄는 일이 반복되지 않게).
플러그는 어댑터가 조작합니다: `homebrain`(홈브레인 콘센트) · `relay`(링콩이 LG ThinQ 앱에서) · `none`(기록만).

새 엔드포인트는 모두 `X-Homehub-Key`(또는 `Authorization: Bearer`) 가드를 그대로 받습니다 — PR #147 규칙과 같습니다.

### `POST /api/ipad/battery` (별칭 `POST /api/charge/battery`)

아이패드 단축어·화면이 잔량을 보냅니다.

```json
{ "level": 82, "charging": true, "source": "shortcut" }
```

```json
{
  "ok": true, "level": 82, "charging": true,
  "enabled": true, "offAt": 80, "onAt": 30,
  "plug": { "on": false, "at": "2026-12-15T05:00:00.000Z", "source": "auto" },
  "adapter": { "type": "homebrain", "configured": true, "mode": "live", "label": "홈브레인 콘센트" },
  "actions": [{ "desired": "off", "ok": true, "action": "auto", "reason": "82% ≥ 80%", "message": "거실 콘센트를 껐어요." }],
  "moved": true,
  "message": "배터리 82% — 충전 플러그를 껐어요."
}
```

- `level`은 `percent`·`battery`·`value`로도 받고 `'82%'` 문자열도 됩니다. 숫자가 아니거나 0~100 밖이면 `400 { code: "bad_level" }`.
- 규칙이 움직이지 않으면 `actions: []`, `moved: false`이고 "지금은 그대로 둬요"라고 답합니다.
- 어댑터가 없거나 실패하면 `ok: false`·`skipped: "plug_not_configured"`로 **정직하게** 남기고 `plug.on`은 `null`(모름)로 둡니다. 같은 시도를 1분 안에 반복하지 않습니다(수동 조작은 예외).

### `GET /api/ipad/charge` (별칭 `GET /api/charge`)

```json
{
  "ok": true, "enabled": true, "offAt": 80, "onAt": 30,
  "level": 82, "charging": true, "batteryAt": "2026-12-15T05:00:00.000Z",
  "plug": { "on": false, "at": "2026-12-15T05:00:00.000Z", "source": "auto" },
  "adapter": { "type": "none", "configured": false, "mode": "off", "label": "어댑터 없음" },
  "rule": "배터리 80% 이상이면 플러그 끄기 · 30% 이하이면 켜기",
  "battery": { "level": 82, "charging": true, "source": "shortcut", "at": "…" },
  "history": [{ "at": "…", "level": 82, "action": "auto", "desired": "off", "ok": true, "reason": "82% ≥ 80%", "plug": "off" }]
}
```

`/api/status`의 `ipadCharge`는 이 중 이력을 뺀 같은 모양이고, `/api/config`의 `integrations.ipadCharge`는 기준·어댑터 종류만 담습니다.

### `POST /api/ipad/charge` (별칭 `POST /api/charge`) — 수동 조작·설정

```json
{ "action": "off" }                          // 지금 바로 끄기(이력 action: "manual")
{ "action": "auto" }                          // 지금 잔량으로 규칙을 다시 확인
{ "offAt": 85, "onAt": 40 }                   // 기준 바꾸기(onAt < offAt)
{ "enabled": false }                          // 규칙 잠시 끄기
```

- `onAt`이 `offAt`보다 크거나 같으면 `400 { code: "bad_threshold" }`.
- 응답의 `ok`는 **요청을 처리했다**는 뜻이고, 실제 플러그가 움직였는지는 `result.ok`(그리고 이력의 `ok`)로 봅니다 — 어댑터가 없으면 `ok: true`, `result.ok: false`, `result.skipped: "plug_not_configured"`입니다.
- 수동 조작은 자동 재시도 쿨다운(1분)에 막히지 않습니다.
- 저장한 기준은 상태 파일(`data/state.json`)에 남아 재시작 뒤에도 환경변수 기본값보다 우선합니다.

### `GET /api/ipad/charge/history?limit=50&order=asc`

최근 이력(기본 최신 50건, 최대 100건). `order=asc`면 오래된 것부터.

### 어댑터

| `IPAD_CHARGE_PLUG` | 실제로 하는 일 | 준비물 |
| --- | --- | --- |
| `homebrain` | `PUT /remote/wall_socket/{room}/{unit}` (18절) | `HOMEBRAIN_*` 계정, 방·유닛 번호 |
| `relay` | 릴레이 큐 `target: "charge.plug"` — 폰이 LG ThinQ 앱에서 플러그를 누름 | `HOMEHUB_RELAY_KEY`, 켜 둔 링콩 |
| `none`(기본) | 조작하지 않고 이력에 이유만 남김 | – |

새 플러그(Tapo·Shelly·HA switch 등)는 `lib/smartplug.mjs`의 `setPower(on)` 하나만 맞춰 붙이면 됩니다.

## 21. Home Assistant 연동 — 기기 목록·제어·하이브리드 AI 라우팅

`HA_BASE_URL`·`HA_TOKEN`이 있으면 Home Assistant REST API(`/api/`·`/api/states`·`/api/services/{domain}/{service}`)로 기기를 읽고 제어합니다. 설정이 없으면 `configured: false`로 아무 요청도 보내지 않고, 화면은 `설정 전` 안내만 보여 줍니다. 토큰은 응답·로그·오류 문구 어디에도 나가지 않습니다.

### `GET /api/ha/health`

`GET {HA_BASE_URL}/api/`에 `Authorization: Bearer <HA_TOKEN>`으로 물어 결과를 돌려줍니다(항상 HTTP 200).

```json
{ "ok": true, "configured": true, "reachable": true, "message": "API running." }
{ "ok": false, "configured": false, "reachable": false, "message": "Home Assistant가 아직 설정되지 않았어요. (HA_BASE_URL · HA_TOKEN)" }
{ "ok": false, "configured": true, "reachable": false, "code": "ha_unauthorized", "status": 401, "message": "Home Assistant 토큰이 올바르지 않아요. (HA_TOKEN)" }
```

### `GET /api/ha/devices`

`GET {HA_BASE_URL}/api/states`에서 `light`·`switch`·`climate`·`media_player`·`fan`·`cover`·`sensor`·`binary_sensor`만 골라 카드로 정리합니다. `HA_CACHE_TTL_MS`(기본 10초) 동안 캐시하고 `?refresh=1`이면 새로 읽습니다.

```json
{
  "ok": true, "configured": true, "reachable": true, "count": 9,
  "devices": [{
    "entity_id": "light.living_room", "domain": "light", "name": "거실 조명",
    "state": "on", "attributes": { "brightness": 180, "brightness_pct": 71 },
    "controllable": true
  }],
  "syncedAt": "2026-12-25T01:54:00.000Z"
}
```

- `controllable`: `light`·`switch`·`climate`·`media_player`·`fan`·`cover`는 `true`, `sensor`·`binary_sensor`는 `false`(읽기 전용).
- `attributes`에는 UI에 필요한 값만 담습니다(밝기, 온도·hvac_modes, 볼륨·source, percentage, current_position, 단위 등). `supported_features` 같은 원본 속성은 싣지 않습니다.
- 설정 전·연결 실패도 HTTP 200에 `ok:false` + `message`입니다.

### `POST /api/ha/control`

```json
{ "entity_id": "light.desk_lamp", "action": "turn_on", "brightness_pct": 70 }
```

- `entity_id`는 `도메인.객체` 형식의 **제어 가능한 도메인**만 받습니다(아니면 `400 invalid_entity`·`not_controllable`).
- 허용 동작(도메인별): `light` `turn_on`/`turn_off`/`toggle`/`set_brightness`(`brightness_pct` 0~100) · `switch` `turn_on`/`turn_off`/`toggle` · `climate` `turn_on`/`turn_off`/`set_temperature`(5~40℃)/`set_hvac_mode`(`off`·`heat`·`cool`·`heat_cool`·`auto`·`dry`·`fan_only`, 한국어 별칭 허용) · `media_player` `turn_on`/`turn_off`/`toggle`/`volume_set`(`volume_level` 0~1 또는 `volume_pct` 0~100)/`volume_mute`/`media_play`·`pause`·`play_pause`·`next_track`·`previous_track`·`stop`/`select_source` · `fan` `turn_on`/`turn_off`/`toggle`/`set_percentage`(0~100) · `cover` `open_cover`/`close_cover`/`stop_cover`/`toggle`/`set_position`(0~100).
- 검증을 통과하면 `POST {HA_BASE_URL}/api/services/{domain}/{service}`를 부르고 `{ ok, entity_id, domain, service, action, data, message }`를 돌려줍니다. 범위 밖 숫자·모르는 동작은 400, HA 오류는 502입니다.

### 하이브리드 AI 라우팅

HA가 **설정되어 있고 실제로 닿을 때만** 자유 질문(`/api/voice`의 `unparsed`·`/api/voice-audio`)의 AI 프롬프트에 짧은 기기 목록(`[Home Assistant 기기]` + `[홈브레인 기기]`)과 `[명령 라우팅]` 지시를 곁들입니다. AI는 `{"speech":"…","actions":[{"route":"ha","entity_id":"…","action":"…"},{"route":"homebrain","kind":"light","room":"bedroom2","action":"turn_off"}]}` 형식으로 답하고, 서버는 `validateHybridActions`로 **목록에 있는 기기·허용 동작·숫자 범위**만 통과시켜 HA는 `/api/services/…`, 홈브레인은 기존 실행기로 실행합니다. 목록 밖 기기·읽기 전용 센서·모르는 route는 `rejected`에 담고 실행하지 않습니다(응답 `hybrid:true`·`ok:false`). HA가 없거나 연결되지 않으면 이 지시와 목록을 넣지 않고 기존처럼 AI의 말만 돌려줍니다.

### 화면

제어판의 **Home Assistant** 섹션은 상태 배지(`설정 전` / `HA 연결됨` / `연결 끊김`), `연결 확인`(`/api/ha/health`), `새로고침`, 도메인별 기기 카드(전원·밝기·온도·모드·볼륨·음소거·커버)를 보여 줍니다. 설정 전에는 `HA_BASE_URL · HA_TOKEN 설정 시 기기 자동 표시` 안내만 나오고, 제어 실패는 카드 아래 오류 칸에 그대로 표시됩니다.
