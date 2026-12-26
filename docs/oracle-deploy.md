# 오라클 VM 배포 — `Taekyeong_Homehub`

거실 홈허브 백엔드를 오라클 VM(`168.110.12.217`)에 올려
`https://home.168-110-12-217.sslip.io` 로 접속되게 만드는 방법입니다.

스크립트 하나로 **코드 받기 → 환경변수·릴레이 키 → systemd 서비스 → Caddy 한 블록 → 상태 확인**까지 끝납니다.
다시 실행하면 갱신(코드 pull + 재시작)이 되고, 이미 있는 값(특히 `HOMEHUB_RELAY_KEY`)은 그대로 둡니다.

---

## 1. 준비물

| 필요한 것 | 확인 | 없을 때 |
| --- | --- | --- |
| `ubuntu` 계정 + 암호 없는 sudo | `sudo -n true && echo ok` | 콘솔에서 `sudo -v` 한 번 |
| git | `git --version` | `sudo apt-get install -y git` |
| openssl | `openssl version` | `sudo apt-get install -y openssl` |
| Node 18 이상 | `node --version` | 아래 참고 |
| Caddy (https 담당) | `caddy version` | `sudo apt-get install -y caddy` |
| 80·443 인바운드 | 오라클 보안 목록 + 인스턴스 iptables | 아래 참고 |

Node 가 없거나 18 미만이면:

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
```

`nvm` 등으로 설치해 `node` 가 `/usr/bin/node` 가 아니라면 `NODE_BIN=/절대/경로/node` 로 알려 주세요
(스크립트가 자동으로 찾지 못할 때가 있습니다).

**포트 80·443**: NORR 를 이미 https 로 쓰고 있다면 대개 열려 있습니다. 아래로 확인합니다.

```bash
sudo iptables -L INPUT -n | grep -E 'dpt:(80|443)'
dig +short home.168-110-12-217.sslip.io   # 168.110.12.217 이 나와야 함
```

비어 있고 공개 주소가 안 열리면 오라클 콘솔의 **보안 목록(Security List/NSG)** 에서 80·443 을 열고,
인스턴스 안에서도 필요할 때만 아래를 실행합니다(이미 열려 있으면 실행하지 마세요).

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

---

## 2. 실행

VM 에 SSH 로 들어간 뒤 `ubuntu` 계정에서 실행합니다.

### 방법 A — 저장소를 받아서 (권장)

```bash
ssh ubuntu@168.110.12.217
git clone --branch main https://github.com/TAEKYEONG0425/Taekyeong_Homehub.git ~/homehub-deploy

# 1) 먼저 미리 보기: 실제로 아무것도 바꾸지 않고 실행할 명령만 보여 줍니다
bash ~/homehub-deploy/scripts/deploy-oracle.sh --dry-run

