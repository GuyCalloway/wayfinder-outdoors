// Loop route generator for "study → hide → walk from memory" drills.

import { haversine, bearing, angleDiff, destination } from './geo.js';
import { buildGraph, largestComponent, nearestNode, orientedCoords } from './graph.js';
import { astar, dijkstra } from './routing.js';

export const WALK_SPEED_KMH = 4.8;
export const DIFFICULTY = {
  easy: { stops: 2, turns: 4 },
  medium: { stops: 3, turns: 8 },
  hard: { stops: 4, turns: 12 },
};
const TURN_THRESHOLD = 35;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CATEGORY_SALIENCE = {
  fountain: 0.5, place_of_worship: 0.45, townhall: 0.45, clock: 0.4, library: 0.4, theatre: 0.35,
  cinema: 0.3, cafe: 0.35, pub: 0.3, restaurant: 0.2, post_office: 0.2, toilets: 0.0,
  park: 0.45, garden: 0.3, playground: 0.2,
  museum: 0.45, artwork: 0.35, viewpoint: 0.4, attraction: 0.4, gallery: 0.35,
  tower: 0.5, water_tower: 0.5, obelisk: 0.5, peak: 0.4, station: 0.35,
  bakery: 0.2, supermarket: 0.15, books: 0.2,
};

function poiKind(t) {
  return t.amenity ?? t.leisure ?? t.tourism ?? (t.historic ? 'historic' : null) ?? t.man_made ?? t.shop ?? t.natural ?? (t.railway || t.public_transport ? 'station' : 'other');
}

/** Salience 0..~1.1 from OSM tags and position (named, distinctive, at an intersection). */
export function salience(poi, snap) {
  const t = poi.tags;
  const kind = poiKind(t);
  let s = CATEGORY_SALIENCE[kind] ?? (t.historic ? (/^(monument|memorial|castle|church)$/.test(t.historic) ? 0.45 : 0.35) : 0.1);
  if (t.name) s += 0.4;
  else if (poi.category !== 'park' && poi.category !== 'landmark') s -= 0.15;
  if (snap && snap.dist <= 30 && snap.node.edges.length >= 3) s += 0.15;
  if (t.wikidata || t.wikipedia) s += 0.1;
  return Math.max(0, s);
}

/**
 * Prepare an area once: build graph, keep the largest component, snap and score POIs.
 * graphOpts: { stepFree, avoidBusy, night }
 */
export function prepareArea(osm, graphOpts = {}) {
  const graph = largestComponent(buildGraph(osm, graphOpts));
  const candidates = [];
  for (const poi of graph.pois) {
    const maxSnap = poi.category === 'park' ? 200 : 60;
    const snap = nearestNode(graph, poi.lat, poi.lon, maxSnap);
    if (!snap) continue;
    // Skip toilets and unnamed generic things as stops; they can still be turn landmarks.
    const sal = salience(poi, snap);
    candidates.push({ ...poi, nodeId: snap.node.id, snapDist: snap.dist, salience: sal, kind: poiKind(poi.tags) });
  }
  return { graph, candidates, graphOpts };
}

function pointAlong(coords, distM) {
  let acc = 0;
  for (let i = 1; i < coords.length; i++) {
    const d = haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    if (acc + d >= distM) {
      const f = d ? (distM - acc) / d : 0;
      return [coords[i - 1][0] + f * (coords[i][0] - coords[i - 1][0]), coords[i - 1][1] + f * (coords[i][1] - coords[i - 1][1])];
    }
    acc += d;
  }
  return coords[coords.length - 1];
}

/** Turns along a node/edge path. Only counts intersections (degree ≥ 3). */
export function findTurns(graph, nodes, edges) {
  const turns = [];
  let decisions = 0;
  for (let i = 1; i < nodes.length - 1; i++) {
    const nid = nodes[i];
    const node = graph.nodes.get(nid);
    if (node.edges.length < 3) continue;
    const eIn = graph.edges[edges[i - 1]];
    const eOut = graph.edges[edges[i]];
    if (eIn.id === eOut.id) continue;
    decisions++;
    const inCoords = orientedCoords(eIn, nid); // from node back along incoming edge
    const outCoords = orientedCoords(eOut, nid);
    const pIn = pointAlong(inCoords, 20);
    const pOut = pointAlong(outCoords, 20);
    const bIn = bearing(pIn[0], pIn[1], node.lat, node.lon);
    const bOut = bearing(node.lat, node.lon, pOut[0], pOut[1]);
    const d = angleDiff(bIn, bOut);
    if (Math.abs(d) > TURN_THRESHOLD) {
      turns.push({ index: i, nodeId: nid, lat: node.lat, lon: node.lon, angle: Math.round(d), dir: d > 0 ? 'right' : 'left', bearingOut: Math.round(bOut) });
    }
  }
  return { turns, decisions };
}

