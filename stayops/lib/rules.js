// StayOps — 가격 규칙 엔진(규칙 종류별 계산) — '경쟁사 만실 인상'(competitorSoldout)
//
// 태경 님 요청(2026-12-12): "경쟁사가 만실이면 우리 가격을 올리는 규칙을 만들고 싶다.
//   단, 경쟁가 스냅샷이 6시간 넘게 지났으면 올리지 말고 '보류'로 두고,
//   실제 채널 가격은 절대 건드리지 말고 미리보기(실제 반영 대기)만 보여 줘."
//
// 이 모듈이 지키는 것
//  · 경쟁가 스냅샷(lib/competitors.js가 여기어때에서 받아 state.json에 둔 것)의
//    수집 시각이 6시간 이상 지났거나 없으면 **인상하지 않고** status '보류'.
//  · 스냅샷이 6시간 이내이고, 지정 경쟁 숙소(또는 반경 안 전체) 중 만실(잔여 0)이
//    있으면 raisePct/raiseKrw로 인상액을 계산하고 maxRaiseKrw(> 0)로 상한을 건다.
//  · 계산 결과는 **미리보기**다 — status '미리보기(실제 반영 대기)',
//    dryRun: true, appliedToChannels: false. 채널(nol/yeogi/naver/agoda/kkulstay)의
//    실제 가격은 이 모듈도, simulate()도 바꾸지 않는다(쓰기 경로가 없다).
//
// 순수 계산만 둔다(파일·네트워크 없음) — 서버는 simulate()와 규칙 목록에서 이 함수를 쓴다.
// 가격 반올림은 서버의 기존 규칙과 같은 방식(Math.round)을 쓴다.

const FRESH_HOURS = 6;
const FRESH_MS = FRESH_HOURS * 60 * 60 * 1000;

const RULE_TYPES = Object.freeze(['residual', 'competitorSoldout']);
const COMPETITOR_SOURCES = Object.freeze(['yeogi']); // 지금은 여기어때 스냅샷만 있다

const STATUS = Object.freeze({
  HOLD: '보류',
  PREVIEW: '미리보기(실제 반영 대기)',
  NOT_MET: '조건 미충족',
});

// 규칙 종류 — 옛 규칙(type 없음)은 잔여실 기준(residual)이다.
function ruleType(rule) {
  return rule && rule.type === 'competitorSoldout' ? 'competitorSoldout' : 'residual';
}
function isCompetitorRule(rule) {
  return ruleType(rule) === 'competitorSoldout';
}

// 만실 판정 — 당일 판매 불가(todaySoldOut) 이거나 남은 객실 0.
//  · todaySoldOut: lib/competitors.js가 '숙박 상품 판매 중 + 가격 있음'이 아닐 때 true로 둔다.
//  · todayRemainCount 0: "이 가격으로 남은 객실 0개"처럼 숫자가 0으로 온 경우.
//  · null(숫자 없음)은 만실로 단정하지 않는다 — 지어내지 않는다.
function isSoldOut(c) {
  if (!c) return false;
  if (c.todaySoldOut === true) return true;
  return typeof c.todayRemainCount === 'number' && c.todayRemainCount <= 0;
}

// 스냅샷 수집 시각 — meta.collectedAt 우선, 없으면 항목 collectedAt 중 가장 최근.
function snapshotAt(meta, list) {
  const own = meta && meta.collectedAt;
  if (own && Number.isFinite(new Date(own).getTime())) return own;
  const times = (Array.isArray(list) ? list : [])
    .map(c => (c && c.collectedAt ? new Date(c.collectedAt).getTime() : NaN))
    .filter(Number.isFinite);
  if (!times.length) return null;
  return new Date(Math.max(...times)).toISOString();
}

// 수집 시각이 지금으로부터 몇 ms 지났는지(모르면 null).
function snapshotAgeMs(meta, list, now = new Date()) {
  const at = snapshotAt(meta, list);
  if (!at) return null;
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, new Date(now).getTime() - t);
}
function ageHours(ms) {
  if (ms == null) return null;
  return Math.round((ms / 3600000) * 10) / 10;
}

// 규칙이 보는 경쟁 숙소 — competitorIds가 있으면 그 ID만, 없으면 반경 안 전체.
function selectCompetitors(list, rule) {
  const all = (Array.isArray(list) ? list : []).filter(c => c && c.name);
  const wanted = (rule && Array.isArray(rule.competitorIds) ? rule.competitorIds : []).map(String);
  if (!wanted.length) {
    // 반경 밖(inRadius === false)은 경쟁 판단에서 뺀다 — 모르면(null/undefined) 포함.
    return { picked: all.filter(c => c.inRadius !== false), missing: [] };
  }
  const picked = all.filter(c => wanted.includes(String(c.id)));
  const foundIds = new Set(picked.map(c => String(c.id)));
  return { picked, missing: wanted.filter(id => !foundIds.has(id)) };
}

