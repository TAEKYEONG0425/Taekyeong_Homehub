#!/usr/bin/env bash
# Taekyeong_Homehub — 오라클 VM 원클릭 배포 스크립트
#
#   bash scripts/deploy-oracle.sh              배포(처음) 또는 갱신(다시 실행)
#   bash scripts/deploy-oracle.sh --dry-run    실제로 바꾸지 않고 실행할 명령만 보기
#   bash scripts/deploy-oracle.sh --help
#
# 하는 일
#   1. /home/ubuntu/homehub 에 TAEKYEONG0425/Taekyeong_Homehub main 클론
#      (이미 있으면 git pull --ff-only 로만 갱신 — 커밋 안 한 변경이 있으면 멈춤)
#   2. /etc/homehub/homehub.env (0600) 에 PORT·HOST·TZ·HOMEHUB_RELAY_KEY 준비
#      HOMEHUB_RELAY_KEY 는 없을 때만 openssl rand -hex 24 로 만들고, 있으면 그대로 둔다
#   3. /etc/systemd/system/homehub.service 설치·활성화·재시작 (메모리 상한 180M)
#   4. /etc/caddy/Caddyfile 에 home 도메인 블록이 없을 때만 추가 → caddy validate → reload
#      (기존 norr 등 다른 블록은 건드리지 않는다)
#   5. http://127.0.0.1:8787/api/health 와 https://<도메인>/api/health 200 확인
#
# 종료 코드
#   0  배포·확인 완료
#   1  중간에 실패(메시지 확인)
#   4  서비스는 올라왔지만 공개 https 주소 확인 실패(방화벽·DNS·인증서 문제)
#
# 우분투(ubuntu) 계정에서 sudo 로 실행: sudo bash scripts/deploy-oracle.sh
set -Eeuo pipefail

# ── 기본값 (환경변수로 바꿀 수 있음) ─────────────────────────────────────
APP_USER="${APP_USER:-ubuntu}"
APP_DIR="${APP_DIR:-/home/ubuntu/homehub}"
REPO_URL="${REPO_URL:-https://github.com/TAEKYEONG0425/Taekyeong_Homehub.git}"
BRANCH="${BRANCH:-main}"
SERVICE_NAME="${SERVICE_NAME:-homehub}"
UNIT_PATH="${UNIT_PATH:-/etc/systemd/system/${SERVICE_NAME}.service}"
ENV_DIR="${ENV_DIR:-/etc/homehub}"
ENV_FILE="${ENV_FILE:-${ENV_DIR}/homehub.env}"
PORT="${PORT:-8787}"
BIND_HOST="${BIND_HOST:-127.0.0.1}"
DOMAIN="${DOMAIN:-home.168-110-12-217.sslip.io}"
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/homehub}"
NODE_BIN="${NODE_BIN:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

DRY_RUN=false
WITH_CADDY=true
WITH_HEALTH=true
env_planned=false

# ── 화면 출력 ─────────────────────────────────────────────────────────────
log()  { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
ok()   { if ${DRY_RUN}; then printf '  \033[1;36m·\033[0m 예정: %s\n' "$*"; else printf '  \033[1;32m✓\033[0m %s\n' "$*"; fi; }
warn() { printf '  \033[1;33m!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[deploy] %s\033[0m\n' "$*" >&2; exit 1; }

# 명령을 실행한다. --dry-run 이면 실행할 명령만 보여 준다.
run() {
  printf '  $'
  printf ' %q' "$@"
  printf '\n'
  if ! ${DRY_RUN}; then "$@"; fi
}

usage() {
  sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  printf '\n환경변수: APP_USER APP_DIR REPO_URL BRANCH SERVICE_NAME UNIT_PATH ENV_FILE\n'
  printf '          PORT BIND_HOST DOMAIN CADDYFILE BACKUP_DIR NODE_BIN\n'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)     DRY_RUN=true ;;
    --no-caddy)    WITH_CADDY=false ;;
    --skip-health) WITH_HEALTH=false ;;
    -h|--help)     usage; exit 0 ;;
    *)             die "알 수 없는 옵션: $1 (--help 참고)" ;;
  esac
  shift
done

trap 'printf "\033[1;31m[deploy] %s:%s 에서 실패했습니다. 위 오류를 확인하세요.\033[0m\n" "${BASH_SOURCE[0]}" "${LINENO}" >&2' ERR

