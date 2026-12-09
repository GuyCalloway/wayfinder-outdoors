// One combined Overpass query per walk area, with endpoint fallback and a pluggable cache.

import { bboxAround } from './geo.js';

import { getConfig } from './config.js';

/** Default public endpoints. The live list comes from config (remote-switchable). */
export const OVERPASS_ENDPOINTS = getConfig().overpassEndpoints;

export const WALKABLE_HIGHWAYS = [
  'footway', 'path', 'pedestrian', 'living_street', 'residential', 'service', 'unclassified',
  'tertiary', 'tertiary_link', 'secondary', 'primary', 'steps', 'track', 'cycleway', 'bridleway',
];

// Landmark / POI selectors from the build plan.
export const POI_SELECTORS = [
  ['amenity', 'cafe|restaurant|pub|library|fountain|place_of_worship|townhall|toilets|clock|theatre|cinema|post_office'],
  ['leisure', 'park|playground|garden'],
  ['tourism', 'museum|artwork|viewpoint|attraction|gallery'],
  ['historic', '.*'],
  ['shop', 'bakery|supermarket|books'],
  ['man_made', 'tower|water_tower|obelisk'],
  ['natural', 'peak'],
  ['public_transport', 'station'],
  ['railway', 'station'],
];

/** Walk radius in metres from walk length (plan: radius ≈ walk length ÷ 2.5), clamped. */
export function radiusForWalk(walkMeters) {
  return Math.min(2500, Math.max(500, walkMeters / 2.5));
}

export function buildOverpassQuery(lat, lon, radiusM, { timeout = 60 } = {}) {
  const [s, w, n, e] = bboxAround(lat, lon, radiusM).map((v) => v.toFixed(6));
  const bbox = `${s},${w},${n},${e}`;
  const hw = WALKABLE_HIGHWAYS.join('|');
  const poiLines = POI_SELECTORS.map(([k, v]) => (v === '.*' ? `  nwr["${k}"](${bbox});` : `  nwr["${k}"~"^(${v})$"](${bbox});`)).join('\n');
  // Streets come back with node ids and inline geometry ("out body geom"), so no recursive node fetch is needed.
  return `[out:json][timeout:${timeout}];
way["highway"~"^(${hw})$"](${bbox});
out body geom qt;
(
${poiLines}
);
out tags center qt;
(
  way["leisure"~"^(park|garden|playground)$"](${bbox});
  way["natural"~"^(water|wood)$"](${bbox});
  way["landuse"~"^(grass|forest|recreation_ground)$"](${bbox});
  way["waterway"~"^(river|canal)$"](${bbox});
);
out tags geom qt;`;
}