function won(n) { return Number(n).toLocaleString('ko-KR') + '원'; }

// 인상액 계산 — raisePct(현재가 기준) + raiseKrw(정액), maxRaiseKrw(> 0)로 상한.
function calcRaise(rule, price) {
  const pct = Number(rule.raisePct) || 0;
  const krw = Number(rule.raiseKrw) || 0;
  const cap = Number(rule.maxRaiseKrw) || 0;
  const fromPct = pct ? Math.round(price * (pct / 100)) : 0;
  let delta = fromPct + krw;
  const capped = cap > 0 && delta > cap;
  if (capped) delta = cap;
  return { delta, fromPct, fromKrw: krw, cap, capped };
}

// '경쟁사 만실 인상' 규칙 하나를 지금 스냅샷으로 평가한다.
// 인자: (rule, { competitors, competitorMeta, price, now })
//  · price: 지금까지 다른 규칙을 적용한 가격(없으면 null — 상태만 볼 때)
function evaluate(rule, ctx = {}) {
  const now = ctx.now instanceof Date ? ctx.now : new Date(ctx.now || Date.now());
  const list = Array.isArray(ctx.competitors) ? ctx.competitors : [];
  const meta = ctx.competitorMeta || null;
  const price = typeof ctx.price === 'number' && Number.isFinite(ctx.price) ? ctx.price : null;
  const source = (rule && rule.competitorSource) || 'yeogi';
  const ageMs = snapshotAgeMs(meta, list, now);
  const at = snapshotAt(meta, list);
  const { picked, missing } = selectCompetitors(list, rule);
  const soldOut = picked.filter(isSoldOut);

  const out = {
    type: 'competitorSoldout',
    ruleId: rule && rule.id ? rule.id : null,
    ruleName: (rule && rule.name) || '',
    competitorSource: source,
    competitorIds: (rule && Array.isArray(rule.competitorIds) ? rule.competitorIds : []).map(String),
    competitorNames: picked.map(c => c.name),
    missingCompetitorIds: missing,
    maxRaiseKrw: Number(rule && rule.maxRaiseKrw) || 0,
    raisePct: Number(rule && rule.raisePct) || 0,
    raiseKrw: Number(rule && rule.raiseKrw) || 0,
    snapshotAt: at,
    ageHours: ageHours(ageMs),
    fresh: ageMs != null && ageMs < FRESH_MS,
    freshLimitHours: FRESH_HOURS,
    // 만실 근거는 스냅샷의 '당일' 조회 결과다(경쟁사 만실 여부는 당일 값만 받아 온다).
    evidenceDate: meta && meta.dates && meta.dates.sameDay ? meta.dates.sameDay : null,
    competitors: picked.map(c => ({
      id: String(c.id), name: c.name, soldOut: isSoldOut(c),
      remainCount: typeof c.todayRemainCount === 'number' ? c.todayRemainCount : null,
      remainText: c.todayRemainText || null,
    })),
    soldOutIds: soldOut.map(c => String(c.id)),
    soldOutNames: soldOut.map(c => c.name),
    priceBefore: price,
    priceAfter: null,
    raiseKrwApplied: 0,
    capped: false,
    // 미리보기 전용 — 실제 채널 가격을 바꾸는 경로는 없다.
    dryRun: true,
    previewOnly: true,
    appliedToChannels: false,
    status: STATUS.HOLD,
    statusReason: '',
  };

  // 1) 스냅샷 신선도 — 6시간 이상(또는 없음)이면 올리지 않는다.
  if (ageMs == null) {
    out.status = STATUS.HOLD;
    out.statusReason = '경쟁가 스냅샷이 없습니다 (아직 수집 전) — 인상 보류';
    return out;
  }
  if (ageMs >= FRESH_MS) {
    out.status = STATUS.HOLD;
    out.statusReason = `경쟁가 스냅샷이 ${out.ageHours}시간 지났습니다 (${FRESH_HOURS}시간 초과) — 인상 보류`;
    return out;
  }
  // 2) 볼 경쟁 숙소가 없으면 판단할 수 없다.
  if (!picked.length) {
    out.status = STATUS.HOLD;
    out.statusReason = out.competitorIds.length
      ? `지정 경쟁 숙소를 스냅샷에서 찾지 못했습니다: ${out.competitorIds.join(', ')}`
      : '경쟁가 스냅샷에 경쟁 숙소가 없습니다 — 인상 보류';
    return out;
  }
  // 3) 만실이 없으면 인상하지 않는다(규칙 조건 미충족).
  if (!soldOut.length) {
    out.status = STATUS.NOT_MET;
    out.statusReason = `만실인 경쟁 숙소가 없습니다 (${picked.length}곳 확인, 스냅샷 ${out.ageHours}시간 전)`;
    return out;
  }
  // 4) 만실 있음 + 스냅샷 신선 → 인상액 계산(상한 적용).
  if (price == null) {
    // 가격을 모르면 금액을 지어내지 않는다 — 상태만 알려 준다.
    out.status = STATUS.PREVIEW;
    out.statusReason = `${out.soldOutNames.join(', ')} 만실 — 금액은 시뮬레이션에서 계산`;
    return out;
  }
  const { delta, cap, capped } = calcRaise(rule, price);
  out.raiseKrwApplied = delta;
  out.priceAfter = price + delta;
  out.capped = capped;
  out.capKrw = cap > 0 ? cap : 0;
  out.status = STATUS.PREVIEW;
  out.statusReason = `${out.soldOutNames.join(', ')} 만실 → +${won(delta)}` +
    ` (${won(price)} → ${won(out.priceAfter)}${capped ? `, 상한 ${won(cap)}` : ''})`;
  return out;
}

