# 채널 '직접 로그인' (noVNC 원격 화면)

놀·네이버·여기어때는 데이터센터 IP·자동화 브라우저에 Cloudflare 봇 검사나 2차 인증을 띄워,
저장된 아이디/비밀번호만으로는 로그인이 막힙니다.
이 기능은 **사장님이 원격 화면을 보면서 직접 로그인**하는 창을 서버의 가상 화면(`:99`)에 띄우고,
그 세션(쿠키)을 브리지(worker.js)와 **같은 크롬 프로필**에 남겨 이후 자동 작업이 이어받게 합니다.

## 동작 방식

```
[폰/PC 화면]  [🔑 직접 로그인] 버튼 (설정 → 채널 파트너 계정 / 채널 관리 카드)
      │  POST /api/channels/manual-login/start { channelId }
      ▼
[StayOps 서버]
  1) state.bridgePaused = true  → 브리지는 새 작업을 claim하지 않는다(같은 프로필 동시 사용 방지)
  2) 프로필 잠금(SingletonLock)이 풀리기를 최대 15초 기다린다
     · 주인이 이미 죽은 pid 면 그 잠금만 지운다 (살아 있는 크롬의 잠금은 건드리지 않는다)
  3) DISPLAY=:99 + XAUTHORITY(/tmp/xvfb-run.*/Xauthority 중 가장 최근 것)로
     화면 있는 크롬을 띄운다
     --user-data-dir=<STAYOPS_DATA_DIR>/browser/<채널>   ← 브리지와 100% 같은 경로
     --remote-debugging-port=<비어 있는 포트>            ← 저장 계정 자동 입력용(127.0.0.1, 창이 뜬 동안만)
  3-1) data/channel-secrets.json 에 그 채널의 loginId/password 가 있으면 그 포트로 붙어(CDP)
       로그인 화면의 **아이디·비밀번호 입력칸만** 미리 채운다. 로그인 버튼은 누르지 않는다
       (캡차·봇 확인·2차 인증만 사장님이 풀고 직접 누른다). 비밀번호는 로그·응답에 남기지 않는다.
      ▼
[noVNC] /vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify 를 iframe 모달로 표시
      │  사장님이 화면에서 로그인
      │  POST /api/channels/manual-login/stop { sync: true }
      ▼
  4) 크롬에 SIGTERM → 쿠키를 디스크에 flush 하고 종료(10초 뒤에도 살아 있으면 SIGKILL)
  5) state.bridgePaused = false (브리지 재개)
  6) 그 채널 sync 작업 1건을 큐에 넣어 새 세션이 실제로 잡혔는지 확인
```

## 창이 스스로 닫혔을 때 — 자동 재개 (2026-12-12 긴급)

`[로그인 완료 · 닫기]` 를 누르지 않고 **noVNC 안 크롬의 X 를 눌러 닫거나, 크롬이 어떤 이유로든 종료**되면
예전에는 `state.bridgePaused` 가 선 채로 남아 채널 조회·새로고침이 영원히 `조회 중…` 에 머물렀습니다.
이제는 다음 두 경로로 **즉시** 풀립니다.

| 경로 | 언제 | 하는 일 |
| --- | --- | --- |
| 크롬 `exit` / `close` 이벤트 | 창이 사라지는 순간 | 매니저가 `current` 를 비우고 `onExit` 콜백 → 서버가 `bridgePaused=false` · `manualLogin`(꺼짐, `endedReason:'window_closed'`) · `persist()`(=SSE `state-changed`) |
| 상태 조회 시 pid 생존 확인 | 서버 재기동으로 이어받은(adopt) 창이거나 늦게 확인된 경우 | `process.kill(pid, 0)` 로 죽었으면 `endedReason:'pid_gone'` 로 같은 정리 |

- 우리가 `stop()`(닫기 버튼)·채널 전환으로 죽인 것은 `entry.stopping` 표시로 구분해 **중복 알림을 보내지 않습니다**.
- 서버는 상태를 볼 때(`syncManualLogin`) `state.manualLogin.pid` 가 죽어 있는지도 한 번 더 확인합니다 —
  브리지가 몇 초마다 이 API 를 읽으므로, 창이 사라지면 브리지도 곧 다시 움직입니다.
