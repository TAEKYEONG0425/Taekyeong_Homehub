# 집 PC 원격 크롬 (아웃바운드 WSS 역터널)

놀·네이버·여기어때·아고다·꿀스테이의 파트너센터는 **데이터센터 IP·자동화 브라우저**에
Cloudflare 봇 검사나 2차 인증을 띄웁니다. haemil 서버(1GB)에서 띄운 크롬으로는 로그인이 막히기 쉽습니다.

이 기능은 **집 PC 의 진짜 크롬**을 서버가 쓰게 합니다.

```
[집 PC]  Chrome (DevTools 127.0.0.1:9222)  ←  agent/home-pc-agent.mjs
                                                   │  집 PC → 서버 (아웃바운드 WSS 한 줄)
                                                   ▼
[StayOps 서버]  /api/home-agent/ws  →  lib/home-agent/hub.js
                 ├─ GET /api/home-agent/status            (화면 배지: 집 PC 연결됨/끊김, SSE)
                 ├─ GET /api/home-agent/json/version      (집 PC 크롬의 DevTools 주소)
                 ├─ GET /api/home-agent/json/list
                 └─ WS  /api/home-agent/devtools/...       (탭 하나의 CDP 중계)
                                                   ▲
                              실행기(bridge/driver-local.js) · cdp.attachRemote
```

- 집 PC 는 **들어오는 포트를 새로 열지 않습니다.** 연결은 항상 집 PC → 서버(아웃바운드) 하나입니다.
- 크롬 DevTools 는 `127.0.0.1` 에만 열립니다(에이전트가 크롬을 그렇게 띄웁니다).
- 서버가 집 PC 에 시킬 수 있는 일은 **⑴ `/json`·`/json/version`·`/json/list` 읽기 ⑵ `/devtools/...` 탭 중계** 뿐입니다.
  그 밖의 경로는 에이전트·서버 양쪽에서 거절합니다(`403`).
- 토큰이 없으면 터널 자체를 열지 않습니다(공개 중계 금지). 외부 npm 의존성은 없습니다 — Node 22 내장 모듈만 씁니다.

---

## 1. 서버(haemil) 준비

### 1-1. 토큰 정하기

영문·숫자·`-`·`_` 만 쓰는 긴 값을 하나 만듭니다(웹소켓 프로토콜 이름에도 들어가기 때문).

```bash
openssl rand -hex 24        # 예: 5f1c… (이 값을 서버와 집 PC 양쪽에 똑같이 넣습니다)
```

### 1-2. 서버 환경변수

`stayops` 서비스를 띄우는 환경(예: `deploy/stayops-bridge.service` 의 `Environment=` 또는 셸)에 넣습니다.

```ini
STAYOPS_HOME_AGENT_TOKEN=<1-1 에서 만든 토큰>
# 실행기가 집 PC 크롬을 쓰게 하려면:
#  1/true/auto  = 집 PC 가 붙어 있으면 집 PC 크롬, 아니면 서버 로컬 크롬
#  require      = 집 PC 만 (끊기면 그 작업은 오류로 끝남 — 로컬로 몰래 넘어가지 않음)
STAYOPS_HOME_AGENT_ENABLED=1
```

서비스를 다시 시작하면 부팅 로그에 다음이 보입니다.

```
[stayops][home-agent]  (아직 연결 없음)
```

### 1-3. Caddy — `/api/home-agent/ws` 는 Basic Auth 예외

집 PC 에이전트는 Windows 배치로 실행되므로 Basic Auth 창을 띄울 수 없습니다.
**터널 입구 한 곳만** Basic Auth 에서 빼고, 대신 토큰으로 보호합니다.

