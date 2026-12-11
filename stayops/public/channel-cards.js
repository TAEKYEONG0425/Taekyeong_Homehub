// 5개 채널 카드 — 예약·작업 탭의 채널 관리 영역에 들어간다. 브라우저(app.js)와
// Node 테스트가 함께 쓴다.
//
// 입력은 GET /api/channels/status 응답 + /api/status의 오늘 잔여 객실 수.
// API가 없으면(상태 null) 전부 '미연결'로만 표시하고, 가짜 연결·가짜 잔여를
// 꾸미지 않는다. 잔여 객실 수는 채널별이 아니라 모텔 전체 값이라 카드에
// '(전체)'라고 밝힌다. 실제 마감/오픈 테스트는 하지 않는다 — 버튼은 작업 큐에
// 넣는 요청만 보내고, 결과는 서버가 돌려주는 작업 상태 그대로 보여 준다.
// 계정·세션·쿠키·비밀번호는 이 파일에 절대 넣지 않는다.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StayOpsChannelCards = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const CHANNEL_ORDER = ['agoda', 'yeogi', 'nol', 'kkulstay', 'naver'];
  const SOURCE_KO = {
    'bridge-session': '브리지 세션',
    'partner-account': '파트너 계정',
    'channel-identifier': '채널 식별자',
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // 채널 한 장. status가 null이면(API 없음/404) 미연결 카드만 그린다.
  function cardHTML(id, meta, s, remaining) {
    const name = (meta && meta.name ? meta.name : (s && s.name) || id).replace(' (NOL)', '');
    const color = (meta && meta.color) || '#999';
    const url = (s && s.partnerUrl) || (meta && meta.partnerUrl) || '';
    const lines = [];
    let pill = '', pillClass = 'unknown';
    if (!s) {
      pill = '미연결';
      lines.push('채널 백엔드를 확인할 수 없어요');
    } else if (s.hasSession) {
      pill = '연결됨'; pillClass = 'on';
      lines.push('로그인 유효 (브리지 세션)');
    } else if (s.configured) {
      pill = '로그인 필요'; pillClass = 'off';
      const src = SOURCE_KO[s.configuredSource] || '식별자 있음';
      lines.push('로그인 필요 — 세션 없음 · 근거: ' + src);
    } else {
      pill = '미설정'; pillClass = 'off';
      lines.push('미설정 — 설정 탭에서 파트너 계정 아이디 입력');
    }
    if (s) {
      if (s.todayClosed) lines.push('<span class="closed">오늘 마감됨</span>');
      else if (remaining != null) lines.push('오늘 판매 중 · 잔여 ' + remaining + '실 (전체)');
      else lines.push('오늘 판매 중 · 잔여 확인 중');
      lines.push(s.lastSyncAt ? '마지막 동기화 ' + fmtTime(s.lastSyncAt) : '동기화 기록 없음');
      if (s.pendingJobs) {
        lines.push('대기 ' + s.pendingJobs + '건' + (s.needsApproval ? ' · 승인 필요 ' + s.needsApproval + '건' : ''));
      }
      if (s.lastError) lines.push('<span class="err">오류: ' + esc(s.lastError) + '</span>');
    }
    const link = url && url.indexOf('https://') === 0
      ? `<a class="ch-card-link" href="${esc(url)}" target="_blank" rel="noopener">파트너센터 ↗</a>` : '';
    return `<article class="ch-card ch-${esc(id)}" style="--ch:${esc(color)}" data-ch="${esc(id)}">
      <div class="ch-card-head"><i class="dot"></i><span class="ch-name">${esc(name)}</span><span class="ch-card-pill ${pillClass}">${pill}</span></div>
      <div class="ch-card-lines">${lines.map(l => `<div>${l}</div>`).join('')}</div>
      <div class="ch-card-btns">
        <button type="button" class="mini danger" data-ch-action="close" data-ch="${esc(id)}">닫기</button>
        <button type="button" class="mini ok" data-ch-action="open" data-ch="${esc(id)}">열기</button>
        <button type="button" class="mini gold" data-ch-action="sync" data-ch="${esc(id)}">동기화</button>
        ${link}
      </div>
    </article>`;
  }

  // status: GET /api/channels/status 응답 전체({channels, bridge} 또는 배열) — null이면 미연결.
  // remaining: /api/status의 remainingToday(모텔 전체 잔여) — null이면 '확인 중'.
  function renderChannelCardsHTML({ channels = [], status = null, remaining = null } = {}) {
    const list = Array.isArray(status) ? status : (status && status.channels) || [];
    const byId = {};
    for (const c of list) if (c && c.id) byId[c.id] = c;
    const metas = {};
    for (const c of channels || []) if (c && c.id) metas[c.id] = c;
    const cards = CHANNEL_ORDER.map(id => cardHTML(id, metas[id] || null, byId[id] || null, remaining)).join('');
    let hint = '';
    if (!status) {
      hint = '<p class="hint">채널 백엔드(/api/channels/status)를 불러올 수 없어요. 실제 상태가 아닙니다.</p>';
    } else if (status.bridge && !status.bridge.connected) {
      hint = '<p class="hint">브리지 미연결 — 로그인 상태는 브리지가 보고한 값이라, 브리지가 끊기면 오래된 상태일 수 있어요.</p>';
    }
    return cards + hint;
  }

  return { CHANNEL_ORDER, renderChannelCardsHTML };
});