# ── 0. 사전 확인 ──────────────────────────────────────────────────────────
log "사전 확인"
if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
elif [ -n "${DEPLOY_SUDO+x}" ]; then
  SUDO="${DEPLOY_SUDO}"   # 테스트용: sudo 대역
  warn "DEPLOY_SUDO 를 씁니다(테스트용): '${SUDO}'"
else
  SUDO="sudo"
fi

if [ -n "${SUDO}" ] && ! ${DRY_RUN}; then
  ${SUDO} -n true 2>/dev/null || die "sudo 를 암호 없이 쓸 수 없습니다. 'sudo -v' 로 한 번 허용한 뒤 다시 실행하세요."
fi

command -v git >/dev/null 2>&1 || die "'git' 이 없습니다. 먼저 설치하세요: sudo apt-get install -y git"
command -v openssl >/dev/null 2>&1 || die "'openssl' 이 없습니다. 먼저 설치하세요: sudo apt-get install -y openssl"
HAVE_CURL=false
command -v curl >/dev/null 2>&1 && HAVE_CURL=true
${HAVE_CURL} || warn "'curl' 이 없어 상태 확인을 건너뜁니다(sudo apt-get install -y curl)"

# node 18+ — systemd 는 PATH 를 쓰지 않으므로 절대 경로가 필요하다.
if [ -z "${NODE_BIN}" ]; then
  for candidate in /usr/bin/node /usr/local/bin/node /snap/bin/node "$(command -v node 2>/dev/null || true)"; do
    if [ -n "${candidate}" ] && [ -x "${candidate}" ]; then NODE_BIN="${candidate}"; break; fi
  done
fi
[ -n "${NODE_BIN}" ] || die "node 를 찾지 못했습니다. Node 18 이상을 설치하거나 'NODE_BIN=/절대/경로/node' 로 지정하세요."
NODE_BIN="$(readlink -f "${NODE_BIN}")"
NODE_VER="$("${NODE_BIN}" --version 2>/dev/null || true)"
[ -n "${NODE_VER}" ] || die "${NODE_BIN} 를 실행할 수 없습니다."
NODE_MAJOR="${NODE_VER#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
if ! { [ "${NODE_MAJOR}" -ge 18 ] 2>/dev/null; }; then
  die "node ${NODE_VER} 는 너무 낮습니다. Node 18 이상이 필요합니다."
fi
ok "node ${NODE_VER} (${NODE_BIN})"
command -v systemctl >/dev/null 2>&1 || warn "systemctl 이 없습니다. 서비스 등록은 이 환경에서 할 수 없습니다."

# ── 1. 저장소 ─────────────────────────────────────────────────────────────
log "저장소: ${APP_DIR} (${BRANCH})"
if [ -d "${APP_DIR}/.git" ]; then
  dirty="$(git -C "${APP_DIR}" status --porcelain 2>/dev/null || true)"
  if [ -n "${dirty}" ]; then
    printf '%s\n' "${dirty}" >&2
    die "${APP_DIR} 에 커밋하지 않은 변경이 있습니다. 직접 정리(또는 git stash)한 뒤 다시 실행하세요."
  fi
  run git -C "${APP_DIR}" fetch --prune origin
  run git -C "${APP_DIR}" checkout "${BRANCH}"
  run git -C "${APP_DIR}" pull --ff-only origin "${BRANCH}"
  ok "기존 클론을 fast-forward 로 갱신"
else
  run mkdir -p "$(dirname "${APP_DIR}")"
  run git clone --branch "${BRANCH}" "${REPO_URL}" "${APP_DIR}"
  ok "새로 클론"
fi
# data/ 는 서비스가 쓰는 폴더다. 유닛의 ReadWritePaths 보다 먼저 있어야 한다.
# (sudo 로 설치할 때만 소유자를 바꾼다 — sudo 없는 테스트 실행에서는 그냥 만든다.)
data_owner=()
if [ "$(id -u)" -eq 0 ] || [ -n "${SUDO}" ]; then data_owner=(-o "${APP_USER}" -g "${APP_USER}"); fi
run ${SUDO} install -d "${data_owner[@]}" -m 0755 "${APP_DIR}/data"

# ── 2. 환경 파일 ──────────────────────────────────────────────────────────
log "환경 파일: ${ENV_FILE}"
env_exists=false
if ! ${DRY_RUN} && ${SUDO} test -f "${ENV_FILE}"; then env_exists=true; fi

