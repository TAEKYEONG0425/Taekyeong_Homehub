/**
 * 한국어 자연어 TTS — 거실 홈허브가 읽어 주는 목소리를 자연스럽게 만든다.
 *
 * 브라우저 `speechSynthesis`는 기기·OS마다 목소리가 달라 아이패드에서 밋밋하게 들린다.
 * 여기서는 마이크로소프트 Edge의 신경망 음성(ko-KR-SunHiNeural / ko-KR-InJoonNeural)을
 * 그대로 받아 `audio/mpeg` MP3로 돌려준다. 프론트는 이 오디오를 먼저 재생하고,
 * 통신이 막히면 기존 브라우저 음성으로 조용히 내려간다.
 *
 * 설계 원칙 (오라클 무료 VM 1GB RAM):
 * - 외부 패키지 0. Edge TTS는 WebSocket이라 Node 18에는 내장 클라이언트가 없으므로
 *   필요한 만큼만(핸드셰이크·프레임·핑) 직접 구현했다. `npm install` 없이 바로 뜬다.
 * - 짧은 문장은 LRU 캐시(기본 60개 / 30분)로 다시 합성하지 않는다.
 * - 같은 문장이 연달아 오면 합성 1회를 함께 쓴다(in-flight dedupe).
 * - 한 문장 300자 제한 · 6초 타임아웃 · 목소리 화이트리스트 · 입력 정리.
 *
 * 보안: 바깥으로 나가는 주소는 `config.tts.endpoint` 하나뿐이다(사용자 입력으로 바뀌지 않는다).
 * 목소리는 화이트리스트 값만 SSML에 들어가고, 문장은 XML 이스케이프해서 넣는다.
 */
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

/** 한 번에 읽어 줄 수 있는 글자 수. 이보다 길면 413으로 돌려보낸다. */
export const TTS_MAX_CHARS = 300;

export const DEFAULT_TTS_VOICE = 'ko-KR-SunHiNeural';

/** 고를 수 있는 목소리. 여기 없는 이름은 400으로 거절한다(SSML 주입 방지). */
export const TTS_VOICES = Object.freeze({
  'ko-KR-SunHiNeural': { label: '선희', tone: '밝고 자연스러운 여성', gender: 'female' },
  'ko-KR-InJoonNeural': { label: '인준', tone: '차분한 남성', gender: 'male' },
});

export const TTS_OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

/** Edge 읽기용 공개 클라이언트 토큰 — 비밀값이 아니다(브라우저 확장이 그대로 쓴다). */
const EDGE_TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
/**
 * Edge가 자기 버전을 밝히는 값(`Sec-MS-GEC-Version`). 앞의 `2-`가 토큰 형식(v1/v2)을 정하고
 * 뒤의 번호는 서버가 보지 않는다. 2026-10부터 Microsoft가 v2만 받으므로 기본값도 v2다.
 * (v1로 되돌리려면 `1-143.0.3650.75` — 이제 서버가 403을 준다.)
 */
const EDGE_GEC_VERSION = '2-143.0.3650.75';
const EDGE_BROWSER_BUILD = '143.0.0.0';
const EDGE_ENDPOINT = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
/** Edge TTS는 요청 시각을 300초 단위로 내림해 해시(Sec-MS-GEC)를 만든다. */
const WINDOWS_EPOCH_OFFSET_SEC = 11644473600n;

function ttsError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/* ------------------------------------------------------------------ 문장 정리 */

/**
 * 읽어 줄 문장을 다듬는다. 제어문자·연속 공백·줄바꿈을 공백 하나로 모으고 앞뒤를 자른다.
 * 문자열이 아니면 빈 문자열.
 */
