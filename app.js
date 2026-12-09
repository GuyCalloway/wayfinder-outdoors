// Wayfinder Outdoors app shell.
// Default flow: map → editable route → walk from memory (hints, quick map checks, optional GPS) → score + your path.
// Practise mode: the longer drill (timed study, point home at each stop, place stops on a blank map).
import {
  parseLocationInput, explainUnsupported, fetchArea, radiusForWalk, geocode, resolveOsmObject,
  openStore, drawMap, scoreWalk, scoreQuickWalk, createRoutingWorker, SAFETY_NOTICE, WALK_SPEED_KMH,
  startTracking, analyseTrack, isAtStop, hintFor, MAX_HINT_LEVEL, createOffRouteMonitor, areaForTrip, MAX_TRIP_M,
} from './src/index.js';
import { loadRemoteConfig, getConfig, APP_VERSION } from './src/config.js';
import { isNativeApp, getCurrentPosition, vibrate } from './src/platform.js';

const $ = (id) => document.getElementById(id);
// Applies the last saved remote config right away, then refreshes it from the website.
const configReady = loadRemoteConfig();
const NATIVE = isNativeApp();
document.documentElement.classList.toggle('native', NATIVE);
const store = openStore();
const worker = createRoutingWorker();
const EXPAND_ENDPOINT = null; // Phase 1b: URL of the Cloudflare Worker /expand endpoint

const state = {
  minutes: 30, difficulty: 'medium', prefs: new Set(['avoidBusy']),
  start: null, end: null, osm: null, mapData: null, route: null, selected: null, editView: null,
  shortest: null, suggestions: [], choice: 'shortest', hereLoc: null, tripMode: 'p2p',
  walk: null, practise: null, walkId: null,
};

// Developer mode: full technical errors in the UI. On for localhost, or add ?debug=1 to the URL.
const DEV = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || new URLSearchParams(location.search).has('debug') || location.hash === '#debug';
if (DEV) globalThis.__wo = state;

const CAT_LABEL = { cafe: 'Café', park: 'Park', landmark: 'Landmark', food: 'Food & drink', shop: 'Shop', station: 'Station', junction: 'Junction' };
const stopLabel = (s) => `${CAT_LABEL[s.category] ?? s.category}${s.name ? ` · ${s.name}` : ''}`;
const fmtKm = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === id));
  window.scrollTo(0, 0);
}
function mapBusy(msg) {
  $('map-busy').hidden = !msg;
  $('map-busy').textContent = msg ?? '';
}
function mapError(msg) {
  $('map-err').textContent = msg ?? '';
  $('map-err-detail').hidden = true;
}
/** Friendly message for everyone; the technical cause too in developer mode. Always logged. */
function showError(err, fallback) {
  const friendly = err.name === 'MapDataError' ? err.message : fallback ?? err.message;
  mapError(friendly);
  const detail = [err.kind && `kind: ${err.kind}`, err.detail || (err.name !== 'MapDataError' && err.stack) || err.message].filter(Boolean).join('\n');
  console.warn(`[wayfinder] ${friendly}\n${detail}`);
  if (DEV) {
    $('map-err-detail').textContent = detail;
    $('map-err-detail').hidden = false;
  }
}

// ======================= Map screen =======================
function segmented(id, key, onChange) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    state[key] = key === 'minutes' ? Number(b.dataset.v) : b.dataset.v;
    onChange?.();
  });
}
segmented('minutes', 'minutes', () => state.start && !state.end && reloadForLength());
segmented('difficulty', 'difficulty', () => state.route && generate());
$('prefs').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  b.classList.toggle('on');
  b.classList.contains('on') ? state.prefs.add(b.dataset.v) : state.prefs.delete(b.dataset.v);
  if (!state.osm) return;
  if (b.dataset.v === 'stepFree' || b.dataset.v === 'avoidBusy') await prepareAndGenerate(state.osm);
  else if (state.end) await chooseTrip(state.choice);
  else await generate();
});

async function resolveInput(text) {
  const r = parseLocationInput(text);
  if (r.kind === 'coords') return r;
  if (r.kind === 'osm-object') return resolveOsmObject(r);
  if (r.kind === 'query') {
    const hits = await geocode(r.query, { near: state.start ?? undefined });
    if (!hits.length) throw new Error(`No places found for "${r.query}".`);
    return { ...hits[0], approximate: true };
  }
  if (r.kind === 'google-short') {
    if (!EXPAND_ENDPOINT) throw new Error('Short Google links (maps.app.goo.gl) are not supported yet. Open the link in your browser and paste the long URL from the address bar.');
    const res = await fetch(`${EXPAND_ENDPOINT}?url=${encodeURIComponent(r.url)}`);
    return resolveInput((await res.json()).url);
  }
  throw new Error(explainUnsupported(r));
}

const MY_LOCATION = 'My location';

