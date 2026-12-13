// 호실 카드판·주간 달력 보조 계산 — 브라우저(app.js)와 Node 테스트가 함께 쓴다.
//
// 1) typeLabel(예약, 방): 호실 번호 바로 옆에 붙일 상품 타입 라벨
//    - 디럭스 예약 → '디럭스'
//    - 미니룸 예약 → '미니룸' (디럭스 방에 배정된 업그레이드면 '미니룸↑')
//    - 2박 이상(연박) → '디럭스-연박(2박)' / '미니룸-연박(3박)' / '미니룸↑-연박(2박)'
//    - 대실        → '대실' (시간은 손님 이름 옆 dayHoursText()로)
//    - 타입 미확인(예전 예약) → 라벨 없음 (연박이면 '연박(2박)'만)
// 2) dayHoursText(예약): 손님 이름 옆에 붙일 대실 시간 '15-20'
// 3) dayCounts / countText: 주간 달력 접힌 칸에 쓸 그날 예약 건수 표기
//    - 숙박·대실이 섞이면 '숙15·대1', 숙박만이면 '15건', 대실만이면 '대2', 없으면 '-'
// 4) monthBarText(날짜들): 주간 달력 위 월 표시 바 — '2026년 12월 · 2027년 1월'
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsBoardMeta = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TYPE_LABEL = { DLX: '디럭스', MINI: '미니룸' };

  // ---- 호실 연장 (태경님 2026-12-11) ---------------------------------------
  // 퇴실 11시 기준으로 1시간 30분(12:30) · 3시간(14:00) · 5시간(16:00) 연장.
  // 카드에는 '연장 1시간 30분 (12:30) · 결제필요'처럼 보여 준다.
  const CHECKOUT_HOUR = 11;
  const EXTENSION_OPTIONS = [
    { minutes: 90, label: '1시간 30분' },
    { minutes: 180, label: '3시간' },
    { minutes: 300, label: '5시간' },
  ];
  function extensionOption(minutes) {
    const m = Number(minutes);
    return EXTENSION_OPTIONS.find(o => o.minutes === m) || null;
  }
  function extensionLabel(minutes) {
    const o = extensionOption(minutes);
    return o ? o.label : (Number(minutes) || 0) + '분';
  }
  // 11:00 + 분 → 'HH:MM'
  function extensionUntil(minutes) {
    const total = CHECKOUT_HOUR * 60 + (Number(minutes) || 0);
    const h = Math.floor(total / 60) % 24, m = total % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  function extensionPayment(payment) { return payment === 'paid' ? '결제완료' : '결제필요'; }
  // '연장 1시간 30분 (12:30) · 결제필요'
  function extensionText(ext) {
    if (!ext || !ext.minutes) return '';
    const until = ext.until || extensionUntil(ext.minutes);
    return `연장 ${extensionLabel(ext.minutes)} (${until}) · ${extensionPayment(ext.payment)}`;
  }

  // 일~목(평일) 50,000원 / 금요일 65,000원 / 토요일 90,000원.
  // 예약 추가 모달이 체크인 요일을 보고 1박 요금을 자동으로 채운다.
  // (여러 박이면 박마다 요일 요금을 더해 합계·1박 평균을 낸다.)
  const WEEKDAY_RATES = [50000, 50000, 50000, 50000, 50000, 65000, 90000]; // 일 월 화 수 목 금 토
  const WEEKDAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

  function ymdOk(v) {
    const s = String(v == null ? '' : v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }
  function weekdayIndex(dateStr) {
    const s = ymdOk(dateStr);
    if (!s) return null;
    return new Date(s + 'T00:00:00Z').getUTCDay();
  }
  // 그 날 1박 요금 (날짜가 없으면 평일 50,000)
  function nightlyRate(dateStr) {
    const w = weekdayIndex(dateStr);
    return WEEKDAY_RATES[w == null ? 1 : w];
  }
  // 체크인~체크아웃 숙박 요금: { nights, total, perNight, breakdown:[{date, weekday, rate}] }
  // 1박이면 perNight===total. 여러 박이면 total 은 요일별 합계, perNight 는 반올림 평균.
  function stayQuote(checkIn, checkOut) {
    const a = ymdOk(checkIn), b = ymdOk(checkOut);
    if (!a) return { nights: 0, total: 0, perNight: 0, breakdown: [] };
    let nights = 1;
    if (b) {
      const n = Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
      nights = Number.isFinite(n) && n > 0 ? n : 1;
    }
    const breakdown = [];
    let total = 0;
    for (let i = 0; i < nights; i++) {
      const d = new Date(Date.parse(a + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10);
      const w = new Date(d + 'T00:00:00Z').getUTCDay();
      const rate = WEEKDAY_RATES[w];
      total += rate;
      breakdown.push({ date: d, weekday: WEEKDAY_NAMES[w], rate });
    }
    return { nights, total, perNight: Math.round(total / nights), breakdown };
  }

  function isDayuse(b) {
    return !!b && (b.kind === 'dayuse' || b.stayType === '대실');
  }

  // ---- 대실 기본 요금 (태경님 2026-12-13) --------------------------------------
  //   "대실은 30,000원이야" — 대실 예약의 요금이 비어 있으면(0 · null · undefined · '')
  //   화면에도 30,000원을 보여 준다(저장 데이터가 예전 것이어도 '오늘 일정' 카드에 요금이 보이게).
  //   실제 금액이 들어 있는 대실(25,000·35,000 등)은 그 값을 그대로 쓴다.
  //   ※ 서버 쪽 같은 값: lib/dayuse-price.js 의 DAYUSE_DEFAULT_PRICE
  //     (브라우저는 lib/ 를 불러올 수 없어 여기에 하나 더 둔다 — 테스트가 둘을 비교한다.)
  const DAYUSE_DEFAULT_PRICE = 30000;
  // 표시·계산에 쓸 대실 요금 — 이미 있으면 그 값, 비어 있으면 기본 30,000원. 대실이 아니면 0.
  function dayusePriceOf(b) {
    if (!b) return 0;
    const own = Number(String(b.pricePerNight == null ? '' : b.pricePerNight).replace(/[^0-9]/g, ''));
    if (Number.isFinite(own) && own > 0) return own;
    return isDayuse(b) ? DAYUSE_DEFAULT_PRICE : 0;
  }

  // 대실 시간은 {startHour, startMin?, endHour, endMin?} 또는 '15:00–20:00' 문자열 둘 다 받는다.
  //  - 분이 0이고 자정을 넘지 않으면 예전처럼 짧게 '15–20' (카드 폭 절약).
  //  - 분이 있거나 자정을 넘기면 '14:30–19:30' · '21:00–02:00'처럼 분·두 자리로 보여 준다.
  function timeRangeParts(tr) {
    if (!tr) return null;
    if (typeof tr === 'string') {
      const m = tr.match(/(\d{1,2})(?::(\d{1,2}))?\s*[–~\-]\s*(\d{1,2})(?::(\d{1,2}))?/);
      if (!m) return null;
      const p = { sh: Number(m[1]), sm: Number(m[2] || 0), eh: Number(m[3]), em: Number(m[4] || 0) };
      if (p.sh > 23 || p.eh > 23 || p.sm > 59 || p.em > 59) return null;
      return p;
    }
    if (tr.startHour != null && tr.endHour != null) {
      return { sh: Number(tr.startHour), sm: Number(tr.startMin || 0), eh: Number(tr.endHour), em: Number(tr.endMin || 0) };
    }
    return null;
  }
  function dayHours(booking) {
    const p = timeRangeParts(booking && booking.timeRange);
    if (!p) return '';
    const withMin = p.sm !== 0 || p.em !== 0 || p.eh < p.sh;
    const hh = h => (withMin ? String(h).padStart(2, '0') : String(h));
    const mm = m => (withMin ? ':' + String(m).padStart(2, '0') : '');
    return ' ' + hh(p.sh) + mm(p.sm) + '–' + hh(p.eh) + mm(p.em);
  }
  // 카드 손님 이름 옆 표기: '15-20' (앞의 공백 없이)
  function dayHoursText(booking) {
    const s = dayHours(booking).trim();
    return s.replace('–', '-');
  }
  // 화면 문장에 붙일 표기 — 시(hour)만 있으면 예전처럼 '15-20시', 분이 있으면 '14:30-19:30'.
  function dayHoursDisplay(booking) {
    const t = dayHoursText(booking);
    if (!t) return '';
    return t.indexOf(':') >= 0 ? t : t + '시';
  }

  function nightsOf(booking) {
    if (!booking || isDayuse(booking)) return 0;
    const ci = String(booking.checkIn || '').slice(0, 10);
    const co = String(booking.checkOut || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ci) || !/^\d{4}-\d{2}-\d{2}$/.test(co)) return 0;
    const n = Math.round((Date.parse(co + 'T00:00:00Z') - Date.parse(ci + 'T00:00:00Z')) / 86400000);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function typeLabel(booking, room) {
    if (!booking) return null;
    if (isDayuse(booking)) {
      return { kind: 'day', label: '대실', nights: 0, title: '대실 예약' };
    }
    const typeId = booking.typeId || null;
    const roomType = (room && room.typeId) || null;
    const nights = nightsOf(booking);
    const stay = nights >= 2 ? `-연박(${nights}박)` : '';
    const base = TYPE_LABEL[typeId];
    if (!base) {
      // 타입을 모르는 예전 예약 — 연박만이라도 알려 준다.
      return nights >= 2
        ? { kind: 'unknown', label: `연박(${nights}박)`, nights, title: `${nights}박 연박 예약` }
        : null;
    }
    const up = typeId === 'MINI' && roomType === 'DLX';
    const label = base + (up ? '↑' : '') + stay;
    const titleParts = [`${base} 예약`];
    if (up) titleParts.push('디럭스 방에 업그레이드 배정');
    if (nights >= 2) titleParts.push(`${nights}박 연박`);
    return { kind: up ? 'mini-up' : (typeId === 'DLX' ? 'dlx' : 'mini'), label: label, nights: nights, title: titleParts.join(' · ') };
  }

  // 예전 이름(typeBadge) — 부르는 곳이 남아 있어도 같은 결과를 준다.
  function typeBadge(booking, room) { return typeLabel(booking, room); }

  function dayCounts(list) {
    const arr = Array.isArray(list) ? list : [];
    let stay = 0, day = 0;
    for (const b of arr) {
      if (isDayuse(b)) day += 1;
      else stay += 1;
    }
    return { stay: stay, day: day, total: arr.length };
  }

  function countText(counts) {
    const c = counts || { stay: 0, day: 0, total: 0 };
    if (!c.total) return '-';
    if (c.day > 0 && c.stay > 0) return '숙' + c.stay + '·대' + c.day;
    if (c.day > 0) return '대' + c.day;
    return c.stay + '건';
  }

  // 화면에 보이는 날짜(YYYY-MM-DD)들 → '2026년 12월' / '2026년 12월 · 2027년 1월'
  // 앞뒤로 이어진 같은 달은 한 번만, 나오는 순서대로 적는다.
  function monthBarText(dates) {
    const list = Array.isArray(dates) ? dates : [];
    const out = [];
    const seen = new Set();
    for (const d of list) {
      const s = String(d || '').slice(0, 10);
      const m = s.match(/^(\d{4})-(\d{2})/);
      if (!m) continue;
      const key = m[1] + '-' + m[2];
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(`${m[1]}년 ${Number(m[2])}월`);
    }
    return out.join(' · ');
  }

  // ---- 영문 예약자명 → 한글 표기 (표시용, 원본 데이터는 건드리지 않는다) --------
  // 아버님이 영어를 잘 못 하셔서 카드에 `daeseop kim(김대섭)`처럼 괄호로 한글을 붙인다.
  //  - 이미 한글이 들어 있는 이름은 그대로 돌려준다(중복 표기 금지).
  //  - 성씨가 알려진 한국식 이름(kim·lee·park…)이면 성을 앞으로 옮긴다: 'daeseop kim'→'김대섭'
  //  - 그 밖의 외국식 이름은 순서를 그대로 두고 음차한다: 'Chia-Shin YANG'→'치아신 양'
  //  - 확실히 읽을 수 없는 이름은 null — 틀린 한글을 지어내지 않는다.
  const SURNAME_KO = {
    kim: '김', gim: '김', lee: '이', yi: '이', rhee: '이', park: '박', pak: '박', bak: '박',
    choi: '최', chwe: '최', jung: '정', jeong: '정', chung: '정', kang: '강', gang: '강',
    cho: '조', jo: '조', yoon: '윤', yun: '윤', yoon: '윤', jang: '장', chang: '장',
    lim: '임', im: '임', han: '한', oh: '오', seo: '서', shin: '신', sin: '신', kwon: '권',
    hwang: '황', ahn: '안', an: '안', song: '송', yoo: '유', yu: '유', hong: '홍',
    jeon: '전', jun: '전', ko: '고', go: '고', moon: '문', mun: '문', yang: '양',
    son: '손', baek: '백', paik: '백', heo: '허', huh: '허', nam: '남', no: '노', roh: '노',
    ha: '하', sim: '심', shim: '심', seung: '승', bae: '배', baek: '백', gu: '구', koo: '구',
    kuk: '국', gook: '국', yeo: '여', ryeo: '려', min: '민', won: '원', myeong: '명',
    ki: '기', gi: '기', young: '영', ok: '옥', chae: '채', seok: '석', suk: '석',
  };
  // 이름 음절(로마자 → 한글). 긴 것부터 맞춘다.
  const SYLLABLE_KO = {
    a: '아', ae: '애', ah: '아', an: '안', ang: '앙', ba: '바', bae: '배', ban: '반', bang: '방',
    beom: '범', bi: '비', bin: '빈', bo: '보', bu: '부', byeon: '변', byung: '병', byeong: '병',
    cha: '차', chae: '채', chang: '창', cheol: '철', chi: '치', chia: '치아', cho: '초', chun: '천',
    chung: '충', da: '다', dae: '대', dal: '달', dam: '담', dan: '단', dang: '당', deok: '덕',
    do: '도', dong: '동', du: '두', duk: '덕', eun: '은', eul: '을', ga: '가', geun: '근',
    gi: '기', gil: '길', go: '고', gon: '곤', gu: '구', gun: '건', gwang: '광', gyeong: '경',
    gyu: '규', ha: '하', hae: '해', han: '한', hee: '희', hee: '희', heon: '헌', ho: '호',
    hong: '홍', hu: '후', hun: '훈', hwa: '화', hwan: '환', hye: '혜', hyeon: '현', hyeok: '혁',
    hyo: '효', hyun: '현', hyung: '형', in: '인', ja: '자', jae: '재', je: '제', jeong: '정',
    ji: '지', jin: '진', jo: '조', jong: '종', joon: '준', ju: '주', jun: '준', jung: '정',
    keun: '근', ki: '기', kyu: '규', kyung: '경', mi: '미', min: '민', myeong: '명',
    na: '나', nam: '남', nan: '난', no: '노', ok: '옥', on: '온', ram: '람', ran: '란',
    sang: '상', seo: '서', seok: '석', seon: '선', seong: '성', seop: '섭', seung: '승',
    si: '시', sik: '식', so: '소', sol: '솔', su: '수', suk: '숙', sun: '순', sung: '성',
    tae: '태', won: '원', woo: '우', ye: '예', yeo: '여', yeon: '연', yeong: '영', yeop: '엽',
    yi: '이', yong: '용', yoo: '유', yu: '유', yul: '율', yun: '윤', yoon: '윤',
    yang: '양', se: '세', ye: '예', ae: '애', young: '영', youn: '윤',
    shin: '신', kim: '김', lee: '리', park: '박', choi: '최', kwon: '권', hwang: '황',
    ahn: '안', jang: '장', song: '송', jeon: '전', kang: '강',
  };
  const SYLLABLE_KEYS = Object.keys(SYLLABLE_KO).sort((a, b) => b.length - a.length);

  function latinSyllables(token) {
    let rest = String(token || '').toLowerCase();
    let out = '';
    while (rest) {
      const hit = SYLLABLE_KEYS.find(k => rest.startsWith(k));
      if (!hit) return null;
      out += SYLLABLE_KO[hit];
      rest = rest.slice(hit.length);
    }
    return out || null;
  }

  function toKoreanName(name) {
    const raw = String(name == null ? '' : name).trim();
    if (!raw) return null;
    // 이미 한글이 있으면(한국 이름·메모 포함) 그대로 둔다.
    if (/[\u3131-\u318E\uAC00-\uD7A3]/.test(raw)) return null;
    if (!/^[A-Za-z][A-Za-z .'\-]*$/.test(raw)) return null;
    // 띄어쓰기는 이름 구분, 하이픈은 한 이름 안의 이어진 음절('Chia-Shin' → 치아신)
    const groups = raw.split(/\s+/).map(g => g.split('-').filter(Boolean)).filter(g => g.length);
    if (!groups.length) return null;
    const flat = groups.flat();
    // 'Chia-Shin YANG'처럼 이름이 하이픈으로 이어진 서양식 표기는 순서를 그대로 둔다.
    const westernOrder = /-/.test(raw);
    const lastKey = flat[flat.length - 1].toLowerCase();
    const firstKey = flat[0].toLowerCase();
    const lastSurname = SURNAME_KO[lastKey];
    const firstSurname = SURNAME_KO[firstKey];
    // 한국식: 성이 뒤에 오는 영문 표기 → 성을 앞으로
    if (!westernOrder && lastSurname && flat.length >= 2) {
      const given = flat.slice(0, -1).map(latinSyllables);
      if (given.every(Boolean)) return lastSurname + given.join('');
      return null;
    }
    if (firstSurname && flat.length >= 2) {
      const given = flat.slice(1).map(latinSyllables);
      if (given.every(Boolean)) return firstSurname + given.join('');
      return null;
    }
    // 외국식: 순서 그대로 음차 (하이픈으로 이어진 이름은 붙여 쓴다)
    const parts = groups.map(g => {
      const syl = g.map(latinSyllables);
      return syl.every(Boolean) ? syl.join('') : null;
    });
    if (parts.every(Boolean)) return parts.join(' ');
    return null;
  }

  // 카드·목록에 그대로 쓰는 표시용 이름: 'daeseop kim(김대섭)' / 한글이면 원본 그대로
  function formatGuestNameKo(name) {
    const raw = String(name == null ? '' : name).trim();
    if (!raw) return raw;
    const ko = toKoreanName(raw);
    if (!ko) return raw;
    return `${raw}(${ko})`;
  }

  // ---- 잔여 객실 상태 문구 (태경님 2026-12-12) -----------------------------
  //  - 0실 이하 → '마감' (예: '미니룸 0/2실 · 마감', '잔여 0/16실 · 마감')
  //  - 1실 → '마감 임박'
  //  - 타입별 잔여 칩은 2실 → '주의', 머리말 잔여 배지는 2실까지 '마감 임박'(3~4실 '거의 만실')
  //  kind: 'chip'(타입별 잔여 칩) | 'badge'(머리말 잔여 배지, 기본)
  function remainStatus(remaining, total, opts) {
    const rem = Number(remaining), tot = Number(total);
    const r = Number.isFinite(rem) ? rem : 0;
    const t = Number.isFinite(tot) ? tot : 0;
    const kind = (opts && opts.kind) === 'chip' ? 'chip' : 'badge';
    const head = '잔여 ' + r + '/' + t + '실';
    const at = (tone, label) => ({ remaining: r, total: t, tone: tone, label: label, badgeText: label ? head + ' · ' + label : head });
    if (r <= 0) return at('danger', '마감');
    if (kind === 'chip') {
      if (r === 1) return at('danger', '마감 임박');
      if (r === 2) return at('warn', '주의');
      return at('', '');
    }
    if (r <= 2) return at('danger', '마감 임박');
    if (r <= 4) return at('warn', '거의 만실');
    return at('', '');
  }

  return {
    typeLabel: typeLabel,
    typeBadge: typeBadge,
    remainStatus: remainStatus,
    dayHours: dayHours,
    dayHoursText: dayHoursText,
    nightsOf: nightsOf,
    dayCounts: dayCounts,
    countText: countText,
    monthBarText: monthBarText,
    WEEKDAY_RATES: WEEKDAY_RATES,
    WEEKDAY_NAMES: WEEKDAY_NAMES,
    nightlyRate: nightlyRate,
    stayQuote: stayQuote,
    CHECKOUT_HOUR: CHECKOUT_HOUR,
    EXTENSION_OPTIONS: EXTENSION_OPTIONS,
    extensionOption: extensionOption,
    extensionLabel: extensionLabel,
    extensionUntil: extensionUntil,
    extensionPayment: extensionPayment,
    extensionText: extensionText,
    toKoreanName: toKoreanName,
    formatGuestNameKo: formatGuestNameKo,
    isDayuse: isDayuse,
    timeRangeParts: timeRangeParts,
    dayHours: dayHours,
    dayHoursDisplay: dayHoursDisplay,
    DAYUSE_DEFAULT_PRICE: DAYUSE_DEFAULT_PRICE,
    dayusePriceOf: dayusePriceOf,
  };
});