if ${env_exists}; then
  ok "이미 있습니다(기존 값은 건드리지 않습니다)"
elif ${DRY_RUN}; then
  run ${SUDO} install -d -o root -g root -m 0750 "${ENV_DIR}"
  run ${SUDO} install -m 0600 '<새 파일>' "${ENV_FILE}"
  printf '      (내용: PORT=%s, HOST=%s, TZ=Asia/Seoul, HOMEHUB_TIMEZONE=Asia/Seoul, HOMEHUB_RELAY_KEY=<openssl rand -hex 24>)\n' "${PORT}" "${BIND_HOST}"
  env_planned=true
else
  ${SUDO} test -d "${ENV_DIR}" || ${SUDO} install -d -m 0750 "${ENV_DIR}"
  tmp_env="$(mktemp)"
  {
    printf '# Taekyeong_Homehub 환경변수 — scripts/deploy-oracle.sh 가 만들었습니다.\n'
    printf '# 비밀값이 들어 있으니 git 에 커밋하지 말고 권한 0600 을 유지하세요.\n'
    printf 'PORT=%s\n' "${PORT}"
    printf 'HOST=%s\n' "${BIND_HOST}"
    printf 'TZ=Asia/Seoul\n'
    printf 'HOMEHUB_TIMEZONE=Asia/Seoul\n'
  } > "${tmp_env}"
  ${SUDO} install -m 0600 "${tmp_env}" "${ENV_FILE}"
  rm -f "${tmp_env}"
  ok "새로 만들었습니다(0600)"
fi

add_env_line() {   # $1="KEY=VALUE" — 같은 KEY 가 없을 때만 덧붙인다.
  if ${env_planned}; then return 0; fi   # 새로 만드는 파일에는 이미 들어 있다
  if ! ${DRY_RUN} && ${SUDO} grep -q "^${1%%=*}=" "${ENV_FILE}" 2>/dev/null; then return 0; fi
  if ${DRY_RUN}; then
    printf '  $ (echo %q >> %s)\n' "$1" "${ENV_FILE}"
    return 0
  fi
  printf '%s\n' "$1" | ${SUDO} tee -a "${ENV_FILE}" >/dev/null
  ok "추가: ${1%%=*}"
}

add_env_line "PORT=${PORT}"
add_env_line "HOST=${BIND_HOST}"
add_env_line "TZ=Asia/Seoul"

# HOMEHUB_RELAY_KEY — 기존 값이 있으면 절대 바꾸지 않는다.
relay_key=""
if ! ${DRY_RUN} && ${SUDO} test -f "${ENV_FILE}"; then
  relay_key="$(${SUDO} sed -n 's/^HOMEHUB_RELAY_KEY=//p' "${ENV_FILE}" 2>/dev/null | tail -n 1 | tr -d '\r' || true)"
fi
if [ -n "${relay_key}" ]; then
  ok "HOMEHUB_RELAY_KEY 기존 값 유지(길이 ${#relay_key})"
elif ${DRY_RUN}; then
  printf '  $ (HOMEHUB_RELAY_KEY=<openssl rand -hex 24> 를 %s 에 저장)\n' "${ENV_FILE}"
else
  new_key="$(openssl rand -hex 24)"
  if ${SUDO} grep -q '^HOMEHUB_RELAY_KEY=' "${ENV_FILE}"; then
    ${SUDO} sed -i "s|^HOMEHUB_RELAY_KEY=.*$|HOMEHUB_RELAY_KEY=${new_key}|" "${ENV_FILE}"
    ok "HOMEHUB_RELAY_KEY 빈 값을 새 키로 채웠습니다"
  else
    printf 'HOMEHUB_RELAY_KEY=%s\n' "${new_key}" | ${SUDO} tee -a "${ENV_FILE}" >/dev/null
    ok "HOMEHUB_RELAY_KEY 새로 생성했습니다"
  fi
  unset new_key
fi
run ${SUDO} chmod 0600 "${ENV_FILE}"

# ── 3. systemd 서비스 ─────────────────────────────────────────────────────
log "systemd: ${SERVICE_NAME}.service"
template=""
for candidate in "${REPO_ROOT}/deploy/${SERVICE_NAME}.service" "${APP_DIR}/deploy/${SERVICE_NAME}.service"; do
  if [ -f "${candidate}" ]; then template="${candidate}"; break; fi
