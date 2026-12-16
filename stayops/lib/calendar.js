// StayOps — 구글 캘린더 이벤트 제목 파서 (해밀스테이 실무 포맷).
//
// 제목 포맷: [호실][타입/대실]-[이름]([채널])([도/차]) [시간]
//   예: "306디럭스-황선민(때)도", "307대실-전혜수(야)도 15-20",
//       "509미니-양승재(때)차", "508대실-박민국(꿀)차 15-20",
//       "301미니-daeseop kim(아)도"
//   미배정: "미니-윤승주(때)차", "디럭스-정효진(때)도" (호실 없음)
//   실제 캘린더에서 확인된 변형: "306대실-김동혁(꿀)차 18:30-23:30" (분 단위 시간),
//       "508디럭스-박미래(현)도" (현금), "303디럭스-카드5만" (채널 표기 없음 + '카드' → 카드)
//
// 채널 코드: (때)=여기어때, (야)=놀/야놀자, (아)=아고다, (꿀)=꿀스테이, (네)=네이버,
//   (현)=현금, (카)=카드.
//   채널 표기가 없는 예약은 제목/이름에 '카드'가 있으면 카드, 없으면 현금으로 본다
//   (태경님 2026-12-12: '직접/전화'(manual) 채널을 없애고 카드·현금 둘로 통일).
// 이동 수단: (도)=도보, (차)=차량. 시간 "15-20"은 대실 시간대(15시-20시), "18:30-23:30"은 분까지.
// 숙박은 체크인 당일~체크아웃일, 대실은 당일 시간대(kind='dayuse').
//
// 이 파일은 파싱/제목 생성만 한다. 실제 Google Calendar API 호출은
// lib/adapters.js의 GoogleCalendarAdapter 스텁에 있다 (토큰 없음).

const CHANNEL_BY_CODE = { '때': 'yeogi', '야': 'nol', '아': 'agoda', '꿀': 'kkulstay', '네': 'naver', '현': 'cash', '카': 'card' };
// 괄호 안에 코드 대신 채널 이름을 적어 둔 제목도 있다(예: "501대실-현카3,5만 김기섭(야놀)").
// 글자 수가 정해진 코드와 달리 이름은 여러 글자라, 괄호 안이 이 표와 '똑같을 때'만 채널로 본다.
const CHANNEL_WORDS = {
  '야놀': 'nol', '야놀자': 'nol', '놀': 'nol',
  '여기어때': 'yeogi', '여기': 'yeogi',
  '아고다': 'agoda', '꿀스테이': 'kkulstay', '꿀': 'kkulstay',
  '네이버': 'naver', '현금': 'cash', '카드': 'card',
};
function channelCodeOfParenText(text) {
  const key = String(text == null ? '' : text).trim();
  if (!key) return null;
  if (CHANNEL_BY_CODE[key]) return key;
  return CHANNEL_WORDS[key] ? key : null;
}
// 캘린더 제목에 쓰는 코드는 기존 그대로: 현금결제는 (현), 카드결제는 (카).
// 옛 '직접/전화'(manual) 예약은 현금으로 적어 둔다(채널 자체는 더 이상 쓰지 않는다).
const CODE_BY_CHANNEL = { yeogi: '때', nol: '야', agoda: '아', kkulstay: '꿀', naver: '네', cash: '현', card: '카', manual: '현', direct: '현' };
// 채널 표기가 없는 현장·전화 예약의 분류 — 제목/이름에 '카드'가 있으면 카드, 아니면 현금.
function channelFromText(text) {
  return /카드/.test(String(text == null ? '' : text)) ? 'card' : 'cash';
}
// 괄호 안 코드(또는 채널 이름) → 채널 id. CHANNEL_BY_CODE 우선, 없으면 CHANNEL_WORDS.
function channelFromCode(code) {
  const key = channelCodeOfParenText(code);
  return CHANNEL_BY_CODE[key] || CHANNEL_WORDS[key] || null;
}