// 규칙 목록(GET /api/pricing/rules)에 붙일 상태 요약 — 가격 없이 상태만.
function describe(rule, ctx = {}) {
  if (!isCompetitorRule(rule)) return null;
  const ev = evaluate(rule, { ...ctx, price: null });
  return {
    status: ev.status,
    statusReason: ev.statusReason,
    competitorNames: ev.competitorNames,
    soldOutNames: ev.soldOutNames,
    snapshotAt: ev.snapshotAt,
    ageHours: ev.ageHours,
    fresh: ev.fresh,
    dryRun: true,
    appliedToChannels: false,
  };
}

// 저장된 규칙에서 계산으로 붙인 필드(목록 상태)를 걷어낸다 —
// 화면이 체크박스 토글 때 규칙을 통째로 POST 하는데, 그 값이 state.json에 박히면 안 된다.
const COMPUTED_FIELDS = [
  'status', 'statusLabel', 'statusReason', 'preview', 'competitorNames', 'soldOutNames', 'soldOutIds',
  'missingCompetitorIds', 'snapshotAt', 'ageHours', 'fresh', 'freshLimitHours', 'evidenceDate',
  'priceBefore', 'priceAfter', 'raiseKrwApplied', 'capped', 'capKrw', 'price', 'priceNote', 'diff',
];
function stripComputed(body) {
  const out = { ...(body || {}) };
  for (const k of COMPUTED_FIELDS) delete out[k];
  return out;
}

// POST 입력 정리 — 경쟁사 만실 규칙의 필드를 검증·정규화한다.
//  · competitorIds: 문자열("YG1, YG2") 또는 배열 → 문자열 배열(중복 제거)
//  · competitorSource: 'yeogi'만 지원
//  · maxRaiseKrw / raiseKrw / raisePct: 0 이상 숫자
//  · 경쟁사 만실 규칙은 raisePct나 raiseKrw 중 하나가 있어야 한다(없으면 아무것도 안 하는 규칙).
function normalize(body) {
  const out = stripComputed(body);
  if (out.type != null && !RULE_TYPES.includes(out.type)) {
    return { error: `규칙 종류는 ${RULE_TYPES.join(', ')} 중 하나입니다.` };
  }
  for (const k of ['maxRaiseKrw', 'raiseKrw', 'raisePct', 'threshold']) {
    if (!(k in out)) continue;
    const n = Number(out[k]);
    out[k] = Number.isFinite(n) && n >= 0 ? n : 0;
  }
  if (!isCompetitorRule(out)) return { body: out };

  const idsRaw = out.competitorIds;
  const ids = (Array.isArray(idsRaw) ? idsRaw : String(idsRaw == null ? '' : idsRaw).split(/[,;\s]+/))
    .map(v => String(v).trim())
    .filter(Boolean);
  out.competitorIds = [...new Set(ids)];

  const source = out.competitorSource == null || out.competitorSource === '' ? 'yeogi' : String(out.competitorSource);
  if (!COMPETITOR_SOURCES.includes(source)) {
    return { error: `competitorSource는 ${COMPETITOR_SOURCES.join(', ')}만 지원합니다.` };
  }
  out.competitorSource = source;
  if (!Number(out.maxRaiseKrw)) out.maxRaiseKrw = 0;
  if (!Number(out.raisePct) && !Number(out.raiseKrw)) {
    return { error: '경쟁사 만실 인상 규칙에는 인상 % 또는 인상액(원)이 필요합니다.' };
  }
  // 잔여실 조건은 경쟁사 만실 규칙에서 쓰지 않는다 — 기본값을 채워 둔다.
  if (out.threshold == null) out.threshold = 0;
  if (out.compare == null) out.compare = '<=';
  if (out.scope == null) out.scope = 'type';
  return { body: out };
}

module.exports = {
  FRESH_HOURS, FRESH_MS, RULE_TYPES, COMPETITOR_SOURCES, STATUS, COMPUTED_FIELDS,
  ruleType, isCompetitorRule, isSoldOut, snapshotAt, snapshotAgeMs, ageHours,
  selectCompetitors, calcRaise, evaluate, describe, normalize, stripComputed,
};
