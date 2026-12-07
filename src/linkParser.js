// On-device parser for location links. No network calls.
//
// parseLocationInput(text) returns one of:
//   { kind: 'coords', lat, lon, zoom?, source, label? }
//   { kind: 'osm-object', osmType: 'node'|'way'|'relation', id, source: 'osm' }
//   { kind: 'query', query, source }            text to geocode (approximate)
//   { kind: 'google-short', url, source: 'google' }   needs the /expand Worker
//   { kind: 'unsupported', reason, source? }
//
// Google rule from the build plan: take only coordinates (and zoom). The place
// name is returned as an optional, editable `label` and must not be stored as POI data.

const SHORTLINK_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_~';

const num = (s) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

function valid(lat, lon) {
  return lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function coords(lat, lon, zoom, source, label) {
  lat = num(lat);
  lon = num(lon);
  if (!valid(lat, lon)) return null;
  const out = { kind: 'coords', lat, lon, source };
  const z = zoom == null ? null : num(zoom);
  if (z !== null) out.zoom = z;
  if (label) out.label = label;
  return out;
}

const LATLON = String.raw`(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)`;
const latLonRe = new RegExp(`^\\s*${LATLON}\\s*$`);

/** Decode an openstreetmap.org short link code (osm.org/go/<code>). Port of openstreetmap-website's ShortLink. */
export function decodeOsmShortlink(code) {
  code = code.replace(/@/g, '~');
  let x = 0n;
  let y = 0n;
  let z = 0;
  let zOffset = 0;
  for (const ch of code) {
    const t0 = SHORTLINK_CHARS.indexOf(ch);
    if (t0 === -1) {
      zOffset -= 1;
      continue;
    }
    let t = t0;
    for (let i = 0; i < 3; i++) {
      x <<= 1n;
      if (t & 32) x |= 1n;
      t <<= 1;
      y <<= 1n;
      if (t & 32) y |= 1n;
      t <<= 1;
    }
    z += 3;
  }
  if (z === 0 || z > 32) return null;
  x <<= BigInt(32 - z);
  y <<= BigInt(32 - z);
  const two32 = 2 ** 32;
  const lon = (Number(x) * 360) / two32 - 180;
  const lat = (Number(y) * 180) / two32 - 90;
  const zoom = z - 8 - (((zOffset % 3) + 3) % 3);
  return { lat, lon, zoom };
}

/** Encode lat/lon/zoom to an OSM short link code (used for tests and for sharing). */
export function encodeOsmShortlink(lat, lon, zoom) {
  const x = BigInt(Math.floor(((lon + 180) * 2 ** 32) / 360));
  const y = BigInt(Math.floor(((lat + 90) * 2 ** 32) / 180));
  let code = 0n;
  for (let i = 31n; i >= 0n; i--) {
    code = (code << 2n) | (((x >> i) & 1n) << 1n) | ((y >> i) & 1n);
  }
  let s = '';
  const n = Math.ceil((zoom + 8) / 3);
  for (let i = 0; i < n; i++) {
    const digit = Number((code >> BigInt(58 - 6 * i)) & 0x3fn);
    s += SHORTLINK_CHARS[digit];
  }
  s += '-'.repeat((zoom + 8) % 3);
  return s;
}

function parseOsm(url) {
  // Object URLs: /node/123, /way/123, /relation/123
  const obj = url.pathname.match(/^\/(node|way|relation)\/(\d+)/);
  // Marker query params win over the map view
  const mlat = url.searchParams.get('mlat');
  const mlon = url.searchParams.get('mlon');
  const hashMap = url.hash.match(/map=(\d+(?:\.\d+)?)\/(-?[\d.]+)\/(-?[\d.]+)/);
  const zoom = hashMap ? hashMap[1] : url.searchParams.get('zoom');
  if (mlat && mlon) return coords(mlat, mlon, zoom, 'osm');
  // openstreetmap.org centres the #map view on the object, so use it and skip the lookup.
  if (obj && hashMap) return { ...coords(hashMap[2], hashMap[3], hashMap[1], 'osm'), osmType: obj[1], id: Number(obj[2]) };
  if (obj) return { kind: 'osm-object', osmType: obj[1], id: Number(obj[2]), source: 'osm' };
  if (hashMap) return coords(hashMap[2], hashMap[3], hashMap[1], 'osm');
  const lat = url.searchParams.get('lat');
  const lon = url.searchParams.get('lon');
  if (lat && lon) return coords(lat, lon, zoom, 'osm');
  const go = url.pathname.match(/^\/go\/([A-Za-z0-9_~@\-]+)/);
  if (go) {
    const d = decodeOsmShortlink(go[1]);
    if (d) return coords(d.lat, d.lon, d.zoom, 'osm');
  }
  return null;
}

function parseGoogle(url) {
  const href = decodeURIComponent(url.href);
  // The place's own coordinate (!3d lat !4d lon) is better than the map centre.
  const place = href.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  const at = href.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?)z)?/);
  const nameMatch = url.pathname.match(/\/maps\/place\/([^/@]+)/);
  const label = nameMatch ? decodeURIComponent(nameMatch[1].replace(/\+/g, ' ')) : undefined;
  const zoom = at && at[3] ? at[3] : null;
  if (place) return coords(place[1], place[2], zoom, 'google', label);
  if (at) return coords(at[1], at[2], zoom, 'google', label);
  // /maps/place/51.5,-0.12 or /maps/search/51.5,-0.12
  const path = decodeURIComponent(url.pathname).replace(/\+/g, ' ');
  const pathLL = path.match(new RegExp(`/maps/(?:place|search|dir)/${LATLON}`));
  if (pathLL) return coords(pathLL[1], pathLL[2], null, 'google');
  for (const key of ['query', 'q', 'll', 'center', 'daddr', 'destination', 'sll']) {
    const v = url.searchParams.get(key);
    if (!v) continue;
    const m = v.match(latLonRe) || v.match(new RegExp(`(?:loc:)?${LATLON}`));
    if (m) return coords(m[1], m[2], url.searchParams.get('z') ?? url.searchParams.get('zoom'), 'google');
  }
  for (const key of ['query', 'q', 'daddr', 'destination']) {
    const v = url.searchParams.get(key);
    if (v && v.trim()) return { kind: 'query', query: v.trim(), source: 'google' };
  }
  if (label) return { kind: 'query', query: label, source: 'google' };
  return null;
}