// ---- 제목 꼬리(이름 + (채널) + 도/차 + 시간·메모) ---------------------------------
// 실제 캘린더 제목에는 괄호 채널 코드 뒤에 시간·메모가 그대로 붙는다(태경님 2026-12-15):
//   "301디럭스-심지윤(야)도 21시"  "305디럭스-이혜린(때)차21시"  "306디럭스-황수빈(야)도21시"
//   "502디럭스-이다영(때)도 3시간연장 카드2,0결재완료"  "305디럭스-이진원(야)도(1인추가)"
// 예전 정규식은 이 꼬리를 이름 하나로 통째로 삼켜(channelCode 없음) 채널을 "현금"으로 적었다.
// 그래서 이름 바로 뒤 **첫 번째 채널 괄호**를 먼저 떼어 내고, 남은 글자에서 도/차와 시간대를
// 읽는다. 괄호 뒤에 남는 글자(21시·미리입실·1인추가 등)는 메모라 채널·시간에 쓰지 않는다.
// (채널 괄호가 없는 제목은 예전 규칙 그대로 읽는다 — 이름에 '카드' 등이 붙은 수기 제목.)
const CODE_PAREN_RE = /\(([^()]{1,8})\)/g;
// 시간대: '15-20' · '18:30-23:30' · '15시30-20시30' · '20시30-25시'
const TAIL_TIME_RE = /^\s*(\d{1,2})\s*(?:시|:)?\s*(\d{2})?\s*[-–—~]\s*(\d{1,2})\s*(?:시|:)?\s*(\d{2})?/;
const LEGACY_TAIL_RE = /^(.+?)(도|차)?(?:\s+(\d{1,2})(?::(\d{2}))?\s*[-–—~]\s*(\d{1,2})(?::(\d{2}))?)?$/;

// 제목 꼬리에서 첫 번째 채널 괄호를 찾는다 — 괄호 안이 채널 코드·채널 이름일 때만.
//   "최우혁(3809-7252)카드5.5만"의 (3809-7252)나 "김(15시30-22시30)" 같은 괄호는 건너뛴다.
function findChannelCodeParen(text) {
  const re = new RegExp(CODE_PAREN_RE.source, 'g');
  let m;
  while ((m = re.exec(String(text || '')))) {
    if (channelCodeOfParenText(m[1])) return { index: m.index, length: m[0].length, code: String(m[1]).trim() };
  }
  return null;
}

function timeRangeFromMatch(m) {
  if (!m) return null;
  const [, sh, sm, eh, em] = m;
  if (sh == null || eh == null) return null;
  return {
    startHour: Number(sh), endHour: Number(eh),
    ...(sm != null || em != null ? { startMin: Number(sm || 0), endMin: Number(em || 0) } : {}),
  };
}