- `state.manualLogin` 은 `null` 이 아니라 **꺼진 객체**(`active:false`)로 되돌립니다 — 화면·API 가 `autofill` 같은 필드를 그대로 읽기 때문입니다.

`GET /api/channels/manual-login/status` 응답에는 `endedAt` · `endedReason`(`user`/`window_closed`/`pid_gone`) · `statusNote` 가 함께 실립니다.

## 화면의 대기 표시 — 이유 + 60초 타임아웃

조회/새로고침이 브리지 때문에 대기 중이면 카드 버튼이 `조회 중…` 대신 **이유**를 보여 줍니다.

- 수동 로그인 창이 열려 있음 → `앞선 작업 대기 중 (야놀자 수동 로그인이 열려 있음)`
- 브리지만 멈춤 → `앞선 작업 대기 중 (브리지 일시 중지)`
- `POST /api/channels/live-status/refresh` 응답도 `bridgePaused` · `waitReason` 을 함께 돌려줍니다.
- 기다리는 상한은 **60초**(`CHV_WAIT_TIMEOUT_MS`, `public/app.js`)입니다. 넘기면 무한 `조회 중…` 대신
  `조회 시간 초과 — 잠시 후 다시 시도해 주세요 (앞선 작업 대기 중 …)` 를 화면에 남깁니다.

API:

| 경로 | 설명 |
| --- | --- |
| `GET /api/channels/manual-login/status` | `{ active, channelId, url, vncUrl, startedAt, bridgePaused, pid, display, xauthority, profile, autofill, autofillNote }` |
| `POST /api/channels/manual-login/start` | `{ channelId }` — `nol`·`naver`·`agoda`·`yeogi`·`kkulstay` 외에는 400 `bad_channel` |
| `POST /api/channels/manual-login/stop` | `{ sync?: true }` — 창을 닫고 브리지 재개(+세션 확인 sync 1회) |

## 저장 계정 자동 입력

설정(설정 → 채널 파트너 계정)에 저장해 둔 아이디·비밀번호를 **입력칸에 미리 채워** 둡니다.
이미 저장해 둔 계정을 원격 화면에서 또 타이핑하지 않게 하려는 것입니다.

- 채우는 곳: `data/channel-secrets.json` 의 해당 채널 `loginId` / `password` (서버 로컬, GitHub 미포함)
- 입력칸 고르기·채우기는 실행기와 같은 코드(`login-form.pickLoginFields`, `helpers.fillLogin`)를 씁니다
  — 숨은 '휴대폰 인증' 칸 같은 것을 아이디 칸으로 잘못 고르지 않습니다.
- **자동 제출 금지**: 로그인 버튼·Enter 를 누르지 않습니다. 캡차·봇 확인·인증을 풀고 사장님이 직접 누릅니다.
- **비밀번호는 로그에도 API 응답에도 남기지 않습니다**(상태 문자열만).
- 무슨 일이 있어도 **창을 죽이지 않고** 조용히 건너뜁니다. 결과는 `autofill` 상태로 알려 줍니다.

| `autofill` | 뜻 |
| --- | --- |
| `filled` | 저장된 계정으로 아이디·비밀번호 칸을 채웠다 |
| `no_credentials` | 저장된 계정이 없다 — 화면에서 직접 입력 |
| `no_fields` | 로그인 입력칸이 없다(이미 로그인된 화면 등) — 그냥 넘어감 |
| `cdp_unavailable` | 원격 화면(CDP) 연결 실패 — 화면에서 직접 입력 |
| `timeout` | 통 예산(기본 20초)을 넘겼다 — 화면에서 직접 입력 |
| `failed` | 사이트가 입력을 되돌렸다 등 — 화면에서 직접 입력 |
| `skipped` | 자동 입력을 껐다(`createManager({ autofill: false })`) |

예산은 `STAYOPS_MANUAL_LOGIN_AUTOFILL_BUDGET_MS` 로 바꿀 수 있습니다(기본 20000ms).

### 2026-12-12 보완 (실서버 실측 3가지)

