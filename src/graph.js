// Build a compact pedestrian street graph from Overpass JSON.
//
// Graph nodes are OSM nodes shared by two or more walkable ways, plus way endpoints.
// Edges are the way segments between them and keep their geometry.

import { haversine, polylineLength } from './geo.js';

const SIDEWALK_YES = /^(both|left|right|yes|separate)$/;
const FOOT_OK = /^(yes|designated|permissive)$/;

/**
 * Walk-cost multiplier for a way, or Infinity if it must not be used.
 * opts: { stepFree, avoidBusy (default true), night, litOnly }
 */
export function wayCost(tags, opts = {}) {
  const { stepFree = false, avoidBusy = true, night = false } = opts;
  const hw = tags.highway;
  const foot = tags.foot;
  if (!hw) return Infinity;
  if (foot === 'no') return Infinity;
  if (tags.area === 'yes' && hw !== 'pedestrian') return Infinity;
  if (/^(private|no)$/.test(tags.access ?? '') && !FOOT_OK.test(foot ?? '')) return Infinity;
  if (hw === 'service' && /^(driveway|parking_aisle)$/.test(tags.service ?? '')) return Infinity;
  if (/^(motorway|trunk)/.test(hw) || hw.endsWith('_link') && hw !== 'tertiary_link') return Infinity;

  let c;
  switch (hw) {
    case 'footway':
    case 'path':
    case 'pedestrian':
    case 'living_street':
    case 'bridleway':
      c = 0.8;
      break;
    case 'track':
      c = 0.9;
      break;
    case 'steps':
      if (stepFree) return Infinity;
      c = 1.1;
      break;
    case 'cycleway':
      if (!FOOT_OK.test(foot ?? '') && foot !== undefined) return Infinity;
      c = FOOT_OK.test(foot ?? '') ? 0.9 : 1.3;
      break;
    case 'residential':
    case 'unclassified':
    case 'service':
      c = 1.0;
      break;
    case 'tertiary':
    case 'tertiary_link':
      c = 1.2;
      break;
    case 'secondary':
    case 'primary': {
      const sw = tags.sidewalk ?? tags['sidewalk:both'] ?? tags['sidewalk:left'] ?? tags['sidewalk:right'];
      if (sw === 'no' || sw === 'none') return avoidBusy ? Infinity : 4;
      if (sw && SIDEWALK_YES.test(sw)) c = hw === 'primary' ? 1.6 : 1.4;
      else c = avoidBusy ? 3 : 1.6; // untagged: allowed but strongly discouraged
      break;
    }
    default:
      return Infinity;
  }
  if (stepFree && tags.wheelchair === 'no') return Infinity;
  if (night) {
    if (tags.lit === 'yes') c *= 0.9;
    else if (tags.lit === 'no') c *= 1.5;
    else c *= 1.15;
  }
  return c;
}

/**
 * @returns {{
 *   nodes: Map<number,{id,lat,lon,edges:number[]}>,
 *   edges: Array<{id,a,b,len,cost,coords:number[][],name?:string,highway:string,wayId:number}>,
 *   pois: Array, areas: Array
 * }}
 */