// rest = 이름(+괄호·도/차·시간·메모). 반환 { guestName, channelCode, transportChar, timeRange }
//   채널 괄호가 없는 제목은 예전 규칙(LEGACY_TAIL_RE)으로 읽어 이름·시간대를 그대로 살린다.
function parseTitleTail(rest) {
  const hit = findChannelCodeParen(rest);
  if (!hit) {
    const legacy = String(rest || '').match(LEGACY_TAIL_RE);
    if (!legacy) return null;
    const [, nameRaw, transportChar, startHour, startMin, endHour, endMin] = legacy;
    return {
      guestName: String(nameRaw || '').trim(),
      channelCode: null,
      transportChar: transportChar || null,
      timeRange: timeRangeFromMatch([null, startHour, startMin, endHour, endMin]),
    };
  }
  const nameRaw = rest.slice(0, hit.index);
  let after = rest.slice(hit.index + hit.length);
  // 코드 뒤의 도/차는 이동수단이다('(야)도 21시', '(때)차21시').
  let transportChar = null;
  const tr = after.match(/^\s*(도|차)/);
  if (tr) {
    transportChar = tr[1];
    after = after.slice(tr[0].length);
  }
  const guestName = nameRaw.replace(/[\s\-–—~:]+$/, '').trim();
  // 이름이 비는 제목(예: "디럭스-(야)도")은 예약으로 확신할 수 없다 — 꼬리 전체를 이름으로 두고
  // 채널만 괄호에서 읽는다(예전처럼 예약에서 빠지지 않게).
  if (!guestName) {
    return { guestName: String(rest || '').trim(), channelCode: hit.code, transportChar: null, timeRange: null };
  }
  const tm = after.match(TAIL_TIME_RE);
  return {
    guestName,
    channelCode: hit.code,
    transportChar,
    timeRange: timeRangeFromMatch(tm),
  };
}
// 화면 표기는 '미니룸'으로 통일했지만, 구글 캘린더 제목은 오래 쓴 '미니'를 그대로 쓰고 둘 다 읽는다.
const TYPE_BY_WORD = { '디럭스': 'DLX', '미니룸': 'MINI', '미니': 'MINI', '대실': null };
// 사람이 손으로 적는 제목이라 오타가 흔하다(태경님 2026-12-12 #39302:
// "디럭스인데 디릭스라고 적히거나 잘 못 적히면 어떡해"). 흔한 오타·줄임을 같이 읽는다.
//  - 디럭스: 디릭스·디력스·딜럭스·델럭스·디럭
//  - 미니룸: 미니·미니륨·미니롬·미니르·미니룸
//  - 대실: 대쉴·데실·대시룸
const TYPE_ALIASES = [
  ['디럭스', 'DLX'], ['디릭스', 'DLX'], ['디력스', 'DLX'], ['딜럭스', 'DLX'],
  ['델럭스', 'DLX'], ['디럭', 'DLX'],
  ['미니룸', 'MINI'], ['미니륨', 'MINI'], ['미니롬', 'MINI'], ['미니르', 'MINI'], ['미니', 'MINI'],
  ['대실', 'dayuse'], ['대쉴', 'dayuse'], ['데실', 'dayuse'], ['대시룸', 'dayuse'],
];
// 긴 표기부터 맞춘다('디럭스'가 '디럭'보다 먼저).
const TYPE_ALIASES_SORTED = TYPE_ALIASES.slice().sort((a, b) => b[0].length - a[0].length);
const DAYUSE_WORDS = new Set(['대실', '대쉴', '데실', '대시룸']);
const WORD_BY_TYPE = { DLX: '디럭스', MINI: '미니' };
const TRANSPORT_BY_CHAR = { '도': 'walk', '차': 'car' };
const CHAR_BY_TRANSPORT = { walk: '도', car: '차' };

// 실제 해밀스테이 호실: 3층 301,302,303,305,306,307,308,309 /
// 5층 501,502,503,505,506,507,508,509 — 총 16실. 304호·504호는 없다.
const VALID_ROOM_NUMBERS = new Set([
  '301', '302', '303', '305', '306', '307', '308', '309',
  '501', '502', '503', '505', '506', '507', '508', '509',
]);
const ROOM_NUMBER_RE = /^(30[12356789]|50[12356789])$/;
function isOurRoomNumber(n) { return VALID_ROOM_NUMBERS.has(String(n || '')); }

// ---- 호실 연장 표시 일정 (예약이 아니다) --------------------------------------
// StayOps가 연장을 저장하면 구글 캘린더에 노란색 종일 일정을 따로 적는다:
//   "301호 연장 1시간 30분 결제필요" / "305호 연장 3시간 결제완료"
// 실제 캘린더에는 손으로 적은 "508연장-1만 연장완료", "306-1:30 연장" 같은 제목도 있다.
// 이런 일정을 예약으로 다시 읽어 들이면 없는 손님이 생기므로 반드시 걸러 낸다.
// (대실 "307대실-우나현(연장)15-20"은 진짜 예약이므로 앞자리가 '연장'이 아니다.)
const EXTENSION_TITLE_RE = /^\s*\d{3}\s*(?:호)?(?!\s*(?:디럭스|미니룸|미니|대실))[^\n]{0,20}?연\s*장/;
function isExtensionTitle(title) { return EXTENSION_TITLE_RE.test(String(title == null ? '' : title)); }

