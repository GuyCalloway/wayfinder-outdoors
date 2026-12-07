// Typed search via Nominatim, on submit only (no autocomplete), throttled to 1 request/second,
// with Photon as a fallback. Results are OSM data.

let last = 0;
const cache = new Map();

async function throttle() {
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
}

export async function geocode(query, { near, fetchImpl = globalThis.fetch, lang } = {}) {
  const key = `${query}|${near ? `${near.lat.toFixed(1)},${near.lon.toFixed(1)}` : ''}`;
  if (cache.has(key)) return cache.get(key);
  await throttle();
  let results = [];
  try {
    const u = new URL('https://nominatim.openstreetmap.org/search');
    u.search = new URLSearchParams({ q: query, format: 'jsonv2', limit: '5', ...(lang ? { 'accept-language': lang } : {}) });
    if (near) u.searchParams.set('viewbox', `${near.lon - 0.5},${near.lat + 0.5},${near.lon + 0.5},${near.lat - 0.5}`);
    const res = await fetchImpl(u);
    if (!res.ok) throw new Error(`Nominatim ${res.status}`);
    results = (await res.json()).map((r) => ({ lat: +r.lat, lon: +r.lon, label: r.display_name, source: 'nominatim' }));
  } catch {
    const u = new URL('https://photon.komoot.io/api/');
    u.search = new URLSearchParams({ q: query, limit: '5' });
    if (near) {
      u.searchParams.set('lat', near.lat);
      u.searchParams.set('lon', near.lon);
    }
    const res = await fetchImpl(u);
    if (!res.ok) throw new Error(`Search unavailable (${res.status})`);
    results = (await res.json()).features.map((f) => ({
      lat: f.geometry.coordinates[1],
      lon: f.geometry.coordinates[0],
      label: [f.properties.name, f.properties.street, f.properties.city, f.properties.country].filter(Boolean).join(', '),
      source: 'photon',
    }));
  }
  cache.set(key, results);
  return results;
}

/** Resolve an OSM object URL (node/way/relation) to a coordinate via Overpass. */
export async function resolveOsmObject({ osmType, id }, { fetchImpl = globalThis.fetch } = {}) {
  const q = `[out:json][timeout:25];${osmType}(${id});out center;`;
  const res = await fetchImpl('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) });
  if (!res.ok) throw new Error(`Overpass ${res.status}`);
  const el = (await res.json()).elements?.[0];
  if (!el) throw new Error('OSM object not found');
  return { lat: el.lat ?? el.center.lat, lon: el.lon ?? el.center.lon, label: el.tags?.name };
}
