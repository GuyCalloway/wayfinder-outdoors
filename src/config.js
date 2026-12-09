// Which OpenStreetMap services the app talks to, with a remote override.
//
// The OSMF usage policies require that an app can stop using the public Nominatim (and
// should be able to move off the public Overpass servers) without shipping an update.
// On start the app reads REMOTE_CONFIG_URL and keeps the last good copy, so endpoints can
// be switched or turned off by editing config.json on the website.

export const APP_VERSION = '1.0.0';
export const CONTACT_URL = 'https://github.com/guycalloway/wayfinder-outdoors';
// Served by GitHub Pages from config.json at the root of the repo's default branch.
export const REMOTE_CONFIG_URL = 'https://guycalloway.github.io/wayfinder-outdoors/config.json';
const STORAGE_KEY = 'wayfinder-remote-config';

export const DEFAULT_CONFIG = Object.freeze({
  overpassEndpoints: [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ],
  nominatimUrl: 'https://nominatim.openstreetmap.org/search', // null turns it off
  photonUrl: 'https://photon.komoot.io/api/', // null turns it off
  osmApiUrl: 'https://api.openstreetmap.org/api/0.6', // null turns it off
  notice: null, // optional message shown on the home screen
});

let current = DEFAULT_CONFIG;

export function getConfig() {
  return current;
}

const httpsUrl = (v) => typeof v === 'string' && /^https:\/\/[^\s]+$/.test(v);

/** Apply a remote config on top of the defaults. Unknown keys and bad values are ignored. */
export function mergeConfig(base, remote) {
  if (!remote || typeof remote !== 'object') return base;
  const out = { ...base };
  if (Array.isArray(remote.overpassEndpoints)) out.overpassEndpoints = remote.overpassEndpoints.filter(httpsUrl);
  for (const k of ['nominatimUrl', 'photonUrl', 'osmApiUrl']) {
    if (remote[k] === null || httpsUrl(remote[k])) out[k] = remote[k];
  }
  if (remote.notice === null || (typeof remote.notice === 'string' && remote.notice.length <= 300)) out.notice = remote.notice;
  return Object.freeze(out);
}

export function setConfig(remote) {
  current = mergeConfig(DEFAULT_CONFIG, remote);
  return current;
}

/**
 * Use the last saved remote config now, then fetch a fresh one in the background.
 * Never throws: with no network the app keeps the saved copy or the defaults.
 */
export async function loadRemoteConfig({ fetchImpl = globalThis.fetch, storage = globalThis.localStorage, url = REMOTE_CONFIG_URL, timeoutMs = 5000 } = {}) {
  try {
    const saved = storage?.getItem(STORAGE_KEY);
    if (saved) setConfig(JSON.parse(saved));
  } catch {}
  if (!url || !fetchImpl) return current;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { cache: 'no-store', signal: ctrl.signal });
    if (res.ok) {
      const remote = await res.json();
      setConfig(remote);
      storage?.setItem(STORAGE_KEY, JSON.stringify(remote));
    }
  } catch {
  } finally {
    clearTimeout(timer);
  }
  return current;
}
