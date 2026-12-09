// Public entry for the outdoor-walks module. Import lazily from the host app:
//   const outdoor = await import('./outdoor/index.js');

export { parseLocationInput, explainUnsupported, decodeOsmShortlink, encodeOsmShortlink } from './linkParser.js';
export { fetchArea, overpassPost, MapDataError, radiusForWalk, buildOverpassQuery, areaKey, areaForTrip, MAX_TRIP_M } from './overpass.js';
export { geocode, resolveOsmObject } from './geocode.js';
export { openStore } from './storage.js';
export { drawMap, makeView, slimMapData } from './render.js';
export { scoreWalk, scoreQuickWalk, pointingError, placementError } from './scoring.js';
export { WALK_SPEED_KMH, DIFFICULTY, suggestDistances } from './generator.js';
export { startTracking, analyseTrack, isAtStop, distanceToPolyline, createOffRouteMonitor } from './tracking.js';
export { hintFor, MAX_HINT_LEVEL } from './hints.js';

/** Promise wrapper around the routing worker. */
export function createRoutingWorker(url = new URL('./worker.js', import.meta.url)) {
  const worker = new Worker(url, { type: 'module' });
  let seq = 0;
  const pending = new Map();
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    data.ok ? p.resolve(data.result) : p.reject(new Error(data.error));
  };
  const call = (type, payload) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, type, ...payload });
    });
  return {
    prepare: (osm, opts) => call('prepare', { osm, opts }),
    generate: (start, options) => call('generate', { start, options }),
    alternatives: (route, index, category) => call('alternatives', { route, index, category }),
    reroute: (route, stops) => call('reroute', { route, stops }),
    addStop: (route, lat, lon) => call('addStop', { route, lat, lon }),
    shortest: (start, end) => call('shortest', { start, end }),
    via: (start, end, options) => call('via', { start, end, options }),
    moreLandmarks: (route, options) => call('moreLandmarks', { route, options }),
    terminate: () => worker.terminate(),
  };
}

export const SAFETY_NOTICE =
  "Routes are generated from community map data and may be inaccurate. Obey traffic signals, stay aware of your surroundings, don't walk while looking at your phone, and you can always open the map.";