// "To a finish" or "Circuit from start".
function setTripMode(mode) {
  state.tripMode = mode;
  $('trip-mode').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === mode);
    b.setAttribute('aria-selected', String(b.dataset.v === mode));
  });
  $('finish-row').hidden = mode === 'loop';
  $('where').placeholder = mode === 'loop' ? 'Start and finish: a place, map link or coordinates' : 'Start: a place, map link or coordinates';
}
$('trip-mode').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && b.dataset.v !== state.tripMode) setTripMode(b.dataset.v);
});
const searchError = (err) => showError(err, /^(Nominatim|Search) /.test(err.message) ? "Couldn't search for that place right now. Try a map link or coordinates instead." : err.message);

$('where-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  mapError();
  const startText = $('where').value.trim();
  const endText = state.tripMode === 'loop' ? '' : $('where-end').value.trim();
  if (!startText) return mapError('Enter where you are starting from, or tap 📍 to use your location.');
  if (state.tripMode === 'p2p' && !endText) return mapError('Enter where you want to finish, or choose "Circuit from start" to walk back to where you began.');
  mapBusy('Finding those places…');
  try {
    const start = startText === MY_LOCATION && state.hereLoc ? state.hereLoc : await resolveInput(startText);
    const end = endText ? (endText === MY_LOCATION && state.hereLoc ? state.hereLoc : await resolveInput(endText)) : null;
    await loadTrip({ start: { lat: start.lat, lon: start.lon, label: start.label ?? startText }, end: end && { lat: end.lat, lon: end.lon, label: end.label ?? endText } });
  } catch (err) {
    mapBusy();
    searchError(err);
  }
});
$('here').onclick = async () => {
  mapError();
  mapBusy('Finding you…');
  try {
    const p = await getCurrentPosition({ timeout: 15000 });
    state.hereLoc = { lat: p.lat, lon: p.lon, label: MY_LOCATION };
    $('where').value = MY_LOCATION;
    mapBusy();
    // With a finish already entered, go straight on; otherwise let them add one (or leave it for a loop).
    if (state.tripMode === 'loop' || $('where-end').value.trim()) $('where-form').requestSubmit();
    else $('where-end').focus();
  } catch (err) {
    mapBusy();
    mapError(`Couldn't get your location (${err.message}). You can paste a map link or type a place instead.`);
  }
};
const DEMO_START = { lat: 51.4985, lon: -0.1015, label: 'Demo town station' };
const DEMO_END = { lat: 51.5045, lon: -0.0925, label: 'Demo town park' };
$('demo-town').onclick = async () => {
  const { syntheticTown } = await import('./src/demoTown.js');
  state.start = DEMO_START;
  state.end = state.tripMode === 'loop' ? null : DEMO_END;
  state.choice = 'shortest';
  state.areaLabel = 'Demo town';
  $('where').value = DEMO_START.label;
  if (state.tripMode === 'p2p') $('where-end').value = DEMO_END.label;
  await prepareAndGenerate(syntheticTown());
};

/** Start-to-end trip (or a loop when there is no end): download the area that covers it. */
async function loadTrip({ start, end }) {
  if (!end) return loadArea(start);
  const area = areaForTrip(start, end);
  if (area.distanceM > MAX_TRIP_M) {
    mapBusy();
    return mapError(`Those places are ${fmtKm(area.distanceM)} apart in a straight line. Pick a start and finish within ${MAX_TRIP_M / 1000} km of each other.`);
  }
  if (area.distanceM < 50) {
    mapBusy();
    return mapError('The start and finish are the same place. Leave the finish empty for a loop.');
  }
  state.start = start;
  state.end = end;
  state.choice = 'shortest';
  state.areaLabel = `${start.label ?? 'Start'} → ${end.label ?? 'Finish'}`;
  mapBusy('Downloading streets and places from OpenStreetMap…');
  try {
    const { data } = await fetchArea(area.lat, area.lon, area.radiusM, { cache: store, minRadiusM: area.minRadiusM });
    await store.set('last-trip', { start, end });
    await store.del('last-area');
    await prepareAndGenerate(data);
  } catch (e) {
    mapBusy();
    showError(e, "Couldn't download map data. Check your connection and try again.");
  }
}

/** Shortest route plus suggested longer distances. */
async function planTrip() {
  mapBusy('Finding the shortest route…');
  try {
    const { route, suggestions } = await worker.shortest(state.start, state.end);
    state.shortest = route;
    state.suggestions = suggestions;
    if (state.choice !== 'shortest' && !suggestions.some((x) => x.lengthM === state.choice)) state.choice = 'shortest';
    if (state.choice === 'shortest') {
      state.route = route;
      state.selected = null;
      mapBusy();
      mapError();
      renderEditor();
    } else {
      await chooseTrip(state.choice);
    }
  } catch (e) {
    mapBusy();
    mapError(e.message);
  }
}

