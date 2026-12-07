import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareArea, generateLoop, rerouteStops, stopsWithAddedPoint } from '../src/generator.js';
import { analyseTrack, distanceToPolyline, isAtStop } from '../src/tracking.js';
import { hintFor } from '../src/hints.js';
import { scoreQuickWalk } from '../src/scoring.js';
import { destination } from '../src/geo.js';
import { syntheticTown } from '../src/demoTown.js';

const prepared = prepareArea(syntheticTown());
const route = generateLoop(prepared, { lat: 51.4985, lon: -0.1015 }, { minutes: 30, seed: 11 });

test('tap on the map adds a stop in the cheapest position', () => {
  const far = route.stops[0];
  const p = destination(far.lat, far.lon, 150, 45);
  const stops = stopsWithAddedPoint(prepared, route, p.lat, p.lon);
  assert.equal(stops.length, route.stops.length + 1);
  const re = rerouteStops(prepared, route, stops);
  assert.equal(re.stops.length, route.stops.length + 1);
  assert.ok(re.lengthM > 0);
});

test('stops carry a street name for hints', () => {
  assert.ok(route.stops.some((s) => s.street));
});

test('hints escalate and never throw', () => {
  for (let leg = 0; leg <= route.stops.length; leg++) {
    for (let level = 1; level <= 3; level++) {
      const h = hintFor(route, leg, level);
      assert.equal(typeof h, 'string');
      assert.ok(h.length > 5);
    }
  }
  assert.match(hintFor(route, 0, 1), /away/);
});

test('a track along the route is 100% on route; a detour is detected', () => {
  const onTrack = route.coords.map(([lat, lon], i) => ({ lat, lon, acc: 8, t: i * 5000 }));
  const a = analyseTrack(route, onTrack);
  assert.equal(a.onRoutePct, 100);
  assert.equal(a.detours.length, 0);
  // push a stretch of fixes 150 m off to the east
  const mid = Math.floor(onTrack.length / 2);
  const detour = onTrack.map((f, i) => (i >= mid && i < mid + 4 ? { ...f, ...destination(f.lat, f.lon, 150, 90) } : f));
  const b = analyseTrack(route, detour);
  assert.equal(b.detours.length, 1);
  assert.ok(b.onRoutePct < 100);
  assert.ok(b.maxDeviationM >= 100);
});

test('distance to polyline and arrival radius', () => {
  const [lat, lon] = route.coords[3];
  assert.ok(distanceToPolyline(lat, lon, route.coords) < 1);
  const s = route.stops[0];
  assert.ok(isAtStop({ lat: s.lat, lon: s.lon, acc: 10 }, s));
  const away = destination(s.lat, s.lon, 60, 0);
  assert.ok(!isAtStop({ ...away, acc: 10 }, s));
});

test('quick walk score', () => {
  const base = { route, startedAt: 0, finishedAt: 30 * 60000 };
  assert.equal(scoreQuickWalk({ ...base, hints: [], mapChecks: [] }).total, 100);
  const helped = scoreQuickWalk({ ...base, hints: [{}, {}], mapChecks: [{}], trackAnalysis: { onRoutePct: 80, detours: [{}], walkedM: 2500, maxDeviationM: 90 } });
  assert.equal(helped.memory, 72);
  assert.equal(helped.total, 76);
  assert.equal(helped.durationMin, 30);
});

test('arrival also counts at the route access point', () => {
  const s = { lat: 51.5, lon: -0.1, access: { lat: 51.501, lon: -0.1 } }; // ~111 m apart
  assert.ok(isAtStop({ lat: 51.501, lon: -0.1, acc: 5 }, s));
  assert.ok(route.stops.every((st) => st.access && typeof st.access.lat === 'number'));
});

test('off-route monitor nudges once per excursion and clears on return', async () => {
  const { createOffRouteMonitor } = await import('../src/tracking.js');
  const m = createOffRouteMonitor(route.coords);
  const [lat, lon] = route.coords[2];
  const away = destination(lat, lon, 120, 90);
  const near = { lat, lon, acc: 8 };
  const far = { ...away, acc: 8 };
  assert.equal(m.update(near), null);
  assert.equal(m.update(far), null, 'one stray fix is not enough');
  assert.equal(m.update(near), null);
  assert.equal(m.update(far), null);
  assert.equal(m.update(far), 'off');
  assert.equal(m.update(far), null, 'no repeat while still off');
  assert.equal(m.isOff, true);
  assert.equal(m.update(near), 'back');
  // a poor fix whose accuracy circle reaches the route does not count
  const slightly = { ...destination(lat, lon, 50, 90), acc: 20 };
  assert.equal(m.update(slightly), null);
  assert.equal(m.update(slightly), null);
});
