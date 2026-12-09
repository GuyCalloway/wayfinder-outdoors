// North-up canvas renderer for study, blank-map and review screens. No map library.
//
// mapData: { edges: [{c: [[lat,lon],...], h: highway, n?: name}], areas: [{c, t: kind}] }
// route:   output of generateLoop()

import { makeProjection, haversine } from './geo.js';

const COLORS = {
  bg: '#f4f1ea',
  park: '#cfe5c0',
  water: '#b5d3ec',
  wood: '#b9d8a6',
  street: '#ffffff',
  streetCase: '#c9c3b6',
  major: '#fbe6a6',
  path: '#8a7f6a',
  route: '#2b6cb0',
  start: '#1a202c',
  stop: '#d9480f',
  landmark: '#6b46c1',
  finish: '#2f855a',
  text: '#2d3748',
  guess: '#c53030',
};


export function slimMapData(graph) {
  const edges = graph.edges
    .filter((e) => graph.nodes.has(e.a))
    .map((e) => {
      const o = { c: e.coords.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]), h: e.highway };
      if (e.name) o.n = e.name;
      return o;
    });
  for (const x of graph.excluded ?? []) {
    const o = { c: x.coords.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]), h: x.highway, x: 1 };
    if (x.name) o.n = x.name;
    edges.push(o);
  }
  const areas = graph.areas.map((a) => ({
    c: a.coords.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]),
    t: a.tags.waterway ? 'river' : a.tags.natural === 'water' ? 'water' : /wood|forest/.test(a.tags.natural ?? a.tags.landuse ?? '') ? 'wood' : 'park',
  }));
  return { edges, areas, labels: mergeNamedChains(edges) };
}

/** Join same-named edges end to end so street labels have room. */
function mergeNamedChains(edges) {
  const byName = new Map();
  for (const e of edges) if (e.n) (byName.get(e.n) ?? byName.set(e.n, []).get(e.n)).push(e.c);
  const key = ([a, b]) => `${a},${b}`;
  const out = [];
  for (const [n, parts] of byName) {
    const left = parts.map((c) => [...c]);
    while (left.length) {
      let chain = left.pop();
      let grew = true;
      while (grew) {
        grew = false;
        for (let i = 0; i < left.length; i++) {
          const c = left[i];
          const h = key(chain[0]);
          const t = key(chain[chain.length - 1]);
          if (key(c[0]) === t) chain = chain.concat(c.slice(1));
          else if (key(c[c.length - 1]) === t) chain = chain.concat([...c].reverse().slice(1));
          else if (key(c[c.length - 1]) === h) chain = c.concat(chain.slice(1));
          else if (key(c[0]) === h) chain = [...c].reverse().concat(chain.slice(1));
          else continue;
          left.splice(i, 1);
          grew = true;
          break;
        }
      }
      out.push({ n, c: chain });
    }
  }
  return out;
}

/** Fit a view to the route (or given bounds) inside a canvas. Returns projection helpers. */
export function makeView(canvas, route, { padding = 36, extraPoints = [] } = {}) {
  const pts = route.coords.concat(route.stops.map((s) => [s.lat, s.lon]), route.end ? [[route.end.lat, route.end.lon]] : [], (route.extraLandmarks ?? []).map((l) => [l.lat, l.lon]), extraPoints);
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [la, lo] of pts) {
    minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la);
    minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo);
  }
  const lat0 = (minLat + maxLat) / 2;
  const lon0 = (minLon + maxLon) / 2;
  const proj = makeProjection(lat0, lon0);
  const a = proj.toXY(minLat, minLon);
  const b = proj.toXY(maxLat, maxLon);
  const w = canvas.clientWidth || canvas.width;
  const h = canvas.clientHeight || canvas.height;
  const scale = Math.min((w - 2 * padding) / Math.max(50, b.x - a.x), (h - 2 * padding - 24) / Math.max(50, b.y - a.y));
  const cx = w / 2;
  const cy = (h - 24) / 2;
  return {
    scale, // pixels per metre
    w, h,
    toScreen(lat, lon) {
      const p = proj.toXY(lat, lon);
      return [cx + p.x * scale, cy - p.y * scale];
    },
    toLatLon(x, y) {
      return proj.toLatLon((x - cx) / scale, (cy - y) / scale);
    },
  };
}