async function chooseTrip(choice, seed) {
  state.choice = choice;
  if (choice === 'shortest') {
    state.route = state.shortest;
    state.selected = null;
    return renderEditor();
  }
  mapBusy(`Planning a ${fmtKm(choice)} route past landmarks…`);
  try {
    const include = ['cafe', 'park'].filter((c) => state.prefs.has(c));
    state.route = await worker.via(state.start, state.end, { targetM: choice, include, seed: seed ?? (Math.random() * 2 ** 32) >>> 0 });
    state.selected = null;
    mapBusy();
    mapError();
    renderEditor();
  } catch (e) {
    mapBusy();
    mapError(e.message);
  }
}

function renderChoices() {
  const box = $('trip-choices');
  box.innerHTML = '';
  if (!state.end) {
    // Circuit: pick a length; each is a loop past landmarks back to the start.
    const loops = [[15, 'Short'], [30, 'Medium'], [45, 'Long']].map(([min, title]) => ({ v: min, title: `${title} circuit`, sub: `about ${fmtKm((min / 60) * WALK_SPEED_KMH * 1000)} · ${min} min` }));
    for (const o of loops) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `choice${state.minutes === o.v ? ' on' : ''}`;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(state.minutes === o.v));
      b.innerHTML = '<span></span><small></small>';
      b.querySelector('span').textContent = o.title;
      b.querySelector('small').textContent = o.sub;
      b.onclick = () => {
        if (state.minutes === o.v) return;
        state.minutes = o.v;
        $('minutes').querySelectorAll('button').forEach((x) => x.classList.toggle('on', Number(x.dataset.v) === o.v));
        reloadForLength();
      };
      box.appendChild(b);
    }
    return;
  }
  if (!state.shortest) return;
  const opts = [{ v: 'shortest', title: 'Shortest', sub: `${fmtKm(state.shortest.lengthM)} · ${state.shortest.estMinutes} min` }, ...state.suggestions.map((x) => ({ v: x.lengthM, title: x.label, sub: `about ${fmtKm(x.lengthM)} · ${x.minutes} min` }))];
  for (const o of opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `choice${state.choice === o.v ? ' on' : ''}`;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(state.choice === o.v));
    b.innerHTML = '<span></span><small></small>';
    b.querySelector('span').textContent = o.title;
    b.querySelector('small').textContent = o.sub;
    b.onclick = () => state.choice !== o.v && chooseTrip(o.v);
    box.appendChild(b);
  }
}

async function loadArea(loc) {
  state.start = { lat: loc.lat, lon: loc.lon, label: loc.label };
  state.end = null;
  state.shortest = null;
  state.areaLabel = loc.label ?? null;
  const targetM = (state.minutes / 60) * WALK_SPEED_KMH * 1000;
  mapBusy('Downloading streets and places from OpenStreetMap…');
  try {
    const { data } = await fetchArea(loc.lat, loc.lon, radiusForWalk(targetM), { cache: store });
    await store.set('last-area', { lat: loc.lat, lon: loc.lon, label: state.areaLabel, minutes: state.minutes });
    await store.del('last-trip');
    await prepareAndGenerate(data);
  } catch (e) {
    mapBusy();
    showError(e, "Couldn't download map data. Check your connection and try again.");
  }
}
// A longer walk may need a bigger download.
async function reloadForLength() {
  if (state.areaLabel === 'Demo town') return generate();
  return loadArea({ ...state.start, label: state.areaLabel });
}

async function prepareAndGenerate(osm) {
  state.osm = osm;
  mapBusy('Building the street network…');
  const prep = await worker.prepare(osm, { stepFree: state.prefs.has('stepFree'), avoidBusy: state.prefs.has('avoidBusy') });
  state.mapData = prep.mapData;
  if (prep.nodes < 30) {
    mapBusy();
    return mapError('Too few walkable streets here. Try somewhere more central.');
  }
  if (state.end) await planTrip();
  else await generate();
}

async function generate(seed) {
  mapBusy('Planning a route…');
  try {
    const include = ['cafe', 'park'].filter((c) => state.prefs.has(c));
    state.route = await worker.generate(state.start, { minutes: state.minutes, difficulty: state.difficulty, include, seed: seed ?? (Math.random() * 2 ** 32) >>> 0 });
    state.selected = null;
    mapBusy();
    mapError();
    renderEditor();
  } catch (e) {
    mapBusy();
    mapError(e.message);
  }
}

function renderEditor() {
  const r = state.route;
  $('map-empty').hidden = true;
  $('edit-map').hidden = false;
  $('route-panel').hidden = false;
  state.editView = drawMap($('edit-map'), state.mapData, r, 'study', { selected: state.selected });
  const p2p = r.mode === 'p2p';
  renderChoices();
  $('loop-controls').hidden = p2p;
  setTripMode(p2p ? 'p2p' : 'loop');
  $('regen').hidden = p2p && state.choice === 'shortest';
  const stopsText = r.stops.length ? ` · ${r.stops.length} stop${r.stops.length > 1 ? 's' : ''}` : '';
  $('route-summary').textContent = p2p
    ? `${fmtKm(r.lengthM)} to the finish · about ${r.estMinutes} min · ${r.turns.length} turns${stopsText}`
    : `${fmtKm(r.lengthM)} circuit · about ${r.estMinutes} min · ${r.turns.length} turns${stopsText}`;
  const list = $('stops-list');
  list.innerHTML = '';
  r.stops.forEach((s, i) => {
    const el = document.createElement('div');
    el.className = `card stop${state.selected === i ? ' sel' : ''}`;
    el.innerHTML = `<div class="n">${s.order}</div><div class="t"><b></b><span class="muted"></span></div>
      <button data-a="swap">Swap</button>${r.stops.length > 1 || p2p ? '<button data-a="remove" aria-label="Remove stop">✕</button>' : ''}`;
    el.querySelector('b').textContent = stopLabel(s);
    el.querySelector('.muted').textContent = `${fmtKm(s.crowHomeM)} from start`;
    el.onclick = (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a) return editStop(i, a);
      state.selected = state.selected === i ? null : i;
      renderEditor();
    };
    list.appendChild(el);
  });
}

