/**
 * 작은 공용 도구들. 외부 패키지 없이 Node 표준 모듈만 쓴다.
 */

import { randomBytes } from 'node:crypto';

/** 어떤 값이든 ISO 문자열로. 잘못된 값이면 지금 시각. */
export function iso(at = Date.now()) {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/** 숫자로 바꿀 수 있으면 숫자, 아니면 null. */
export function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 숫자를 min..max로 자른다. 숫자가 아니면 null. */
export function clampNumber(value, min, max) {
  const n = numberOrNull(value);
  if (n === null) return null;
  return Math.min(max, Math.max(min, n));
}

/** 문자열이면 trim, 아니면 ''. */
export function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 'HH:MM' (기본 Asia/Seoul). 실패하면 '--:--'. */
export function timeLabel(at = Date.now(), timeZone = 'Asia/Seoul') {
  try {
    const parts = new Intl.DateTimeFormat('ko-KR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone,
    }).formatToParts(new Date(at));
    const hour = parts.find((p) => p.type === 'hour')?.value ?? '--';
    const minute = parts.find((p) => p.type === 'minute')?.value ?? '--';
    return `${hour}:${minute}`;
  } catch {
    return '--:--';
  }
}

/** 문장에서 JSON 객체 하나를 꺼낸다. 실패하면 null. */
export function extractJsonObject(raw) {
  const s = typeof raw === 'string' ? raw : '';
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(s.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** 짧은 무작위 id. 접두사 + 16진수 12자. */
export function newId(prefix = 'id') {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

/** id로 쓸 수 있는 문자열인지(경로·정규식에 그대로 넣어도 안전한지). */
export function isSafeId(value, max = 40) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}

/** 편의: 값이 비어 있으면 대체값. */
export function orDefault(value, fallback) {
  return value === undefined || value === null || value === '' ? fallback : value;
}
