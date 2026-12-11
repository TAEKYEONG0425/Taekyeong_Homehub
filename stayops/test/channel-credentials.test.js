// StayOps — 채널 파트너 계정(아이디·비밀번호) 저장 테스트.
// 비밀번호는 state.json이 아니라 별도 로컬 파일(data/channel-secrets.json)에만 저장되고,
// 목록 응답에는 값이 실리지 않으며 reveal=1 로만 돌려준다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3461;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stayops-cred-test-'));
const STATE_FILE = path.join(tmpDir, 'state.json');
const SECRETS_FILE = path.join(tmpDir, 'channel-secrets.json');
let proc;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
async function api(p, opts) {
  const r = await fetch(BASE + p, opts);
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), STATE_FILE, CHANNEL_SECRETS_FILE: SECRETS_FILE },
    stdio: 'pipe',
  });
  await waitUp();
});
after(async () => {
  if (proc) { proc.kill(); await new Promise(r => proc.once('exit', r)); }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('credentials: 저장하면 서버 로컬 파일에만 들어가고 목록엔 값이 없다', async () => {
  const saved = await api('/api/channels/agoda/credentials', json({ loginId: 'wldnjs8584@naver.com', password: 'test-pw-1234' }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.passwordSet, true);

  const list = await api('/api/channels/credentials');
  assert.equal(list.status, 200);
  const agoda = list.body.channels.find(c => c.id === 'agoda');
  assert.equal(agoda.loginId, 'wldnjs8584@naver.com');
  assert.equal(agoda.passwordSet, true);
  assert.equal(agoda.password, undefined, '목록 응답에는 비밀번호가 실리면 안 된다');

  const reveal = await api('/api/channels/agoda/credentials?reveal=1');
  assert.equal(reveal.body.password, 'test-pw-1234');
  const hidden = await api('/api/channels/agoda/credentials');
  assert.equal(hidden.body.password, undefined, 'reveal 없이는 비밀번호를 돌려주지 않는다');

  // state.json(깃허브로 가는 쪽)에는 비밀번호 평문이 없어야 한다
  const stateRaw = fs.readFileSync(STATE_FILE, 'utf8');
  assert.ok(!stateRaw.includes('test-pw-1234'), 'state.json에 비밀번호가 남으면 안 된다');
  // 별도 파일에만 저장
  const secretsRaw = fs.readFileSync(SECRETS_FILE, 'utf8');
  assert.ok(secretsRaw.includes('test-pw-1234'));
  const mode = fs.statSync(SECRETS_FILE).mode & 0o777;
  assert.equal(mode, 0o600, '비밀 파일은 600 권한이어야 한다');
});

test('credentials: 아이디만 저장해도 채널 실행 준비 상태가 된다', async () => {
  const st = await api('/api/channels/status');
  const nol = st.body.channels.find(c => c.id === 'nol');
  await api('/api/channels/nol/credentials', json({ loginId: 'xorud8584@naver.com' }));
  const st2 = await api('/api/channels/status');
  const nol2 = st2.body.channels.find(c => c.id === 'nol');
  assert.equal(nol2.configured, true);
  assert.ok(['partner-account', 'channel-identifier', 'bridge-session'].includes(nol2.configuredSource));
});

test('credentials: 없는 채널은 404', async () => {
  const r = await api('/api/channels/nope/credentials', json({ loginId: 'x' }));
  assert.equal(r.status, 404);
});
