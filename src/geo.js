// Small geodesy helpers. All distances in metres, bearings in degrees (0 = north, clockwise).

const R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearing(lat1, lon1, lat2, lon2) {
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dl = toRad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Smallest signed difference b - a in degrees, in (-180, 180]. */
export function angleDiff(a, b) {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Point at a distance and bearing from a start point (spherical). */
export function destination(lat, lon, distM, brgDeg) {
  const d = distM / R;
  const th = toRad(brgDeg);
  const p1 = toRad(lat);
  const l1 = toRad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(th));
  const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: toDeg(p2), lon: ((toDeg(l2) + 540) % 360) - 180 };
}

/** Bounding box [south, west, north, east] of a circle around a point. */
export function bboxAround(lat, lon, radiusM) {
  const dLat = toDeg(radiusM / R);
  const dLon = toDeg(radiusM / (R * Math.cos(toRad(lat))));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon];
}

/** Local equirectangular projection centred on (lat0, lon0) returning metres. */
export function makeProjection(lat0, lon0) {
  const kx = (Math.PI / 180) * R * Math.cos(toRad(lat0));
  const ky = (Math.PI / 180) * R;
  return {
    toXY: (lat, lon) => ({ x: (lon - lon0) * kx, y: (lat - lat0) * ky }),
    toLatLon: (x, y) => ({ lat: lat0 + y / ky, lon: lon0 + x / kx }),
  };
}

export function polylineLength(coords) {
  let s = 0;
  for (let i = 1; i < coords.length; i++) {
    s += haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  }
  return s;
}
