# 프런트 PC 객실 화면 · 밝히는 CCTV (아웃바운드 WSS 역터널)

프런트 PC 에 떠 있는 **두 개의 창**을 폰·PC 브라우저에서 그대로 봅니다.

| 슬롯 | 무엇 | 주소 | 조작 |
| --- | --- | --- | --- |
| `smp` | **1번 창** SMP 객실 현황판 | `/front-viewer/` | 보기 + **터치**(클릭·더블클릭·스크롤) |
| `cctv` | **2번 창** JWC CMS `6-3F` 밝히는 CCTV | `/cctv/bright/` | **읽기 전용** — 16:9, **볼 때만 송출(온디맨드)** |

```
[프런트 PC]  1번 창(SMP)   2번 창(JWC CMS 6-3F)
                 └──── HaemilViewer.exe ────┘
                            │ 아웃바운드 WSS 한 줄 (프런트 PC → 서버)
                            ▼
[StayOps 서버]  /api/front-viewer/ws  →  lib/front-viewer/hub.js
                 ├─ GET  /api/front-viewer/status            연결·창 제목·해상도·프레임 시각
                 ├─ GET  /api/front-viewer/stream/<slot>     MJPEG 실시간 화면
                 ├─ GET  /api/front-viewer/frame/<slot>.jpg  한 장 스냅숏
                 ├─ POST /api/front-viewer/watch              2번 창 온디맨드 송출 start/stop
                 ├─ POST /api/front-viewer/control           1번 창 터치 (2번 창은 403)
                 ├─ POST /api/front-viewer/select            창 다시 고르기
                 ├─ GET  /front-viewer/                      1번 창 화면
                 └─ GET  /cctv/bright/                       2번 창 화면(읽기 전용)
                            ▲
                     폰·PC 브라우저(같은 Basic Auth 계정)
```

- 프런트 PC 는 **들어오는 포트를 열지 않습니다.** 연결은 항상 프런트 PC → 서버(아웃바운드) 하나입니다.
- 화면은 **JPEG(변화 감지 푸시)** 로만 흐릅니다. 영상 스트림 프로토콜(RTSP 등)이 아니라서 방화벽·코덱 문제가 없습니다.
- **토큰이 없으면 터널을 열지 않습니다**(공개 중계 금지). 서버 쪽 외부 npm 의존성은 0개 — Node 22 내장 모듈과
  `lib/home-agent/ws.js` 의 RFC6455 서버 유틸을 그대로 씁니다.
- **2번 창은 읽기 전용**입니다. `/api/front-viewer/control` 로 `slot: "cctv"` 가 오면 서버가 `403 read_only` 로
  거절하고 프런트 PC 로 아무것도 보내지 않습니다(허브·실행 파일 양쪽에서 한 번 더 막습니다).
- **2번 창은 온디맨드**입니다 — 폰에서 **[▶ CCTV 보기]** 를 누른 동안에만 프런트 PC 가 그 창을 찍어 보내고,
  보는 사람이 없으면 대기(**0fps**)입니다. 화면을 닫으면 약 7초(`watchGraceMs`) 유예 뒤에도 시청자가 0명이면
  서버가 자동으로 송출을 멈춥니다(`watch: { slot: "cctv", active: false }`).

---

## 1. 서버(haemil) 준비

### 1-1. 토큰 정하기

영문·숫자·`-`·`_` 만 쓰는 긴 값을 하나 만듭니다(웹소켓 서브프로토콜 이름에도 들어갑니다).

```bash
openssl rand -hex 24        # 예: 9a3f…  (서버와 프런트 PC 양쪽에 같은 값을 넣습니다)
```

### 1-2. 서버 환경변수

`stayops` 서비스를 띄우는 환경(예: `deploy/stayops-bridge.service` 의 `Environment=` 또는 `/etc/stayops.env`)에 넣습니다.

```ini
STAYOPS_FRONT_VIEWER_TOKEN=<1-1 에서 만든 토큰>
# 선택: 연결 감시 주기(ms). 기본 20000.
# STAYOPS_FRONT_VIEWER_HEARTBEAT_MS=20000
# 선택: 2번 창 온디맨드 유예(ms) — 시청자가 0명이 된 뒤 이만큼 기다렸다가도 0명이면 송출 중단. 기본 7000.
# STAYOPS_CCTV_WATCH_GRACE_MS=7000
```

서비스를 다시 시작하면 부팅 로그에 이 줄들이 보입니다.