# 2) 실제 배포
sudo bash ~/homehub-deploy/scripts/deploy-oracle.sh
```

`~/homehub-deploy` 는 스크립트와 템플릿을 두는 곳이고, 실제 서비스 코드는
스크립트가 `/home/ubuntu/homehub` 에 따로 받습니다. 두 폴더는 서로 영향을 주지 않습니다.

### 방법 B — 스크립트와 템플릿만 받아서

저장소를 통째로 받기 싫을 때. 아래 `main` 은 PR 이 머지되기 전이면 브랜치 이름
(`feat/oracle-deploy-script`)으로 바꿔 쓰세요.

```bash
mkdir -p ~/homehub-deploy/scripts ~/homehub-deploy/deploy
B=https://raw.githubusercontent.com/TAEKYEONG0425/Taekyeong_Homehub/main
curl -fsSL $B/scripts/deploy-oracle.sh    -o ~/homehub-deploy/scripts/deploy-oracle.sh
curl -fsSL $B/deploy/homehub.service      -o ~/homehub-deploy/deploy/homehub.service
curl -fsSL $B/deploy/Caddyfile.snippet     -o ~/homehub-deploy/deploy/Caddyfile.snippet
sudo bash ~/homehub-deploy/scripts/deploy-oracle.sh --dry-run
sudo bash ~/homehub-deploy/scripts/deploy-oracle.sh
```

### 옵션

```bash
sudo bash scripts/deploy-oracle.sh --dry-run      # 미리 보기(변경 없음)
sudo bash scripts/deploy-oracle.sh --no-caddy     # Caddy 단계만 건너뛰기
sudo bash scripts/deploy-oracle.sh --skip-health   # 상태 확인 건너뛰기
sudo bash scripts/deploy-oracle.sh --help
```

기본값을 바꾸고 싶으면 환경변수로 넘깁니다.

```bash
sudo DOMAIN=home.example.com PORT=8787 bash scripts/deploy-oracle.sh
```

| 변수 | 기본값 | 뜻 |
| --- | --- | --- |
| `APP_DIR` | `/home/ubuntu/homehub` | 서비스 코드 경로 |
| `BRANCH` | `main` | 배포할 브랜치 |
| `APP_USER` | `ubuntu` | 서비스 실행 계정 |
| `PORT` | `8787` | 홈허브가 듣는 포트 |
| `BIND_HOST` | `127.0.0.1` | 바인드 주소(Caddy 뒤에 두므로 루프백만) |
| `DOMAIN` | `home.168-110-12-217.sslip.io` | Caddy 블록·상태 확인에 쓰는 주소 |
| `ENV_FILE` | `/etc/homehub/homehub.env` | 환경 파일 |
| `CADDYFILE` | `/etc/caddy/Caddyfile` | Caddy 설정 |
| `NODE_BIN` | 자동 탐색 | node 절대 경로 |

---

## 3. 스크립트가 하는 일

1. **코드** — `/home/ubuntu/homehub` 에 `main` 클론. 이미 있으면 `git pull --ff-only` 만 합니다.
   커밋하지 않은 변경이 있으면 **아무것도 바꾸지 않고 멈춥니다**(작업을 덮어쓰지 않으려고).
2. **환경 파일** — `/etc/homehub/homehub.env` 를 `root:root 0600` 으로 만듭니다.
   `PORT=8787`, `HOST=127.0.0.1`, `TZ=Asia/Seoul` 를 채우고,
   `HOMEHUB_RELAY_KEY` 가 없을 때만 `openssl rand -hex 24`(48자)로 만들어 저장합니다.
   **이미 있는 키는 절대 바꾸지 않습니다.** 다른 줄(`HA_URL`, `NORR_KEY` 등)도 건드리지 않습니다.
3. **systemd** — `deploy/homehub.service` 템플릿의 자리표시자를 실제 값으로 바꿔
   `/etc/systemd/system/homehub.service` 로 설치하고 `enable` + `restart` 합니다.
   1GB RAM VM 에서 기존 서비스(`norr`, `dotbrowser-bridge`, 피클)와 함께 돌도록
   `MemoryMax=180M`, `NODE_OPTIONS=--max-old-space-size=128` 상한을 둡니다.
4. **Caddy** — `/etc/caddy/Caddyfile` 에 `home.168-110-12-217.sslip.io` 블록이 **없을 때만**
   `deploy/Caddyfile.snippet` 을 덧붙입니다. 먼저 백업(`/var/backups/homehub/`) → `caddy validate` →
   통과하면 `systemctl reload caddy`. 검사에 실패하면 **원래 파일로 자동 복구**하고 멈춥니다.
   기존 `norr` 등 다른 블록은 읽기만 하고 고치지 않습니다.
5. **상태 확인** — `http://127.0.0.1:8787/api/health` 가 200 인지, 이어서
   `https://home.168-110-12-217.sslip.io/api/health` 가 200 인지 확인합니다(인증서 발급을 기다려 최대 1분).
6. **요약** — 서비스 이름·주소·환경 파일·릴레이 키 확인 명령·로그 명령을 출력합니다.

종료 코드: `0` 완료 · `1` 실패(메시지 확인) · `4` 서비스는 떴지만 공개 https 주소 확인 실패.

---

## 4. 확인

```bash
sudo systemctl status homehub --no-pager
curl -s http://127.0.0.1:8787/api/health          # {"ok":true,...}
curl -s https://home.168-110-12-217.sslip.io/api/health
sudo journalctl -u homehub -f                       # 실시간 로그
```

브라우저에서 `https://home.168-110-12-217.sslip.io` 를 열면 몬치치 홈허브 화면이 나옵니다.

---

## 5. 릴레이 키 (`HOMEHUB_RELAY_KEY`)

링콩 앱이 홈허브에 명령을 받으러 올 때 쓰는 열쇠입니다. `data/`·저장소에는 절대 넣지 않습니다.