export function areaKey(lat, lon, radiusM) {
  return `area:${lat.toFixed(3)},${lon.toFixed(3)},${Math.round(radiusM / 100) * 100}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** An error with a message that is safe to show to the user as is. */
export class MapDataError extends Error {
  constructor(userMessage, detail) {
    super(userMessage);
    this.name = 'MapDataError';
    this.detail = detail;
  }
}

export const MAP_DATA_MESSAGES = {
  badRequest: "OpenStreetMap rejected Wayfinder's request for this area. This is a bug in Wayfinder, not your connection.",
  tooBig: 'This area has too much map data for the servers. Try a shorter walk or a different start point.',
  server: "OpenStreetMap's map-data servers returned errors. Try again later.",
  busy: "OpenStreetMap's map-data servers are busy right now. Wait a minute and try again.",
  offline: "Couldn't reach OpenStreetMap's map-data servers. Check your connection and try again.",
  disabled: 'Downloading new map areas is switched off for now. Areas you have opened before still work.',
};
// When attempts fail in different ways, report the most actionable one.
const KIND_PRIORITY = ['badRequest', 'tooBig', 'server', 'busy', 'offline'];

/** Classify one failed attempt from its HTTP status and the server's error text. */
export function classifyFailure(status, text) {
  const t = text ?? '';
  if (status === 400 || /static error|parse error|syntax error/i.test(t)) return 'badRequest';
  if (/out of memory|timed out after|runtime error: Query timed out/i.test(t)) return 'tooBig';
  if (status === 429 || status === 503 || status === 504 || /rate_limited|too many requests|Dispatcher_Client|server is (probably )?too busy/i.test(t)) return 'busy';
  if (status === 0) return 'offline';
  return 'server'; // 502, other 5xx, non-JSON 200s, unexpected error remarks
}

/**
 * POST a query to Overpass, trying each endpoint in turn, two rounds with backoff.
 * On total failure throws MapDataError with: kind, a friendly message for that kind,
 * failures [{url, status, kind, text}] and detail (one line per failure) for debugging.
 */
export async function overpassPost(query, { fetchImpl = globalThis.fetch, endpoints = getConfig().overpassEndpoints, signal, timeoutMs = 45000, backoffMs = [500, 2500] } = {}) {
  if (!endpoints?.length) {
    const err = new MapDataError(getConfig().notice ?? MAP_DATA_MESSAGES.disabled, 'no Overpass endpoints configured');
    err.kind = 'disabled';
    err.failures = [];
    throw err;
  }
  const failures = [];
  const start = Math.floor(Math.random() * endpoints.length); // spread load across instances
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < endpoints.length; i++) {
      const url = endpoints[(start + i) % endpoints.length];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const onAbort = () => ctrl.abort();
      signal?.addEventListener('abort', onAbort);
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Accept: 'application/json' },
          body: new URLSearchParams({ data: query }).toString(),
          signal: ctrl.signal,
        });
        const text = res.text ? await res.text() : JSON.stringify(await res.json());
        const data = parseJson(text);
        if (res.ok && data && !(data.remark && /error|timed out|out of memory/i.test(data.remark) && !data.elements?.length)) return data;
        const errText = data?.remark ?? overpassErrorText(text) ?? (data ? null : `non-JSON response: ${text.slice(0, 120)}`);
        failures.push({ url, status: res.status, kind: classifyFailure(res.status, errText), text: errText });
        // A malformed query fails the same way everywhere: no point trying the rest.
        if (failures.filter((f) => f.kind === 'badRequest').length >= 2) break;
      } catch (err) {
        if (signal?.aborted) throw err;
        const timeout = err.name === 'AbortError';
        failures.push({ url, status: 0, kind: timeout ? 'busy' : 'offline', text: timeout ? `no answer after ${timeoutMs / 1000} s` : err.message });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
    if (failures.filter((f) => f.kind === 'badRequest').length >= 2) break;
    if (round === 0) await sleep(backoffMs[1]);
  }
  const kind = KIND_PRIORITY.find((k) => failures.some((f) => f.kind === k)) ?? 'server';
  const err = new MapDataError(MAP_DATA_MESSAGES[kind], failures.map((f) => `${f.status || 'no response'} from ${new URL(f.url).host}${f.text ? `: ${f.text}` : ''}`).join('\n'));
  err.kind = kind;
  err.failures = failures;
  err.tooBig = kind === 'tooBig';
  throw err;
}

function parseJson(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

/** Pull the human-readable message out of an Overpass XML or HTML error page. */
export function overpassErrorText(text) {
  if (!text || text[0] !== '<') return null;
  const m = text.match(/<remark>([\s\S]*?)<\/remark>/) || text.match(/<strong[^>]*>Error<\/strong>:?([\s\S]*?)<\/p>/i) || text.match(/<title>([\s\S]*?)<\/title>/i);
  const raw = m ? m[1] : text.replace(/<[^>]+>/g, ' ');
  return raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * Fetch the area's OSM data. `cache` is any { get(key), set(key, value) } (async ok).
 * Returns { key, data, fromCache }.
 */
export async function fetchArea(lat, lon, radiusM, { cache, minRadiusM = 500, ...opts } = {}) {
  const key = areaKey(lat, lon, radiusM);
  if (cache) {
    const hit = await cache.get(key);
    if (hit) return { key, data: hit, fromCache: true };
  }
  let data;
  try {
    data = await overpassPost(buildOverpassQuery(lat, lon, radiusM), opts);
  } catch (err) {
    // A dense city can hit server memory or time limits: try once with a smaller area.
    if (!(err instanceof MapDataError) || !err.tooBig || radiusM <= minRadiusM) throw err;
    const smaller = Math.max(minRadiusM, Math.round(radiusM * 0.6));
    try {
      data = await overpassPost(buildOverpassQuery(lat, lon, smaller), opts);
    } catch (err2) {
      if (err2 instanceof MapDataError) err2.detail = `radius ${Math.round(radiusM)} m:\n${err.detail}\nretry with radius ${smaller} m:\n${err2.detail}`;
      throw err2;
    }
  }
  if (cache) await cache.set(key, data);
  return { key, data, fromCache: false };
}

/** Maximum straight-line distance between start and finish that we plan walks for. */
export const MAX_TRIP_M = 5000;

/**
 * The area to download for a start-to-end trip: a circle around the midpoint big enough for
 * detours up to about twice the straight-line distance. minRadiusM still covers both ends.
 */
export function areaForTrip(start, end) {
  const R = 6371008.8;
  const rad = Math.PI / 180;
  const dLat = (end.lat - start.lat) * rad;
  const dLon = (end.lon - start.lon) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(start.lat * rad) * Math.cos(end.lat * rad) * Math.sin(dLon / 2) ** 2;
  const D = 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  return {
    lat: (start.lat + end.lat) / 2,
    lon: (start.lon + end.lon) / 2,
    distanceM: D,
    radiusM: Math.min(3500, Math.max(700, D * 1.1 + 300)),
    minRadiusM: D / 2 + 300,
  };
}