function streetNamesAt(graph, nodeId) {
  const names = new Set();
  for (const eid of graph.nodes.get(nodeId).edges) if (graph.edges[eid].name) names.add(graph.edges[eid].name);
  return [...names];
}

function waypointStop(graph, node) {
  const names = streetNamesAt(graph, node.id);
  const name = names.length >= 2 ? `${names[0]} & ${names[1]}` : names.length ? names[0] : 'Junction';
  return { id: `junction/${node.id}`, lat: node.lat, lon: node.lon, nodeId: node.id, name, category: 'junction', kind: 'junction', salience: 0.1, tags: {} };
}

function routeThrough(graph, startNode, stops, rng, { addVias = 0 } = {}) {
  const points = [startNode, ...stops.map((s) => s.nodeId), startNode];
  const penalty = new Map();
  const legs = [];
  for (let i = 0; i < points.length - 1; i++) {
    let leg = astar(graph, points[i], points[i + 1], { edgePenalty: penalty });
    if (!leg) return null;
    // Optional detour through a via node to add turns (used for harder walks).
    if (addVias > 0 && rng() < addVias && leg.nodes.length > 6) {
      const mid = graph.nodes.get(leg.nodes[Math.floor(leg.nodes.length / 2)]);
      const a = graph.nodes.get(points[i]);
      const b = graph.nodes.get(points[i + 1]);
      const side = rng() < 0.5 ? 90 : -90;
      const off = destination(mid.lat, mid.lon, Math.min(250, leg.len * 0.25), bearing(a.lat, a.lon, b.lat, b.lon) + side);
      const via = nearestNode(graph, off.lat, off.lon, 150);
      if (via && via.node.id !== points[i] && via.node.id !== points[i + 1]) {
        const l1 = astar(graph, points[i], via.node.id, { edgePenalty: penalty });
        const l2 = l1 && astar(graph, via.node.id, points[i + 1], { edgePenalty: penalty });
        if (l1 && l2) {
          leg = { nodes: [...l1.nodes, ...l2.nodes.slice(1)], edges: [...l1.edges, ...l2.edges], len: l1.len + l2.len, cost: l1.cost + l2.cost };
        }
      }
    }
    for (const eid of leg.edges) penalty.set(eid, (penalty.get(eid) ?? 1) * 4);
    legs.push({ from: points[i], to: points[i + 1], ...leg });
  }
  return legs;
}

function assemble(graph, legs) {
  const nodes = [legs[0].nodes[0]];
  const edges = [];
  for (const l of legs) {
    nodes.push(...l.nodes.slice(1));
    edges.push(...l.edges);
  }
  return { nodes, edges };
}

function pathCoords(graph, nodes, edges) {
  const out = [];
  for (let i = 0; i < edges.length; i++) {
    const c = orientedCoords(graph.edges[edges[i]], nodes[i]);
    out.push(...(i === 0 ? c : c.slice(1)));
  }
  return out;
}

/**
 * Generate a loop walk.
 * options: { minutes=30, difficulty='medium', seed, include: ['cafe','park'], trials=60 }
 */