done
[ -n "${template}" ] || die "deploy/${SERVICE_NAME}.service 템플릿을 찾지 못했습니다(저장소 deploy/ 폴더 확인)."

rendered="$(mktemp)"
trap 'rm -f "${rendered}"' EXIT
sed -e "s|__APP_USER__|${APP_USER}|g" \
    -e "s|__APP_DIR__|${APP_DIR}|g" \
    -e "s|__NODE_BIN__|${NODE_BIN}|g" \
    -e "s|__ENV_FILE__|${ENV_FILE}|g" \
    "${template}" > "${rendered}"
run ${SUDO} install -m 0644 "${rendered}" "${UNIT_PATH}"
run ${SUDO} systemctl daemon-reload
run ${SUDO} systemctl enable "${SERVICE_NAME}.service"
run ${SUDO} systemctl restart "${SERVICE_NAME}.service"

if ! ${DRY_RUN}; then
  state=""
  for _ in $(seq 1 20); do
    state="$(${SUDO} systemctl is-active "${SERVICE_NAME}.service" 2>/dev/null || true)"
    [ "${state}" = "active" ] && break
    sleep 1
  done
  if [ "${state}" != "active" ]; then
    ${SUDO} systemctl status "${SERVICE_NAME}.service" --no-pager -l 2>&1 | head -30 >&2 || true
    ${SUDO} journalctl -u "${SERVICE_NAME}.service" -n 40 --no-pager >&2 || true
    die "서비스가 active 가 되지 않았습니다(위 로그 확인)."
  fi
  ok "서비스 active"
fi

# ── 4. Caddy ──────────────────────────────────────────────────────────────
caddy_backup=""
if ! ${WITH_CADDY}; then
  warn "--no-caddy: Caddy 설정은 건너뜁니다"
elif ! command -v caddy >/dev/null 2>&1; then
  warn "caddy 가 없어 건너뜁니다. https 로 열려면 Caddy 를 설치하고 deploy/Caddyfile.snippet 을 직접 추가하세요."
elif ${DRY_RUN}; then
  run ${SUDO} cp -a "${CADDYFILE}" "${BACKUP_DIR}/Caddyfile.<타임스탬프>.bak"
  run ${SUDO} tee -a "${CADDYFILE}" < "${REPO_ROOT}/deploy/Caddyfile.snippet"
  run ${SUDO} caddy validate --config "${CADDYFILE}" --adapter caddyfile
  run ${SUDO} systemctl reload caddy
  printf '      (이미 %s 블록이 있으면 추가·검사·reload 를 건너뜁니다)\n' "${DOMAIN}"
elif ! ${SUDO} test -f "${CADDYFILE}"; then
  warn "${CADDYFILE} 이 없어 건너뜁니다. 새로 만들 때는 deploy/Caddyfile.snippet 내용을 그대로 쓰면 됩니다."
elif ${SUDO} grep -qF "${DOMAIN}" "${CADDYFILE}"; then
  ok "${CADDYFILE} 에 ${DOMAIN} 블록이 이미 있습니다(손대지 않음)"
else
  log "Caddy: ${DOMAIN} 블록 추가"
  snippet=""
  for candidate in "${REPO_ROOT}/deploy/Caddyfile.snippet" "${APP_DIR}/deploy/Caddyfile.snippet"; do
    if [ -f "${candidate}" ]; then snippet="${candidate}"; break; fi
  done
  [ -n "${snippet}" ] || die "deploy/Caddyfile.snippet 을 찾지 못했습니다."

  ${SUDO} install -d -m 0755 "${BACKUP_DIR}"
  caddy_backup="${BACKUP_DIR}/Caddyfile.$(date +%Y%m%d-%H%M%S).bak"
  ${SUDO} cp -a "${CADDYFILE}" "${caddy_backup}"
  ok "백업: ${caddy_backup}"

  tmp_caddy="$(mktemp)"
  ${SUDO} cat "${CADDYFILE}" > "${tmp_caddy}"
  printf '\n' >> "${tmp_caddy}"
  cat "${snippet}" >> "${tmp_caddy}"
  ${SUDO} install -m 0644 "${tmp_caddy}" "${CADDYFILE}"
  rm -f "${tmp_caddy}"

  if ! ${SUDO} caddy validate --config "${CADDYFILE}" --adapter caddyfile; then
    ${SUDO} install -m 0644 "${caddy_backup}" "${CADDYFILE}"
    die "Caddy 설정 검사에 실패해 원래 파일로 되돌렸습니다(백업: ${caddy_backup})."
  fi
  ok "caddy validate 통과"

  if ! ${SUDO} systemctl reload caddy; then
    ${SUDO} systemctl status caddy --no-pager -l 2>&1 | head -20 >&2 || true
    die "caddy reload 실패. ${caddy_backup} 로 되돌리려면: sudo install -m 0644 ${caddy_backup} ${CADDYFILE} && sudo systemctl reload caddy"
  fi
  ok "caddy reload 완료"
