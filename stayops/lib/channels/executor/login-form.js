// StayOps — 파트너센터 로그인 폼에서 '아이디 칸'과 '비밀번호 칸'을 고르는 순수 함수.
//
// 왜 따로 두는가:
//   2026-12-12 haemil 실서버 테스트에서 여기어때(ad.goodchoice.kr) 로그인 때
//   **아이디 칸이 비어 있고** "아이디를 입력해주세요." 에서 멈췄다.
//   원인: 그 페이지에는 숨겨진 '휴대폰 인증' 폼(input#phone_number, display:none)이 먼저 있고,
//         document.querySelector('input[type="text"]') 가 **숨은 폰번호 칸**을 골랐다.
//   실제 아이디 칸: <input name="uid" placeholder="아이디를 입력해주세요">
//   놀(account.yanolja.biz)도 <input name="id" placeholder="아이디 입력"> 이고 앞에 이름 없는 text 칸이 있다.
//
// 그래서 고르는 규칙을 브라우저 밖(여기)에 두고, 화면에서는 input 목록만 읽어 온다.
//   → 실제 사이트를 열지 않고도 단위 테스트로 '숨은 칸을 고르지 않는지' 확인할 수 있다.
'use strict';

const TEXTY = ['', 'text', 'email', 'tel', 'number', 'search'];
const SKIP = ['password', 'hidden', 'checkbox', 'radio', 'submit', 'button', 'file', 'image', 'reset'];

// inputs: [{ index, type, name, placeholder, ariaLabel, visible, disabled, readOnly }]
// 반환: { id: <index|null>, pw: <index|null>, why: 'name'|'placeholder'|'before-password'|'first-text' }
function pickLoginFields(inputs) {
  const list = Array.isArray(inputs) ? inputs : [];
  const usable = list.filter((i) => i && i.visible === true && !i.disabled && !i.readOnly);
  const pw = usable.find((i) => String(i.type || '').toLowerCase() === 'password') || null;
  const textish = usable.filter((i) => i !== pw && TEXTY.includes(String(i.type || 'text').toLowerCase()) && !SKIP.includes(String(i.type || '').toLowerCase()));

  const byName = textish.find((i) => /^(uid|id|userid|user_id|loginid|login_id|memberid|member_id|email)$/i.test(String(i.name || '').trim()));
  if (byName) return { id: byName.index, pw: pw ? pw.index : null, why: 'name' };

  const byPlaceholder = textish.find((i) => /아이디|이메일|e-?mail|\bid\b/i.test(`${i.placeholder || ''} ${i.ariaLabel || ''}`));
  if (byPlaceholder) return { id: byPlaceholder.index, pw: pw ? pw.index : null, why: 'placeholder' };

  if (pw) {
    const before = textish.filter((i) => Number(i.index) < Number(pw.index)).pop();
    if (before) return { id: before.index, pw: pw.index, why: 'before-password' };
  }
  const first = textish[0] || null;
  return { id: first ? first.index : null, pw: pw ? pw.index : null, why: first ? 'first-text' : 'none' };
}

module.exports = { pickLoginFields };
