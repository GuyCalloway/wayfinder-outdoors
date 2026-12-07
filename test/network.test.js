import test from 'node:test';
import assert from 'node:assert/strict';
import { overpassPost, fetchArea, MapDataError, buildOverpassQuery } from '../src/overpass.js';
import { resolveOsmObject } from '../src/geocode.js';
import { parseLocationInput } from '../src/linkParser.js';

const EP = ['https://a.test/i', 'https://b.test/i', 'https://c.test/i'];
const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const fast = { endpoints: EP, backoffMs: [0, 0] };

test('502 on one endpoint falls through to the next', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return url === 'https://b.test/i' ? json({ elements: [1] }) : json({}, 502);
  };
  const data = await overpassPost('q', { ...fast, fetchImpl });
  assert.deepEqual(data.elements, [1]);
  assert.ok(seen.includes('https://b.test/i'));
});

test('every endpoint failing gives a friendly busy message with details kept', async () => {
  const fetchImpl = async () => json({}, 502);
  await assert.rejects(overpassPost('q', { ...fast, fetchImpl }), (e) => {
    assert.ok(e instanceof MapDataError);
    assert.match(e.message, /busy/);
    assert.match(e.detail, /502 from/);
    return true;
  });
});

test('network errors give an offline message', async () => {
  const fetchImpl = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(overpassPost('q', { ...fast, fetchImpl }), /connection/);
});

test('a 200 with a runtime-error remark is retried elsewhere', async () => {
  let n = 0;
  const fetchImpl = async () => (n++ === 0 ? json({ elements: [], remark: 'runtime error: Query timed out' }) : json({ elements: [2] }));
  assert.deepEqual((await overpassPost('q', { ...fast, fetchImpl })).elements, [2]);
});

test('slow endpoint times out and the next is tried', async () => {
  const fetchImpl = (url, { signal }) =>
    url === EP[0] || url === EP[2]
      ? new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
      : Promise.resolve(json({ elements: [3] }));
  const data = await overpassPost('q', { ...fast, fetchImpl, timeoutMs: 20 });
  assert.deepEqual(data.elements, [3]);
});

test('fetchArea caches through overpassPost', async () => {
  const store = new Map();
  const cache = { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) };
  let calls = 0;
  const fetchImpl = async () => (calls++, json({ elements: [] }));
  await fetchArea(51.5, -0.1, 900, { cache, fetchImpl, ...fast });
  const b = await fetchArea(51.5, -0.1, 900, { cache, fetchImpl, ...fast });
  assert.equal(b.fromCache, true);
  assert.equal(calls, 1);
});

test('query uses a global bbox and a generous timeout', () => {
  const q = buildOverpassQuery(51.5, -0.1, 900);
  assert.match(q, /\[timeout:90\]/);
  assert.match(q, /\[bbox:51\.\d+,-0\.\d+,51\.\d+,-0\.\d+\]/);
  assert.equal((q.match(/\(\d/g) ?? []).length, 0, 'no per-statement bbox left');
});

test('node link with #map uses the map view, no lookup needed', () => {
  const r = parseLocationInput('https://www.openstreetmap.org/node/748823935#map=18/51.52345/-0.08765');
  assert.equal(r.kind, 'coords');
  assert.equal(r.lat, 51.52345);
  assert.equal(r.id, 748823935);
});

test('node link without #map resolves via the OSM API first', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    return json({ elements: [{ type: 'node', id: 7, lat: 51.1, lon: -1.2, tags: { name: 'X' } }] });
  };
  const r = await resolveOsmObject({ osmType: 'node', id: 7 }, { fetchImpl });
  assert.deepEqual(r, { lat: 51.1, lon: -1.2, label: 'X' });
  assert.match(seen[0], /api\.openstreetmap\.org\/api\/0\.6\/node\/7\.json/);
});

test('OSM API down falls back to Overpass', async () => {
  const fetchImpl = async (url) => (String(url).includes('api.openstreetmap.org') ? json({}, 503) : json({ elements: [{ type: 'way', id: 9, center: { lat: 1, lon: 2 } }] }));
  const r = await resolveOsmObject({ osmType: 'way', id: 9 }, { fetchImpl, ...fast });
  assert.equal(r.lat, 1);
});