// ---- 대실 줄 방 표시 일정 (예약이 아니다) --------------------------------------
// 태경님 2026-12-16: 대실 줄 방을 지정하면 그 영업일 날짜에
//   "302호 대실 줄 방"  (호실 + '대실 줄 방')
// 종일 일정을 적는다. 이 일정은 **예약도 미배정 예약도 아니다** —
//   · 대실 예약으로 읽히면 건수·매출·문자 발송이 부풀고,
//   · '미배당'으로 읽히면 배정 팝업에 없는 손님이 생긴다.
// 그래서 파서는 이 제목을 예약으로 보지 않고(parseCalendarTitle → null),
// 동기화(lib/calsync)·일반 일정(lib/calevents)도 각자 이 제목을 먼저 걸러 낸다.
const DAYUSE_QUEUE_TITLE_RE = /^\s*\d{3}\s*호\s*대실\s*줄\s*방\s*$/;
function isDayuseQueueTitle(title) { return DAYUSE_QUEUE_TITLE_RE.test(String(title == null ? '' : title)); }

// "306디럭스-황선민(때)도" 같은 제목을 파싱한다.
// 예약 제목이 아니면 null을 반환한다 (노르·해밀·개인 일정 등).
// 호실 범위를 벗어난 제목(예: "201디럭스-...")은 파싱은 되지만
// validRoom=false로 반환해 호출 측에서 제외할 수 있게 한다.
function parseCalendarTitle(title) {
  const t = String(title || '').trim();
  if (!t) return null;
  // 대실 줄 방 표시 일정("302호 대실 줄 방")은 예약이 아니다 — 먼저 걸러 낸다.
  if (isDayuseQueueTitle(t)) return null;
  // ① 앞의 호실 3자리(없어도 됨) — "305 디럭스-..."처럼 띄어 쓴 제목도 있다.
  const roomMatch = t.match(/^(\d{3})?\s*/);
  const roomNumber = roomMatch[1] || null;
  let rest = t.slice(roomMatch[0].length);
  // ② 상품 타입 — 오타·줄임 포함. 타입 단어가 없으면 예약 제목이 아니다.
  const typeHit = TYPE_ALIASES_SORTED.find(([word]) => rest.startsWith(word));
  if (!typeHit) return null;
  const [typeWord, typeKey] = typeHit;
  rest = rest.slice(typeWord.length);
  // ③ 타입과 이름 사이 — '-'가 원칙이지만, 사람이 띄어 쓴 제목("306디럭스 홍길동(때)도")도 읽는다.
  //    띄어쓰기만 있는 경우에는 '우리 호실 + 타입' 또는 채널 코드가 있을 때만 예약으로 본다
  //    (그래야 '대실 청소', '미니바 구매' 같은 개인 일정을 예약으로 오해하지 않는다).
  let spaceSeparated = false;
  const dash = rest.match(/^\s*[-–—~:]\s*/);
  if (dash) {
    rest = rest.slice(dash[0].length);
  } else if (/^\s+\S/.test(rest)) {
    rest = rest.replace(/^\s+/, '');
    spaceSeparated = true;
  } else {
    return null; // 타입 바로 뒤에 이름이 붙어 있거나("306디럭스") 비어 있음
  }
  // ④ 이름 + (채널) + (도/차) + 시간·메모
  const tail = parseTitleTail(rest);
  if (!tail) return null;
  const { guestName, channelCode, transportChar, timeRange } = tail;
  if (!guestName) return null;
  // 띄어쓰기만으로 구분된 제목은 예약임을 확신할 근거가 더 필요하다.
  if (spaceSeparated) {
    const strongRoom = roomNumber && isOurRoomNumber(roomNumber);
    if (!strongRoom && !channelCode) return null;
  }
  const kind = DAYUSE_WORDS.has(typeWord) ? 'dayuse' : 'stay';
  return {
    raw: t,
    roomNumber: roomNumber || null,
    validRoom: roomNumber ? isOurRoomNumber(roomNumber) : true,
    typeId: typeKey === 'dayuse' ? null : typeKey,
    kind,
    guestName,
    channel: channelCode ? channelFromCode(channelCode) : channelFromText(t),
    transport: transportChar ? TRANSPORT_BY_CHAR[transportChar] : null,
    timeRange,
    // 오타/띄어쓰기로 읽은 제목은 화면·로그에서 구분할 수 있게 표시해 둔다(원문은 그대로).
    //  - typo: 캘린더 표준 표기(디럭스·미니·대실)와 다른 단어로 적혔음
    typo: typeWord !== ({ DLX: '디럭스', MINI: '미니', dayuse: '대실' }[typeKey]),
    spaceSeparated,
  };
}