1. **12초 예산 초과 → `cdp_unavailable` 오탐**
   예전 12초는 크롬이 막 뜬 느린 파트너센터에 모자랐습니다(연결 8초 + 페이지 6초 + 입력 8초까지 기다릴 수 있었음).
   → 예산 기본 20초, 기다림은 통 예산(`deadline`) 안에서만. 넘기면 `cdp_unavailable` 이 아니라 **`timeout`** 으로 알립니다.
   → 페이지 준비 판정은 `complete` 뿐 아니라 **`interactive`** 도 인정하고, DevTools WebSocket 이 아직 안 받는 순간을 위해 한 번 더 붙습니다.
2. **`__s` 재주입 실패**
   `cdp.attach` 로 붙은 창(직접 로그인)은 페이지가 다시 그려지면 페이지 도구(`__s`)가 사라져
   `ReferenceError: __s is not defined` 로 자동 입력이 통째로 실패했습니다.
   → `cdp.bindPage` 가 `Page.addScriptToEvaluateOnNewDocument` 로 **앞으로 열리는 모든 문서**에 `__s` 를 넣고,
   `helpers.fillLogin`·`evalWithAgent` 가 없거나 `__s` 오류가 나면 **한 번 더 넣고 재시도**합니다.
3. **영문 내부 오류문 노출**
   `autofillNote`·API 응답에 `ReferenceError: __s is not defined` 같은 영문 스택이 그대로 보였습니다.
   → 내부 오류문은 **서버 로그에만** 남기고, 화면·응답에는 한글 안내만 남깁니다(`sanitizeNote`).
   문구에 섞여 들어와도 괄호 안 영문과 `Error`/`WebSocket`/`ECONNREFUSED` 같은 토큰을 지우고, 한글이 없으면 기본 안내로 돌아갑니다.

필요하면 서버를 띄울 때 `STAYOPS_MANUAL_LOGIN_AUTOFILL=0` 으로 끌 수 있습니다(`server.js` 가 그 값을 `autofill` 옵션으로 넘깁니다).

브리지(`bridge/worker.js`)는 매 회차 시작 때 이 status 를 보고 `active` 면 claim 을 건너뜁니다.
혹시 그 사이 claim 을 시도하면 서버가 `409 bridge_paused` 로 막습니다.

## 실서버(haemil) 설정 값

서버에는 이미 `x11vnc + noVNC(websockify) + /vnc/ 프록시`가 구축되어 있고, 앱은 다음 값을 그대로 씁니다.

| 항목 | 값 / 규칙 |
| --- | --- |
| 화면 | `DISPLAY=:99` — `STAYOPS_VNC_DISPLAY` 로 바꿀 수 있음(기본 `:99`) |
| X 인증 | `XAUTHORITY` — `STAYOPS_XAUTHORITY`/`XAUTHORITY` 가 있으면 그 값, 없으면 **`/tmp/xvfb-run.*/Xauthority` 중 가장 최근 파일**을 시작할 때마다 찾아 넘김 |
| 프로필 | `path.join(STAYOPS_DATA_DIR || './data', 'browser', <채널>)` — 브리지 실행기와 같은 경로 |
| noVNC | `/vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify` — `STAYOPS_VNC_URL` 로 바꿀 수 있음 |
| 크롬 | `STAYOPS_CHROME`(기본 `/usr/bin/google-chrome`), UA·언어는 브리지와 동일(`STAYOPS_USER_AGENT`/`STAYOPS_LOCALE`) |

`xvfb-run -a` 는 실행할 때마다 `/tmp/xvfb-run.XXXXXX/Xauthority` 를 새로 만듭니다.
그 파일을 넘기지 않으면 크롬이 `Authorization required, but no authorization protocol specified` 로 바로 죽기 때문에,
**시작할 때마다 가장 최근 것을 다시 찾습니다.** 인증 파일이 이 화면의 것이 아니어서 죽으면
`XAUTHORITY` 없이 **한 번만** 다시 시도하고, 그래도 안 되면 `code:'chrome_exit'` 으로 이유를 돌려줍니다.

> 서버에 설치된 `stayops-vnc-login <channelId>` / `stayops-vnc-login --stop` 스크립트는 **수동 점검용**으로 남겨 둡니다.
> 앱은 Node 가 직접 크롬을 띄우고 닫습니다 — 같은 `userDataDir`·`DISPLAY`·`XAUTHORITY` 를 코드가 보장하고,
> 브리지와의 프로필 잠금 경합까지 한 곳에서 처리하기 위해서입니다. (같은 프로필을 두 프로그램이 동시에 열면 안 됩니다.)

