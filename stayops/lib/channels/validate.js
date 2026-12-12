// StayOps — 5개 예약처 공통 작업 입력 검증.
//
// 5개 어댑터(여기어때·놀·아고다·네이버·꿀스테이)가 같은 규칙으로 입력을 검사하도록
// 한 곳에 모았다. queue.createJobs가 작업을 만들기 전에 adapter.validate()를 부르고,
// 잘못된 입력은 작업을 만들지 않고 skipped[{reason:'invalid', code, error}]로 돌려준다
// (브리지가 실행하다가 엉뚱한 사이트를 건드리는 것보다 입구에서 막는 편이 안전하다).
//
// 액션: close-today / open-today / sync / bulk-apply
//  - close-today·open-today·sync: date('YYYY-MM-DD') 하나가 필요하다.
//  - bulk-apply: dates(날짜 배열)와 rules(타입별 {open, price, allotment})가 필요하다.
const { TYPES, MAX_DATES, MAX_PRICE, MAX_ALLOTMENT, isRealDate } = require('./calendar');

const ACTIONS = ['close-today', 'open-today', 'sync', 'bulk-apply'];
const ACTION_LABEL = {
  'close-today': '오늘 마감',
  'open-today': '오늘 열기',
  sync: '현황 읽기',
  'bulk-apply': '한 달 일괄 적용',
};

function fail(code, error) { return { ok: false, code, error }; }
function ok(extra = {}) { return { ok: true, ...extra }; }
function isYmd(v) { return isRealDate(v); }

function validateRules(rules) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    return fail('no_rules', '바꿀 객실 타입 규칙(rules)이 없습니다.');
  }
  const keys = Object.keys(rules);
  if (keys.length === 0) return fail('no_rules', '바꿀 객실 타입 규칙(rules)이 없습니다.');
  for (const type of keys) {
    if (!TYPES.includes(type)) return fail('bad_type', `알 수 없는 객실 타입입니다: ${type} (${TYPES.join(' / ')})`);
    const r = rules[type];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return fail('bad_rules', `rules.${type} 형식이 잘못되었습니다.`);
    if (r.open != null && typeof r.open !== 'boolean') {
      return fail('bad_rules', `rules.${type}.open은 true/false여야 합니다: ${r.open}`);
    }
    for (const [key, max] of [['price', MAX_PRICE], ['allotment', MAX_ALLOTMENT]]) {
      const v = r[key];
      if (v == null) continue;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > max) {
        return fail('bad_rules', `rules.${type}.${key}는 0~${max} 사이 정수여야 합니다: ${v}`);
      }
    }
    if (r.open == null && r.price == null && r.allotment == null) {
      return fail('bad_rules', `rules.${type}에 바꿀 값(open·price·allotment)이 하나도 없습니다.`);
    }
  }
  return ok();
}

// 반환: { ok:true } 또는 { ok:false, code, error }
function validate(action, ctx = {}) {
  const act = String(action || '');
  if (!ACTIONS.includes(act)) {
    return fail('unknown_action', `알 수 없는 채널 작업입니다: ${act || '(없음)'} (${ACTIONS.join(' / ')})`);
  }
  const dates = Array.isArray(ctx.dates) ? ctx.dates.map((d) => String(d == null ? '' : d).slice(0, 10)) : [];
  const date = String(ctx.date || dates[0] || '').slice(0, 10);

  if (act === 'bulk-apply') {
    if (dates.length === 0) return fail('no_dates', '일괄 적용에는 날짜(dates)가 하나 이상 필요합니다.');
    if (dates.length > MAX_DATES) return fail('too_many_dates', `한 번에 ${MAX_DATES}일까지만 적용할 수 있습니다: ${dates.length}일`);
    for (const d of dates) {
      if (!isYmd(d)) return fail('bad_date', `날짜 형식이 잘못되었습니다: ${d || '(빈 값)'} (YYYY-MM-DD)`);
    }
    const months = new Set(dates.map((d) => d.slice(0, 7)));
    if (months.size > 1) return fail('cross_month', `한 달 단위로만 적용할 수 있습니다: ${[...months].join(', ')}`);
    return validateRules(ctx.rules);
  }

  if (!isYmd(date)) {
    return fail('bad_date', `${ACTION_LABEL[act]}에는 YYYY-MM-DD 날짜가 필요합니다: ${date || '(없음)'}`);
  }
  if (act === 'open-today' && ctx.remaining != null) {
    const n = Number(ctx.remaining);
    if (!Number.isInteger(n) || n < 0 || n > MAX_ALLOTMENT) {
      return fail('bad_remaining', `열 객실 수(remaining)는 0~${MAX_ALLOTMENT} 사이 정수여야 합니다: ${ctx.remaining}`);
    }
  }
  return ok({ date, dates });
}

// 검증 실패면 Error(code 포함)를 던진다 — queue가 아닌 직접 호출용.
function assertValid(action, ctx = {}) {
  const v = validate(action, ctx);
  if (!v.ok) {
    const err = new Error(v.error);
    err.code = v.code;
    throw err;
  }
  return v;
}

module.exports = { ACTIONS, ACTION_LABEL, validate, validateRules, assertValid, isYmd };
