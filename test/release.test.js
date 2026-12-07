import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, mergeConfig, loadRemoteConfig, setConfig, getConfig } from '../src/config.js';
import { overpassPost, MapDataError } from '../src/overpass.js';
import { geocode } from '../src/geocode.js';
import { startTracking } from '../src/tracking.js';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};
const jsonRes = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => JSON.stringify(body) });

test('remote config can replace endpoints and switch services off', () => {
  const c = mergeConfig(DEFAULT_CONFIG, { overpassEndpoints: ['https://op.example/api', 'http://insecure/', 42], nominatimUrl: null, photonUrl: 'javascript:alert(1)', extra: 1 });
  assert.deepEqual(c.overpassEndpoints, ['https://op.example/api']);
  assert.equal(c.nominatimUrl, null);
  assert.equal(c.photonUrl, DEFAULT_CONFIG.photonUrl); // bad value ignored
  assert.equal(c.extra, undefined);
});

test('remote config is saved and reused when offline', async () => {
  const storage = memStorage();
  await loadRemoteConfig({ storage, fetchImpl: async () => jsonRes({ notice: 'Maintenance tonight' }) });
  assert.equal(getConfig().notice, 'Maintenance tonight');
  setConfig(null);
  await loadRemoteConfig({ storage, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(getConfig().notice, 'Maintenance tonight');
  setConfig(null);
});

test('no Overpass endpoints gives a friendly "switched off" error', async () => {
  await assert.rejects(overpassPost('[out:json];', { endpoints: [] }), (e) => e instanceof MapDataError && e.kind === 'disabled');
});

test('search skips Nominatim when it is switched off', async () => {
  setConfig({ nominatimUrl: null });
  const urls = [];
  const res = await geocode('Somewhere unique 1', {
    fetchImpl: async (u) => {
      urls.push(String(u));
      return jsonRes({ features: [{ geometry: { coordinates: [1, 2] }, properties: { name: 'X' } }] });
    },
  });
  assert.ok(urls.every((u) => u.startsWith('https://photon.komoot.io/')));
  assert.equal(res[0].lat, 2);
  setConfig({ nominatimUrl: null, photonUrl: null });
  await assert.rejects(geocode('Somewhere unique 2', { fetchImpl: async () => jsonRes([]) }), /^Error: Search unavailable/);
  setConfig(null);
});

test('tracking uses the platform watcher and filters weak fixes', () => {
  const fixes = [];
  const statuses = [];
  let emit;
  let stopped = false;
  const t = startTracking({
    onFix: (f) => fixes.push(f),
    onStatus: (s) => statuses.push(s),
    watch: ({ onPosition }) => {
      emit = onPosition;
      return { background: true, stop: () => (stopped = true) };
    },
  });
  emit({ lat: 1, lon: 2, acc: 10, t: 0 });
  emit({ lat: 1, lon: 2, acc: 80, t: 1 });
  assert.equal(fixes.length, 1);
  assert.match(statuses[0], /Weak GPS/);
  assert.equal(t.background, true);
  t.stop();
  assert.ok(stopped);
});
