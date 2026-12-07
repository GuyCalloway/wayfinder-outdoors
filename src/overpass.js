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

export function buildOverpassQuery(lat, lon, radiusM, { timeout = 60 } = {}) {
  const [s, w, n, e] = bboxAround(lat, lon, radiusM).map((v) => v.toFixed(6));
  const bbox = `${s},${w},${n},${e}`;
  const hw = WALKABLE_HIGHWAYS.join('|');
  const poiLines = POI_SELECTORS.map(([k, v]) =>
    v === '.*' ? `  nwr["${k}"](${bbox});` : `  nwr["${k}"~"^(${v})$"](${bbox});`,
  ).join('\n');
  return `[out:json][timeout:${timeout}];
way["highway"~"^(${hw})$"](${bbox})->.w;
.w out body qt;
.w >;
out skel qt;
(
${poiLines}
)->.p;
.p out center tags qt;
(
  way["leisure"~"^(park|garden|playground)$"](${bbox});
  way["natural"~"^(water|wood)$"](${bbox});
  way["landuse"~"^(grass|forest|recreation_ground)$"](${bbox});
  way["waterway"~"^(river|canal)$"](${bbox});
)->.a;
.a out geom tags qt;`;
}

export function areaKey(lat, lon, radiusM) {
  return `area:${lat.toFixed(3)},${lon.toFixed(3)},${Math.round(radiusM / 100) * 100}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch the area's OSM data. `cache` is any { get(key), set(key, value) } (async ok).
 * Returns { key, data, fromCache }.
 */
export async function fetchArea(lat, lon, radiusM, { cache, fetchImpl = globalThis.fetch, endpoints = OVERPASS_ENDPOINTS, signal } = {}) {
  const key = areaKey(lat, lon, radiusM);
  if (cache) {
    const hit = await cache.get(key);
    if (hit) return { key, data: hit, fromCache: true };
  }
  const query = buildOverpassQuery(lat, lon, radiusM);
  let lastErr;
  for (let attempt = 0; attempt < endpoints.length * 2; attempt++) {
    const url = endpoints[attempt % endpoints.length];
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        body: new URLSearchParams({ data: query }),
        signal,
      });
      if (res.status === 429 || res.status === 504 || res.status >= 500) {
        lastErr = new Error(`Overpass ${res.status} from ${url}`);
        await sleep(attempt < endpoints.length ? 300 : 2000);
        continue;
      }
      if (!res.ok) throw new Error(`Overpass ${res.status} from ${url}`);
      const data = await res.json();
      if (cache) await cache.set(key, data);
      return { key, data, fromCache: false };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Overpass unavailable');
}