export function normalizeTtsText(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 목소리 이름이 화이트리스트에 있으면 그대로, 비었으면 기본값, 그 밖에는 null. */
export function normalizeTtsVoice(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value) return DEFAULT_TTS_VOICE;
  return Object.hasOwn(TTS_VOICES, value) ? value : null;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Edge에 보낼 SSML. 목소리는 화이트리스트를 통과한 값만 들어온다. */
export function buildSsml(text, voice = DEFAULT_TTS_VOICE) {
  const safeVoice = normalizeTtsVoice(voice);
  if (!safeVoice) throw ttsError('tts_voice_invalid', '지원하지 않는 목소리예요.');
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='ko-KR'>`
    + `<voice name='${safeVoice}'>`
    + `<prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody>`
    + `</voice></speak>`;
}

/**
 * Sec-MS-GEC(v1) — 요청 시각(초)에 윈도 epoch를 더해 300초로 내림하고 100ns 틱으로 바꾼 뒤
 * 공개 토큰과 붙여 SHA-256. 2026-10까지 쓰던 형식(64자 hex)이다.
 */
export function edgeSecMsGecV1(nowMs = Date.now()) {
  const seconds = BigInt(Math.floor(Number(nowMs) / 1000)) + WINDOWS_EPOCH_OFFSET_SEC;
  const aligned = seconds - (seconds % 300n);
  const ticks = aligned * 10_000_000n;
  return crypto.createHash('sha256').update(`${ticks}${EDGE_TRUSTED_TOKEN}`, 'ascii').digest('hex').toUpperCase();
}

/* ------------------------------------------------------------------ Sec-MS-GEC v2 */

/**
 * 2026-10부터 Microsoft Edge 읽어 주기 서비스는 v2 토큰(`<16 hex>-<64 hex>`)만 받는다.
 * v1 토큰은 `Sec-MS-GEC`가 64자 hex여도 핸드셰이크에서 403(`Invalid Request`)으로 거절된다.
 *
 * v2는 v1과 같은 문자열(`{ticks}{공개 토큰}`)을 해시하되, 앞 7바이트를 솔트로 쓰는
 * SHA-256 변형과 CS64 해시를 함께 계산해 `<CS64 8바이트>-<SHA-256 32바이트>`로 만든다.
 * 아래 상수·연산은 공개 구현 `rany2/edge-tts` 7.3.x `drm.py`를 그대로 옮긴 것이고,
 * `test/tts.test.mjs`가 그 구현(파이썬)이 만든 토큰 값과 대조한다.
 */
const U32 = 0xFFFFFFFFn;
/** SHA-256 초기 해시(FIPS 180-4). */
const SHA_INITIAL = [0x6A09E667n, 0xBB67AE85n, 0x3C6EF372n, 0xA54FF53An, 0x510E527Fn, 0x9B05688Cn, 0x1F83D9ABn, 0x5BE0CD19n];
/** 솔트로 파생한 상태에서 라운드를 시작할 때 쓰는 초기값. */
const SHA_SALT_STATE = [0xFD9FBEA2n, 0x91243CE7n, 0xBE499094n, 0xCD2E1E0An, 0x6C006F49n, 0x04BD35ABn, 0xFEB0A7E4n, 0x03EFFBD2n];
/** 솔트 상태를 만들 때 메시지 워드 앞부분(16~29번)을 채우는 상수. */
const SHA_SALT_SCHEDULE = [0xEB24BF9En, 0x1558691Fn, 0xA0C09EE2n, 0x0CFA32BAn, 0xA622EE8Cn, 0xD1DD9491n, 0xC0DD25A0n, 0xF9E70AB6n, 0xF0C31573n, 0x7058CE4En, 0x7188E606n, 0x00E5AB33n, 0xD258B060n, 0x72766564n];
const SHA_ROUND = [
  0x428A2F98n, 0x71374491n, 0xB5C0FBCFn, 0xE9B5DBA5n, 0x3956C25Bn, 0x59F111F1n, 0x923F82A4n, 0xAB1C5ED5n,
  0xD807AA98n, 0x12835B01n, 0x243185BEn, 0x550C7DC3n, 0x72BE5D74n, 0x80DEB1FEn, 0x9BDC06A7n, 0xC19BF174n,
  0xE49B69C1n, 0xEFBE4786n, 0x0FC19DC6n, 0x240CA1CCn, 0x2DE92C6Fn, 0x4A7484AAn, 0x5CB0A9DCn, 0x76F988DAn,
  0x983E5152n, 0xA831C66Dn, 0xB00327C8n, 0xBF597FC7n, 0xC6E00BF3n, 0xD5A79147n, 0x06CA6351n, 0x14292967n,
  0x27B70A85n, 0x2E1B2138n, 0x4D2C6DFCn, 0x53380D13n, 0x650A7354n, 0x766A0ABBn, 0x81C2C92En, 0x92722C85n,
  0xA2BFE8A1n, 0xA81A664Bn, 0xC24B8B70n, 0xC76C51A3n, 0xD192E819n, 0xD6990624n, 0xF40E3585n, 0x106AA070n,
  0x19A4C116n, 0x1E376C08n, 0x2748774Cn, 0x34B0BCB5n, 0x391C0CB3n, 0x4ED8AA4An, 0x5B9CCA4Fn, 0x682E6FF3n,
  0x748F82EEn, 0x78A5636Fn, 0x84C87814n, 0x8CC70208n, 0x90BEFFFAn, 0xA4506CEBn, 0xBEF9A3F7n, 0xC67178F2n,
];
const SHA_ADJUST = 0xC9DC06A7n;
/** 14번 라운드 상수를 바꿔 넣은 표(솔트 상태 계산용). */
const SHA_SALT_ROUND = [...SHA_ROUND.slice(0, 14), SHA_ADJUST, ...SHA_ROUND.slice(15)];
const SHA_SIGMA0_ADJUST = 0x059C0B80n;
const SHA_SIGMA1_ADJUST = 0x000B92C0n;
/** CS64 해시 계수(값, 오프셋) 14쌍. */
const CS64_COEFFICIENTS = [
  [0xE82E91B1n, 0xB32700D0n], [0x44DE24C6n, 0x88DFF51Dn], [0x3BEB65BCn, 0x29514038n], [0xC89C5933n, 0xB328CBDFn],
  [0x8D1EC211n, 0xD405B4D5n], [0x314EF5D5n, 0x26E55F3Cn], [0xE92491B1n, 0x607801C6n], [0xF0A5B9D5n, 0x82B2C1FBn],
  [0x06064CF3n, 0xFA51A3DAn], [0xDA79FA60n, 0x207CC464n], [0xBED20560n, 0x3C3C74F3n], [0x89F9C9F8n, 0xD2D14B61n],
  [0x35FA38C6n, 0xBB04A2C1n], [0xCB49E3C6n, 0xC5626167n],
];
const CS64_FACTOR = 0x82893933n;
const CS64_ADJUST0 = 0xF2F90B1An;
const CS64_ADJUST1 = 0x0B1A0000n;

const rol16 = (value) => (((value << 16n) | (value >> 16n)) & U32);
const rotr32 = (value, bits) => (((value >> BigInt(bits)) | (value << BigInt(32 - bits))) & U32);
const bigSigma0 = (v) => (((v >> 7n) ^ (v << 25n) ^ (v >> 18n) ^ (v << 14n) ^ (v >> 3n)) & U32);
const bigSigma1 = (v) => (((v >> 17n) ^ (v << 15n) ^ (v >> 19n) ^ (v << 13n) ^ (v >> 10n)) & U32);
/** 리틀엔디언 4바이트 hex — CS64 결과를 담는 형식. */
function leHex(value) {
  const hex = (value & U32).toString(16).toUpperCase().padStart(8, '0');
  return `${hex.slice(6, 8)}${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}`;
}

/** SHA-256 라운드. `firstRound`가 14면 솔트 상태용 표를 쓴다. */
function shaRounds(state, words, firstRound) {
  const constants = firstRound === 14 ? SHA_SALT_ROUND : SHA_ROUND;
  let [a, b, c, d, e, f, g, h] = state;
  for (let index = firstRound; index < 64; index += 1) {
    const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    const choose = g ^ (e & (f ^ g));
    const t1 = (h + s1 + choose + constants[index] + words[index]) & U32;
    const t2 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) + ((a & b) | (c & (a | b)));
    h = g; g = f; f = e; e = (d + t1) & U32; d = c; c = b; b = a; a = (t1 + t2) & U32;
  }
  return [a, b, c, d, e, f, g, h];
}

/** SHA-256 메시지 스케줄 확장(W[t] 채우기). */
function shaExpand(words, firstWord) {
  for (let index = firstWord; index < 64; index += 1) {
    const x = words[index - 2];
    const y = words[index - 15];
    const s1 = (x >> 17n) ^ (x << 15n) ^ (x >> 19n) ^ (x << 13n) ^ (x >> 10n);
    const s0 = (y >> 7n) ^ (y << 25n) ^ (y >> 18n) ^ (y << 14n) ^ (y >> 3n);
    words.push((s1 + words[index - 7] + s0 + words[index - 16]) & U32);
  }
}

/** v2의 SHA-256 변형 — 메시지 앞 7바이트를 솔트로 초기 상태를 만든다. */
function shaSaltInit(salt) {
  const words = new Array(14).fill(0n);
  words.push(BigInt((salt[0] << 16) | (salt[1] << 8) | salt[2]));
  words.push(BigInt((salt[3] << 24) | (salt[4] << 16) | (salt[5] << 8) | salt[6]));
  for (let index = 16; index < 30; index += 1) {
    let value = SHA_SALT_SCHEDULE[index - 16];
    if (index - 2 >= 14) value += index === 16 ? (bigSigma1(words[index - 2]) ^ SHA_SIGMA1_ADJUST) : bigSigma1(words[index - 2]);
    if (index - 7 >= 14) value += words[index - 7];
    if (index - 15 >= 14) value += index === 29 ? (bigSigma0(words[index - 15]) ^ SHA_SIGMA0_ADJUST) : bigSigma0(words[index - 15]);
    words.push(value & U32);
  }
  words.push((bigSigma1(words[28]) + words[23] + bigSigma0(words[15]) + words[14] + SHA_ADJUST - SHA_ROUND[14]) & U32);
  shaExpand(words, 31);
  const working = shaRounds(SHA_SALT_STATE, words, 14);
  return SHA_INITIAL.map((value, index) => (value + working[index]) & U32);
}

/** v2의 SHA-256 다이제스트(솔트 7바이트 + 나머지 메시지). */
function shaSaltDigest(data) {
  const length = 57 + data.length;
  const padded = data.slice(7);
  padded.push(0x80);
  const zeros = (((55 - length) % 64) + 64) % 64;
  for (let index = 0; index < zeros; index += 1) padded.push(0);
  const bits = BigInt(length * 8);
  for (let shift = 56n; shift >= 0n; shift -= 8n) padded.push(Number((bits >> shift) & 0xFFn));

  let state = shaSaltInit(data.slice(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = [];
    for (let index = 0; index < 16; index += 1) {
      const at = offset + index * 4;
      words.push(BigInt((padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3]) & U32);
    }
    shaExpand(words, 16);
    const working = shaRounds(state, words, 0);
    state = state.map((value, index) => (value + working[index]) & U32);
  }
  const digest = [];
  for (const word of state) {
    digest.push(Number((word >> 24n) & 0xFFn), Number((word >> 16n) & 0xFFn), Number((word >> 8n) & 0xFFn), Number(word & 0xFFn));
  }
  return digest;
}

/** 메시지를 리틀엔디언 32비트 워드로(홀수면 0 하나 덧붙임). */
function leWordsEven(data) {
  const bytes = data.slice();
  while (bytes.length % 4 !== 0) bytes.push(0);
  const words = [];
  for (let index = 0; index < bytes.length; index += 4) {
    words.push(BigInt(bytes[index] | (bytes[index + 1] << 8) | (bytes[index + 2] << 16) | (bytes[index + 3] << 24)) & U32);
  }
  if (words.length % 2 === 1) words.push(0n);
  return words;
}

/** CS64 — SHA-256 다이제스트 앞 8바이트를 키로 쓰는 64비트 해시. */
function cs64Digest(data, digest) {
  const wordAt = (bytes, at) => BigInt(bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) & U32;
  const keyA = wordAt(digest, 0) | 1n;
  const keyB = wordAt(digest, 4) | 1n;
  const factors = [(keyA * CS64_FACTOR) & U32, (keyB * CS64_FACTOR) & U32];
  const terms = CS64_COEFFICIENTS.map(([coefficient], index) => (coefficient * factors[index % 2]) & U32);
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);
  leWordsEven([0, ...data]).forEach((word, index) => {
    let term = word * (index % 2 === 0 ? keyA : keyB);
    let offset = rol16(word) * (index % 2 === 0 ? 0xEF0569FBn : 0xC31713DBn);
    if (index === 0) {
      term += CS64_ADJUST0 * factors[0];
      offset += CS64_ADJUST1;
    }
    terms.push(term & U32);
    offsets.push(offset & U32);
  });

  let swapAcc = 0n;
  let swapLast = 0n;
  let state = 0n;
  let acc = 0n;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index];
    const y = terms[index + 1];
    let t = rol16((offsets[index] + x) & U32);
    let q = (t * 0x76F50F34n) & U32;
    swapAcc += (rol16(q) * 0xC3EFEA97n + q) & U32;
    t = rol16((offsets[index + 1] + y) & U32);
    q = (t * 0x1881CE3Cn) & U32;
    swapLast = (rol16(q) * 0x35BD1EC9n + q) & U32;
    swapAcc = (swapAcc + swapLast) & U32;

    state = (state * keyA + x) & U32;
    state = (rol16(state) * 0xCF98B111n) & U32;
    state = (rol16(state) * 0x87085B9Fn) & U32;
    state = (rol16(state) * 0x12CEB96Dn) & U32;
    state = (rol16(state) * 0x257E1D83n) & U32;
    acc += state;
    t = (state * keyB + y) & U32;
    t = (rol16(t) * 0xA27416F5n) & U32;
    t = (rol16(t) * 0xD38396FFn) & U32;
    state = (rol16((rol16(t) * 0x7C932B89n) & U32) * 0xBFA49F69n) & U32;
    acc = (acc + state) & U32;
  }
  return `${leHex(swapLast ^ state)}${leHex(swapAcc ^ acc)}`;
}

/**
 * Sec-MS-GEC(v2) — `<16 hex>-<64 hex>`. 2026-10 이후 Edge가 요구하는 형식이다.
 * 시각은 v1과 같은 300초 창으로 내리되, 파이썬 구현과 같은 부동소수 계산(`ticks *= 1e7`)을
 * 그대로 따라야 토큰 문자열이 같아진다(2^53을 넘는 값이라 정수 계산으로 바꾸면 달라진다).
 */
export function edgeSecMsGecV2(nowMs = Date.now()) {
  let ticks = (Number(nowMs) / 1000) + Number(WINDOWS_EPOCH_OFFSET_SEC);
  ticks -= ticks % 300;
  ticks *= 1e7;
  const data = [...Buffer.from(`${ticks.toFixed(0)}${EDGE_TRUSTED_TOKEN}`, 'ascii')];
  const digest = shaSaltDigest(data);
  const sha = digest.map((byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join('');
  return `${cs64Digest(data, digest)}-${sha}`;
}

/**
 * 요청할 토큰 — `Sec-MS-GEC-Version`의 앞자리가 형식을 정한다(`2-` → v2, 그 밖에는 v1).
 * 서버가 시계 오차를 보고 403을 주지 않도록 매 요청 새로 만든다.
 */
export function edgeSecMsGec(nowMs = Date.now(), version = EDGE_GEC_VERSION) {
  return String(version || '').startsWith('2-') ? edgeSecMsGecV2(nowMs) : edgeSecMsGecV1(nowMs);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Edge가 보내는 자바스크립트식 시각 — `Wed Dec 09 2026 20:13:58 GMT+0000 (Coordinated Universal Time)`.
 * 표준 RFC 1123(`toUTCString()`)과 형식이 달라 직접 맞춥니다.
 */
export function edgeTimestamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCDate())} ${d.getUTCFullYear()} `
    + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
}

/* ------------------------------------------------------------ WebSocket (최소 구현) */

/** 클라이언트 → 서버 프레임(항상 마스킹). */
export function encodeClientFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const length = data.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  const mask = crypto.randomBytes(4);
  const body = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i += 1) body[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

/**
 * 서버 프레임 하나를 읽는다. 아직 덜 왔으면 null.
 * 돌려주는 값: { fin, opcode, payload, consumed }
 */
export function readServerFrame(buffer) {
  if (buffer.length < 2) return null;
  const fin = (buffer[0] & 0x80) !== 0;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    const big = buffer.readBigUInt64BE(2);
    if (big > BigInt(8 * 1024 * 1024)) throw ttsError('tts_failed', '음성 응답이 너무 커요.');
    length = Number(big);
    offset = 10;
  }
  let mask = null;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    mask = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + length) return null;
  let payload = buffer.subarray(offset, offset + length);
  if (mask) {
    const plain = Buffer.allocUnsafe(length);
    for (let i = 0; i < length; i += 1) plain[i] = payload[i] ^ mask[i % 4];
    payload = plain;
  }
  return { fin, opcode, payload, consumed: offset + length };
}