```
[stayops][front-viewer]  (아직 연결 없음)
```

토큰을 넣지 않으면 화면은 열리지만 계속 `프런트 화면 끊김` 이고, 터널 입구(`/api/front-viewer/ws`)는
`503 front viewer token is not configured` 로 닫힙니다.

### 1-3. Caddy — `/api/front-viewer/ws` 만 Basic Auth 예외

프런트 PC 의 실행 파일은 Basic Auth 창을 띄울 수 없습니다. **터널 입구 한 곳만** 예외로 두고 토큰으로 보호합니다.

```
stayops.193-123-164-212.sslip.io {
    # 프런트 PC 뷰어의 아웃바운드 터널 — Basic Auth 예외(토큰 인증)
    @frontViewerWs path /api/front-viewer/ws
    handle @frontViewerWs {
        reverse_proxy 127.0.0.1:3000
    }

    # 나머지는 지금처럼 Basic Auth
    handle {
        basic_auth {
            haemil <해시>
        }
        reverse_proxy 127.0.0.1:3000
    }
}
```

> `/front-viewer/`·`/cctv/bright/`·`/api/front-viewer/status`·`/stream/*`·`/control` 은 **예외로 두지 마세요.**
> 폰·PC 브라우저가 이미 Basic Auth 안쪽(로그인한 상태)에서 부릅니다.
> `/api/front-viewer/ws` **한 곳만** 예외입니다.

> MJPEG 이 프록시에서 버퍼링되면 화면이 몇 초씩 늦게 옵니다. 서버가 `X-Accel-Buffering: no` 를 보내지만,
> Caddy 가 `flush_interval -1` 을 쓰는 구성이면 그대로 두면 됩니다.

토큰이 틀리면 서버가 `401` 로 끊고 로그에 `프런트 PC 뷰어 거절: 토큰이 맞지 않습니다.` 를 남깁니다.
실행 파일은 토큰을 **헤더**(`x-stayops-front-viewer-token`)로 보내고, 안 되면 **서브프로토콜**
(`stayops-token-<토큰>`)로도 보냅니다. 서버는 `Authorization: Bearer …`·`?token=…` 도 받습니다(점검용).

---

## 2. 프런트 PC 준비 (Windows)

1. **만들기** — 둘 중 하나
   - **`front-viewer/build-exe.bat` 더블클릭** (가장 빠름, 인터넷 필요 없음 — Windows 기본 `csc.exe` 사용)
   - 저장소에 `.github/workflows/front-viewer-exe.yml` 이 들어간 뒤에는 GitHub → **Actions** → `front-viewer-exe`
     → 최근 실행 → **Artifacts** → `HaemilViewer`
