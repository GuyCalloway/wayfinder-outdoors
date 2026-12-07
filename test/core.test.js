import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLocationInput, decodeOsmShortlink, encodeOsmShortlink } from '../src/linkParser.js';
import { buildGraph, largestComponent, wayCost } from '../src/graph.js';
import { astar, dijkstra } from '../src/routing.js';
import { prepareArea, generateLoop, rerouteStops, stopAlternatives, findTurns } from '../src/generator.js';
import { buildOverpassQuery, fetchArea, areaKey } from '../src/overpass.js';
import { haversine } from '../src/geo.js';
import { syntheticTown } from '../src/demoTown.js';

const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;

test('OSM links', () => {
  let r = parseLocationInput('https://www.openstreetmap.org/#map=17/51.5072/-0.1276');
  assert.deepEqual(r, { kind: 'coords', lat: 51.5072, lon: -0.1276, zoom: 17, source: 'osm' });
  r = parseLocationInput('https://www.openstreetmap.org/?mlat=51.5&mlon=-0.12#map=16/51.49/-0.11');
  assert.equal(r.lat, 51.5);
  assert.equal(r.zoom, 16);
  r = parseLocationInput('https://www.openstreetmap.org/node/123456');
  assert.deepEqual(r, { kind: 'osm-object', osmType: 'node', id: 123456, source: 'osm' });
});

test('OSM short links round-trip', () => {
  for (const [lat, lon, z] of [[51.5072, -0.1276, 17], [-33.8688, 151.2093, 15], [40.7128, -74.006, 12]]) {
    const code = encodeOsmShortlink(lat, lon, z);
    const d = decodeOsmShortlink(code);
    assert.equal(d.zoom, z, code);
    assert.ok(haversine(lat, lon, d.lat, d.lon) < 20, `${code} off by ${haversine(lat, lon, d.lat, d.lon)}`);
    const p = parseLocationInput(`https://osm.org/go/${code}?m=`);
    assert.equal(p.kind, 'coords');
    assert.equal(p.zoom, z);
  }
});

test('geo: URIs', () => {
  assert.deepEqual(parseLocationInput('geo:51.5072,-0.1276?z=17'), { kind: 'coords', lat: 51.5072, lon: -0.1276, zoom: 17, source: 'geo' });
  assert.equal(parseLocationInput('geo:0,0?q=51.1,-1.2(My spot)').lat, 51.1);
  assert.deepEqual(parseLocationInput('geo:0,0?q=Hyde+Park'), { kind: 'query', query: 'Hyde Park', source: 'geo' });
});

test('Google long URLs', () => {
  let r = parseLocationInput('https://www.google.com/maps/@51.5072,-0.1276,17z');
  assert.deepEqual(r, { kind: 'coords', lat: 51.5072, lon: -0.1276, zoom: 17, source: 'google' });
  r = parseLocationInput('https://www.google.com/maps/place/Big+Ben/@51.5007,-0.1246,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d51.5007292!4d-0.1246254');
  assert.ok(near(r.lat, 51.5007292) && near(r.lon, -0.1246254));
  assert.equal(r.label, 'Big Ben');
  r = parseLocationInput('https://maps.google.com/maps?q=51.1,-0.2');
  assert.equal(r.lat, 51.1);
  r = parseLocationInput('https://www.google.com/maps/search/?api=1&query=47.5951518,-122.3316393');
  assert.equal(r.lon, -122.3316393);
  r = parseLocationInput('https://www.google.com/maps?q=Some+Cafe+London');
  assert.deepEqual(r, { kind: 'query', query: 'Some Cafe London', source: 'google' });
  r = parseLocationInput('Look at this https://maps.app.goo.gl/AbCdEf123 !');
  assert.equal(r.kind, 'google-short');
  r = parseLocationInput('https://www.google.co.uk/maps/place/51.5,-0.1');
  assert.equal(r.lat, 51.5);
});

test('Other inputs', () => {
  assert.equal(parseLocationInput('51.5, -0.12').kind, 'coords');
  assert.equal(parseLocationInput('Trafalgar Square').kind, 'query');
  assert.equal(parseLocationInput('https://osmand.net/go?lat=51.5&lon=-0.1&z=16').zoom, 16);
  assert.equal(parseLocationInput('https://osmand.net/map?pin=52.5,13.4#17/52.5/13.4').lat, 52.5);
  assert.equal(parseLocationInput('https://omaps.app/o4B4pYZsRs/Name').kind, 'unsupported');
  assert.equal(parseLocationInput('95, 10').kind, 'unsupported');
});

