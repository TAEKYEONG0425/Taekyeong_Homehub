/**
 * 디지털 액자 사진 — 대기 화면 오른쪽/왼쪽 액자에 띄우는 가족·아기 사진.
 *
 * 사진 파일은 상태 파일(JSON)에 넣지 않고 data/frame/ 아래에 따로 둔다.
 * 올릴 때는 파일 내용(매직 바이트)으로 진짜 JPG·PNG·WebP인지 확인하고,
 * 파일 이름은 서버가 만든다(사용자가 준 이름은 화면 표시용으로만 쓴다).
 * 그래야 `../` 같은 경로가 파일 시스템에 닿을 수 없다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { newId, iso, isSafeId } from './util.mjs';

export const PHOTO_LIMIT = 60;
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const NAME_MAX = 80;

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const EXT_BY_TYPE = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const TYPE_BY_EXT = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function ascii(buffer, start, length) {
  return buffer.toString('latin1', start, start + length);
}

/** 파일 내용으로 사진 종류를 알아낸다. 모르면 null. */
export function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && ascii(buffer, 1, 3) === 'PNG' && buffer[4] === 0x0d && buffer[5] === 0x0a) return 'image/png';
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

/** JPG·PNG·WebP는 가로·세로를 읽어 화면이 액자 비율을 잡게 한다. */
export function imageSize(buffer, mime) {
  try {
    if (mime === 'image/png' && buffer.length >= 24) {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    if (mime === 'image/jpeg') {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buffer[offset + 1];
        if (marker === 0xd8 || marker === 0xd9) {
          offset += 2;
          continue;
        }
        const length = buffer.readUInt16BE(offset + 2);
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) {
          return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
        }
        if (length < 2) break;
        offset += 2 + length;
      }
    }
    if (mime === 'image/webp') {
      const chunk = ascii(buffer, 12, 4);
      // VP8X(확장) — 캔버스 크기가 24바이트부터 3바이트씩 (1을 더한 값)
      if (chunk === 'VP8X' && buffer.length >= 30) {
        return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
      }
      // VP8(손실) — 프레임 헤더: 0x9d 0x01 0x2a 뒤에 14비트 가로·세로
      if (chunk === 'VP8 ' && buffer.length >= 30 && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
        return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
      }
      // VP8L(무손실) — 0x2f 서명 뒤 14비트씩
      if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
        const bits = buffer.readUInt32LE(21);
        return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
      }
    }
  } catch {
    /* 크기를 못 읽어도 사진은 쓴다. */
  }
  return { width: null, height: null };
}

/**
 * 사진이 끝까지 다 온 파일인지 본다.
 * 업로드가 중간에 끊기면 앞부분만 저장돼 브라우저가 ‘반쯤 그려진 사진’을 보여 주고,
 * 다시 올려도 같은 자리에 같은 깨진 파일이 남는다. 그래서 저장 전에 파일의 끝을 확인한다.
 * - JPEG: 마지막에 FFD9(EOI) — 끝자리에 여분 바이트가 붙는 경우가 있어 32바이트까지 본다
 * - PNG: 마지막 청크가 IEND
 * - WebP: RIFF 길이가 실제 파일 길이와 맞는다
 */
export function isCompleteImage(buffer, mime) {
  if (!buffer || buffer.length < 12) return false;
  const type = mime || detectImageType(buffer);
  if (type === 'image/jpeg') {
    const from = Math.max(0, buffer.length - 32);
    for (let i = buffer.length - 2; i >= from; i -= 1) {
      if (buffer[i] === 0xff && buffer[i + 1] === 0xd9) return true;
    }
    return false;
  }
  if (type === 'image/png') {
    return ascii(buffer, buffer.length - 8, 4) === 'IEND';
  }
  if (type === 'image/webp') {
    const riff = buffer.readUInt32LE(4) + 8;
    return riff <= buffer.length && riff >= buffer.length - 8;
  }
  return false;
}

function nameOf(value, fallback) {
  const raw = typeof value === 'string' ? value.trim().slice(0, NAME_MAX) : '';
  // 파일 이름으로 쓰지 않고 화면에만 보여 주지만, 제어 문자는 지운다.
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, '');
  return clean || fallback;
}

