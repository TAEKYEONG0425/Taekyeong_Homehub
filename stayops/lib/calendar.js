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

const CHANNEL_BY_CODE = { '때': 'yeogi', '야': 'nol', '아': 'agoda', '꿀': 'kkulstay', '네': 'naver', '현': 'manual' };
const CODE_BY_CHANNEL = { yeogi: '때', nol: '야', agoda: '아', kkulstay: '꿀', naver: '네', manual: '현' };
const TYPE_BY_WORD = { '디럭스': 'DLX', '미니': 'MINI', '대실': null };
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

// "306디럭스-황선민(때)도" 같은 제목을 파싱한다.
// 예약 제목이 아니면 null을 반환한다 (노르·해밀·개인 일정 등).
// 호실 범위를 벗어난 제목(예: "201디럭스-...")은 파싱은 되지만
// validRoom=false로 반환해 호출 측에서 제외할 수 있게 한다.
function parseCalendarTitle(title) {
  const t = String(title || '').trim();
  // 호실 번호와 타입 사이에 공백이 있는 제목도 실제로 있다: "305 디럭스-김준재(야)차"
  const m = t.match(/^(\d{3})?\s*(디럭스|미니|대실)-(.+?)(?:\((때|야|아|꿀|네|현)\))?(도|차)?(?:\s+(\d{1,2})(?::(\d{2}))?-(\d{1,2})(?::(\d{2}))?)?$/);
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
};
