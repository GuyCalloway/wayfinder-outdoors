// Web Worker: graph build and route generation off the main thread.
// Messages in:  {id, type: 'prepare', osm, opts} | {id, type: 'generate', start, options}
//               {id, type: 'shortest', start, end} | {id, type: 'via', start, end, options}
//               {id, type: 'moreLandmarks', route, options} | {id, type: 'addStop', route, lat, lon}
//               {id, type: 'alternatives', route, index, category} | {id, type: 'reroute', route, stops}
// Messages out: {id, ok: true, result} | {id, ok: false, error}

import { prepareArea, generateLoop, rerouteStops, stopAlternatives, stopsWithAddedPoint, generateShortest, generateViaLandmarks, suggestDistances, moreLandmarks } from './generator.js';
import { slimMapData } from './render.js';

let prepared = null;

self.onmessage = (ev) => {
  const { id, type } = ev.data;
  try {
    let result;
    if (type === 'prepare') {
      prepared = prepareArea(ev.data.osm, ev.data.opts);
      result = { nodes: prepared.graph.nodes.size, candidates: prepared.candidates.length, mapData: slimMapData(prepared.graph) };
    } else if (!prepared) {
      throw new Error('Area not prepared');
    } else if (type === 'generate') {
      result = generateLoop(prepared, ev.data.start, ev.data.options);
    } else if (type === 'alternatives') {
      result = stopAlternatives(prepared, ev.data.route, ev.data.index, { category: ev.data.category });
    } else if (type === 'shortest') {
      const route = generateShortest(prepared, ev.data.start, ev.data.end);
      result = { route, suggestions: suggestDistances(route.lengthM) };
    } else if (type === 'via') {
      result = generateViaLandmarks(prepared, ev.data.start, ev.data.end, ev.data.options);
    } else if (type === 'moreLandmarks') {
      result = moreLandmarks(prepared, ev.data.route, ev.data.options);
    } else if (type === 'addStop') {
      const stops = stopsWithAddedPoint(prepared, ev.data.route, ev.data.lat, ev.data.lon);
      result = rerouteStops(prepared, ev.data.route, stops);
    } else if (type === 'reroute') {
      result = rerouteStops(prepared, ev.data.route, ev.data.stops);
    } else {
      throw new Error(`Unknown message ${type}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err.message });
  }
};