```bash
# 값 보기 (화면에 찍히니 조심)
sudo grep '^HOMEHUB_RELAY_KEY=' /etc/homehub/homehub.env
```

- 요청 헤더: `X-Homehub-Key: <키>` 또는 `Authorization: Bearer <키>`
- 키를 바꾸려면 `/etc/homehub/homehub.env` 의 그 줄만 고치고 `sudo systemctl restart homehub`
- 스크립트를 다시 실행해도 기존 키는 유지됩니다.

---

## 6. 메모리 (1GB VM)

```bash
systemctl show homehub -p MemoryCurrent -p MemoryMax
sudo journalctl -u homehub | grep -i -E 'oom|killed'
```

- 상한: `MemoryMax=180M`(즉시 강제) / `MemoryHigh=160M`(먼저 압박). 넘으면 이 서비스만 정리되고
  `Restart=always` 로 3초 뒤 다시 뜹니다.
- 상한을 조정하려면 `deploy/homehub.service` 의 `MemoryHigh`·`MemoryMax`·`NODE_OPTIONS` 를 고치고
  스크립트를 다시 실행하세요.
- 다른 서비스와 함께 메모리가 빠듯하면: `systemctl show norr -p MemoryCurrent` 처럼 각 서비스 사용량을
  먼저 보고, 홈허브 상한을 120~150M 로 낮춰도 됩니다(현재 서버는 보통 40~60MB).

---

## 7. 갱신

```bash
cd ~/homehub-deploy && git pull --ff-only        # 스크립트 자체 갱신(선택)
sudo bash ~/homehub-deploy/scripts/deploy-oracle.sh
```

코드만 새로 받고 재시작하는 것은 자동입니다. `main` 에 새 커밋이 없으면 그대로 재시작만 합니다.

---

## 8. 되돌리기 / 지우기

```bash
# 서비스만 멈추기
sudo systemctl disable --now homehub

# 완전히 지우기 (상태 파일 data/state.json 의 타이머·기기 기록도 사라집니다)
sudo rm -f /etc/systemd/system/homehub.service && sudo systemctl daemon-reload
sudo rm -rf /home/ubuntu/homehub /etc/homehub
# Caddy 블록 삭제 후 reload (백업: /var/backups/homehub/)
sudo nano /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

Caddy 블록만 되돌리려면 스크립트가 남긴 백업을 그대로 되돌립니다(경로는 실행 요약에 나옵니다).

```bash
sudo install -m 0644 /var/backups/homehub/Caddyfile.<타임스탬프>.bak /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

---

## 9. 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| 서비스가 `active` 가 안 됨 | `sudo journalctl -u homehub -n 50` · `NODE_BIN` 경로 · `/home/ubuntu/homehub/data` 권한 |
| 로컬 `:8787` 은 되는데 공개 주소만 안 됨 | 보안 목록·iptables 80·443, `sudo journalctl -u caddy -n 50`, `dig +short home.168-110-12-217.sslip.io` |
| `sudo` 비밀번호를 물어봄 | `sudo -v` 로 한 번 허용한 뒤 다시 실행(스크립트는 암호 없는 sudo 를 전제) |
| `node 를 찾지 못했습니다` | Node 18+ 설치 또는 `NODE_BIN=/절대/경로/node` |
| `Caddy 설정 검사에 실패해 … 되돌렸습니다` | 기존 Caddyfile 문법 문제. 백업으로 복구됐으니 `sudo caddy validate --config /etc/caddy/Caddyfile` 로 원인 확인 |
| 갱신이 `커밋하지 않은 변경이 있습니다` 로 멈춤 | `/home/ubuntu/homehub` 에서 `git status` → `git stash` 또는 정리 후 재실행 |
| 화면이 안 뜨고 502 | 서비스가 죽었을 가능성. `systemctl status homehub`, OOM 로그 확인 |

---

## 10. 건드리지 않는 것

- `norr`, `dotbrowser-bridge`, 피클 관련 systemd 유닛과 그 환경 파일
- `Caddyfile` 의 다른 사이트 블록(홈허브 블록만 덧붙임)
- 기존에 설정된 `HA_URL`, `NORR_KEY`, `WOL_MAC` 등 환경변수 값
- 저장소의 기존 코드·테스트 (배포 파일만 추가)