function setupCanvas(canvas) {
  const dpr = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth || canvas.width;
  const h = canvas.clientHeight || canvas.height;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function line(ctx, view, coords) {
  ctx.beginPath();
  coords.forEach(([la, lo], i) => {
    const [x, y] = view.toScreen(la, lo);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
}

function drawBase(ctx, view, mapData, { labels }) {
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, view.w, view.h);
  for (const a of mapData.areas) {
    if (a.t === 'river') {
      ctx.strokeStyle = COLORS.water;
      ctx.lineWidth = Math.max(3, 12 * view.scale);
      line(ctx, view, a.c);
      ctx.stroke();
      continue;
    }
    ctx.fillStyle = COLORS[a.t] ?? COLORS.park;
    line(ctx, view, a.c);
    ctx.closePath();
    ctx.fill();
  }
  const px = Math.max(0.6, view.scale);
  const isPath = (h) => /^(footway|path|steps|track|cycleway|bridleway|pedestrian)$/.test(h);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // casing
  for (const e of mapData.edges) {
    if (isPath(e.h)) continue;
    ctx.strokeStyle = COLORS.streetCase;
    ctx.lineWidth = (/^(primary|secondary|tertiary)/.test(e.h) ? 11 : 8) * px + 2;
    line(ctx, view, e.c);
    ctx.stroke();
  }
  for (const e of mapData.edges) {
    if (isPath(e.h)) {
      ctx.strokeStyle = COLORS.path;
      ctx.lineWidth = 1.5;
      ctx.setLineDash(e.h === 'steps' ? [1.5, 2] : [4, 3]);
    } else {
      ctx.strokeStyle = /^(primary|secondary|tertiary)/.test(e.h) ? COLORS.major : COLORS.street;
      ctx.lineWidth = (/^(primary|secondary|tertiary)/.test(e.h) ? 11 : 8) * px;
      ctx.setLineDash([]);
    }
    line(ctx, view, e.c);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  if (labels) drawStreetLabels(ctx, view, mapData);
}

function drawStreetLabels(ctx, view, mapData) {
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = COLORS.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const placed = [];
  const seen = new Map();
  const chains = mapData.labels ?? mapData.edges.filter((e) => e.n);
  const sorted = [...chains].sort((a, b) => b.c.length - a.c.length);
  for (const e of sorted) {
    if ((seen.get(e.n) ?? 0) >= 2) continue;
    // Use the middle stretch of the chain so curved streets still get a sensible angle.
    const q = Math.floor(e.c.length / 4);
    const [la1, lo1] = e.c[q];
    const [la2, lo2] = e.c[e.c.length - 1 - q];
    const [x1, y1] = view.toScreen(la1, lo1);
    const [x2, y2] = view.toScreen(la2, lo2);
    const len = Math.hypot(x2 - x1, y2 - y1);
    const tw = ctx.measureText(e.n).width;
    if (len < tw + 16) continue;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    if (mx < 0 || my < 0 || mx > view.w || my > view.h) continue;
    if (placed.some(([px, py]) => Math.hypot(px - mx, py - my) < 70)) continue;
    let ang = Math.atan2(y2 - y1, x2 - x1);
    if (ang > Math.PI / 2) ang -= Math.PI;
    if (ang < -Math.PI / 2) ang += Math.PI;
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(ang);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 3;
    ctx.strokeText(e.n, 0, 0);
    ctx.fillText(e.n, 0, 0);
    ctx.restore();
    placed.push([mx, my]);
    seen.set(e.n, (seen.get(e.n) ?? 0) + 1);
  }
}

function marker(ctx, x, y, color, text, r = 11) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${r}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 0.5);
}

function drawOverlays(ctx, view) {
  // North arrow
  const nx = view.w - 28;
  const ny = 32;
  ctx.fillStyle = COLORS.text;
  ctx.beginPath();
  ctx.moveTo(nx, ny - 16);
  ctx.lineTo(nx + 8, ny + 6);
  ctx.lineTo(nx, ny + 1);
  ctx.lineTo(nx - 8, ny + 6);
  ctx.closePath();
  ctx.fill();
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('N', nx, ny + 17);
  // Scale bar
  const nice = [25, 50, 100, 200, 250, 500, 1000, 2000];
  const target = 100 / view.scale;
  const m = nice.reduce((p, c) => (Math.abs(c - target) < Math.abs(p - target) ? c : p));
  const len = m * view.scale;
  const sx = 12;
  const sy = view.h - 34;
  ctx.strokeStyle = COLORS.text;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(sx, sy - 5);
  ctx.lineTo(sx, sy);
  ctx.lineTo(sx + len, sy);
  ctx.lineTo(sx + len, sy - 5);
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(m >= 1000 ? `${m / 1000} km` : `${m} m`, sx + len + 6, sy - 2);
  // ODbL attribution: always visible
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(0, view.h - 20, view.w, 20);
  ctx.fillStyle = COLORS.text;
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('© OpenStreetMap contributors', view.w - 8, view.h - 9);
}

/**
 * mode: 'study' (route, stops, turn landmarks, labels), 'blank' (streets only, no labels),
 *       'review' (route + guesses with error lines), 'peek' (study without numbering hints).
 * extra: { guesses: [{lat,lon}|null], track: [[lat,lon]], placedSoFar }
 */
export function drawMap(canvas, mapData, route, mode = 'study', extra = {}) {
  const ctx = setupCanvas(canvas);
  const view = extra.view ?? makeView(canvas, route, { extraPoints: [...(extra.track ?? []), ...(extra.here ? [[extra.here.lat, extra.here.lon]] : [])] });
  const labels = mode === 'study' || mode === 'peek' || mode === 'review';
  drawBase(ctx, view, mapData, { labels });

  if (mode !== 'blank') {
    ctx.strokeStyle = COLORS.route;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 5;
    line(ctx, view, route.coords);
    ctx.stroke();
    ctx.globalAlpha = 1;
    // direction chevrons
    drawChevrons(ctx, view, route.coords);
    const lms = [...route.turns.filter((t) => t.landmark).map((t) => t.landmark), ...(route.extraLandmarks ?? []), ...(extra.landmarks ?? [])];
    for (const lm of lms) {
      const [x, y] = view.toScreen(lm.lat, lm.lon);
      marker(ctx, x, y, COLORS.landmark, '★', 7);
    }
    if (labels && extra.landmarkLabels !== false) {
      const avoid = [route.start, ...(route.mode === 'p2p' && route.end ? [route.end] : []), ...route.stops].map((p) => view.toScreen(p.lat, p.lon));
      drawLandmarkLabels(ctx, view, lms, avoid);
    }
  }
  if (extra.track?.length > 1) {
    // The path actually walked: green where on the route, red where off it.
    ctx.lineWidth = 3.5;
    for (let i = 1; i < extra.track.length; i++) {
      const off = extra.offFlags?.[i] || extra.offFlags?.[i - 1];
      ctx.strokeStyle = off ? '#e53e3e' : '#2f855a';
      line(ctx, view, [extra.track[i - 1], extra.track[i]]);
      ctx.stroke();
    }
  }
  const [sx, sy] = view.toScreen(route.start.lat, route.start.lon);
  marker(ctx, sx, sy, COLORS.start, 'S', 12);
  if (route.mode === 'p2p' && route.end) {
    const [ex, ey] = view.toScreen(route.end.lat, route.end.lon);
    marker(ctx, ex, ey, COLORS.finish, 'F', 12);
  }
  if (mode !== 'blank') {
    for (const s of route.stops) {
      const [x, y] = view.toScreen(s.lat, s.lon);
      if (extra.selected === s.order - 1) {
        ctx.beginPath();
        ctx.arc(x, y, 17, 0, Math.PI * 2);
        ctx.strokeStyle = COLORS.stop;
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      marker(ctx, x, y, COLORS.stop, String(s.order));
    }
  }
  if (extra.guesses) {
    extra.guesses.forEach((g, i) => {
      if (!g) return;
      const [gx, gy] = view.toScreen(g.lat, g.lon);
      if (mode === 'review') {
        const s = route.stops[i];
        const [x, y] = view.toScreen(s.lat, s.lon);
        ctx.strokeStyle = COLORS.guess;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      marker(ctx, gx, gy, COLORS.guess, String(i + 1), 9);
    });
  }
  if (extra.here) drawHere(ctx, view, extra.here);
  drawOverlays(ctx, view);
  return view;
}

function drawChevrons(ctx, view, coords) {
  let acc = 0;
  const every = 140 / Math.max(view.scale, 0.05); // metres between chevrons, ~140 px apart
  for (let i = 1; i < coords.length; i++) {
    const d = haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    acc += d;
    if (acc < every) continue;
    acc = 0;
    const [x1, y1] = view.toScreen(...coords[i - 1]);
    const [x2, y2] = view.toScreen(...coords[i]);
    const a = Math.atan2(y2 - y1, x2 - x1);
    ctx.save();
    ctx.translate((x1 + x2) / 2, (y1 + y2) / 2);
    ctx.rotate(a);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-3, -4);
    ctx.lineTo(2, 0);
    ctx.lineTo(-3, 4);
    ctx.stroke();
    ctx.restore();
  }
}

/** "You are here": blue dot with a faint accuracy circle. */
function drawHere(ctx, view, { lat, lon, acc }) {
  const [x, y] = view.toScreen(lat, lon);
  const r = Math.max(10, (acc ?? 0) * view.scale);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(49,130,206,0.15)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  ctx.fillStyle = '#3182ce';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.strokeText('You are here', x, y - 12);
  ctx.fillStyle = '#2c5282';
  ctx.fillText('You are here', x, y - 12);
}

const LANDMARK_WORD = { cafe: 'café', park: 'park', food: 'pub/restaurant', shop: 'shop', station: 'station', landmark: 'landmark' };

/** Small purple labels next to landmark stars; skips labels that would overlap. */
function drawLandmarkLabels(ctx, view, lms, avoid = []) {
  ctx.font = '600 10.5px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  // Keep clear of stop, start and finish markers.
  const boxes = avoid.map(([x, y]) => [x - 13, y - 13, x + 13, y + 13]);
  const hits = (box) => boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]);
  for (const lm of lms) {
    const text = lm.name ?? LANDMARK_WORD[lm.category] ?? 'landmark';
    const [x, y] = view.toScreen(lm.lat, lm.lon);
    const w = ctx.measureText(text).width;
    // Try right, then left, then above, then below; skip if nothing fits.
    const options = [
      [x + 11, y, 'left', [x + 10, y - 7, x + 14 + w, y + 7]],
      [x - 11, y, 'right', [x - 14 - w, y - 7, x - 10, y + 7]],
      [x, y - 15, 'center', [x - w / 2 - 2, y - 22, x + w / 2 + 2, y - 8]],
      [x, y + 15, 'center', [x - w / 2 - 2, y + 8, x + w / 2 + 2, y + 22]],
    ];
    const pick = options.find(([, , , b]) => b[0] >= 2 && b[2] <= view.w - 2 && b[1] >= 2 && b[3] <= view.h - 22 && !hits(b));
    if (!pick) continue;
    const [tx, ty, align, box] = pick;
    boxes.push(box);
    ctx.textAlign = align;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeText(text, tx, ty);
    ctx.fillStyle = '#553c9a';
    ctx.fillText(text, tx, ty);
  }
}