function normalizeExt(ext) {
  return Object.prototype.hasOwnProperty.call(TYPE_BY_EXT, ext) ? ext : null;
}

export function sanitizePhoto(item) {
  if (!item || typeof item !== 'object') return null;
  const id = isSafeId(item.id) ? item.id : null;
  const ext = normalizeExt(typeof item.ext === 'string' ? item.ext.toLowerCase() : '');
  if (!id || !ext) return null;
  const bytes = Number(item.bytes);
  return {
    id,
    ext,
    mime: TYPE_BY_EXT[ext],
    name: nameOf(item.name, `사진 ${id.slice(-4)}`),
    bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0,
    width: Number.isFinite(Number(item.width)) ? Number(item.width) : null,
    height: Number.isFinite(Number(item.height)) ? Number(item.height) : null,
    visible: item.visible !== false,
    addedAt: typeof item.addedAt === 'string' ? item.addedAt : iso(),
  };
}

export function normalizePhotos(saved) {
  if (!Array.isArray(saved)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of saved) {
    const item = sanitizePhoto(raw);
    if (!item) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= PHOTO_LIMIT) break;
  }
  return out;
}

/**
 * 사진 저장소. 파일은 dir 아래에만 쓰고, 읽을 때도 상태에 있는 id·확장자만 쓴다.
 */