/**
 * Edge TTS WebSocket에 붙는다. 101이 오면 { send, close, onMessage, onClose }를 돌려준다.
 * Node 18에도 도는 최소 클라이언트 — 텍스트/바이너리/이어짐/핑/닫기만 다룬다.
 */
export function openEdgeSocket(rawUrl, { timeoutMs = 6000, muid = null } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      reject(ttsError('tts_bad_endpoint', '음성 서버 주소가 올바르지 않아요.'));
      return;
    }
    if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
      reject(ttsError('tts_bad_endpoint', '음성 서버는 ws/wss 주소만 쓸 수 있어요.'));
      return;
    }
    const secure = url.protocol === 'wss:';
    const port = Number(url.port) || (secure ? 443 : 80);
    const host = url.hostname;
    const key = crypto.randomBytes(16).toString('base64');
    const path = `${url.pathname || '/'}${url.search || ''}`;
    const hostHeader = url.port ? `${host}:${url.port}` : host;

    let settled = false;
    let socket = null;
    const timer = setTimeout(() => finish(ttsError('tts_timeout', '음성 서버가 6초 안에 응답하지 않았어요.')), timeoutMs);

    function finish(error, connection) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        try {
          socket?.destroy();
        } catch {
          /* 이미 닫힘 */
        }
        reject(error);
        return;
      }
      resolve(connection);
    }

    try {
      socket = secure
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port });
    } catch (error) {
      finish(ttsError('tts_failed', `음성 서버에 연결하지 못했어요. (${error?.message || 'connect'})`));
      return;
    }
    socket.on('error', (error) => {
      finish(ttsError('tts_failed', `음성 서버 연결 오류 (${error?.message || 'socket'})`));
    });

    const headers = {
      Host: hostHeader,
      Upgrade: 'websocket',
      Connection: 'Upgrade',
      'Sec-WebSocket-Key': key,
      'Sec-WebSocket-Version': '13',
      // Edge 데스크톱 확장이 보내는 것과 같은 머리들 — 없으면 서버가 거절할 수 있다.
      Cookie: `muid=${muid || crypto.randomBytes(16).toString('hex').toUpperCase()};`,
      Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
      'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_BROWSER_BUILD} Safari/537.36 Edg/${EDGE_BROWSER_BUILD}`,
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept-Language': 'en-US,en;q=0.9',
      Pragma: 'no-cache',
      'Cache-Control': 'no-cache',
    };
    const request = `GET ${path} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`;

    let handshake = null;
    let buffer = Buffer.alloc(0);
    let messages = [];
    let messageHandler = null;
    let closeHandler = null;
    let closed = false;
    let fragment = null;

    const emit = (message) => {
      if (messageHandler) messageHandler(message);
      else messages.push(message);
    };
    const emitClose = (info) => {
      if (closed) return;
      closed = true;
      if (closeHandler) closeHandler(info);
    };

    const connection = {
      send(text) {
        if (closed) return false;
        try {
          socket.write(encodeClientFrame(0x1, text));
          return true;
        } catch {
          return false;
        }
      },
      ping() {
        if (closed) return;
        try {
          socket.write(encodeClientFrame(0x9, Buffer.alloc(0)));
        } catch {
          /* noop */
        }
      },
      close() {
        if (closed) return;
        try {
          socket.write(encodeClientFrame(0x8, Buffer.alloc(0)));
        } catch {
          /* noop */
        }
        try {
          socket.end();
        } catch {
          /* noop */
        }
        closed = true;
      },
      onMessage(handler) {
        messageHandler = handler;
        if (messages.length) {
          const queued = messages;
          messages = [];
          for (const message of queued) handler(message);
        }
      },
      onClose(handler) {
        closeHandler = handler;
        if (closed) handler({ code: 1006, reason: 'closed' });
      },
    };

    function handleFrame(frame) {
      if (frame.opcode === 0x8) {
        emitClose({ code: frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005, reason: frame.payload.subarray(2).toString('utf8') });
        try {
          socket.end();
        } catch {
          /* noop */
        }
        return;
      }
      if (frame.opcode === 0x9) {
        try {
          socket.write(encodeClientFrame(0xa, frame.payload));
        } catch {
          /* noop */
        }
        return;
      }
      if (frame.opcode === 0xa) return;
      if (frame.opcode === 0x0 && fragment) {
        fragment.data = Buffer.concat([fragment.data, frame.payload]);
        if (frame.fin) {
          const done = fragment;
          fragment = null;
          emit({ type: done.opcode === 0x2 ? 'binary' : 'text', data: done.data });
        }
        return;
      }
      if (frame.opcode === 0x1 || frame.opcode === 0x2) {
        if (!frame.fin) {
          fragment = { opcode: frame.opcode, data: frame.payload };
          return;
        }
        emit({ type: frame.opcode === 0x2 ? 'binary' : 'text', data: frame.payload });
      }
      // 0x0 이 아닌 제어 프레임은 위에서 다 걸러진다.
    }

    function readData(chunk) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      if (!handshake) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) {
          if (buffer.length > 16 * 1024) finish(ttsError('tts_failed', '음성 서버 응답 헤더가 너무 커요.'));
          return;
        }
        const head = buffer.subarray(0, end).toString('latin1');
        buffer = buffer.subarray(end + 4);
        const lines = head.split('\r\n');
        const statusLine = lines.shift() || '';
        const match = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine);
        const status = match ? Number(match[1]) : 0;
        const headerMap = new Map();
        for (const line of lines) {
          const sep = line.indexOf(':');
          if (sep < 0) continue;
          headerMap.set(line.slice(0, sep).trim().toLowerCase(), line.slice(sep + 1).trim());
        }
        if (status !== 101) {
          finish(ttsError('tts_failed', `음성 서버가 연결을 받지 않았어요. (HTTP ${status || '?'})`));
          return;
        }
        const expect = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        if (headerMap.get('sec-websocket-accept') !== expect) {
          finish(ttsError('tts_failed', '음성 서버 응답을 확인하지 못했어요.'));
          return;
        }
        handshake = headerMap;
      }
      while (true) {
        let frame;
        try {
          frame = readServerFrame(buffer);
        } catch (error) {
          finish(error);
          return;
        }
        if (!frame) break;
        buffer = buffer.subarray(frame.consumed);
        handleFrame(frame);
      }
      if (!settled) finish(null, connection);
    }

    // 하나의 데이터 핸들러가 핸드셰이크 → 프레임 순서로 처리한다.
    socket.on('data', readData);
    socket.on('close', () => {
      if (!settled) {
        finish(ttsError('tts_failed', '음성 서버가 연결을 닫았어요.'));
        return;
      }
      emitClose({ code: 1006, reason: 'socket closed' });
    });
    socket.on('end', () => {
      if (settled) emitClose({ code: 1006, reason: 'socket ended' });
    });

    socket.on(secure ? 'secureConnect' : 'connect', () => {
      try {
        socket.write(request);
      } catch (error) {
        finish(ttsError('tts_failed', `음성 서버에 요청을 보내지 못했어요. (${error?.message || 'write'})`));
      }
    });
  });
}