async function editStop(i, action) {
  const r = state.route;
  const stops = [...r.stops];
  mapError();
  try {
    if (action === 'remove') {
      stops.splice(i, 1);
    } else {
      const cat = r.stops[i].category === 'junction' ? 'any' : r.stops[i].category;
      let alts = await worker.alternatives(r, i, cat);
      if (!alts.length) alts = await worker.alternatives(r, i, 'any');
      if (!alts.length) return mapError('No other places near that stop. Tap the map to add one instead.');
      stops[i] = alts[0];
    }
    state.route = await worker.reroute(r, stops);
    state.selected = null;
    renderEditor();
  } catch (e) {
    mapError(e.message);
  }
}

$('edit-map').addEventListener('click', async (e) => {
  if (!state.route || !state.editView) return;
  const rect = $('edit-map').getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  // Tap on a stop selects it; anywhere else adds a stop there.
  const hit = state.route.stops.findIndex((s) => {
    const [sx, sy] = state.editView.toScreen(s.lat, s.lon);
    return Math.hypot(sx - x, sy - y) < 22;
  });
  if (hit >= 0) {
    state.selected = state.selected === hit ? null : hit;
    return renderEditor();
  }
  const ll = state.editView.toLatLon(x, y);
  mapError();
  try {
    state.route = await worker.addStop(state.route, ll.lat, ll.lon);
    state.selected = null;
    renderEditor();
  } catch (err) {
    mapError(err.message);
  }
});
$('regen').onclick = () => (state.end ? chooseTrip(state.choice) : generate());
window.addEventListener('resize', () => state.route && $('s-map').classList.contains('on') && renderEditor());

async function saveWalk() {
  const id = `walk:${Date.now()}`;
  await store.set(id, { id, savedAt: Date.now(), route: state.route, mapData: state.mapData, label: state.areaLabel });
  state.walkId = id;
}
async function attachResult(key, value) {
  if (!state.walkId) return;
  const saved = await store.get(state.walkId);
  if (saved) await store.set(state.walkId, { ...saved, [key]: value, completedAt: Date.now() });
}

// ======================= Before you go =======================
let afterNotice = null;
function showNotice(practise) {
  $('notice-title').textContent = practise ? 'Practise mode · before you go' : 'Before you go';
  $('notice-text').textContent = SAFETY_NOTICE;
  $('notice-long').hidden = state.route.estMinutes < 30;
  $('gps-toggle-wrap').hidden = practise;
  $('nudge-toggle-wrap').hidden = practise || !$('gps-toggle').checked;
  $('here-toggle-wrap').hidden = practise || !$('gps-toggle').checked;
  $('ack').textContent = practise ? 'Start studying' : 'Start walking';
  afterNotice = practise ? startStudy : startWalk;
  show('s-notice');
}
$('start-walk').onclick = () => showLearn();

// ======================= Study the map, ask for more landmarks =======================
function drawLearn() {
  drawMap($('learn-map'), state.mapData, state.route, 'study');
  const n = state.route.turns.filter((t) => t.landmark).length + (state.route.extraLandmarks?.length ?? 0);
  const k = state.route.stops.length;
  const parts = [k && `${k} stop${k > 1 ? 's' : ''}`, n && `${n} landmark${n > 1 ? 's' : ''} marked ★`].filter(Boolean);
  $('learn-info').textContent = `North is up. ${parts.length ? `${parts.join(' and ')} to help you.` : 'Tap "Show more landmarks" for things to look out for.'} Take your time, then set off without the map.`;
}
function showLearn() {
  show('s-learn');
  $('more-landmarks').disabled = false;
  $('more-landmarks').textContent = 'Show more landmarks';
  requestAnimationFrame(drawLearn);
}
$('more-landmarks').onclick = async () => {
  const r = state.route;
  const have = r.extraLandmarks ?? [];
  const more = await worker.moreLandmarks(r, { count: 3, exclude: have.map((l) => l.id) });
  if (!more.length) {
    $('more-landmarks').disabled = true;
    $('more-landmarks').textContent = 'No more landmarks near this route';
    return;
  }
  state.route = { ...r, extraLandmarks: [...have, ...more] };
  drawLearn();
};
$('learn-back').onclick = () => { show('s-map'); renderEditor(); };
$('set-off').onclick = async () => { await saveWalk(); showNotice(false); };
$('practise').onclick = async () => { await saveWalk(); showNotice(true); };
$('ack').onclick = () => afterNotice();
$('gps-toggle').addEventListener('change', () => {
  $('nudge-toggle-wrap').hidden = !$('gps-toggle').checked;
  $('here-toggle-wrap').hidden = !$('gps-toggle').checked;
});
$('notice-back').onclick = () => { show('s-map'); renderEditor(); };

