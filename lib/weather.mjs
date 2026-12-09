/**
 * 날씨 — 환경변수 > 캐시 파일(data/weather.json) > 기본값 순서.
 * 태경 님 집은 대구라 기본값도 대구로 둔다. 외부 API 키 없이도 화면이 비지 않는다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { iso, numberOrNull } from './util.mjs';

const ICONS = new Set(['clear', 'partly', 'cloudy', 'rain', 'snow']);

function firstDefined(...values) {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '') return value;
  }
  return null;
}

export function createWeather({ config, now = Date.now } = {}) {
  const w = config.weather;
  const cacheFile = path.join(config.dataDir, 'weather.json');
  let cache = null;
  let cacheAt = 0;

  function readCacheFile() {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function get({ refresh = false } = {}) {
    const t = now();
    if (!refresh && cache && t - cacheAt < w.ttlMs) return { ...cache };

    const file = readCacheFile();
    const envUsed = [w.place, w.temp, w.cond, w.icon, w.dust, w.high, w.low].some((v) => v !== null);
    const icon = firstDefined(w.icon, file?.icon, 'clear');

    const value = {
      place: firstDefined(w.place, file?.place, '대구'),
      temp: firstDefined(w.temp, numberOrNull(file?.temp), 3),
      cond: firstDefined(w.cond, file?.cond, '맑음'),
      icon: ICONS.has(icon) ? icon : 'clear',
      dust: firstDefined(w.dust, file?.dust, '보통'),
      high: firstDefined(w.high, numberOrNull(file?.high), 8),
      low: firstDefined(w.low, numberOrNull(file?.low), -2),
      updatedAt: iso(t),
      source: envUsed ? 'env' : file ? 'cache' : 'default',
    };
    cache = value;
    cacheAt = t;
    return { ...value };
  }

  return { get };
}