/* ------------------------------------------------------------------ Edge 합성 */

/** 오디오 바이너리 프레임 = 2바이트 헤더 길이 + 헤더 텍스트 + 오디오. 오디오만 떼어 낸다. */
export function parseAudioFrame(payload) {
  if (!Buffer.isBuffer(payload) || payload.length < 4) return null;
  const headerLength = payload.readUInt16BE(0);
  if (headerLength + 2 > payload.length) return null;
  const header = payload.subarray(2, 2 + headerLength).toString('utf8');
  if (!header.includes('Path:audio')) return null;
  return payload.subarray(2 + headerLength);
}

/**
 * Edge TTS로 MP3 한 장을 만든다.
 * @returns {Promise<{ audio: Buffer, contentType: string }>}
 */
export async function edgeSynthesize({ text, voice = DEFAULT_TTS_VOICE, endpoint = EDGE_ENDPOINT, timeoutMs = 6000, nowMs = Date.now(), gecVersion = EDGE_GEC_VERSION } = {}) {
  const deadline = Date.now() + timeoutMs;
  const url = new URL(endpoint);
  url.searchParams.set('TrustedClientToken', EDGE_TRUSTED_TOKEN);
  const version = gecVersion || EDGE_GEC_VERSION;
  url.searchParams.set('Sec-MS-GEC', edgeSecMsGec(nowMs, version));
  url.searchParams.set('Sec-MS-GEC-Version', version);
  url.searchParams.set('ConnectionId', crypto.randomUUID().replaceAll('-', ''));

  const connection = await openEdgeSocket(url.toString(), { timeoutMs });
  const chunks = [];
  let done = false;

  return new Promise((resolve, reject) => {
    const remaining = Math.max(1, deadline - Date.now());
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      connection.close();
      reject(ttsError('tts_timeout', '음성 합성이 6초 안에 끝나지 않았어요.'));
    }, remaining);

    const settle = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      connection.close();
      if (error) {
        reject(error);
        return;
      }
      const audio = Buffer.concat(chunks);
      if (!audio.length) {
        reject(ttsError('tts_failed', '음성 서버가 빈 응답을 보냈어요.'));
        return;
      }
      resolve({ audio, contentType: 'audio/mpeg' });
    };

    connection.onClose(() => {
      if (done) return;
      // turn.end 없이 끊기면 오디오가 잘렸을 수 있다 — 반쪽짜리로 읽어 주기보다 브라우저 음성으로 넘긴다.
      settle(ttsError('tts_failed', '음성 서버 연결이 끝나기 전에 끊겼어요.'));
    });

    connection.onMessage((message) => {
      if (done) return;
      if (message.type === 'binary') {
        const audio = parseAudioFrame(message.data);
        if (audio && audio.length) chunks.push(audio);
        return;
      }
      const line = message.data.toString('utf8');
      if (line.includes('Path:turn.end')) settle(null);
    });

    const stamp = edgeTimestamp(new Date(nowMs));
    connection.send(
      `X-Timestamp:${stamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n`
      + `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},`
      + `"outputFormat":"${TTS_OUTPUT_FORMAT}"}}}}\r\n`,
    );
    connection.send(
      `X-RequestId:${crypto.randomUUID().replaceAll('-', '')}\r\nContent-Type:application/ssml+xml\r\n`
      + `X-Timestamp:${stamp}\r\nPath:ssml\r\n\r\n${buildSsml(text, voice)}`,
    );
  });
}