function parseGeoUri(text) {
  // RFC 5870: geo:lat,lon[,alt][;crs=..;u=..][?z=..&q=..]
  const m = text.match(/^geo:(-?[\d.]+),(-?[\d.]+)(?:,[-\d.]+)?([^?]*)(?:\?(.*))?$/i);
  if (!m) return null;
  const params = new URLSearchParams(m[4] || '');
  const zoom = params.get('z');
  let lat = num(m[1]);
  let lon = num(m[2]);
  // Android often emits geo:0,0?q=lat,lon(Label) or geo:0,0?q=Some+place
  const q = params.get('q');
  if (lat === 0 && lon === 0 && q) {
    const qm = q.match(new RegExp(LATLON));
    if (qm) return coords(qm[1], qm[2], zoom, 'geo');
    return { kind: 'query', query: q.replace(/\(.*\)$/, '').trim(), source: 'geo' };
  }
  return coords(lat, lon, zoom, 'geo');
}

export function parseLocationInput(input) {
  const text = String(input ?? '').trim();
  if (!text) return { kind: 'unsupported', reason: 'empty' };

  if (/^geo:/i.test(text)) return parseGeoUri(text) ?? { kind: 'unsupported', reason: 'bad-geo-uri', source: 'geo' };

  const plain = text.match(latLonRe);
  if (plain) return coords(plain[1], plain[2], null, 'text') ?? { kind: 'unsupported', reason: 'out-of-range' };

  // Pull the first URL out of share-sheet text like "Check this out https://..."
  const urlMatch = text.match(/(?:https?:\/\/|ge0:\/\/)[^\s<>"]+/i);
  if (!urlMatch) return { kind: 'query', query: text, source: 'text' };

  const raw = urlMatch[0];
  if (/^ge0:\/\//i.test(raw)) return { kind: 'unsupported', reason: 'organic-maps', source: 'organic-maps' };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'unsupported', reason: 'bad-url' };
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');

  if (host === 'maps.app.goo.gl' || (host === 'goo.gl' && url.pathname.startsWith('/maps'))) {
    return { kind: 'google-short', url: url.href, source: 'google' };
  }
  if (/(^|\.)google\.[a-z.]+$/.test(host) && (url.pathname.startsWith('/maps') || host.startsWith('maps.'))) {
    return parseGoogle(url) ?? { kind: 'unsupported', reason: 'google-no-location', source: 'google' };
  }
  if (host === 'openstreetmap.org' || host === 'osm.org' || host.endsWith('.openstreetmap.org')) {
    return parseOsm(url) ?? { kind: 'unsupported', reason: 'osm-no-location', source: 'osm' };
  }
  if (host === 'osmand.net') {
    const pin = url.searchParams.get('pin');
    if (pin) {
      const m = pin.match(latLonRe);
      const hz = url.hash.match(/^#(\d+)\//);
      if (m) return coords(m[1], m[2], hz ? hz[1] : null, 'osmand');
    }
    const lat = url.searchParams.get('lat');
    const lon = url.searchParams.get('lon');
    if (lat && lon) return coords(lat, lon, url.searchParams.get('z'), 'osmand');
    const hash = url.hash.match(/^#(\d+)\/(-?[\d.]+)\/(-?[\d.]+)/);
    if (hash) return coords(hash[2], hash[3], hash[1], 'osmand');
    return { kind: 'unsupported', reason: 'osmand-no-location', source: 'osmand' };
  }
  if (host === 'omaps.app' || host === 'ge0.me' || host === 'organicmaps.app') {
    // Organic Maps uses a compact ge0 encoding; we do not decode it yet.
    return { kind: 'unsupported', reason: 'organic-maps', source: 'organic-maps' };
  }
  // Generic: any URL with lat/lon-ish params
  for (const [a, b] of [['lat', 'lon'], ['lat', 'lng'], ['latitude', 'longitude'], ['mlat', 'mlon']]) {
    const la = url.searchParams.get(a);
    const lo = url.searchParams.get(b);
    if (la && lo) {
      const c = coords(la, lo, url.searchParams.get('z') ?? url.searchParams.get('zoom'), 'url');
      if (c) return c;
    }
  }
  return { kind: 'unsupported', reason: 'unknown-link' };
}

/** User-facing help text for unsupported inputs. */
export function explainUnsupported(result) {
  switch (result.reason) {
    case 'organic-maps':
      return 'Organic Maps links are not supported yet. Open the place, tap Share → Copy coordinates, and paste them here.';
    case 'google-no-location':
      return "That Google Maps link has no location in it. Open it in your browser and copy the long URL from the address bar.";
    case 'empty':
      return 'Paste a map link, coordinates, or a place name.';
    default:
      return "Couldn't read a location from that. Try an OpenStreetMap link, coordinates like 51.5072, -0.1276, or a place name.";
  }
}
