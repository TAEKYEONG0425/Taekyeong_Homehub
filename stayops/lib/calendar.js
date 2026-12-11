// StayOps — 구글 캘린더 이벤트 제목 파서 (해밀스테이 실무 포맷).
//
// 제목 포맷: [호실][타입/대실]-[이름]([채널])([도/차]) [시간]
//   예: "306디럭스-황선민(때)도", "307대실-전혜수(야)도 15-20",
//       "509미니-양승재(때)차", "508대실-박민국(꿀)차 15-20",
//       "301미니-daeseop kim(아)도"
//   미배정: "미니-윤승주(때)차", "디럭스-정효진(때)도" (호실 없음)
//   실제 캘린더에서 확인된 변형: "306대실-김동혁(꿀)차 18:30-23:30" (분 단위 시간),
//       "508디럭스-박미래(현)도" (현장=manual), "303디럭스-카드5만" (채널 표기 없음 → manual)
//
// 채널 코드: (때)=여기어때, (야)=놀/야놀자, (아)=아고다, (꿀)=꿀스테이, (네)=네이버, (현)=현장/직접
// 이동 수단: (도)=도보, (차)=차량. 시간 "15-20"은 대실 시간대(15시-20시), "18:30-23:30"은 분까지.
// 숙박은 체크인 당일~체크아웃일, 대실은 당일 시간대(kind='dayuse').
//
// 이 파일은 파싱/제목 생성만 한다. 실제 Google Calendar API 호출은
// lib/adapters.js의 GoogleCalendarAdapter 스텁에 있다 (토큰 없음).

const CHANNEL_BY_CODE = { '때': 'yeogi', '야': 'nol', '아': 'agoda', '꿀': 'kkulstay', '네': 'naver', '현': 'cash', '카': 'card' };
// 캘린더 제목에 쓰는 코드는 기존 그대로: 현장결제는 (현), 카드결제는 (카).
const CODE_BY_CHANNEL = { yeogi: '때', nol: '야', agoda: '아', kkulstay: '꿀', naver: '네', cash: '현', card: '카', manual: '현' };
// 화면 표기는 '미니룸'으로 통일했지만, 구글 캘린더 제목은 오래 쓴 '미니'를 그대로 쓰고 둘 다 읽는다.
const TYPE_BY_WORD = { '디럭스': 'DLX', '미니룸': 'MINI', '미니': 'MINI', '대실': null };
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

// "306디럭스-황선민(때)도" 같은 제목을 파싱한다.
// 예약 제목이 아니면 null을 반환한다 (노르·해밀·개인 일정 등).
// 호실 범위를 벗어난 제목(예: "201디럭스-...")은 파싱은 되지만
// validRoom=false로 반환해 호출 측에서 제외할 수 있게 한다.
function parseCalendarTitle(title) {
  const t = String(title || '').trim();
  // 호실 번호와 타입 사이에 공백이 있는 제목도 실제로 있다: "305 디럭스-김준재(야)차"
  const m = t.match(/^(\d{3})?\s*(디럭스|미니룸|미니|대실)-(.+?)(?:\((때|야|아|꿀|네|현|카)\))?(도|차)?(?:\s+(\d{1,2})(?::(\d{2}))?-(\d{1,2})(?::(\d{2}))?)?$/);
  if (!m) return null;
  const [, roomNumber, typeWord, guestName, channelCode, transportChar, startHour, startMin, endHour, endMin] = m;
  const kind = typeWord === '대실' ? 'dayuse' : 'stay';
  const timeRange = startHour != null && endHour != null
    ? { startHour: Number(startHour), endHour: Number(endHour),
        ...(startMin != null || endMin != null ? { startMin: Number(startMin || 0), endMin: Number(endMin || 0) } : {}) }
    : null;
  return {
    raw: t,
    roomNumber: roomNumber || null,
    validRoom: roomNumber ? isOurRoomNumber(roomNumber) : true,
    typeId: TYPE_BY_WORD[typeWord],
    kind,
    guestName: guestName.trim(),
    channel: channelCode ? CHANNEL_BY_CODE[channelCode] : 'manual',
    transport: transportChar ? TRANSPORT_BY_CHAR[transportChar] : null,
    timeRange,
  };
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

// 예약 정보에서 캘린더 제목을 만든다 (assign-room 시 제목 업데이트용).
// 예: {roomNumber:'301', typeId:'DLX', guestName:'정효진', channel:'yeogi', transport:'walk'}
//   → "301디럭스-정효진(때)도"
function buildCalendarTitle(b) {
  const typeWord = b.kind === 'dayuse' ? '대실' : (WORD_BY_TYPE[b.typeId] || '디럭스');
  const prefix = b.roomNumber ? `${b.roomNumber}${typeWord}` : typeWord;
  const code = CODE_BY_CHANNEL[b.channel] || '';
  const transport = CHAR_BY_TRANSPORT[b.transport] || '';
  const time = b.timeRange
    ? ` ${b.timeRange.startHour}${b.timeRange.startMin != null ? ':' + String(b.timeRange.startMin).padStart(2, '0') : ''}`
      + `-${b.timeRange.endHour}${b.timeRange.endMin != null ? ':' + String(b.timeRange.endMin).padStart(2, '0') : ''}`
    : '';
  return `${prefix}-${b.guestName || '손님'}(${code})${transport}${time}`;
}

module.exports = {
  CHANNEL_BY_CODE, CODE_BY_CHANNEL, TRANSPORT_BY_CHAR, CHAR_BY_TRANSPORT,
  isOurRoomNumber, parseCalendarTitle, buildCalendarTitle, VALID_ROOM_NUMBERS,
  replaceRoomNumber, titleForRoom, LEADING_ROOM_RE,
  EXTENSION_TITLE_RE, isExtensionTitle,
};
