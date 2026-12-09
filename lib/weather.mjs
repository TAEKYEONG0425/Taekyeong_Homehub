/**
 * 날씨 — 대구(신암동) 실시간 기온·하늘·최저/최고·미세먼지.
 *
 * 외부 키가 필요 없는 Open-Meteo(예보)와 Open-Meteo Air Quality(대기질)를 쓴다.
 * - 기본 좌표는 태경 님 집(대구 동구 신암동 35.887, 128.626), WEATHER_LAT·WEATHER_LON으로 바꿀 수 있다.
 * - 결과는 15~30분(기본 20분) 캐시하고 data/weather.json(0600)에 남겨 재시작 뒤에도 화면이 비지 않는다.
 * - 통신이 실패하면 조용히 마지막 값을 그대로 내보낸다(stale). 값이 하나도 없을 때만 기본값.
 * - WEATHER_TEMP·WEATHER_COND처럼 값을 직접 지정하면 그 값을 쓰고 통신하지 않는다(수동 지정).
 */
import fs from 'node:fs';
import path from 'node:path';
import { iso, numberOrNull } from './util.mjs';

const ICONS = new Set(['clear', 'partly', 'cloudy', 'rain', 'snow']);

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';

/** WMO 날씨 코드 → 화면 문구·아이콘. */
const WMO = new Map([
  [0, ['맑음', 'clear']],
  [1, ['대체로 맑음', 'partly']],
  [2, ['구름 조금', 'partly']],
  [3, ['흐림', 'cloudy']],
  [45, ['안개', 'cloudy']],
  [48, ['안개', 'cloudy']],
  [51, ['이슬비', 'rain']],
  [53, ['이슬비', 'rain']],
  [55, ['이슬비', 'rain']],
  [56, ['어는 이슬비', 'rain']],
  [57, ['어는 이슬비', 'rain']],
  [61, ['비', 'rain']],
  [63, ['비', 'rain']],
  [65, ['강한 비', 'rain']],
  [66, ['어는 비', 'rain']],
  [67, ['어는 비', 'rain']],
  [71, ['눈', 'snow']],
  [73, ['눈', 'snow']],
  [75, ['많은 눈', 'snow']],
  [77, ['눈 알갱이', 'snow']],
  [80, ['소나기', 'rain']],
  [81, ['소나기', 'rain']],
  [82, ['강한 소나기', 'rain']],
  [85, ['눈 소나기', 'snow']],
  [86, ['눈 소나기', 'snow']],
  [95, ['천둥번개', 'rain']],
  [96, ['천둥번개', 'rain']],
  [99, ['천둥번개', 'rain']],
]);

const DUST_ORDER = ['좋음', '보통', '나쁨', '매우나쁨'];

/** WMO 코드 → { cond, icon }. 모르는 코드는 '맑음'. */
export function conditionForCode(code) {
  const hit = WMO.get(Number(code));
  if (!hit) return { cond: '맑음', icon: 'clear' };
  return { cond: hit[0], icon: hit[1] };
}

/** 미세먼지 농도 → 등급(환경부 기준). */
export function gradeForDust(pm10, pm25) {
  const a = numberOrNull(pm10);
  const b = numberOrNull(pm25);
  const pm10Grade = a === null ? null : a <= 30 ? '좋음' : a <= 80 ? '보통' : a <= 150 ? '나쁨' : '매우나쁨';
  const pm25Grade = b === null ? null : b <= 15 ? '좋음' : b <= 35 ? '보통' : b <= 75 ? '나쁨' : '매우나쁨';
  const grades = [pm10Grade, pm25Grade].filter(Boolean);
  if (!grades.length) return { dust: null, pm10Grade: null, pm25Grade: null };
  // 둘 중 더 나쁜 쪽이 오늘의 미세먼지 등급.
  const worst = grades.reduce((acc, grade) => (DUST_ORDER.indexOf(grade) > DUST_ORDER.indexOf(acc) ? grade : acc), grades[0]);
  return { dust: worst, pm10Grade, pm25Grade };
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '') return value;
  }
  return null;
}

function round1(value) {
  const n = numberOrNull(value);
  return n === null ? null : Math.round(n * 10) / 10;
}

/** 값을 직접 지정했는지(수동 지정이면 통신하지 않는다). */
function hasManualValues(w) {
  return [w.temp, w.cond, w.dust, w.high, w.low, w.icon].some((v) => v !== null && v !== undefined);
}