```
stayops.193-123-164-212.sslip.io {
    # 집 PC 에이전트의 아웃바운드 터널 — Basic Auth 예외(토큰 인증)
    @homeAgentWs path /api/home-agent/ws
    handle @homeAgentWs {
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

> `/api/home-agent/status`·`/json/*`·`/devtools/*` 는 **예외로 두지 마세요.**
> 화면과 실행기는 이미 Basic Auth 안쪽(서버 로컬·로그인한 브라우저)에서 부릅니다.
> `/api/home-agent/ws` 만 예외입니다.

토큰이 틀리면 서버가 `401` 로 끊고 로그에 `집 PC 터널 거절: 토큰이 맞지 않습니다.` 를 남깁니다.

> 에이전트는 토큰을 **WebSocket 서브프로토콜**(`stayops-token-<토큰>`)로 보냅니다.
> Node 내장 WebSocket 은 헤더를 직접 넣을 수 없고, Windows 더블클릭 배치에서 헤더를 붙이기도 어렵기 때문입니다.
> 서버는 `Authorization: Bearer …` · `x-stayops-home-agent-token` · `?token=…` 도 함께 받습니다(점검·다른 클라이언트용).
> 토큰에 공백·한글·특수문자가 있으면 프로토콜 이름으로 쓸 수 없으니 영문·숫자·`-`·`_` 만 쓰세요.

---

## 2. 집 PC 준비 (Windows)

1. **Node.js 22 이상** 설치 — <https://nodejs.org> (LTS). `node -v` 로 확인.
2. 이 저장소의 `stayops/agent/` 폴더를 집 PC 로 복사합니다.
   (`home-pc-agent.mjs`, `start-stayops-agent.bat`, `.env.example` 세 파일이면 됩니다. 나머지 stayops 코드는 필요 없습니다.)
3. `.env.example` 을 **`.env`** 로 복사하고 두 줄을 채웁니다.

   ```ini
   STAYOPS_SERVER_WS_URL=wss://stayops.193-123-164-212.sslip.io/api/home-agent/ws
   STAYOPS_HOME_AGENT_TOKEN=<1-1 에서 만든 토큰>
   ```

4. **`start-stayops-agent.bat` 더블클릭.**
   - 처음이면 크롬이 **새 프로필**(`%LOCALAPPDATA%\StayOps\home-chrome`)로 뜹니다.
   - 이 창을 닫으면 연결이 끊깁니다. 켜 두세요(부팅 때 자동 시작하려면 이 배치의 바로가기를 시작프로그램에 넣습니다).

집 PC 의 **평소 크롬 프로필**을 쓰고 싶으면 `.env` 에 이걸 넣습니다.

```ini
STAYOPS_CHROME_USER_DATA_DIR=C:\Users\me\AppData\Local\Google\Chrome\User Data
```

> 같은 프로필을 두 크롬이 동시에 열 수는 없습니다. 그 프로필의 크롬을 **모두 닫은 뒤** 에이전트를 실행하세요.
> (그냥 새 프로필을 쓰는 쪽이 안전합니다. 파트너센터 로그인은 그 창에서 한 번만 하면 됩니다.)

### 에이전트가 하는 일

| 상황 | 동작 |
| --- | --- |
| 크롬이 이미 `127.0.0.1:9222` 에 DevTools 를 열고 있음 | 그 크롬을 **재사용**(새로 띄우지 않음) |
| 없음 | `chrome.exe --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir=…` 로 띄움 |
| 서버 연결 끊김 | **지수 백오프** 1s → 2s → 4s → 8s → 16s → 32s → 60s(최대) 로 계속 재시도 |
| 30초 넘게 붙어 있었다가 끊김 | 정상 연결로 보고 백오프를 1s 부터 다시 셈 |
| 창을 닫음(Ctrl+C·창 닫기) | 연결만 끊고 **크롬은 그대로 둠**(로그인 세션 보존) |

---

## 3. 확인

```bash
# 서버에서
curl -s localhost:3000/api/home-agent/status
# → {"ok":true,"enabled":true,"connected":true,"label":"집 PC 연결됨","agent":{"hostname":"DESKTOP-…","chromePort":9222,…}}

# 집 PC 크롬의 DevTools 목록(주소는 이 서버의 중계 주소로 바뀌어 옵니다)
curl -s localhost:3000/api/home-agent/json/version
# → {"Browser":"Chrome/131…","webSocketDebuggerUrl":"/api/home-agent/devtools/browser/…"}
```

StayOps 화면:
- **설정 → 채널 파트너 계정** 위 `집 PC 원격 크롬: 연결됨`
- **예약·작업 탭 → 채널 관리 카드** 위 `🏠 집 PC 연결됨`

두 곳 모두 SSE 로 바뀝니다(새로고침 없이). 집 PC 에이전트를 끄면 바로 `집 PC 끊김` 으로 바뀝니다.

### 실행기에서 쓰기

`bridge/driver-local.js` 는 환경변수만 봅니다.

```bash
# 집 PC 가 붙어 있으면 그 크롬으로, 없으면 로컬 크롬으로
STAYOPS_HOME_AGENT_ENABLED=1 node bridge/worker.js --allow-live --driver bridge/driver-local.js

# 집 PC 크롬만 (없으면 작업을 시작하지 않음 — 조용히 로컬로 넘어가지 않게)
STAYOPS_HOME_AGENT_ENABLED=require node bridge/worker.js --allow-live --driver bridge/driver-local.js
```

코드에서 직접 붙일 때는 `cdp.attachRemote({ baseUrl: 'http://127.0.0.1:3000' })` —
돌려주는 `Page` 는 `cdp.attach` 와 같은 것이라 `goto`·`eval`·`screenshot`·`mouseClick` 이 그대로 됩니다.
(집 PC 의 **새 탭 하나**만 열고, 작업이 끝나면 그 탭만 닫습니다.)

---

## 4. 문제가 생기면

| 증상 | 확인 |
| --- | --- |
| 화면에 `집 PC 미설정` | 서버에 `STAYOPS_HOME_AGENT_TOKEN` 이 없음 → 1-2 |
| `집 PC 끊김` 인데 에이전트 창이 살아 있음 | 토큰 불일치(401) · 서버 주소 오타 · Caddy 예외 누락(1-3). 에이전트 창의 `재연결 대기 …` 메시지를 보세요 |
| 에이전트: `크롬이 바로 끝났습니다` | 같은 프로필로 켜 둔 크롬이 있음 → 그 크롬을 닫거나 `.env` 의 프로필 경로를 바꾸세요 |
| 에이전트: `크롬을 실행하지 못했습니다` | `.env` 의 `STAYOPS_CHROME` 에 `chrome.exe` 전체 경로 |
| `집 PC 응답이 없습니다(시간 초과)` | 집 PC 가 절전·재부팅됐는지, 크롬이 닫혔는지 |
| 실행기가 계속 로컬 크롬을 씀 | `STAYOPS_HOME_AGENT_ENABLED` 미설정 · 서버 로그의 `집 PC 원격 크롬을 쓰지 못해 …` |

---

## 5. 테스트

```bash
cd stayops && TZ=Asia/Seoul npm test
```

`test/home-agent.test.js` 는 실제 집 PC·실제 사이트 없이 다음을 확인합니다.

- **역터널 중계**: 가짜 집 PC 에이전트(진짜 WebSocket 클라이언트) ↔ 테스트 서버 ↔ 가짜 크롬(DevTools 서버)로
  `cdp.attachRemote` 가 `Runtime.evaluate` 를 왕복시키는지
- **잘못된 토큰 거부**: 401 로 끊고, 맞는 토큰만 붙는지(헤더·쿼리·서브프로토콜 네 가지 길)
- **끊김 후 지수 백오프 재연결**: 서버가 죽어 있는 동안 `1s → 2s → 4s` 로 다시 시도하고, 서버가 뜨면 스스로 붙는지
- **허용 목록**: `/etc/passwd` 같은 경로를 에이전트가 거절하는지

---

## 6. 프런트 PC 24시간 상시 운영 (Windows · DESKTOP-17U3QDS)

프런트 PC(Windows)에서 에이전트를 항상 켜 두면, 서버·실행기가 그 PC의 진짜 크롬(집 회선·실제 프로필)으로
아고다·네이버를 읽고 씁니다. 파일 3개만 받아 `.env` 를 쓰면 되고, `npm install` 은 없습니다.

### 6-1. 한 줄 설치 (일반 PowerShell, 관리자 아님)

Node.js 22 LTS 가 설치돼 있어야 합니다(`node -v`). 아래 **한 줄**을 그대로 붙여넣고 `<토큰>` 만
서버의 `STAYOPS_HOME_AGENT_TOKEN` 값으로 바꿉니다.

```powershell
$d="$env:USERPROFILE\stayops-agent"; New-Item -ItemType Directory -Force $d | Out-Null; $base='https://raw.githubusercontent.com/TAEKYEONG0425/Taekyeong_Homehub/main/stayops/agent'; 'home-pc-agent.mjs','start-stayops-agent.bat','.env.example' | ForEach-Object { Invoke-WebRequest "$base/$_" -OutFile "$d\$_" -UseBasicParsing }; Set-Content "$d\.env" "STAYOPS_SERVER_WS_URL=wss://stayops.193-123-164-212.sslip.io/api/home-agent/ws`nSTAYOPS_HOME_AGENT_TOKEN=<토큰>" -Encoding ASCII; Write-Host "설치 완료: $d"
```

### 6-2. 한 줄 실행

```powershell
node "$env:USERPROFILE\stayops-agent\home-pc-agent.mjs"
```

또는 `%USERPROFILE%\stayops-agent\start-stayops-agent.bat` 더블클릭. 창을 닫으면 연결만 끊기고
크롬(로그인 세션)은 그대로 남습니다. 처음 한 번, 그 창에서 열린 크롬으로
`portal.agoda.com` · `partner.booking.naver.com` 에 직접 로그인해 두면 세션이 그 프로필에 유지됩니다.

### 6-3. 로그온 때 자동 시작 (관리자 PowerShell 한 줄)

```powershell
$d="$env:USERPROFILE\stayops-agent"; $a=New-ScheduledTaskAction -Execute 'node.exe' -Argument "`"$d\home-pc-agent.mjs`"" -WorkingDirectory $d; $t=New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME; Register-ScheduledTask -TaskName 'StayOpsHomeAgent' -Action $a -Trigger $t -Force
```

- 끄려면: `Unregister-ScheduledTask -TaskName 'StayOpsHomeAgent' -Confirm:$false`
- 콘솔 없이 돌리려면 같은 작업에 `-WindowStyle Hidden` 래퍼(`wscript`/`mshta`)를 쓰거나, 에이전트를
  서비스처럼 쓰지 않고 이 작업으로만 띄워 두세요(에이전트는 끊기면 스스로 1s→2s→…→60s 백오프로 다시 붙습니다).

### 6-4. 24시간 상시 운영을 위한 Windows 설정

```powershell
# 절전·최대 절전 끄기(모니터만 10분 뒤 꺼짐) — 프런트 PC가 잠들면 터널이 끊깁니다
powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0; powercfg /change monitor-timeout-ac 10
```

- 네트워크가 끊겼다 돌아오면 에이전트가 자동으로 다시 붙습니다(최대 60초 간격 재시도).
- 서버 마지막 연결 시각 → `GET /api/home-agent/status` (`lastSeenAt`, `agent.hostname`).

### 6-5. 서버에서 확인

```bash
curl -s localhost:3000/api/home-agent/status
# → {"ok":true,"connected":true,"agent":{"hostname":"DESKTOP-17U3QDS","platform":"win32 …","chromePort":9222}}
curl -s -H "x-stayops-bridge: $(cat /workspace/.secrets/stayops-bridge-token 2>/dev/null)" localhost:3000/api/channels/keepalive
# → 세션 유지 40분 주기·채널별 health·transport("home-agent" 이면 집 PC 크롬으로 돌고 있다는 뜻)
```

