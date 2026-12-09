// Optional GPS tracking for the walk, and analysis of the path the user actually took.
// In the browser, location stops when the screen locks, so we hold a Screen Wake Lock.
// In the iOS/Android app, the native watcher keeps recording with the screen locked.

import { haversine, makeProjection } from './geo.js';
import { watchPosition as platformWatch } from './platform.js';

export const MAX_ACCURACY_M = 50; // ignore worse fixes
export const OFF_ROUTE_M = 40;

/**
 * Start tracking. Callbacks: onFix({lat, lon, acc, t}), onStatus(text), onError(err).
 * `watch` is injectable for tests. Returns { stop(), background }.
 */
export function startTracking({ onFix, onStatus = () => {}, onError = () => {}, eco = false, watch = platformWatch } = {}) {
  let wakeLock = null;
  const watcher = watch({
    eco,
    onPosition: (fix) => {
      if (fix.acc > MAX_ACCURACY_M) return onStatus(`Weak GPS signal (±${Math.round(fix.acc)} m).`);
      onFix(fix);
    },
    onError,
  });
  if (watcher.background || typeof document === 'undefined') {
    return { background: !!watcher.background, stop: () => watcher.stop() };
  }
  const acquire = async () => {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
    } catch {
      onStatus('Keep Wayfinder open: tracking pauses if the phone locks.');
    }
  };
  const onVis = () => {
    if (document.visibilityState === 'visible') acquire();
    else onStatus('Tracking paused while Wayfinder is in the background.');
  };
  document.addEventListener('visibilitychange', onVis);
  acquire();
  return {
    background: false,
    stop() {
      watcher.stop();
      document.removeEventListener('visibilitychange', onVis);
      wakeLock?.release?.().catch(() => {});
    },
  };
}

/** Distance in metres from a point to a polyline [[lat, lon], ...]. */
export function distanceToPolyline(lat, lon, coords) {
  const proj = makeProjection(lat, lon);
  let best = Infinity;
  let prev = proj.toXY(coords[0][0], coords[0][1]);
  for (let i = 1; i < coords.length; i++) {
    const cur = proj.toXY(coords[i][0], coords[i][1]);
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(prev.x * dx + prev.y * dy) / l2)) : 0;
    const d = Math.hypot(prev.x + t * dx, prev.y + t * dy);
    if (d < best) best = d;
    prev = cur;
  }
  return best;
}

/** Is a fix close enough to a stop to count as arrived? */
export function isAtStop(fix, stop) {
  const r = Math.max(25, 1.5 * (fix.acc ?? 0));
  if (haversine(fix.lat, fix.lon, stop.lat, stop.lon) <= r) return true;
  // Also accept the point where the route reaches the stop.
  return !!stop.access && haversine(fix.lat, fix.lon, stop.access.lat, stop.access.lon) <= r;
}

/**
 * Compare the walked track [{lat, lon, acc, t}] with the planned route.
 * Off-route means more than 40 m from the route for 2+ fixes in a row.
 */
export function analyseTrack(route, track) {
  if (!track || track.length < 2) return null;
  let walked = 0;
  let onLen = 0;
  let maxDev = 0;
  const devs = track.map((f) => distanceToPolyline(f.lat, f.lon, route.coords));
  const off = devs.map((d, i) => d > OFF_ROUTE_M && ((devs[i - 1] ?? 0) > OFF_ROUTE_M || (devs[i + 1] ?? 0) > OFF_ROUTE_M));
  const detours = [];
  let cur = null;
  for (let i = 0; i < track.length; i++) {
    if (i) {
      const d = haversine(track[i - 1].lat, track[i - 1].lon, track[i].lat, track[i].lon);
      walked += d;
      if (!off[i] && !off[i - 1]) onLen += d;
    }
    maxDev = Math.max(maxDev, devs[i]);
    if (off[i]) {
      if (!cur) detours.push((cur = { from: i, to: i, maxM: 0 }));
      cur.to = i;
      cur.maxM = Math.max(cur.maxM, Math.round(devs[i]));
    } else cur = null;
  }
  return {
    walkedM: Math.round(walked),
    onRoutePct: walked ? Math.round((100 * onLen) / walked) : 100,
    maxDeviationM: Math.round(maxDev),
    detours, // [{from, to, maxM}] index ranges into track
    offFlags: off,
  };
}

/**
 * Watches GPS fixes for leaving the route. update(fix) returns 'off' once when the walker has been
 * more than `offM` from the route for `fixes` fixes in a row, 'back' once when they return within
 * `backM`, and null otherwise. It never says which way to go.
 */
export function createOffRouteMonitor(coords, { offM = OFF_ROUTE_M, backM = 25, fixes = 2 } = {}) {
  let streak = 0;
  let off = false;
  return {
    get isOff() {
      return off;
    },
    update(fix) {
      // Allow for GPS error: a fix only counts as off if even its accuracy circle misses the route.
      const d = distanceToPolyline(fix.lat, fix.lon, coords) - Math.min(fix.acc ?? 0, 20);
      if (!off) {
        streak = d > offM ? streak + 1 : 0;
        if (streak >= fixes) {
          off = true;
          streak = 0;
          return 'off';
        }
      } else if (d <= backM) {
        off = false;
        return 'back';
      }
      return null;
    },
  };
}