fi

# ── 5. 상태 확인 ──────────────────────────────────────────────────────────
public_ok=false
if ! ${WITH_HEALTH}; then
  warn "--skip-health: 상태 확인을 건너뜁니다"
elif ! ${HAVE_CURL}; then
  warn "curl 이 없어 상태 확인을 건너뜁니다"
elif ${DRY_RUN}; then
  printf '  $ curl -fsS http://127.0.0.1:%s/api/health\n' "${PORT}"
  printf '  $ curl -fsS https://%s/api/health\n' "${DOMAIN}"
else
  log "상태 확인"
  local_url="http://127.0.0.1:${PORT}/api/health"
  body=""
  for _ in $(seq 1 20); do
    if body="$(curl -fsS --max-time 5 "${local_url}" 2>/dev/null)" && [ -n "${body}" ]; then break; fi
    body=""
    sleep 1
  done
  if [ -n "${body}" ]; then
    ok "${local_url} → ${body}"
  else
    ${SUDO} journalctl -u "${SERVICE_NAME}.service" -n 30 --no-pager >&2 || true
    die "${local_url} 가 응답하지 않습니다(위 로그 확인)."
  fi

  # 인증서 발급까지 시간이 걸릴 수 있어 넉넉히 기다린다.
  public_url="https://${DOMAIN}/api/health"
  for _ in $(seq 1 12); do
    if curl -fsS --max-time 10 "${public_url}" >/dev/null 2>&1; then public_ok=true; break; fi
    sleep 5
  done
  if ${public_ok}; then
    ok "${public_url} → 200"
  else
    warn "${public_url} 가 아직 응답하지 않습니다."
    warn "확인할 것: 오라클 보안 목록(80·443 인바운드) · 인스턴스 iptables · DNS(${DOMAIN} → 이 서버 IP) · sudo journalctl -u caddy -n 50"
  fi
fi

# ── 6. 요약 ───────────────────────────────────────────────────────────────
printf '\n──────────────────────────────────────────────\n'
if ${DRY_RUN}; then
  log "미리 보기 — 위 계획만 보여 주고 실제로는 아무것도 바꾸지 않았습니다(--dry-run)"
else
  log "홈허브 배포 완료"
fi
printf '  서비스   : %s.service (메모리 상한 180M · 자동 재시작)\n' "${SERVICE_NAME}"
printf '  코드     : %s\n' "${APP_DIR}"
printf '  로컬     : http://127.0.0.1:%s\n' "${PORT}"
if ${public_ok}; then
  printf '  공개     : https://%s (확인됨)\n' "${DOMAIN}"
else
  printf '  공개     : https://%s (미확인)\n' "${DOMAIN}"
fi
printf '  환경파일 : %s (root:root 0600)\n' "${ENV_FILE}"
printf '  릴레이 키: sudo grep "^HOMEHUB_RELAY_KEY=" %s\n' "${ENV_FILE}"
printf '  로그     : sudo journalctl -u %s -f\n' "${SERVICE_NAME}"
printf '  갱신     : 이 스크립트를 다시 실행하면 git pull 후 재시작합니다\n'
if [ -n "${caddy_backup}" ]; then
  printf '  Caddy 백업: %s\n' "${caddy_backup}"
  printf '              되돌리기: sudo install -m 0644 %s %s && sudo systemctl reload caddy\n' "${caddy_backup}" "${CADDYFILE}"
fi
printf '──────────────────────────────────────────────\n'

if ${WITH_HEALTH} && ! ${DRY_RUN} && ! ${public_ok}; then
  printf '\033[1;33m[deploy] 서비스는 실행 중이지만 공개 주소가 아직 확인되지 않았습니다(위 안내 참고).\033[0m\n'
  exit 4
fi
exit 0