## 확인

```bash
curl -s localhost:3000/api/channels/manual-login/status
# → {"ok":true,"active":false,...,"vncUrl":"/vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify","display":":99",...}

curl -s -XPOST localhost:3000/api/channels/manual-login/start \
  -H 'content-type: application/json' -d '{"channelId":"nol"}'
# → active:true, pid:…, xauthority:"/tmp/xvfb-run.…/Xauthority", bridgePaused:true
# 브리지 로그: "직접 로그인 중이라 쉼"
```

창이 안 뜨면:

- `code:'chrome_exit'` + `Authorization required` → `XAUTHORITY` 후보가 그 화면 것이 아님. `STAYOPS_XAUTHORITY` 로 고정
- `code:'chrome_exit'` (다른 메시지) → Xvfb `:99` 가 떠 있는지(`DISPLAY=:99 xdpyinfo`), 크롬 경로가 맞는지
- `code:'profile_locked'` → 브리지가 그 채널 프로필로 작업 중. 20초쯤 뒤 다시
- 화면만 까맣다 → x11vnc·websockify 가 켜져 있는지, `/vnc/vnc.html` 이 열리는지. noVNC 는 `path=vnc/websockify` 로 웹소켓 주소를 잡으므로 프록시가 `/vnc/websockify` 를 넘겨 주는지도 확인
- 화면 위에 `--no-sandbox` 경고 띠(unsupported command-line flag)가 뜨던 문제 → 크롬 인자에 `--test-type` 을 넣어 띄운다

## 보안

이 화면은 **로그인된 브라우저 그 자체**입니다. StayOps 와 같은 보호(Cloudflare Access·비밀번호·VPN) 뒤에만 두세요.
`/vnc/` 와 `/websockify` 를 공개 주소로 열어 두면 누구나 파트너센터 세션을 조작할 수 있습니다.

## 테스트

```bash
cd stayops && TZ=Asia/Seoul npm test
```

`test/manual-login.test.js` 는 실제 크롬을 띄우지 않습니다:

- 매니저 단위: 가짜 spawn 으로 실행 인자(`--user-data-dir`·`DISPLAY`·`XAUTHORITY`·`--test-type`), 재사용·전환·잠금·종료·인증 재시도
- 자동 입력: 가짜 CDP 로 `filled`·`no_credentials`·`no_fields`·`cdp_unavailable`·`failed` 상태, 로그인 버튼을 누르지 않음, 비밀번호가 로그·응답에 없음
- 가짜 DevTools 서버(진짜 WebSocket): `cdp.attach` 가 `/json/version` 을 읽고 붙어 `Target.attachToTarget`·`Runtime.evaluate` 만 쓰는지(`Page.close`·`Page.navigate`·`Input.*` 없음)
- `resolveXauthority`: `/tmp/xvfb-run.*` 최신 선택, 환경변수 우선
- 서버 API: `STAYOPS_MANUAL_LOGIN_FAKE=1` 로 status/start/stop·`409 bridge_paused`·브리지 재개
- 브리지: 직접 로그인 중 `worker.runOnce` 가 claim 을 건너뛰는지

`test/manual-login-autorelease.test.js` 는 **창이 스스로 닫힌 경우**를 봅니다(2026-12-12 긴급):

- 크롬 `exit`/`close` 이벤트 → 즉시 해제 + `onExit` 한 번만 / `stop()`·전환은 알리지 않음
- adopt 한 창의 pid 가 죽으면 상태 조회만으로 `pid_gone` 해제(실제 프로세스를 띄워 `--user-data-dir` 로 adopt)
- 서버 API: `STAYOPS_MANUAL_LOGIN_FAKE_AUTO_EXIT_MS` 로 "X 를 눌러 닫힘"을 재현 → `active:false`·`bridgePaused:false`·`state.json` 저장·SSE `state-changed`·브리지 재개
- 화면: 대기 이유 문구, 60초 타임아웃 문구, 캐시 버스트(`?v=20261212w`)
