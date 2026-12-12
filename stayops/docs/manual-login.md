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
      ▼
[noVNC] /vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify 를 iframe 모달로 표시
      │  사장님이 화면에서 로그인
      │  POST /api/channels/manual-login/stop { sync: true }
      ▼
  4) 크롬에 SIGTERM → 쿠키를 디스크에 flush 하고 종료(10초 뒤에도 살아 있으면 SIGKILL)
  5) state.bridgePaused = false (브리지 재개)
  6) 그 채널 sync 작업 1건을 큐에 넣어 새 세션이 실제로 잡혔는지 확인
```

API:

| 경로 | 설명 |
| --- | --- |
| `GET /api/channels/manual-login/status` | `{ active, channelId, url, vncUrl, startedAt, bridgePaused, pid, display, xauthority, profile }` |
| `POST /api/channels/manual-login/start` | `{ channelId }` — `nol`·`naver`·`agoda`·`yeogi`·`kkulstay` 외에는 400 `bad_channel` |
| `POST /api/channels/manual-login/stop` | `{ sync?: true }` — 창을 닫고 브리지 재개(+세션 확인 sync 1회) |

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
- `resolveXauthority`: `/tmp/xvfb-run.*` 최신 선택, 환경변수 우선
- 서버 API: `STAYOPS_MANUAL_LOGIN_FAKE=1` 로 status/start/stop·`409 bridge_paused`·브리지 재개
- 브리지: 직접 로그인 중 `worker.runOnce` 가 claim 을 건너뛰는지