// ======================= Walk (default) =======================
let tracker = null;
function startWalk() {
  const w = (state.walk = { route: state.route, leg: 0, startedAt: Date.now(), hints: [], hintLevel: 0, mapChecks: [], lostUsed: false, arrivals: [], track: [], nearCount: 0, nudges: 0 });
  w.showHere = $('gps-toggle').checked && $('here-toggle').checked;
  w.offMonitor = $('gps-toggle').checked && $('nudge-toggle').checked ? createOffRouteMonitor(w.route.coords) : null;
  $('nudge-box').hidden = true;
  $('gps-status').textContent = '';
  if ($('gps-toggle').checked) {
    $('gps-status').textContent = 'Waiting for GPS…';
    tracker = startTracking({
      onFix: (f) => onFix(w, f),
      onStatus: (t) => ($('gps-status').textContent = t),
      onError: (err) => ($('gps-status').textContent = `GPS unavailable (${err.message}). Use "I've arrived" at each stop.`),
    });
  }
  showWalkLeg();
}
function onFix(w, f) {
  if (state.walk !== w) return;
  w.track.push(f);
  $('gps-status').textContent = `Recording your path · ±${Math.round(f.acc)} m`;
  const change = w.offMonitor?.update(f);
  if (change === 'off') {
    w.nudges++;
    $('nudge-box').textContent = 'You may be off the route.';
    $('nudge-box').hidden = false;
    vibrate(200);
  } else if (change === 'back') {
    $('nudge-box').hidden = true;
  }
  if (lostOpen) drawLostMap(w);
  const finalTarget = w.route.mode === 'p2p' ? w.route.end : w.leg > 0 && w.track.length > 5 ? w.route.start : null;
  const target = w.leg < w.route.stops.length ? w.route.stops[w.leg] : finalTarget;
  if (!target) return;
  w.nearCount = isAtStop(f, target) ? w.nearCount + 1 : 0;
  if (w.nearCount >= 2) arrive(true); // two fixes in a row inside the arrival radius
}
function showWalkLeg() {
  const w = state.walk;
  const r = w.route;
  const back = w.leg >= r.stops.length;
  $('walk-progress').textContent = back ? 'Last leg' : `Stop ${w.leg + 1} of ${r.stops.length}`;
  const p2p = r.mode === 'p2p';
  $('walk-target').textContent = back ? (p2p ? `The finish${state.end?.label ? ` · ${state.end.label}` : ''}` : 'Back to the start') : stopLabel(r.stops[w.leg]);
  $('walk-sub').textContent = back ? (p2p ? 'Follow the route from memory.' : 'Finish the loop.') : 'Follow the route from memory.';
  $('arrived').textContent = back ? (p2p ? "I've reached the finish" : "I'm back at the start") : "I've arrived";
  $('hint-box').hidden = true;
  w.hintLevel = 0;
  $('hint').textContent = 'Hint';
  $('hint').disabled = false;
  const help = [w.hints.length && `Hints: ${w.hints.length}`, w.mapChecks.length && `Map checks: ${w.mapChecks.length}`].filter(Boolean);
  $('help-count').textContent = help.join(' · ');
  show('s-walk');
}
function arrive(auto = false) {
  const w = state.walk;
  w.arrivals.push({ leg: w.leg, t: Date.now(), auto });
  w.nearCount = 0;
  if (w.leg >= w.route.stops.length) return finishWalk();
  w.leg++;
  showWalkLeg();
  if (auto) $('gps-status').textContent = `Arrived at stop ${w.leg}. Next one!`;
}
$('arrived').onclick = () => arrive(false);
$('end-walk').onclick = () => finishWalk();
$('hint').onclick = () => {
  const w = state.walk;
  if (w.hintLevel >= MAX_HINT_LEVEL) return;
  w.hintLevel++;
  w.hints.push({ leg: w.leg, level: w.hintLevel });
  $('hint-box').textContent = hintFor(w.route, w.leg, w.hintLevel);
  $('hint-box').hidden = false;
  $('hint').textContent = w.hintLevel < MAX_HINT_LEVEL ? 'Another hint' : 'No more hints';
  $('hint').disabled = w.hintLevel >= MAX_HINT_LEVEL;
};

