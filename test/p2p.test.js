import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareArea, generateShortest, generateViaLandmarks, suggestDistances, moreLandmarks, rerouteStops, stopsWithAddedPoint } from '../src/generator.js';
import { hintFor } from '../src/hints.js';
import { haversine } from '../src/geo.js';
import { syntheticTown } from '../src/demoTown.js';
import { distanceToPolyline } from '../src/tracking.js';

const prepared = prepareArea(syntheticTown());
const A = { lat: 51.4985, lon: -0.1015 };
const B = { lat: 51.5045, lon: -0.0925 };

test('shortest route goes from start to end with no stops', () => {
  const r = generateShortest(prepared, A, B);
  assert.equal(r.mode, 'p2p');
  assert.equal(r.choice, 'shortest');
  assert.equal(r.stops.length, 0);
  assert.ok(haversine(r.coords[0][0], r.coords[0][1], A.lat, A.lon) < 80);
  assert.ok(haversine(r.coords.at(-1)[0], r.coords.at(-1)[1], B.lat, B.lon) < 80);
  assert.ok(r.lengthM >= haversine(A.lat, A.lon, B.lat, B.lon));
  assert.equal(r.shortestM, r.lengthM);
});

test('suggested distances are longer than the shortest and sensible', () => {
  const s = suggestDistances(1000);
  assert.deepEqual(s.map((x) => x.lengthM), [1300, 1600, 2000]);
  assert.ok(s.every((x) => x.minutes > 0 && x.label));
  assert.deepEqual(suggestDistances(500).map((x) => x.lengthM), [800, 1000]);
  assert.equal(suggestDistances(9000).length, 0);
});

test('via-landmarks route hits the chosen distance and ends at the finish', () => {
  const shortest = generateShortest(prepared, A, B);
  for (const opt of suggestDistances(shortest.lengthM)) {
    const t0 = performance.now();
    const r = generateViaLandmarks(prepared, A, B, { targetM: opt.lengthM, seed: 9 });
    const ms = performance.now() - t0;
    const err = Math.abs(r.lengthM - opt.lengthM) / opt.lengthM;
    console.log(`${opt.label}: target ${opt.lengthM} m, got ${r.lengthM} m (${(err * 100).toFixed(0)}% off), ${r.stops.length} landmark stops, ${r.turns.length} turns, ${ms.toFixed(0)} ms`);
    assert.ok(err < 0.2, `off by ${(err * 100).toFixed(0)}%`);
    assert.ok(r.stops.length >= 1);
    assert.equal(r.end.nodeId, shortest.end.nodeId);
    assert.ok(r.lengthM > shortest.lengthM);
  }
});

test('editing a start-to-end route keeps the finish', () => {
  const r = generateViaLandmarks(prepared, A, B, { targetM: 2000, seed: 2 });
  const stops = stopsWithAddedPoint(prepared, r, 51.5, -0.095);
  const re = rerouteStops(prepared, r, stops);
  assert.equal(re.mode, 'p2p');
  assert.equal(re.end.nodeId, r.end.nodeId);
  assert.equal(re.stops.length, r.stops.length + 1);
  const shortest = generateShortest(prepared, A, B);
  const withOne = rerouteStops(prepared, shortest, stopsWithAddedPoint(prepared, shortest, 51.5, -0.095));
  assert.equal(withOne.stops.length, 1);
  assert.equal(withOne.end.nodeId, shortest.end.nodeId);
});

test('more landmarks: new ones each time, near the route, in walking order', () => {
  const r = generateViaLandmarks(prepared, A, B, { targetM: 2500, seed: 4 });
  const first = moreLandmarks(prepared, r, { count: 3 });
  assert.ok(first.length > 0);
  const second = moreLandmarks(prepared, r, { count: 3, exclude: first.map((l) => l.id) });
  assert.ok(second.every((l) => !first.some((f) => f.id === l.id)));
  for (const l of [...first, ...second]) {
    const d = distanceToPolyline(l.lat, l.lon, r.coords);
    assert.ok(d <= 120, `landmark ${l.id} is ${d} m from the route`);
  }
});

test('hints on the last leg talk about the finish', () => {
  const r = generateShortest(prepared, A, B);
  assert.match(hintFor(r, 0, 1), /finish/i);
});

test('start and finish in the same place is refused', () => {
  assert.throws(() => generateShortest(prepared, A, A), /same place/);
});

test('quiet routes fall back to named corners at turns', () => {
  const r = generateShortest(prepared, A, B);
  const lms = moreLandmarks(prepared, r, { count: 20 });
  assert.ok(lms.some((l) => l.category === 'junction' && / & /.test(l.name)));
  const again = moreLandmarks(prepared, r, { count: 20, exclude: lms.map((l) => l.id) });
  assert.ok(again.every((l) => !lms.some((x) => x.id === l.id)));
});

test('practise scoring includes pointing back to the start from the finish', async () => {
  const { scoreWalk } = await import('../src/scoring.js');
  const r = generateShortest(prepared, A, B);
  assert.equal(typeof r.end.bearingHome, 'number');
  const sc = scoreWalk({ route: r, pointing: [{ stopIndex: -1, guessDeg: r.end.bearingHome + 30 }], placements: [], peeks: [] });
  assert.equal(sc.pointingErrors[0].errorDeg, 30);
  assert.ok(sc.pointing > 0 && sc.pointing < 100);
});