export function buildGraph(osm, opts = {}) {
  const coords = new Map();
  const ways = [];
  const poiEls = [];
  const areas = [];
  for (const el of osm.elements ?? []) {
    if (el.type === 'node' && el.lat !== undefined) coords.set(el.id, [el.lat, el.lon]);
    // "out body geom": node ids plus inline geometry (entries can be null if clipped)
    if (el.type === 'way' && el.nodes && el.geometry) {
      el.nodes.forEach((id, i) => {
        const g = el.geometry[i];
        if (g && !coords.has(id)) coords.set(id, [g.lat, g.lon]);
      });
    }
  }
  for (const el of osm.elements ?? []) {
    const t = el.tags ?? {};
    if (el.type === 'way' && el.geometry && !t.highway) {
      areas.push({ id: el.id, tags: t, coords: el.geometry.filter(Boolean).map((g) => [g.lat, g.lon]) });
      continue;
    }
    if (el.type === 'way' && t.highway && el.nodes) {
      ways.push(el);
      continue;
    }
    if (isPoiTagged(t)) poiEls.push(el);
  }

  // Count node usage among usable ways.
  const usable = [];
  const excluded = []; // roads we never route on but still draw for context
  const useCount = new Map();
  for (const w of ways) {
    const cost = wayCost(w.tags, opts);
    if (!Number.isFinite(cost)) {
      if (!/^(service|path|footway|track|steps|cycleway|bridleway)$/.test(w.tags.highway)) {
        const c = w.nodes.filter((n) => coords.has(n)).map((n) => coords.get(n));
        if (c.length > 1) excluded.push({ coords: c, highway: w.tags.highway, name: w.tags.name });
      }
      continue;
    }
    const ns = w.nodes.filter((n) => coords.has(n));
    if (ns.length < 2) continue;
    usable.push({ w, ns, cost });
    for (let i = 0; i < ns.length; i++) {
      const inc = i === 0 || i === ns.length - 1 ? 2 : 1; // endpoints always become graph nodes
      useCount.set(ns[i], (useCount.get(ns[i]) ?? 0) + inc);
    }
  }

  const nodes = new Map();
  const edges = [];
  const ensureNode = (id) => {
    let n = nodes.get(id);
    if (!n) {
      const [lat, lon] = coords.get(id);
      n = { id, lat, lon, edges: [] };
      nodes.set(id, n);
    }
    return n;
  };

  for (const { w, ns, cost } of usable) {
    let start = 0;
    for (let i = 1; i < ns.length; i++) {
      if ((useCount.get(ns[i]) ?? 0) >= 2 || i === ns.length - 1) {
        const seg = ns.slice(start, i + 1);
        const geom = seg.map((n) => coords.get(n));
        const len = polylineLength(geom);
        if (seg[0] !== seg[seg.length - 1] && len > 0) {
          const a = ensureNode(seg[0]);
          const b = ensureNode(seg[seg.length - 1]);
          const e = {
            id: edges.length,
            a: a.id,
            b: b.id,
            len,
            cost,
            coords: geom,
            highway: w.tags.highway,
            wayId: w.id,
          };
          if (w.tags.name) e.name = w.tags.name;
          if (w.tags.lit) e.lit = w.tags.lit;
          edges.push(e);
          a.edges.push(e.id);
          b.edges.push(e.id);
        }
        start = i;
      }
    }
  }

  const pois = poiEls
    .map((el) => {
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      if (lat === undefined) return null;
      return { id: `${el.type}/${el.id}`, lat, lon, tags: el.tags, category: poiCategory(el.tags), name: el.tags.name };
    })
    .filter(Boolean);

  return { nodes, edges, pois, areas, excluded };
}

/** Keep only the largest connected component (removes islands like private courtyards). */
export function largestComponent(graph) {
  const seen = new Map();
  let best = null;
  let bestSize = 0;
  let comp = 0;
  for (const id of graph.nodes.keys()) {
    if (seen.has(id)) continue;
    comp++;
    let size = 0;
    const stack = [id];
    seen.set(id, comp);
    while (stack.length) {
      const cur = stack.pop();
      size++;
      for (const eid of graph.nodes.get(cur).edges) {
        const e = graph.edges[eid];
        const o = e.a === cur ? e.b : e.a;
        if (!seen.has(o)) {
          seen.set(o, comp);
          stack.push(o);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = comp;
    }
  }
  const nodes = new Map();
  for (const [id, n] of graph.nodes) if (seen.get(id) === best) nodes.set(id, n);
  return { ...graph, nodes, componentCount: comp };
}

export function otherEnd(edge, nodeId) {
  return edge.a === nodeId ? edge.b : edge.a;
}

/** Edge geometry oriented to start at `fromId`. */
export function orientedCoords(edge, fromId) {
  return edge.a === fromId ? edge.coords : [...edge.coords].reverse();
}

/** Nearest graph node to a point (linear scan; fine for tens of thousands of nodes). */
export function nearestNode(graph, lat, lon, maxDist = Infinity) {
  let best = null;
  let bestD = maxDist;
  for (const n of graph.nodes.values()) {
    const d = haversine(lat, lon, n.lat, n.lon);
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return best ? { node: best, dist: bestD } : null;
}

export function isPoiTagged(t) {
  return Boolean(
    (t.amenity && /^(cafe|restaurant|pub|library|fountain|place_of_worship|townhall|toilets|clock|theatre|cinema|post_office)$/.test(t.amenity)) ||
      (t.leisure && /^(park|playground|garden)$/.test(t.leisure)) ||
      (t.tourism && /^(museum|artwork|viewpoint|attraction|gallery)$/.test(t.tourism)) ||
      t.historic ||
      (t.shop && /^(bakery|supermarket|books)$/.test(t.shop)) ||
      (t.man_made && /^(tower|water_tower|obelisk)$/.test(t.man_made)) ||
      t.natural === 'peak' ||
      t.public_transport === 'station' ||
      t.railway === 'station',
  );
}

/** User-facing stop types: cafe | park | landmark | food | shop | station */
export function poiCategory(t) {
  if (t.amenity === 'cafe') return 'cafe';
  if (t.leisure && /^(park|garden|playground)$/.test(t.leisure)) return 'park';
  if (/^(restaurant|pub)$/.test(t.amenity ?? '')) return 'food';
  if (t.shop) return 'shop';
  if (t.public_transport === 'station' || t.railway === 'station') return 'station';
  return 'landmark';
}