/* ------------------------------------------------------------------ 캐시 · 라우터 */

function createLru({ limit, ttlMs, now }) {
  const map = new Map();
  return {
    get(key) {
      const hit = map.get(key);
      if (!hit) return null;
      if (now() - hit.at > ttlMs) {
        map.delete(key);
        return null;
      }
      // 최근에 쓴 것을 뒤로 옮긴다(Map은 넣은 순서를 지킨다).
      map.delete(key);
      map.set(key, hit);
      return hit.value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, { value, at: now() });
      while (map.size > limit) {
        const oldest = map.keys().next();
        if (oldest.done) break;
        map.delete(oldest.value);
      }
    },
    get size() {
      return map.size;
    },
    clear() {
      map.clear();
    },
  };
}

/**
 * TTS 서비스. 라우트는 이 객체의 `synthesize()`만 부르고, 테스트는 `synthesizeImpl`을
 * 가짜로 바꿔 넣는다(인터넷 없이 돈다).
 *
 * @param {object} options
 * @param {object} options.config            lib/config.mjs의 config.tts(HOMEHUB_TTS_* 환경변수)
 * @param {() => number} [options.now]
 * @param {(args: object) => Promise<{audio: Buffer, contentType?: string}>} [options.synthesizeImpl]
 */
export function createTts({ config = {}, now = () => Date.now(), synthesizeImpl = edgeSynthesize } = {}) {
  const settings = {
    enabled: config.tts?.enabled !== false,
    endpoint: config.tts?.endpoint || EDGE_ENDPOINT,
    gecVersion: config.tts?.gecVersion || EDGE_GEC_VERSION,
    voice: normalizeTtsVoice(config.tts?.voice) || DEFAULT_TTS_VOICE,
    maxChars: Number.isFinite(config.tts?.maxChars) ? config.tts.maxChars : TTS_MAX_CHARS,
    timeoutMs: Number.isFinite(config.tts?.timeoutMs) ? config.tts.timeoutMs : 6000,
    cacheLimit: Number.isFinite(config.tts?.cacheLimit) ? config.tts.cacheLimit : 60,
    cacheTtlMs: Number.isFinite(config.tts?.cacheTtlMs) ? config.tts.cacheTtlMs : 30 * 60_000,
    ratePerMinute: Number.isFinite(config.tts?.ratePerMinute) ? config.tts.ratePerMinute : 60,
    /** 연속 실패가 이만큼 쌓이면 잠시 쉰다 — 안 되는데 매번 6초를 기다리지 않게. */
    breakerFailures: Number.isFinite(config.tts?.breakerFailures) ? config.tts.breakerFailures : 3,
    breakerCooldownMs: Number.isFinite(config.tts?.breakerCooldownMs) ? config.tts.breakerCooldownMs : 60_000,
  };

  const cache = createLru({ limit: settings.cacheLimit, ttlMs: settings.cacheTtlMs, now });
  const inflight = new Map();
  const buckets = new Map(); // 클라이언트 키 → { count, resetAt }
  const stats = { hits: 0, misses: 0, failures: 0, synthesized: 0 };
  /** 연속 실패 서킷 브레이커 — Edge가 막힌 곳에서 매번 6초씩 기다리지 않게 한다. */
  let consecutiveFailures = 0;
  let pausedUntil = 0;

  /** 요청 하나를 검증한다. 문제가 있으면 code가 붙은 Error를 던진다. */
  function validate({ text, voice }) {
    const clean = normalizeTtsText(text);
    if (!clean) throw ttsError('tts_text_required', '읽어 줄 문장(text)이 필요해요.');
    if (clean.length > settings.maxChars) {
      throw ttsError('tts_text_too_long', `한 번에 ${settings.maxChars}자까지만 읽을 수 있어요.`);
    }
    const safeVoice = normalizeTtsVoice(voice ?? settings.voice);
    if (!safeVoice) throw ttsError('tts_voice_invalid', '지원하지 않는 목소리예요.');
    return { text: clean, voice: safeVoice };
  }

  /** 같은 클라이언트가 분당 상한을 넘으면 false. 화면 하나가 도는 집이라 넉넉하게 둔다. */
  function allow(clientKey = 'local') {
    if (!Number.isFinite(settings.ratePerMinute) || settings.ratePerMinute <= 0) return true;
    const t = now();
    const bucket = buckets.get(clientKey);
    if (!bucket || t >= bucket.resetAt) {
      buckets.set(clientKey, { count: 1, resetAt: t + 60_000 });
      // 오래된 버킷이 쌓이지 않게 가끔 정리한다.
      if (buckets.size > 64) {
        for (const [key, value] of buckets) if (t >= value.resetAt) buckets.delete(key);
      }
      return true;
    }
    if (bucket.count >= settings.ratePerMinute) return false;
    bucket.count += 1;
    return true;
  }

  function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(ttsError('tts_timeout', '음성 합성이 제한 시간을 넘겼어요.')), ms);
      if (typeof timer.unref === 'function') timer.unref();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  async function runSynthesis({ text, voice }) {
    stats.synthesized += 1;
    const result = await withTimeout(
      Promise.resolve().then(() => synthesizeImpl({
        text,
        voice,
        endpoint: settings.endpoint,
        timeoutMs: settings.timeoutMs,
        gecVersion: settings.gecVersion,
        nowMs: now(),
      })),
      settings.timeoutMs,
    ).catch((error) => {
      // 합성기 안에서 난 어떤 오류든 화면에는 503으로 나가야 폴백이 돈다.
      if (typeof error?.code === 'string' && error.code.startsWith('tts_')) throw error;
      throw ttsError('tts_failed', `음성 합성에 실패했어요. (${error?.message || 'unknown'})`);
    });
    const audio = result?.audio;
    if (!Buffer.isBuffer(audio) || !audio.length) {
      throw ttsError('tts_failed', '음성 서버가 빈 응답을 보냈어요.');
    }
    return { audio, contentType: result.contentType || 'audio/mpeg' };
  }

  /**
   * 문장을 MP3로. 캐시에 있으면 바로, 없으면 합성한다(같은 문장 동시 요청은 한 번만).
   * @returns {Promise<{ audio: Buffer, contentType: string, cache: 'hit'|'miss' }>}
   */
  async function synthesize({ text, voice, clientKey = 'local' } = {}) {
    if (!settings.enabled) throw ttsError('tts_disabled', '음성 합성이 꺼져 있어요.');
    if (!allow(clientKey)) throw ttsError('tts_rate_limited', '음성을 너무 자주 부탁했어요. 잠시 뒤에 다시 해 주세요.');
    const request = validate({ text, voice });
    const key = `${request.voice}\u0000${request.text}`;

    const cached = cache.get(key);
    if (cached) {
      stats.hits += 1;
      return { ...cached, voice: request.voice, cache: 'hit' };
    }
    // 연속 실패 중이면 바로 503 — 화면이 브라우저 음성으로 즉시 내려간다.
    if (pausedUntil && now() < pausedUntil) {
      throw ttsError('tts_unavailable', '음성 서비스를 잠시 쉬는 중이에요. 브라우저 음성으로 읽어 주세요.');
    }
    stats.misses += 1;

    let pending = inflight.get(key);
    if (!pending) {
      pending = runSynthesis(request)
        .then((result) => {
          cache.set(key, result);
          consecutiveFailures = 0;
          pausedUntil = 0;
          return result;
        })
        .catch((error) => {
          stats.failures += 1;
          consecutiveFailures += 1;
          if (settings.breakerFailures > 0 && consecutiveFailures >= settings.breakerFailures) {
            pausedUntil = now() + settings.breakerCooldownMs;
            consecutiveFailures = 0;
          }
          throw error;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, pending);
    }
    const result = await pending;
    return { ...result, voice: request.voice, cache: 'miss' };
  }

  return {
    synthesize,
    settings,
    stats() {
      return { ...stats, cacheSize: cache.size, inflight: inflight.size, pausedUntil };
    },
    clearCache() {
      cache.clear();
    },
    /** 화면이 목소리 목록을 그릴 때 쓴다. */
    voices() {
      return Object.entries(TTS_VOICES).map(([id, meta]) => ({ id, ...meta }));
    },
  };
}