// ---- 대실 시간 정규화 (태경님 2026-12-13: 현장 5시간 대실) --------------------
// 저장 형식은 기존 예약과 같은 {startHour, startMin?, endHour, endMin?} 하나로 통일한다.
//   입력 예: {startHour:21, endHour:2} · {startHour:14, startMin:30, endHour:19, endMin:30}
//           '14:00 ~ 19:00' · '14:00-19:00' · '14~19'
//   - 분이 0이고 자정을 넘지 않으면 startMin/endMin을 넣지 않는다('15-20' 제목 유지).
//   - 자정을 넘는 대실(21:00~02:00)은 분을 0으로 채워 적어 둔다 → 제목도 '21:00-02:00'.
//   - 읽을 수 없는 값은 null (서버가 400으로 거절한다).
function normalizeTimeRange(input) {
  if (input == null || input === '') return null;
  let sh = null, sm = null, eh = null, em = null;
  let explicitMin = false;
  if (typeof input === 'string') {
    const m = input.match(/^(\d{1,2})(?::(\d{1,2}))?\s*[~\-–—]\s*(\d{1,2})(?::(\d{1,2}))?$/);
    if (!m) return null;
    sh = Number(m[1]); sm = m[2] == null ? null : Number(m[2]);
    eh = Number(m[3]); em = m[4] == null ? null : Number(m[4]);
  } else if (typeof input === 'object') {
    if (input.startHour == null || input.endHour == null) return null;
    sh = Number(input.startHour); eh = Number(input.endHour);
    sm = input.startMin == null ? null : Number(input.startMin);
    em = input.endMin == null ? null : Number(input.endMin);
    explicitMin = input.startMin != null || input.endMin != null;
  } else {
    return null;
  }
  const okHour = h => Number.isInteger(h) && h >= 0 && h <= 23;
  const okMin = m => m == null || (Number.isInteger(m) && m >= 0 && m <= 59);
  if (!okHour(sh) || !okHour(eh) || !okMin(sm) || !okMin(em)) return null;
  const sMin = sm == null ? 0 : sm;
  const eMin = em == null ? 0 : em;
  // 객체에 분을 직접 넣었거나, 분이 0이 아니거나, 자정을 넘는 대실이면 분까지 적는다.
  if (explicitMin || sMin !== 0 || eMin !== 0 || eh < sh) {
    return { startHour: sh, startMin: sMin, endHour: eh, endMin: eMin };
  }
  return { startHour: sh, endHour: eh };
}

// timeRange → '14:00~19:00' (화면·로그용)
function formatTimeRange(tr) {
  if (!tr || typeof tr !== 'object' || tr.startHour == null || tr.endHour == null) return '';
  const hh = h => String(Number(h)).padStart(2, '0');
  const mm = m => ':' + String(Number(m || 0)).padStart(2, '0');
  return hh(tr.startHour) + mm(tr.startMin) + '~' + hh(tr.endHour) + mm(tr.endMin);
}

// 앞자리 호실 3자리만 새 호실 번호로 바꾼다. 나머지 문자열은 한 글자도 바꾸지 않는다.
// 캘린더 제목에는 손님이 덧붙인 말이 붙어 있어("305미니-차유미(때)차 3257. 미리주차")
// 파싱값으로 제목을 통째로 재조립하면 뒷부분이 변형된다(실제 사고: "...미리주(현)차").
//  - 앞에 우리 호실 3자리가 있으면 그 3글자만 교체
//  - 호실이 없으면(미배정) 맨 앞에 새 호실 3자리만 붙인다
const LEADING_ROOM_RE = /^(30[1-9]|50[1-9])/;
function replaceRoomNumber(rawTitle, roomNumber) {
  const t = String(rawTitle == null ? '' : rawTitle);
  const num = String(roomNumber == null ? '' : roomNumber).trim();
  if (!num) return t;
  if (!t) return num;
  if (LEADING_ROOM_RE.test(t)) return num + t.slice(3);
  return num + t;
}

