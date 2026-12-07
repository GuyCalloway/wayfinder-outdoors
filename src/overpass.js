// One combined Overpass query per walk area, with endpoint fallback and a pluggable cache.

import { bboxAround } from './geo.js';

export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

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

export function buildOverpassQuery(lat, lon, radiusM, { timeout = 90 } = {}) {
  const [s, w, n, e] = bboxAround(lat, lon, radiusM).map((v) => v.toFixed(6));
  const hw = WALKABLE_HIGHWAYS.join('|');
  // A global [bbox] keeps the query short; every statement below is limited to it.
  const poiLines = POI_SELECTORS.map(([k, v]) => (v === '.*' ? `  nwr["${k}"];` : `  nwr["${k}"~"^(${v})$"];`)).join('\n');
  return `[out:json][timeout:${timeout}][maxsize:268435456][bbox:${s},${w},${n},${e}];
way["highway"~"^(${hw})$"]->.w;
.w out body qt;
.w >;
out skel qt;
(
${poiLines}
)->.p;
.p out tags center qt;
(
  way["leisure"~"^(park|garden|playground)$"];
  way["natural"~"^(water|wood)$"];
  way["landuse"~"^(grass|forest|recreation_ground)$"];
  way["waterway"~"^(river|canal)$"];
)->.a;
.a out tags geom qt;`;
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

const BUSY_MESSAGE = "OpenStreetMap's map-data servers are busy right now. Wait a minute and try again.";
const OFFLINE_MESSAGE = "Couldn't reach OpenStreetMap's map-data servers. Check your connection and try again.";

/**
 * POST a query to Overpass, trying each endpoint in turn, two rounds with backoff.
 * Retries on 429, 5xx, network errors, timeouts, and 200 responses that carry a runtime-error remark.
 * Throws MapDataError with a friendly message if every attempt fails.
 */
export async function overpassPost(query, { fetchImpl = globalThis.fetch, endpoints = OVERPASS_ENDPOINTS, signal, timeoutMs = 45000, backoffMs = [500, 2500] } = {}) {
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
        const res = await fetchImpl(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: ctrl.signal });
        if (res.status === 400) throw new MapDataError('Something went wrong asking OpenStreetMap for this area.', `400 from ${url}`);
        if (!res.ok) {
          failures.push(`${res.status} from ${url}`);
        } else {
          const data = await res.json();
          if (data.remark && /error|timed out|out of memory/i.test(data.remark) && !(data.elements?.length)) {
            failures.push(`remark "${data.remark}" from ${url}`);
          } else {
            return data;
          }
        }
      } catch (err) {
        if (err instanceof MapDataError) throw err;
        if (signal?.aborted) throw err;
        failures.push(`${err.name === 'AbortError' ? 'timeout' : err.message} from ${url}`);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
    if (round === 0) await sleep(backoffMs[1]);
  }
  const allNetwork = failures.every((f) => !/^\d{3} /.test(f) && !f.startsWith('remark'));
  throw new MapDataError(allNetwork ? OFFLINE_MESSAGE : BUSY_MESSAGE, failures.join('; '));
}

/**
 * Fetch the area's OSM data. `cache` is any { get(key), set(key, value) } (async ok).
 * Returns { key, data, fromCache }.
 */
export async function fetchArea(lat, lon, radiusM, { cache, ...opts } = {}) {
  const key = areaKey(lat, lon, radiusM);
  if (cache) {
    const hit = await cache.get(key);
    if (hit) return { key, data: hit, fromCache: true };
  }
  const data = await overpassPost(buildOverpassQuery(lat, lon, radiusM), opts);
  if (cache) await cache.set(key, data);
  return { key, data, fromCache: false };
}
