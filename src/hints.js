// Hints for the walk. Each step reveals a bit more; every hint used is counted in the score.
// Level 1: which street the next stop is on. Level 2: how many turns and the first one's landmark.
// Level 3: the first turn's direction.

export function hintFor(route, legIndex, level) {
  const back = legIndex >= route.stops.length;
  const finish = route.end ?? route.start;
  const target = back ? finish : route.stops[legIndex];
  const leg = route.legs[legIndex];
  if (!leg) return null;
  const legNodes = new Set(leg.nodes.slice(1, -1));
  const turns = route.turns.filter((t) => legNodes.has(t.nodeId));
  const what = back ? (route.mode === 'p2p' ? 'The finish' : 'The start') : 'This stop';
  if (level === 1) {
    const street = target.street ?? null;
    const dist = leg.lengthM >= 1000 ? `${(leg.lengthM / 1000).toFixed(1)} km` : `${Math.round(leg.lengthM / 10) * 10} m`;
    return `${what} is about ${dist} away along the route${street ? `, on ${street}` : ''}.`;
  }
  if (level === 2) {
    if (!turns.length) return 'No turns on this leg: keep going straight.';
    const lm = turns.find((t) => t.landmark)?.landmark;
    return `This leg has ${turns.length} turn${turns.length > 1 ? 's' : ''}.${lm ? ` One is by ${lm.name ?? `a ${lm.category}`}.` : ''}`;
  }
  if (!turns.length) return 'No turns on this leg: keep going straight.';
  return `First turn: ${turns[0].dir}.${turns.length > 1 ? ` Then ${turns.slice(1, 3).map((t) => t.dir).join(', then ')}.` : ''}`;
}

export const MAX_HINT_LEVEL = 3;
