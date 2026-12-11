// StayOps — 5개 파트너 채널 레지스트리.
// 어댑터는 실행 계획(plan)만 만들고, 실제 사이트 조작은 금콩 브라우저 브리지가 한다.
const agoda = require('./agoda');
const yeogi = require('./yeogi');
const nol = require('./nol');
const kkulstay = require('./kkulstay');
const naver = require('./naver');

// 화면·API에서 쓰는 고정 순서(설정 화면 배지 순서와 같다).
const LIST = [agoda, yeogi, nol, kkulstay, naver];
const PARTNER_CHANNEL_IDS = LIST.map((c) => c.id);

const byId = (id) => LIST.find((c) => c.id === id) || null;
function resolve(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return LIST.slice();
  const out = [];
  for (const id of ids) { const c = byId(String(id)); if (c && !out.includes(c)) out.push(c); }
  return out;
}
// 브리지가 사이트 조작 없이 만들 수 있는 정적 상태(로그인 필요 여부·대상 주소).
function describe() {
  return LIST.map((c) => ({ id: c.id, name: c.name, kind: c.kind, partnerUrl: c.partnerUrl, sessionHint: c.sessionHint }));
}

module.exports = { LIST, PARTNER_CHANNEL_IDS, byId, resolve, describe };