2. `HaemilViewer.exe` 를 빈 폴더(예: `C:\Haemil\`)에 둡니다.
3. 더블클릭 → *"관리자 권한으로 실행하시겠습니까?"* → **예**
   (`app.manifest` 의 `requireAdministrator` — SMP 창이 관리자 권한이어도 터치가 닿게 하려는 것입니다.)
4. **[설정 (서버·토큰)]** → 토큰 칸에 `STAYOPS_FRONT_VIEWER_TOKEN` 과 같은 값을 넣고 **[저장]**.
   → 같은 폴더의 `viewer.json` 에 저장되고 자동으로 다시 연결합니다.
5. **[1번 창 선택 (SMP)]**, **[2번 창 선택 (CCTV)]** 로 두 창을 고릅니다.
   → 같은 폴더의 `window.json` 에 기억됩니다(다음 실행 때 자동으로 다시 찾습니다).

`.NET Framework 4.x` 는 Windows 기본 포함이라 따로 설치할 것이 없습니다(Node.js 도 필요 없습니다).
이 창은 **켜 두세요.** 닫으면 화면이 끊깁니다(부팅 때 자동 실행하려면 이 exe 의 바로가기를 시작프로그램에 넣습니다).

### 실행 파일이 하는 일

| 상황 | 동작 |
| --- | --- |
| 서버 연결 끊김 | **지수 백오프** 1s → 2s → 4s → 8s → 16s → 32s → 60s(최대) 로 계속 재시도 |
| 창을 고르지 않음 | 서버에 `selected:false` 를 알려 화면에 "창을 고르세요" 안내를 띄움 |
| 창이 닫힘 | `selected:false` 로 알리고 목록에서 다시 고르게 함 |
| 창이 최소화됨 | 검은 화면이 올라가지 않도록 **보내지 않음**(화면은 '잠깐 멈춤') |
| 화면이 그대로 | 2.5초(`forceEveryMs`)마다 한 장만 보냄 — 회선·CPU 절약 |
| 화면이 바뀜 | 24×14 흑백 지문으로 비교해 바뀐 만큼만 최대 `maxFps` 로 보냄 |
| 2번 창 — 시청 전 | **보내지 않음**(대기 0fps). 서버가 `{type:'watch', slot:'cctv', active:true}` 를 주면 시작 |
| 2번 창 — 시청 종료 | `active:false` 를 받으면 바로 멈추고 대기(지문·시각 초기화) |
| 1번 창 클릭·스크롤 | `PostMessage`(WM_LBUTTONDOWN/UP·DBLCLK·MOUSEWHEEL) — 좌표는 0~1 비율 |
| 2번 창 제어 요청 | **보내지 않음**(읽기 전용) |

### 화면 크기·품질

`viewer.json` 에서 조절합니다(기본값).

| 슬롯 | 크기 | 초당 | JPEG 품질 |
| --- | --- | --- | --- |
| `smp` (1번 창) | 창 전체를 줄이지 않고 **16개 객실 타일만 잘라 원본 해상도**(잘린 폭이 1600px 넘을 때만 1600px 로 축소) | 4 | 85 이상 |
| `cctv` (2번 창) | 640×360 (**16:9** 유지) | 3 | 56 |

`viewer.json.example` 을 `viewer.json` 으로 복사해 고쳐도 되고, 프로그램의 [설정] 화면으로도 됩니다.
2번 창은 **16:9(640×360)** 그대로 두세요 — 화면(`/cctv/bright/`)이 16:9 무대에 맞춰 그립니다.
1번 창은 `width`/`height` 를 쓰지 않습니다(상태 표시용) — 크기는 잘라 낸 원본 해상도가 정합니다.
1번 창은 고화질로 올라가므로 **회선이 느리면 `maxFps` 를 낮추세요**(품질은 85 아래로 내려가지 않습니다).

---

## 3. 확인

```bash
# 서버에서 — 연결 여부 + 두 창의 제목·해상도·프레임 시각
curl -s localhost:3000/api/front-viewer/status | python3 -m json.tool
# → {"ok":true,"connected":true,
#    "slots":{"smp":{"live":true,"title":"SMP 객실 현황판","width":720,"height":450,"atKst":"22:41:03","fps":3.8},
#             "cctv":{"live":true,"title":"JWC CMS 6-3F","width":640,"height":360,"readOnly":true,...}}}

# 1번 창 한 장(JPEG)
curl -s -o /tmp/smp.jpg -w '%{http_code} %{size_download}\n' localhost:3000/api/front-viewer/frame/smp.jpg

# 1번 창 클릭(가운데)
curl -s -X POST localhost:3000/api/front-viewer/control \
  -H 'Content-Type: application/json' -d '{"slot":"smp","action":"click","x":0.5,"y":0.5}'
# → {"ok":true,"forwarded":true,"slot":"smp","action":"click"}

# 2번 창 제어는 반드시 403
curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/api/front-viewer/control \
  -H 'Content-Type: application/json' -d '{"slot":"cctv","action":"click","x":0.5,"y":0.5}'
# → 403
```

폰·PC 브라우저:

- `https://stayops.193-123-164-212.sslip.io/front-viewer/` — 1번 창, 보기 + 터치
  (한 번 탭 = 클릭, 두 번 탭 = 더블클릭, 세로로 끌기·휠 = 스크롤)
- `https://stayops.193-123-164-212.sslip.io/cctv/bright/` — 2번 창, **보기 전용**, 16:9
  (가운데 실제 영상만 크롭 · **[▶ CCTV 보기]** 를 누른 동안에만 송출 · **[■ 그만 보기]** 또는 화면을 닫으면 7초 유예 뒤 중단)

두 화면 모두 **연결 안 됨 / 창 미선택 / 잠깐 멈춤** 을 친절한 안내로 보여 주고, 2.5초마다 상태를 다시 확인합니다.

### API 요약

| 메서드·경로 | 하는 일 | 오류 |
| --- | --- | --- |
| `GET /api/front-viewer/status` | `connected`, `slots.smp`, `slots.cctv`(프레임 시각·해상도·창 제목·fps), `watch`(2번 창 시청 상태) | — |
| `GET /front-viewer/` | 1번 창 화면(보기+터치) — 머리말·하단 정보줄 없이 꽉 채움, 우측 상단 `[↻]` | — |
| `GET /cctv/bright/` | 2번 창 화면(읽기 전용, 16:9) — 가운데 영상만 크롭, `[▶ CCTV 보기]` | — |
| `POST /api/front-viewer/watch` | `{slot:'cctv', action:'start'\|'stop'}` → 2번 창 온디맨드 송출 | `400 not_on_demand` · `400 bad_action` |
| `GET /api/front-viewer/stream/<slot>` | MJPEG(`multipart/x-mixed-replace; boundary=stayopsframe`) | — |
| `GET /api/front-viewer/frame/<slot>.jpg` | 마지막 프레임 JPEG | `409 no_frame` |
| `POST /api/front-viewer/control` | `{slot, action, x, y, dy, key, text}` → 1번 창 | `403 read_only`(cctv) · `409 front_viewer_offline` · `400` |
| `POST /api/front-viewer/select` | `{slot}` → 프런트 PC 에 창 선택 창을 띄움 | `409 front_viewer_offline` |
| `WS /api/front-viewer/ws` | 프런트 PC 실행 파일이 붙는 터널(토큰 필수) | `401` · `503` |

`action`: `click` · `dblclick` · `move` · `scroll`(`dy`: 한 칸 = 1, 위로 = +) · `key`(`enter`·`esc`·`tab`·`up`… ) · `text`

---

## 4. 문제가 생기면

| 증상 | 확인 |
| --- | --- |
| 화면에 `프런트 화면 끊김` | 서버에 `STAYOPS_FRONT_VIEWER_TOKEN` 이 있는지(1-2), 실행 파일의 토큰이 같은지 |
| 실행 파일은 연결됐는데 화면이 안 옴 | 창을 아직 고르지 않음 → [1번 창 선택] / [2번 창 선택] |
| `창을 기다리는 중` | 창 제목이 바뀌었을 수 있음 → [창 다시 찾기] |
| 화면이 까맣다 | 그 창이 최소화 상태(최소화를 풀어 주세요) |
| 터치가 안 먹는다 | 실행 파일을 관리자 권한으로 실행했는지, SMP 창이 살아 있는지 |
| 화면이 몇 초 늦다 | `maxFps`·`width` 를 줄이거나, 프런트 PC 회선·Caddy 버퍼링 확인 |
| 토큰 401 (`로그: 토큰이 맞지 않습니다`) | 대소문자·공백까지 같은지, 영문·숫자·`-`·`_` 만 썼는지 |

---

## 5. 테스트

```bash
cd stayops && TZ=Asia/Seoul npm test
```

`test/front-viewer.test.js` 가 실제 프런트 PC·실제 창 없이 다음을 확인합니다.

- **터널**: 가짜 프런트 PC(진짜 WebSocket 클라이언트)가 `/api/front-viewer/ws` 로 붙어 `connected` 가 되는지
- **토큰 거부**: 틀린 토큰은 401 로 끊고, 토큰 없는 서버는 터널을 아예 열지 않는지
- **2개 슬롯**: `smp`·`cctv` 프레임이 각각 도착하고 제목·해상도·프레임 시각이 상태에 보이는지
- **온디맨드**: 시청 전 `active:false` · 프레임 무시 → `[▶ CCTV 보기]` 로 `active:true` → 종료·스트림 끊김 뒤
  유예(900ms, 테스트) 뒤 `active:false` 가 프런트 PC 로 가는지
- **화면**: `/front-viewer/`·`/cctv/bright/` 응답, 2번 창 크롭·온디맨드 버튼, 1번 창 빈 여백 없음, MJPEG 경계선·JPEG, 스냅숏
- **제어**: 1번 창 클릭·더블클릭·스크롤이 프런트 PC 로 전달되고, **2번 창 제어는 403 으로 막히는지**
- **끊김**: 프런트 PC 가 끊기면 `connected:false` 가 되고 제어가 `409` 가 되는지

`front-viewer/` 실행 파일은 `front-viewer/build-exe.bat`(Windows 기본 `csc.exe`)로 바로 빌드하거나,
`.github/workflows/front-viewer-exe.yml` 이 저장소에 들어간 뒤에는 `windows-latest` Actions 가 빌드해
Artifact 로 올립니다(자동: `front-viewer/**` 변경 / 수동: `workflow_dispatch`).