export function generateLoop(prepared, start, options = {}) {
  const { graph, candidates } = prepared;
  const { minutes = 30, difficulty = 'medium', include = [], trials = 60, seed = Date.now() & 0xffffffff } = options;
  const diff = DIFFICULTY[difficulty] ?? DIFFICULTY.medium;
  const target = (minutes / 60) * WALK_SPEED_KMH * 1000;
  const rng = mulberry32(seed);

  const snapStart = nearestNode(graph, start.lat, start.lon, 400);
  if (!snapStart) throw new Error('No walkable streets near the start point.');
  const startNode = snapStart.node;
  const homeDist = dijkstra(graph, startNode.id, { weight: 'len', maxDist: target * 1.5 });
  const pool = candidates.filter((c) => c.nodeId !== startNode.id && homeDist.has(c.nodeId) && c.salience >= 0.2);

  const k = diff.stops;
  let scale = 1;
  let best = null;
  for (let t = 0; t < trials; t++) {
    const r = (target / (2 * Math.PI) / 1.25) * scale; // crow-flies loop radius allowing street detours
    const theta0 = rng() * 360;
    const centre = destination(startNode.lat, startNode.lon, r, theta0);
    const used = new Set();
    const stops = [];
    for (let i = 0; i < k; i++) {
      const ang = theta0 + 180 + (360 * (i + 1)) / (k + 1);
      const ideal = destination(centre.lat, centre.lon, r, ang);
      let pick = null;
      let pickScore = -Infinity;
      for (const c of pool) {
        if (used.has(c.id) || used.has(`n${c.nodeId}`)) continue;
        const d = haversine(ideal.lat, ideal.lon, c.lat, c.lon);
        if (d > r * 0.75) continue;
        let s = c.salience - (d / r) * 1.2 + rng() * 0.25;
        if (include.includes(c.category) && !stops.some((x) => x.category === c.category)) s += 0.5;
        if (stops.some((x) => x.category === c.category)) s -= 0.15; // variety
        if (s > pickScore) {
          pickScore = s;
          pick = c;
        }
      }
      if (!pick) {
        const n = nearestNode(graph, ideal.lat, ideal.lon, r * 0.6);
        if (!n || used.has(`n${n.node.id}`) || n.node.id === startNode.id) continue;
        pick = waypointStop(graph, n.node);
      }
      used.add(pick.id);
      used.add(`n${pick.nodeId}`);
      stops.push(pick);
    }
    if (!stops.length) {
      scale *= 0.8;
      continue;
    }
    const legs = routeThrough(graph, startNode.id, stops, rng, { addVias: diff.turns >= 12 ? 0.6 : diff.turns >= 8 ? 0.25 : 0 });
    if (!legs) continue;
    const len = legs.reduce((s, l) => s + l.len, 0);
    const { nodes, edges } = assemble(graph, legs);
    const { turns, decisions } = findTurns(graph, nodes, edges);
    const edgeCounts = new Map();
    for (const e of edges) edgeCounts.set(e, (edgeCounts.get(e) ?? 0) + 1);
    let reusedLen = 0;
    for (const [e, c] of edgeCounts) if (c > 1) reusedLen += graph.edges[e].len * (c - 1);
    const reuse = len ? reusedLen / len : 0;
    const avgSal = stops.reduce((s, x) => s + x.salience, 0) / stops.length;
    const missing = include.filter((cat) => !stops.some((s) => s.category === cat)).length;
    const score = 3 * Math.abs(len - target) / target + Math.abs(turns.length - diff.turns) / diff.turns + 2 * reuse - 0.5 * avgSal + 0.6 * missing + 0.3 * (k - stops.length);
    if (!best || score < best.score) best = { score, stops, legs, len, nodes, edges, turns, decisions, reuse };
    // Adapt radius toward the target length.
    if (len > 0) scale = Math.min(2.5, Math.max(0.3, scale * Math.min(1.5, Math.max(0.67, Math.pow(target / len, 0.7)))));
  }
  if (!best) throw new Error('Could not build a loop here. Try a different start or a shorter walk.');
  return finishRoute(prepared, startNode, best, { target, minutes, difficulty, seed, include });
}

/** Rebuild a route with a new stop list (after Swap / Change type / Remove). */
export function rerouteStops(prepared, route, stops) {
  const { graph } = prepared;
  const startNode = graph.nodes.get(route.start.nodeId);
  const rng = mulberry32(route.seed);
  const legs = routeThrough(graph, startNode.id, stops, rng);
  if (!legs) throw new Error('Could not reach that stop.');
  const len = legs.reduce((s, l) => s + l.len, 0);
  const { nodes, edges } = assemble(graph, legs);
  const { turns, decisions } = findTurns(graph, nodes, edges);
  return finishRoute(prepared, startNode, { stops, legs, len, nodes, edges, turns, decisions }, route);
}

/** Next-best alternatives for a stop: same category by default, near the current stop. */
export function stopAlternatives(prepared, route, index, { category, limit = 5 } = {}) {
  const cur = route.stops[index];
  const cat = category ?? cur.category;
  const taken = new Set(route.stops.map((s) => s.id));
  return prepared.candidates
    .filter((c) => !taken.has(c.id) && (cat === 'any' || c.category === cat))
    .map((c) => ({ c, d: haversine(cur.lat, cur.lon, c.lat, c.lon) }))
    .filter(({ d }) => d < Math.max(500, route.lengthM / 4))
    .sort((a, b) => b.c.salience - b.d / 400 - (a.c.salience - a.d / 400))
    .slice(0, limit)
    .map(({ c }) => c);
}

