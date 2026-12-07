import test from 'node:test';
import assert from 'node:assert/strict';
import { overpassPost, fetchArea, MapDataError, buildOverpassQuery, overpassErrorText, classifyFailure } from '../src/overpass.js';
import { buildGraph } from '../src/graph.js';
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

test('502 everywhere is reported as a server error, not "busy", with details kept', async () => {
  const fetchImpl = async () => json({}, 502);
  await assert.rejects(overpassPost('q', { ...fast, fetchImpl }), (e) => {
    assert.ok(e instanceof MapDataError);
    assert.equal(e.kind, 'server');
    assert.match(e.message, /returned errors/);
    assert.match(e.detail, /502 from a\.test/);
    assert.equal(e.failures.length, 6);
    return true;
  });
});

test('429 and 504 are "busy"', async () => {
  let n = 0;
  const fetchImpl = async () => json({}, n++ % 2 ? 429 : 504);
  await assert.rejects(overpassPost('q', { ...fast, fetchImpl }), (e) => e.kind === 'busy' && /busy/.test(e.message));
});

const xmlError = (msg) => ({ ok: true, status: 200, text: async () => `<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6"><remark> ${msg} </remark></osm>` });

test('XML error page from a 200 is read, logged and classified', async () => {
  const fetchImpl = async (url) => (url === EP[0] ? json({}, 502) : xmlError('line 2: static error: Unknown type "nwr"'));
  await assert.rejects(overpassPost('q', { ...fast, fetchImpl }), (e) => {
    assert.equal(e.kind, 'badRequest');
    assert.match(e.message, /bug in Wayfinder/);
    assert.match(e.detail, /static error: Unknown type "nwr"/);
    return true;
  });
});

test('HTML error page text is extracted', () => {
  const html = '<html><body><p><strong style="color:#FF0000">Error</strong>: line 1: parse error: Unexpected end of input.</p></body></html>';
  assert.match(overpassErrorText(html), /parse error: Unexpected end of input/);
  assert.equal(classifyFailure(200, overpassErrorText(html)), 'badRequest');
});

test('out-of-memory makes fetchArea retry with a smaller area', async () => {
  const queries = [];
  const fetchImpl = async (url, { body }) => {
    const q = new URLSearchParams(body).get('data');
    queries.push(q);
    return queries.length <= 8 ? json({ elements: [], remark: 'runtime error: Query run out of memory using about 2048 MB of RAM.' }) : json({ elements: [5] });
  };
  const r = await fetchArea(51.5, -0.1, 1500, { fetchImpl, ...fast });
  assert.deepEqual(r.data.elements, [5]);
  assert.notEqual(queries.at(-1), queries[0], 'second query covers a smaller bbox');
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

test('query asks for JSON, inline street geometry and no recursion', () => {
  const q = buildOverpassQuery(51.5, -0.1, 900);
  assert.match(q, /^\[out:json\]\[timeout:60\];/);
  assert.match(q, /out body geom qt;/);
  assert.doesNotMatch(q, />;/);
  assert.doesNotMatch(q, /maxsize/);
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

test('graph builds from "out body geom" ways with no separate node elements', () => {
  const g = (lat, lon) => ({ lat, lon });
  const osm = { elements: [
    { type: 'way', id: 1, nodes: [10, 11, 12], geometry: [g(51.5, -0.1), g(51.501, -0.1), g(51.502, -0.1)], tags: { highway: 'residential' } },
    { type: 'way', id: 2, nodes: [11, 13], geometry: [g(51.501, -0.1), g(51.501, -0.099)], tags: { highway: 'footway' } },
    { type: 'way', id: 3, geometry: [g(51.5, -0.1), g(51.5, -0.09), g(51.49, -0.09), g(51.5, -0.1)], tags: { leisure: 'park' } },
  ] };
  const graph = buildGraph(osm);
  assert.equal(graph.nodes.size, 4);
  assert.equal(graph.edges.length, 3);
  assert.equal(graph.areas.length, 1);
});