test('way cost exclusions', () => {
  assert.equal(wayCost({ highway: 'motorway' }), Infinity);
  assert.equal(wayCost({ highway: 'service', access: 'private' }), Infinity);
  assert.equal(wayCost({ highway: 'service', access: 'private', foot: 'yes' }), 1);
  assert.equal(wayCost({ highway: 'path', foot: 'no' }), Infinity);
  assert.equal(wayCost({ highway: 'primary', sidewalk: 'no' }), Infinity);
  assert.equal(wayCost({ highway: 'steps' }, { stepFree: true }), Infinity);
  assert.ok(wayCost({ highway: 'footway' }) < wayCost({ highway: 'residential' }));
});

test('graph build and routing on synthetic town', () => {
  const town = syntheticTown();
  const g = buildGraph(town);
  const lc = largestComponent(g);
  assert.ok(lc.componentCount >= 2, 'island should be a separate component');
  assert.ok(lc.nodes.size > 300);
  // busy road (no sidewalk) is excluded, so crossing it must use the footway crossing or not at all
  assert.ok(!g.edges.some((e) => e.highway === 'primary'));
  const from = town.grid[2][5];
  const to = town.grid[18][5];
  const path = astar(lc, from, to);
  assert.ok(path, 'route across the busy road exists via the crossing');
  assert.ok(path.edges.some((eid) => lc.edges[eid].highway === 'footway'));
  const d = dijkstra(lc, from);
  assert.ok(Math.abs(d.get(to) - path.len) < path.len * 0.25);
});

test('loop generation hits target length and difficulty', () => {
  const prepared = prepareArea(syntheticTown());
  for (const [minutes, difficulty] of [[15, 'easy'], [30, 'medium'], [45, 'hard']]) {
    const t0 = performance.now();
    const route = generateLoop(prepared, { lat: 51.4985, lon: -0.1015 }, { minutes, difficulty, seed: 42 });
    const ms = performance.now() - t0;
    const err = Math.abs(route.lengthM - route.targetM) / route.targetM;
    console.log(`${minutes} min ${difficulty}: ${route.lengthM} m (target ${route.targetM}, ${(err * 100).toFixed(0)}% off), ${route.stops.length} stops, ${route.turns.length} turns, ${ms.toFixed(0)} ms`);
    assert.ok(err < 0.2, `length off by ${(err * 100).toFixed(0)}%`);
    assert.equal(route.coords[0][0], route.coords.at(-1)[0], 'loop returns to start');
    assert.ok(route.stops.length >= 2);
    for (const s of route.stops) assert.ok(s.shortestHomeM > 0 && s.shortestHomeM <= route.lengthM);
    assert.ok(ms < 3000);
  }
});

test('include preferences and swapping', () => {
  const prepared = prepareArea(syntheticTown());
  const route = generateLoop(prepared, { lat: 51.4985, lon: -0.1015 }, { minutes: 30, include: ['cafe', 'park'], seed: 3 });
  const cats = route.stops.map((s) => s.category);
  assert.ok(cats.includes('cafe') || cats.includes('park'), cats.join());
  const alts = stopAlternatives(prepared, route, 0, { category: 'any' });
  assert.ok(alts.length > 0);
  const stops = [...route.stops];
  stops[0] = alts[0];
  const re = rerouteStops(prepared, route, stops);
  assert.equal(re.stops[0].id, alts[0].id);
  assert.equal(re.seed, route.seed);
});

test('turn detection on an L-shaped path', () => {
  const town = syntheticTown();
  const lc = largestComponent(buildGraph(town));
  const p1 = astar(lc, town.grid[3][3], town.grid[3][8]);
  const p2 = astar(lc, town.grid[3][8], town.grid[8][8]);
  const nodes = [...p1.nodes, ...p2.nodes.slice(1)];
  const edges = [...p1.edges, ...p2.edges];
  const { turns } = findTurns(lc, nodes, edges);
  assert.ok(turns.some((t) => t.nodeId === town.grid[3][8]), 'turn at the corner');
});

test('overpass query and cached fetch', async () => {
  const q = buildOverpassQuery(51.5, -0.1, 1000);
  assert.match(q, /\[out:json\]/);
  assert.match(q, /highway/);
  const store = new Map();
  const cache = { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) };
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    if (calls === 1) return { status: 429, ok: false };
    return { status: 200, ok: true, json: async () => ({ elements: [] }) };
  };
  const a = await fetchArea(51.5, -0.1, 1000, { cache, fetchImpl });
  assert.equal(a.fromCache, false);
  assert.equal(calls, 2);
  const b = await fetchArea(51.5, -0.1, 1000, { cache, fetchImpl });
  assert.equal(b.fromCache, true);
  assert.equal(calls, 2);
  assert.equal(a.key, areaKey(51.5, -0.1, 1000));
});