async function readJson(response) {
  if (!response || !response.ok) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function createWeather({ config, now = Date.now, fetchImpl = globalThis.fetch } = {}) {
  const w = config.weather || {};
  const cacheFile = path.join(config.dataDir, 'weather.json');
  const manual = hasManualValues(w);
  const doFetch = typeof fetchImpl === 'function' && w.live !== false && !manual;

  let value = null; // 마지막으로 성공한 실시간 값(없으면 캐시 파일 값)
  let fetchedAt = 0;
  let inflight = null;

  /** 캐시 파일(0600)에서 마지막 실시간 값을 읽는다. */
  function readCacheFile() {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      const saved = parsed && typeof parsed === 'object' ? parsed.value : null;
      const at = Date.parse(parsed?.fetchedAt || '');
      if (saved && typeof saved === 'object' && Number.isFinite(at)) return { value: saved, fetchedAt: at };
    } catch {
      /* 파일이 없거나 깨졌으면 그냥 넘어간다. */
    }
    return null;
  }

  function writeCacheFile() {
    if (!value) return;
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, fetchedAt: iso(fetchedAt), value }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(tmp, cacheFile);
    } catch {
      /* 캐시 파일을 못 써도 화면은 메모리 값으로 돈다. */
    }
  }

  const saved = readCacheFile();
  if (saved) {
    value = saved.value;
    fetchedAt = saved.fetchedAt;
  }

  /** 최종 응답 모양 — 실시간 값 위에 수동 지정(환경변수)을 덮어쓴다. */
  function view({ source, stale = false } = {}) {
    const base = value || {};
    const icon = firstDefined(w.icon, base.icon, 'clear');
    const temp = firstDefined(w.temp, numberOrNull(base.temp), 3);
    const cond = firstDefined(w.cond, base.cond, '맑음');
    const dust = firstDefined(w.dust, base.dust, '보통');
    return {
      place: firstDefined(w.place, base.place, '대구'),
      temp,
      cond,
      icon: ICONS.has(icon) ? icon : 'clear',
      dust,
      pm10: numberOrNull(base.pm10),
      pm25: numberOrNull(base.pm25),
      pm10Grade: base.pm10Grade || null,
      pm25Grade: base.pm25Grade || null,
      high: firstDefined(w.high, numberOrNull(base.high), temp),
      low: firstDefined(w.low, numberOrNull(base.low), temp),
      updatedAt: iso(now()),
      source: manual ? 'env' : source || (value ? 'cache' : 'default'),
      stale: manual ? false : Boolean(stale),
    };
  }

  /** 예보·대기질을 한 번에 받아온다. 실패한 쪽은 이전 값을 그대로 둔다. */
  async function fetchOnce() {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(w.timeoutMs) : undefined;
    const common = { signal, headers: { accept: 'application/json' } };
    const forecastUrl = `${FORECAST_URL}?latitude=${encodeURIComponent(w.lat)}&longitude=${encodeURIComponent(w.lon)}`
      + '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min'
      + `&timezone=${encodeURIComponent(config.timezone || 'Asia/Seoul')}&forecast_days=1`;
    const airUrl = `${AIR_URL}?latitude=${encodeURIComponent(w.lat)}&longitude=${encodeURIComponent(w.lon)}`
      + '&current=pm10,pm2_5'
      + `&timezone=${encodeURIComponent(config.timezone || 'Asia/Seoul')}`;

    const [forecast, air] = await Promise.allSettled([
      fetchImpl(forecastUrl, common).then(readJson),
      fetchImpl(airUrl, common).then(readJson),
    ]);

    const next = { ...(value || {}) };
    let got = false;

    const f = forecast.status === 'fulfilled' ? forecast.value : null;
    if (f && f.current && typeof f.current === 'object') {
      const temp = round1(f.current.temperature_2m);
      if (temp !== null) {
        next.temp = temp;
        got = true;
      }
      if (f.current.weather_code !== undefined) {
        const { cond, icon } = conditionForCode(f.current.weather_code);
        next.cond = cond;
        next.icon = icon;
      }
      const high = round1(Array.isArray(f.daily?.temperature_2m_max) ? f.daily.temperature_2m_max[0] : null);
      const low = round1(Array.isArray(f.daily?.temperature_2m_min) ? f.daily.temperature_2m_min[0] : null);
      if (high !== null) next.high = high;
      if (low !== null) next.low = low;
    }

    const a = air.status === 'fulfilled' ? air.value : null;
    if (a && a.current && typeof a.current === 'object') {
      const pm10 = round1(a.current.pm10);
      const pm25 = round1(a.current.pm2_5);
      if (pm10 !== null || pm25 !== null) {
        next.pm10 = pm10;
        next.pm25 = pm25;
        const graded = gradeForDust(pm10, pm25);
        next.dust = graded.dust;
        next.pm10Grade = graded.pm10Grade;
        next.pm25Grade = graded.pm25Grade;
        got = true;
      }
    }

    if (!got) return false;
    next.place = firstDefined(w.place, next.place, '대구');
    value = next;
    fetchedAt = now();
    writeCacheFile();
    return true;
  }

  function refresh() {
    if (!doFetch) return Promise.resolve(false);
    if (inflight) return inflight;
    inflight = fetchOnce()
      .catch(() => false)
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  /**
   * 지금 보여 줄 날씨. 캐시가 신선하면 그대로, 아니면 받아온다.
   * 이미 값이 있는데 통신이 늦어지면 화면을 붙잡지 않도록 캐시를 먼저 주고 뒤에서 갱신한다.
   */
  async function get({ refresh: force = false } = {}) {
    const t = now();
    const fresh = Boolean(value) && t - fetchedAt < w.ttlMs;
    if (!force && fresh) return view({ source: 'live', stale: false });
    if (!doFetch) return view({ source: value ? 'cache' : 'default', stale: Boolean(value) && t - fetchedAt >= w.ttlMs });
    if (force || !value) {
      const fetched = await refresh();
      return view({ source: fetched ? 'live' : value ? 'cache' : 'default', stale: !fetched });
    }
    // 값은 있으나 오래됨 — 먼저 보여 주고 뒤에서 새로 받는다.
    void refresh();
    return view({ source: 'cache', stale: true });
  }

  return { get, refresh };
}
