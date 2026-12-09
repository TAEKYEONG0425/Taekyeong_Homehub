# 홈허브 백엔드 연동 계약

프론트엔드(`app.js`)가 기대하는 최소 API입니다. 인증(방 열쇠·API 키)은 **백엔드가 붙입니다.** 프론트엔드에는 비밀값이 없습니다.

공통: JSON, `Content-Type: application/json` 요청 시. 실패는 HTTP 4xx/5xx 또는 `{"ok": false, "message": "..."}`.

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
    "car":    { "engine": false, "locked": true, "climate": false, "temp": 22 }
  },
  "agents": {
    "homebrain": { "online": true, "last": "23:40 호출" },
    "imaju":     { "online": true },
    "nocktown":  { "online": true }
  },
  "weather": {
    "place": "대구", "temp": 3, "cond": "맑음", "icon": "clear", "dust": "보통"
  },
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
| `thinq` | `sensor.living_washer` | `start` / `pause` | – |
| `wol` | `switch.desk_pc` | `wake` | – |
| `agent` | `vehicle.primary` | `engine_start` / `engine_stop` | – |
| `agent` | `vehicle.primary` | `climate_on` / `climate_off` | `temperature` |
| `agent` | `vehicle.primary` | `lock` / `unlock` | – |
| `agent` | `homebrain` / `imaju` / `nocktown` | `call` / `status` | – |
| `scene` | – | – | `scene`: `living` / `bedroom` / `entry` / `away` / `car` |

씬(`scene`)은 백엔드가 기기 그룹으로 확장하는 것을 전제로 합니다. 프론트엔드도 미리 로컬 상태를 맞춰 두지만, 최종 권위는 백엔드 응답입니다.

## 3. `GET /api/weather`

```json
{ "place": "대구", "temp": 3, "cond": "맑음", "icon": "clear", "dust": "보통", "high": 8, "low": -2 }
```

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