let peekTimeout;
function openOverlay(title, route, { autoCloseMs, track, draw = true } = {}) {
  $('overlay-title').textContent = title;
  $('map-overlay').classList.add('on');
  $('overlay-close').hidden = !!autoCloseMs;
  if (draw) requestAnimationFrame(() => drawMap($('overlay-map'), state.mapData, route, 'study', track ? { track } : {}));
  clearTimeout(peekTimeout);
  if (autoCloseMs) peekTimeout = setTimeout(() => $('map-overlay').classList.remove('on'), autoCloseMs);
}
$('overlay-close').onclick = () => {
  $('map-overlay').classList.remove('on');
  lostOpen = false;
};
$('peek').onclick = () => {
  const w = state.walk;
  w.mapChecks.push({ leg: w.leg, t: Date.now() });
  openOverlay('Quick map check · 5 seconds', w.route, { autoCloseMs: 5000 });
  setTimeout(showWalkLeg, 5000);
};
// I'm lost: full map with the path so far and a live "you are here" dot.
let lostOpen = false;
function drawLostMap(w) {
  const last = w.showHere ? w.track.at(-1) : null;
  drawMap($('overlay-map'), state.mapData, w.route, 'study', { track: w.track.map((f) => [f.lat, f.lon]), here: last ? { lat: last.lat, lon: last.lon, acc: last.acc } : null });
}
$('lost').onclick = () => {
  const w = state.walk;
  w.lostUsed = true;
  openOverlay(w.showHere && w.track.length ? 'Full map: you are here' : 'Full map', w.route, { draw: false });
  lostOpen = true;
  requestAnimationFrame(() => drawLostMap(w));
};

async function finishWalk() {
  const w = state.walk;
  tracker?.stop();
  tracker = null;
  lostOpen = false;
  w.finishedAt = Date.now();
  w.trackAnalysis = analyseTrack(w.route, w.track);
  const sc = scoreQuickWalk(w);
  show('s-result');
  const tiles = [['Overall', sc.total], ['From memory', sc.memory], ['On route', sc.onRoutePct === null ? null : `${sc.onRoutePct}%`]];
  $('result-scores').innerHTML = '';
  for (const [label, v] of tiles) {
    const d = document.createElement('div');
    d.innerHTML = '<span class="muted"></span><b></b>';
    d.querySelector('span').textContent = label;
    d.querySelector('b').textContent = v ?? '–';
    $('result-scores').appendChild(d);
  }
  const lines = [];
  lines.push(`Hints used: ${sc.hints} · Quick map checks: ${sc.mapChecks}${sc.lostUsed ? ' · used "I\'m lost"' : ''}${w.nudges ? ` · off-route alerts: ${w.nudges}` : ''}`);
  if (sc.durationMin !== null) lines.push(`Time: ${sc.durationMin} min (planned about ${sc.plannedMin} min).`);
  if (w.trackAnalysis) {
    const ta = w.trackAnalysis;
    lines.push(`You walked ${fmtKm(ta.walkedM)} (route is ${fmtKm(w.route.lengthM)}). ${ta.detours.length ? `${ta.detours.length} time${ta.detours.length > 1 ? 's' : ''} off the route, up to ${ta.maxDeviationM} m away.` : 'You stayed on the route the whole way.'}`);
  } else {
    lines.push('No GPS path was recorded, so the score is based on hints and map checks.');
  }
  const stopsReached = w.arrivals.filter((a) => a.leg < w.route.stops.length).length;
  if (stopsReached < w.route.stops.length) lines.push(`Stops reached: ${stopsReached} of ${w.route.stops.length}.`);
  $('result-details').innerHTML = '';
  for (const l of lines) {
    const p = document.createElement('p');
    p.textContent = l;
    $('result-details').appendChild(p);
  }
  $('result-legend').hidden = !w.trackAnalysis;
  requestAnimationFrame(() =>
    drawMap($('result-map'), state.mapData, w.route, 'study', w.trackAnalysis ? { track: w.track.map((f) => [f.lat, f.lon]), offFlags: w.trackAnalysis.offFlags } : {}),
  );
  await attachResult('result', { ...sc, mode: 'walk', track: w.track.map((f) => [f.lat, f.lon]) });
}
$('result-again').onclick = () => showNotice(false);
$('result-new').onclick = () => { show('s-map'); generate(); };
$('result-practise').onclick = () => showNotice(true);