// 제목 앞의 호실 번호만 뗀다 — '306디럭스-황선민(때)도' → '디럭스-황선민(때)도'
//   입실 취소로 미배정으로 되돌릴 때 쓴다(나머지 글자는 한 자도 바꾸지 않는다).
//   호실 번호가 없으면 그대로 둔다.
function removeRoomNumber(rawTitle) {
  const t = String(rawTitle == null ? '' : rawTitle);
  const m = t.match(/^(30[1-9]|50[1-9])\s*/);
  return m ? t.slice(m[0].length) : t;
}

// 예약의 원본 제목(calendarTitle/rawTitle)에서 호실만 바꾼 제목을 만든다.
// 원본이 우리 예약 제목 형식이 아니면(수기·이상 제목) 기존처럼 필드로 새로 만든다.
function titleForRoom(booking, roomNumber) {
  const b = booking || {};
  const raw = String(b.rawTitle != null && b.rawTitle !== '' ? b.rawTitle : (b.calendarTitle || ''));
  if (raw && (LEADING_ROOM_RE.test(raw) || parseCalendarTitle(raw))) return replaceRoomNumber(raw, roomNumber);
  return buildCalendarTitle({
    roomNumber, typeId: b.typeId, kind: b.kind, guestName: b.guestName,
    channel: b.channel, transport: b.transport, timeRange: b.timeRange,
  });
}

// timeRange → 캘린더 제목 뒤에 붙는 ' 14-19' / ' 14:30-19:30'
//  - 분이 없으면 예전처럼 시(hour)만 써서 기존 제목과 똑같이 만든다('307대실-전혜수(야)도 15-20').
//  - 분이 있으면 두 자리로 채운다 — 자정을 넘긴 21:00~02:00도 '21:00-02:00'으로 읽힌다.
function calendarTimeText(tr) {
  if (!tr || tr.startHour == null || tr.endHour == null) return '';
  const withMin = tr.startMin != null || tr.endMin != null;
  if (!withMin) return ` ${tr.startHour}-${tr.endHour}`;
  const hm = (h, m) => String(Number(h)).padStart(2, '0') + ':' + String(Number(m || 0)).padStart(2, '0');
  return ` ${hm(tr.startHour, tr.startMin)}-${hm(tr.endHour, tr.endMin)}`;
}

// 예약 정보에서 캘린더 제목을 만든다 (assign-room 시 제목 업데이트용).
// 예: {roomNumber:'301', typeId:'DLX', guestName:'정효진', channel:'yeogi', transport:'walk'}
//   → "301디럭스-정효진(때)도"
function buildCalendarTitle(b) {
  const typeWord = b.kind === 'dayuse' ? '대실' : (WORD_BY_TYPE[b.typeId] || '디럭스');
  const prefix = b.roomNumber ? `${b.roomNumber}${typeWord}` : typeWord;
  const code = CODE_BY_CHANNEL[b.channel] || '';
  const transport = CHAR_BY_TRANSPORT[b.transport] || '';
  const time = b.timeRange ? calendarTimeText(b.timeRange) : '';
  return `${prefix}-${b.guestName || '손님'}(${code})${transport}${time}`;
}

module.exports = {
  CHANNEL_BY_CODE, CODE_BY_CHANNEL, TRANSPORT_BY_CHAR, CHAR_BY_TRANSPORT,
  isOurRoomNumber, parseCalendarTitle, buildCalendarTitle, normalizeTimeRange, formatTimeRange, calendarTimeText, VALID_ROOM_NUMBERS,
  replaceRoomNumber, titleForRoom, LEADING_ROOM_RE, removeRoomNumber,
  EXTENSION_TITLE_RE, isExtensionTitle, channelFromText,
  DAYUSE_QUEUE_TITLE_RE, isDayuseQueueTitle,
};
