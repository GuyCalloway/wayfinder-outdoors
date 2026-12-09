import { overpassPost, MapDataError } from './overpass.js';
import { getConfig } from './config.js';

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
  const { nominatimUrl, photonUrl } = getConfig();
  if (!nominatimUrl && !photonUrl) throw new Error('Search unavailable: place search is switched off for now');
  await throttle();
  let results = [];
  try {
    if (!nominatimUrl) throw new Error('Nominatim off');
    const u = new URL(nominatimUrl);
    u.search = new URLSearchParams({ q: query, format: 'jsonv2', limit: '5', ...(lang ? { 'accept-language': lang } : {}) });
    if (near) u.searchParams.set('viewbox', `${near.lon - 0.5},${near.lat + 0.5},${near.lon + 0.5},${near.lat - 0.5}`);
    const res = await fetchImpl(u);
    if (!res.ok) throw new Error(`Nominatim ${res.status}`);
    results = (await res.json()).map((r) => ({ lat: +r.lat, lon: +r.lon, label: r.display_name, source: 'nominatim' }));
  } catch (err) {
    if (!photonUrl) throw err;
    const u = new URL(photonUrl);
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

/**
 * Resolve an OSM object URL (node/way/relation) to a coordinate.
 * Uses the main OSM API first (fast, reliable for single objects), then Overpass as a fallback.
 */
export async function resolveOsmObject({ osmType, id }, { fetchImpl = globalThis.fetch, ...opts } = {}) {
  const { osmApiUrl } = getConfig();
  try {
    if (!osmApiUrl) throw new Error('OSM API off');
    const path = osmType === 'node' ? `node/${id}` : `${osmType}/${id}/full`;
    const res = await fetchImpl(`${osmApiUrl}/${path}.json`);
    if (res.ok) {
      const els = (await res.json()).elements ?? [];
      const self = els.find((e) => e.type === osmType && e.id === id);
      const nodes = els.filter((e) => e.type === 'node' && e.lat !== undefined);
      if (osmType === 'node' && self) return { lat: self.lat, lon: self.lon, label: self.tags?.name };
      if (nodes.length) {
        const lat = nodes.reduce((a, n) => a + n.lat, 0) / nodes.length;
        const lon = nodes.reduce((a, n) => a + n.lon, 0) / nodes.length;
        return { lat, lon, label: self?.tags?.name };
      }
    } else if (res.status === 404 || res.status === 410) {
      throw new MapDataError("That OpenStreetMap object doesn't exist any more. Try a link to the map view instead.");
    }
  } catch (err) {
    if (err instanceof MapDataError) throw err;
  }
  const data = await overpassPost(`[out:json][timeout:25];${osmType}(${id});out center;`, { fetchImpl, ...opts });
  const el = data.elements?.[0];
  if (!el) throw new MapDataError("Couldn't find that OpenStreetMap object.");
  return { lat: el.lat ?? el.center.lat, lon: el.lon ?? el.center.lon, label: el.tags?.name };
}