function finishRoute(prepared, startNode, r, meta) {
  const { graph, candidates } = prepared;
  const home = dijkstra(graph, startNode.id, { weight: 'len' });
  const stopIds = new Set(r.stops.map((s) => s.id));
  // Landmarks at turns: the most salient non-stop POI within 35 m of each turn.
  const turns = r.turns.map((t) => {
    let lm = null;
    for (const c of candidates) {
      if (stopIds.has(c.id)) continue;
      const d = haversine(t.lat, t.lon, c.lat, c.lon);
      if (d <= 35 && (!lm || c.salience > lm.salience)) lm = { ...c, dist: d };
    }
    return lm ? { ...t, landmark: { id: lm.id, name: lm.name, category: lm.category, kind: lm.kind, lat: lm.lat, lon: lm.lon } } : t;
  });
  const stops = r.stops.map((s, i) => ({
    id: s.id,
    order: i + 1,
    name: s.name ?? null,
    category: s.category,
    kind: s.kind,
    lat: s.lat,
    lon: s.lon,
    nodeId: s.nodeId,
    street: streetNamesAt(graph, s.nodeId)[0] ?? null,
    // Where the route actually reaches the stop (a park's centre can be far from any path).
    access: { lat: graph.nodes.get(s.nodeId).lat, lon: graph.nodes.get(s.nodeId).lon },
    salience: Math.round(s.salience * 100) / 100,
    tags: s.tags,
    shortestHomeM: Math.round(home.get(s.nodeId) ?? NaN),
    bearingHome: Math.round(bearing(s.lat, s.lon, startNode.lat, startNode.lon)),
    crowHomeM: Math.round(haversine(s.lat, s.lon, startNode.lat, startNode.lon)),
  }));
  return {
    version: 1,
    seed: meta.seed,
    mode: 'loop',
    minutes: meta.minutes,
    difficulty: meta.difficulty,
    include: meta.include ?? [],
    targetM: Math.round(meta.target ?? meta.targetM),
    lengthM: Math.round(r.len),
    estMinutes: Math.round((r.len / 1000 / WALK_SPEED_KMH) * 60),
    start: { lat: startNode.lat, lon: startNode.lon, nodeId: startNode.id },
    stops,
    legs: r.legs.map((l) => ({ from: l.from, to: l.to, lengthM: Math.round(l.len), nodes: l.nodes, edges: l.edges })),
    turns,
    decisions: r.decisions,
    coords: pathCoords(graph, r.nodes, r.edges),
    streets: [...new Set(r.edges.map((e) => graph.edges[e].name).filter(Boolean))],
  };
}

/**
 * Add a stop where the user tapped: the most salient place within `radius` metres of the tap,
 * or the nearest junction if there is none. It goes in the position that adds the least distance.
 * Returns the new stop list (pass it to rerouteStops).
 */
export function stopsWithAddedPoint(prepared, route, lat, lon, { radius = 80 } = {}) {
  const { graph, candidates } = prepared;
  const taken = new Set(route.stops.map((s) => s.id));
  let pick = null;
  let best = -Infinity;
  for (const c of candidates) {
    if (taken.has(c.id)) continue;
    const d = haversine(lat, lon, c.lat, c.lon);
    if (d > radius) continue;
    const s = c.salience - d / radius;
    if (s > best) {
      best = s;
      pick = c;
    }
  }
  if (!pick) {
    const n = nearestNode(graph, lat, lon, 250);
    if (!n) throw new Error('No walkable street near there.');
    pick = waypointStop(graph, n.node);
    if (taken.has(pick.id)) throw new Error('That point is already a stop.');
  }
  const pts = [route.start, ...route.stops, route.start];
  let bestIdx = 0;
  let bestAdd = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const add = haversine(a.lat, a.lon, pick.lat, pick.lon) + haversine(pick.lat, pick.lon, b.lat, b.lon) - haversine(a.lat, a.lon, b.lat, b.lon);
    if (add < bestAdd) {
      bestAdd = add;
      bestIdx = i;
    }
  }
  const stops = [...route.stops];
  stops.splice(bestIdx, 0, pick);
  return stops;
}

/** Move a stop to a new order position (for "make this stop 1st"). */
export function reorderStops(route, from, to) {
  const stops = [...route.stops];
  const [s] = stops.splice(from, 1);
  stops.splice(to, 0, s);
  return stops;
}