// ======================= Practise mode =======================
let studyTimer;
function startStudy() {
  show('s-study');
  requestAnimationFrame(() => drawMap($('study-map'), state.mapData, state.route, 'study'));
  let t = 60 + state.route.stops.length * 15;
  const tick = () => {
    $('study-timer').textContent = t > 0 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : 'Time!';
    if (t-- <= 0) clearInterval(studyTimer);
  };
  clearInterval(studyTimer);
  tick();
  studyTimer = setInterval(tick, 1000);
}
$('ready').onclick = () => {
  clearInterval(studyTimer);
  state.practise = { route: state.route, startedAt: Date.now(), peeks: [], lostUsed: false, pointing: [], placements: [], leg: 0 };
  showPractiseLeg();
};
function showPractiseLeg() {
  const s = state.practise;
  const r = s.route;
  const back = s.leg >= r.stops.length;
  $('pwalk-progress').textContent = back ? 'Last leg' : `Stop ${s.leg + 1} of ${r.stops.length}`;
  const p2p = r.mode === 'p2p';
  $('pwalk-target').textContent = back ? (p2p ? 'The finish' : 'Back to the start') : stopLabel(r.stops[s.leg]);
  $('pwalk-sub').textContent = back ? (p2p ? 'Walk the route from memory.' : 'Take the shortest way you can, not necessarily the route.') : 'Walk the route from memory.';
  $('parrived').textContent = back ? (p2p ? "I've reached the finish" : "I'm back at the start") : "I've arrived";
  $('ppeek-count').textContent = s.peeks.length ? `Peeks used: ${s.peeks.length}` : '';
  show('s-pwalk');
}
$('parrived').onclick = () => {
  const s = state.practise;
  if (s.leg >= s.route.stops.length) {
    // Start-to-end walks: at the finish, point back to the start before placing the stops.
    if (s.route.mode === 'p2p' && !s.pointedFromFinish) {
      s.pointedFromFinish = true;
      return startPointing();
    }
    s.finishedAt = Date.now();
    return startPlacement();
  }
  startPointing();
};
$('ppeek').onclick = () => {
  state.practise.peeks.push({ at: Date.now(), leg: state.practise.leg });
  openOverlay('Peek · 5 seconds', state.practise.route, { autoCloseMs: 5000 });
  setTimeout(showPractiseLeg, 5000);
};
$('plost').onclick = () => {
  state.practise.lostUsed = true;
  openOverlay('Full map: the route and the way back', state.practise.route);
};

let dialDeg = 0;
function drawDial() {
  const c = $('dial');
  const dpr = devicePixelRatio || 1;
  c.width = 300 * dpr;
  c.height = 300 * dpr;
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, 300, 300);
  ctx.beginPath(); ctx.arc(150, 150, 130, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = '#d9e2ec'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#616e7c'; ctx.font = 'bold 14px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([l, a]) => {
    const r = ((a - 90) * Math.PI) / 180;
    ctx.fillText(l, 150 + 112 * Math.cos(r), 150 + 112 * Math.sin(r));
  });
  const r = ((dialDeg - 90) * Math.PI) / 180;
  ctx.strokeStyle = '#2b6cb0'; ctx.lineWidth = 6; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(150, 150); ctx.lineTo(150 + 95 * Math.cos(r), 150 + 95 * Math.sin(r)); ctx.stroke();
  ctx.beginPath(); ctx.arc(150 + 95 * Math.cos(r), 150 + 95 * Math.sin(r), 10, 0, Math.PI * 2); ctx.fillStyle = '#2b6cb0'; ctx.fill();
}
function dialPointer(e) {
  const rect = $('dial').getBoundingClientRect();
  const x = e.clientX - rect.left - rect.width / 2;
  const y = e.clientY - rect.top - rect.height / 2;
  dialDeg = ((Math.atan2(y, x) * 180) / Math.PI + 90 + 360) % 360;
  drawDial();
}
$('dial').addEventListener('pointerdown', (e) => { $('dial').setPointerCapture(e.pointerId); dialPointer(e); });
$('dial').addEventListener('pointermove', (e) => { if (e.buttons) dialPointer(e); });
function startPointing() {
  dialDeg = Math.round(Math.random() * 360);
  show('s-point');
  drawDial();
}
$('point-done').onclick = () => {
  const s = state.practise;
  if (s.leg >= s.route.stops.length) {
    s.pointing.push({ stopIndex: -1, guessDeg: Math.round(dialDeg) });
    s.finishedAt = Date.now();
    return startPlacement();
  }
  s.pointing.push({ stopIndex: s.leg, guessDeg: Math.round(dialDeg) });
  s.leg++;
  showPractiseLeg();
};

let placeView;
function startPlacement() {
  show('s-place');
  state.practise.placements = [];
  requestAnimationFrame(redrawPlacement);
}
function redrawPlacement() {
  const s = state.practise;
  const n = s.placements.length;
  const total = s.route.stops.length;
  $('place-title').textContent = n < total ? `Where was stop ${n + 1}?` : 'All stops placed';
  $('place-hint').textContent = n < total ? `Tap the blank map where ${stopLabel(s.route.stops[n])} was.` : 'Check your answers or undo.';
  $('place-done').disabled = n < total;
  placeView = drawMap($('place-map'), state.mapData, s.route, 'blank', { guesses: s.placements });
}
$('place-map').addEventListener('click', (e) => {
  const s = state.practise;
  if (s.placements.length >= s.route.stops.length) return;
  const rect = $('place-map').getBoundingClientRect();
  s.placements.push(placeView.toLatLon(e.clientX - rect.left, e.clientY - rect.top));
  redrawPlacement();
});
$('place-undo').onclick = () => { state.practise.placements.pop(); redrawPlacement(); };
$('place-done').onclick = () => showReview();

