// A* and Dijkstra over the street graph.

import { haversine } from './geo.js';
import { otherEnd } from './graph.js';

class MinHeap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  get size() {
    return this.k.length;
  }
  push(key, val) {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const k = this.k;
    const v = this.v;
    const top = v[0];
    const lk = k.pop();
    const lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

const MIN_COST = 0.8; // lowest wayCost multiplier, keeps the heuristic admissible

/**
 * A* from node id `from` to `to`.
 * opts.edgePenalty: Map<edgeId, multiplier> (e.g. to discourage reusing edges)
 * Returns { nodes: id[], edges: edgeId[], len, cost } or null.
 */
export function astar(graph, from, to, opts = {}) {
  const { edgePenalty } = opts;
  if (!graph.nodes.has(from) || !graph.nodes.has(to)) return null;
  if (from === to) return { nodes: [from], edges: [], len: 0, cost: 0 };
  const goal = graph.nodes.get(to);
  const h = (id) => {
    const n = graph.nodes.get(id);
    return haversine(n.lat, n.lon, goal.lat, goal.lon) * MIN_COST;
  };
  const g = new Map([[from, 0]]);
  const prev = new Map();
  const closed = new Set();
  const heap = new MinHeap();
  heap.push(h(from), from);
  while (heap.size) {
    const cur = heap.pop();
    if (closed.has(cur)) continue;
    if (cur === to) break;
    closed.add(cur);
    const gc = g.get(cur);
    for (const eid of graph.nodes.get(cur).edges) {
      const e = graph.edges[eid];
      const o = otherEnd(e, cur);
      if (closed.has(o) || !graph.nodes.has(o)) continue;
      const pen = edgePenalty?.get(eid) ?? 1;
      const ng = gc + e.len * e.cost * pen;
      if (ng < (g.get(o) ?? Infinity)) {
        g.set(o, ng);
        prev.set(o, [cur, eid]);
        heap.push(ng + h(o), o);
      }
    }
  }
  if (!prev.has(to)) return null;
  const nodes = [to];
  const edges = [];
  let len = 0;
  let c = to;
  while (c !== from) {
    const [p, eid] = prev.get(c);
    edges.push(eid);
    len += graph.edges[eid].len;
    nodes.push(p);
    c = p;
  }
  nodes.reverse();
  edges.reverse();
  return { nodes, edges, len, cost: g.get(to) };
}

/**
 * Dijkstra from a source node. weight: 'len' (true metres) or 'cost'.
 * Returns Map<nodeId, distance>. Walking graph is undirected, so this is also "distance home".
 */
export function dijkstra(graph, from, { weight = 'len', maxDist = Infinity } = {}) {
  const dist = new Map([[from, 0]]);
  const heap = new MinHeap();
  heap.push(0, from);
  const done = new Set();
  while (heap.size) {
    const cur = heap.pop();
    if (done.has(cur)) continue;
    done.add(cur);
    const dc = dist.get(cur);
    if (dc > maxDist) break;
    for (const eid of graph.nodes.get(cur).edges) {
      const e = graph.edges[eid];
      const o = otherEnd(e, cur);
      if (!graph.nodes.has(o)) continue;
      const nd = dc + (weight === 'len' ? e.len : e.len * e.cost);
      if (nd < (dist.get(o) ?? Infinity)) {
        dist.set(o, nd);
        heap.push(nd, o);
      }
    }
  }
  return dist;
}
