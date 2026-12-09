// Scoring for an outdoor walk, mapped onto existing Wayfinder drill dimensions.

import { haversine, angleDiff } from './geo.js';

/** Absolute pointing error in degrees for a dial answer (0 = north, clockwise). */
export function pointingError(guessDeg, trueDeg) {
  return Math.abs(angleDiff(guessDeg, trueDeg));
}

/** Metres between a placed guess and the true stop. */
export function placementError(guess, stop) {
  return guess ? haversine(guess.lat, guess.lon, stop.lat, stop.lon) : null;
}

// Index -1 means "pointing back to the start from the finish" (start-to-end walks).
const pointTarget = (route, i) => (i === -1 ? route.end : route.stops[i]);

const clamp01 = (x) => Math.max(0, Math.min(1, x));

/**
 * session: { route, pointing: [{stopIndex, guessDeg}], placements: [{lat,lon}|null],
 *            peeks: [{at, ms}], lostUsed: boolean, startedAt, finishedAt }
 */
export function scoreWalk(session) {
  const { route } = session;
  const point = (session.pointing ?? []).map((p) => ({
    ...p,
    trueDeg: pointTarget(route, p.stopIndex).bearingHome,
    errorDeg: Math.round(pointingError(p.guessDeg, pointTarget(route, p.stopIndex).bearingHome)),
  }));
  const place = route.stops.map((s, i) => {
    const e = placementError(session.placements?.[i], s);
    return e === null ? null : Math.round(e);
  });
  const scale = Math.max(150, route.lengthM / 8); // generous on long walks
  const placeVals = place.filter((v) => v !== null);
  const meanPlace = placeVals.length ? placeVals.reduce((a, b) => a + b, 0) / placeVals.length : null;
  const meanPoint = point.length ? point.reduce((a, b) => a + b.errorDeg, 0) / point.length : null;

  // Component scores 0..100
  const survey = meanPlace === null ? null : Math.round(100 * clamp01(1 - meanPlace / scale));
  const pointing = meanPoint === null ? null : Math.round(100 * clamp01(1 - meanPoint / 90));
  const peekCount = session.peeks?.length ?? 0;
  const independence = Math.round(100 * clamp01(1 - peekCount * 0.15 - (session.lostUsed ? 0.4 : 0)));
  const parts = [survey, pointing, independence].filter((v) => v !== null);
  const total = Math.round(parts.reduce((a, b) => a + b, 0) / parts.length);
  return {
    total,
    survey,
    pointing,
    independence,
    peeks: peekCount,
    lostUsed: !!session.lostUsed,
    placementErrorsM: place,
    pointingErrors: point,
    durationMin: session.finishedAt && session.startedAt ? Math.round((session.finishedAt - session.startedAt) / 60000) : null,
  };
}

/**
 * Score for the default walk (not Practise mode).
 * session: { route, hints: [{leg, level}], mapChecks: [{leg}], lostUsed, arrivals: [{leg, t, auto}],
 *            startedAt, finishedAt, trackAnalysis (from analyseTrack) | null }
 * With a GPS track, staying on the route is half the score. Without one, the score comes from hints and map checks.
 */
export function scoreQuickWalk(session) {
  const hints = session.hints?.length ?? 0;
  const checks = session.mapChecks?.length ?? 0;
  const memory = Math.round(100 * clamp01(1 - hints * 0.08 - checks * 0.12 - (session.lostUsed ? 0.35 : 0)));
  const ta = session.trackAnalysis;
  const onRoute = ta ? ta.onRoutePct : null;
  const total = onRoute === null ? memory : Math.round(0.5 * memory + 0.5 * onRoute);
  const mins = session.finishedAt != null && session.startedAt != null ? (session.finishedAt - session.startedAt) / 60000 : null;
  return {
    total,
    memory,
    onRoutePct: onRoute,
    hints,
    mapChecks: checks,
    lostUsed: !!session.lostUsed,
    walkedM: ta?.walkedM ?? null,
    detours: ta?.detours.length ?? null,
    maxDeviationM: ta?.maxDeviationM ?? null,
    durationMin: mins === null ? null : Math.round(mins),
    plannedMin: session.route.estMinutes,
  };
}