async function showReview() {
  const s = state.practise;
  const sc = scoreWalk(s);
  show('s-review');
  $('scores').innerHTML = '';
  for (const [label, v] of [['Overall', sc.total], ['Mental map', sc.survey], ['Pointing home', sc.pointing], ['Map-free', sc.independence]]) {
    const d = document.createElement('div');
    d.innerHTML = '<span class="muted"></span><b></b>';
    d.querySelector('span').textContent = label;
    d.querySelector('b').textContent = v ?? '–';
    $('scores').appendChild(d);
  }
  const lines = s.route.stops.map((st, i) => {
    const p = sc.pointingErrors.find((x) => x.stopIndex === i);
    return `Stop ${i + 1}: placed ${sc.placementErrorsM[i] ?? '–'} m off${p ? `, pointed ${p.errorDeg}° off` : ''}. Shortest way home from there: ${fmtKm(st.shortestHomeM)}.`;
  });
  const fromFinish = sc.pointingErrors.find((x) => x.stopIndex === -1);
  if (fromFinish) lines.push(`From the finish: pointed ${fromFinish.errorDeg}° off the direction of the start.`);
  lines.push(`Peeks: ${sc.peeks}${sc.lostUsed ? ' · used "I\'m lost"' : ''}${sc.durationMin != null ? ` · ${sc.durationMin} min` : ''}`);
  $('review-details').innerHTML = '';
  for (const l of lines) {
    const p = document.createElement('p');
    p.textContent = l;
    $('review-details').appendChild(p);
  }
  requestAnimationFrame(() => drawMap($('review-map'), state.mapData, s.route, 'review', { guesses: s.placements }));
  await attachResult('practiseResult', sc);
}
$('again').onclick = () => { show('s-map'); renderEditor(); };

// ======================= Start-up =======================
async function listSaved() {
  const keys = (await store.keys()).filter((k) => String(k).startsWith('walk:')).sort().reverse().slice(0, 4);
  const box = $('saved');
  box.innerHTML = '';
  if (!keys.length) return;
  const h = document.createElement('div');
  h.className = 'muted';
  h.textContent = 'Saved walks (work offline)';
  box.appendChild(h);
  for (const k of keys) {
    const w = await store.get(k);
    const b = document.createElement('button');
    b.style.cssText = 'width:100%;margin-top:6px';
    b.textContent = `${w.label ? `${w.label} · ` : ''}${fmtKm(w.route.lengthM)} · ${w.route.stops.length} stops${w.result ? ` · scored ${w.result.total}` : ''}`;
    b.onclick = () => {
      state.route = w.route;
      state.mapData = w.mapData;
      state.start = { lat: w.route.start.lat, lon: w.route.start.lon };
      state.end = w.route.mode === 'p2p' ? { ...w.route.end } : null;
      state.shortest = null;
      state.choice = w.route.choice === 'distance' ? w.route.targetM : 'shortest';
      state.areaLabel = w.label;
      state.walkId = k;
      renderEditor();
    };
    box.appendChild(b);
  }
}

// Open on a map straight away: reuse the last area if we have it cached.
(async () => {
  listSaved();
  if (NATIVE) {
    $('gps-note').textContent = 'So you can see the route you actually took. Stays on this phone. Keeps recording if the screen locks, and stops when the walk ends.';
  }
  configReady.then((cfg) => {
    $('service-notice').textContent = cfg.notice ?? '';
    $('service-notice').hidden = !cfg.notice;
  });
  // Android "Share → Wayfinder" lands here with ?text= or ?url= (Web Share Target).
  const q = new URLSearchParams(location.search);
  const shared = q.get('url') || q.get('text') || q.get('title');
  if (shared) {
    $('where').value = shared;
    history.replaceState(null, '', location.pathname);
    return $('where-form').requestSubmit();
  }
  // Reopen the last trip, or the last loop area.
  const trip = await store.get('last-trip').catch(() => null);
  if (trip?.start && trip?.end) {
    $('where').value = trip.start.label ?? `${trip.start.lat.toFixed(5)}, ${trip.start.lon.toFixed(5)}`;
    $('where-end').value = trip.end.label ?? `${trip.end.lat.toFixed(5)}, ${trip.end.lon.toFixed(5)}`;
    if (trip.start.label === MY_LOCATION) state.hereLoc = trip.start;
    return loadTrip(trip);
  }
  const last = await store.get('last-area').catch(() => null);
  if (last) {
    setTripMode('loop');
    $('where').value = last.label ?? `${last.lat.toFixed(5)}, ${last.lon.toFixed(5)}`;
    state.minutes = last.minutes ?? 30;
    $('minutes').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === state.minutes));
    loadArea(last);
  }
})();

// The native apps bundle every file, so only the website needs the offline service worker.
if (!NATIVE && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});

// ======================= About, licences and privacy =======================
$('about-open').onclick = () => {
  $('about-version').textContent = `Version ${APP_VERSION}${NATIVE ? ` · ${globalThis.Capacitor.getPlatform()} app` : ' · web'}`;
  $('about').classList.add('on');
};
$('about-close').onclick = () => $('about').classList.remove('on');