export function createPhotoStore({ dir, state, now = Date.now, save = () => {}, maxBytes = PHOTO_MAX_BYTES, limit = PHOTO_LIMIT } = {}) {
  function root() {
    return dir || null;
  }

  function ensureDir() {
    const base = root();
    if (!base) return false;
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    return true;
  }

  function listState() {
    if (!Array.isArray(state.photos)) state.photos = [];
    return state.photos;
  }

  function fileOf(photo) {
    const base = root();
    if (!base || !photo) return null;
    return path.join(base, `${photo.id}.${photo.ext}`);
  }

  function view(photo) {
    return {
      ...photo,
      src: `/api/photos/${photo.id}/file`,
      updatedAt: photo.addedAt,
    };
  }

  function list() {
    return listState().map(view);
  }

  function visible() {
    return listState().filter((photo) => photo.visible).map(view);
  }

  function find(id) {
    if (!isSafeId(id)) return null;
    return listState().find((photo) => photo.id === id) || null;
  }

  /**
   * 사진 한 장 저장. buffer는 이미 크기·종류를 확인한 상태여야 한다.
   * 같은 id는 다시 쓰지 않는다.
   */
  function add({ buffer, mime, name }) {
    if (!buffer || !buffer.length) return { ok: false, status: 400, code: 'empty', message: '사진 데이터가 비어 있어요.' };
    const type = detectImageType(buffer) || (PHOTO_TYPES.includes(mime) ? mime : null);
    if (!type) return { ok: false, status: 415, code: 'unsupported_type', message: 'JPG · PNG · WebP 사진만 올릴 수 있어요.' };
    if (buffer.length > maxBytes) {
      return { ok: false, status: 413, code: 'too_large', message: `사진이 너무 커요. (최대 ${Math.round(maxBytes / (1024 * 1024))}MB)` };
    }
    // 끝까지 오지 않은 사진(끊긴 업로드)은 저장하지 않는다 — 저장되면 액자에 반쯤만 그려진다.
    if (!isCompleteImage(buffer, type)) {
      return { ok: false, status: 400, code: 'incomplete_image', message: '사진이 끝까지 올라오지 않았어요. 다시 한 번 올려 주세요.' };
    }
    const photos = listState();
    if (photos.length >= limit) {
      return { ok: false, status: 400, code: 'too_many', message: `사진은 ${limit}장까지 올릴 수 있어요. 하나 지우고 다시 올려 주세요.` };
    }
    const ext = EXT_BY_TYPE[type];
    const size = imageSize(buffer, type);
    const id = newId('p');
    const photo = {
      id,
      ext,
      mime: type,
      name: nameOf(name, `사진 ${id.slice(-4)}`),
      bytes: buffer.length,
      width: size.width,
      height: size.height,
      visible: true,
      addedAt: iso(now()),
    };
    const base = root();
    if (!base) return { ok: false, status: 500, code: 'no_dir', message: '사진을 저장할 폴더가 없어요.' };
    try {
      ensureDir();
      const file = fileOf(photo);
      const tmp = `${file}.${process.pid}.tmp`;
      // 사진은 집 안 가족 사진이라 다른 사용자에게 열지 않는다(0600).
      fs.writeFileSync(tmp, buffer, { mode: 0o600 });
      fs.renameSync(tmp, file);
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* umask가 이미 좁히는 경우도 있다. 못 바꿔도 업로드는 성공. */
      }
    } catch (error) {
      return { ok: false, status: 500, code: 'write_failed', message: `사진을 저장하지 못했어요. (${error?.code || 'unknown'})` };
    }
    photos.push(photo);
    save();
    return { ok: true, photo: view(photo) };
  }

  function update(id, body = {}) {
    const photo = find(id);
    if (!photo) return { ok: false, status: 404, code: 'not_found', message: '그 사진을 찾지 못했어요.' };
    if (body.visible !== undefined) photo.visible = Boolean(body.visible);
    if (body.name !== undefined) photo.name = nameOf(body.name, photo.name);
    save();
    return { ok: true, photo: view(photo) };
  }

  function remove(id) {
    const photo = find(id);
    if (!photo) return { ok: false, status: 404, code: 'not_found', message: '그 사진을 찾지 못했어요.' };
    const file = fileOf(photo);
    state.photos = listState().filter((entry) => entry.id !== id);
    try {
      if (file) fs.unlinkSync(file);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // 파일을 못 지워도 목록에서는 뺀다. 다음 저장 때 정리된다.
      }
    }
    save();
    return { ok: true, id };
  }

  /** 파일을 읽을 수 있는지 확인하고 경로·종류·크기를 돌려준다. */
  function open(id) {
    const photo = find(id);
    if (!photo) return null;
    const file = fileOf(photo);
    if (!file) return null;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile()) return null;
      const base = path.resolve(root());
      const resolved = path.resolve(file);
      if (resolved !== path.join(base, path.basename(resolved))) return null;
      return { file: resolved, mime: photo.mime, size: stat.size, photo };
    } catch {
      return null;
    }
  }

  /** 상태에는 있으나 파일이 사라진 항목을 목록에서 뺀다. */
  function pruneMissing() {
    const photos = listState();
    let changed = false;
    state.photos = photos.filter((photo) => {
      const file = fileOf(photo);
      const exists = Boolean(file) && fs.existsSync(file);
      if (!exists) changed = true;
      return exists;
    });
    if (changed) save();
    return changed;
  }

  /**
   * 예전 폴더(data/frame)에 남은 사진을 새 폴더(data/frame-photos)로 옮긴다.
   * 상태에 있는 id·확장자만 옮기므로 경로가 밖으로 새지 않고, 원본은 지우지 않는다.
   */
  function migrateFrom(oldDir) {
    const base = root();
    if (!base || !oldDir || path.resolve(oldDir) === path.resolve(base)) return 0;
    let moved = 0;
    try {
      ensureDir();
      for (const photo of listState()) {
        const file = fileOf(photo);
        if (!file || fs.existsSync(file)) continue;
        const old = path.join(oldDir, path.basename(file));
        try {
          const stat = fs.statSync(old);
          if (!stat.isFile()) continue;
          fs.copyFileSync(old, `${file}.${process.pid}.tmp`);
          fs.renameSync(`${file}.${process.pid}.tmp`, file);
          try {
            fs.chmodSync(file, 0o600);
          } catch {
            /* 권한을 못 바꿔도 사진은 쓴다. */
          }
          moved += 1;
        } catch {
          /* 옛 사진이 없거나 못 읽으면 넘어간다. */
        }
      }
    } catch {
      return moved;
    }
    return moved;
  }

  return { dir: root, list, visible, find, add, update, remove, open, pruneMissing, migrateFrom };
}
