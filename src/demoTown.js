// Builds an Overpass-shaped JSON response for a fake town: a jittered street grid,
// a busy road without sidewalks, a private drive, a park with footpaths, and POIs.

import { mulberry32 } from './generator.js';
import { makeProjection } from './geo.js';

export function syntheticTown({ lat0 = 51.5, lon0 = -0.1, size = 21, spacing = 110, seed = 7 } = {}) {
  const rng = mulberry32(seed);
  const proj = makeProjection(lat0, lon0);
  const elements = [];
  let nid = 1;
  let wid = 1;
  const grid = [];
  const half = ((size - 1) * spacing) / 2;
  for (let i = 0; i < size; i++) {
    grid.push([]);
    for (let j = 0; j < size; j++) {
      const x = j * spacing - half + (rng() - 0.5) * 30;
      const y = i * spacing - half + (rng() - 0.5) * 30;
      const { lat, lon } = proj.toLatLon(x, y);
      const id = nid++;
      grid[i].push(id);
      elements.push({ type: 'node', id, lat, lon });
    }
  }
  // Made-up but realistic names, so the demo (and the store screenshots) read like a real town.
  const ROWS = ['Mill Lane', 'Orchard Street', 'Chapel Row', 'Bridge Street', 'Kings Road', 'Elm Grove', 'Church Lane', 'Market Street', 'Albert Road', 'Station Road',
    'Queens Walk', 'Park Lane', 'Victoria Street', 'Rose Hill', 'George Street', 'Ash Grove', 'Canal Street', 'York Road', 'Hope Street', 'Abbey Road', 'Garden Row'];
  const COLS = ['Water Lane', 'Baker Street', 'Cedar Avenue', 'Fox Lane', 'Oak Avenue', 'Pine Street', 'Wells Road', 'North Street', 'Hill Rise', 'Castle Street',
    'Union Street', 'Willow Walk', 'Rowan Avenue', 'Cross Street', 'Lime Grove', 'Forge Lane', 'Maple Avenue', 'Priory Road', 'Grove Street', 'Beech Avenue', 'Holly Lane'];
  const rowName = (i) => ROWS[i % ROWS.length];
  const colName = (j) => COLS[j % COLS.length];
  const POI_NAMES = {
    cafe: ['The Corner Café', 'Bean & Leaf', 'Copper Kettle', 'Little Bird Coffee'],
    fountain: ['Jubilee Fountain', 'Market Fountain'],
    place_of_worship: ["St Mary's Church", 'St Peter\'s Church', 'Friends Meeting House'],
    park: ['Mill Green', 'Rectory Field', 'Orchard Park'],
    artwork: ['The Iron Heron', 'Weaver Statue', 'Mosaic Wall'],
    pub: ['The Red Lion', 'The Plough', 'The Crown & Anchor', 'The Old Bell'],
    memorial: ['War Memorial', 'Clock Memorial'],
    library: ['Town Library', 'Carnegie Library'],
    bakery: ["Hobbs' Bakery", 'Rise & Shine Bakery'],
    toilets: ['Public toilets'],
  };
  let poiIndex = 0;
  const way = (nodes, tags) => elements.push({ type: 'way', id: wid++, nodes, tags });
  const mid = Math.floor(size / 2);
  // East-west streets
  for (let i = 0; i < size; i++) {
    const tags = i === mid ? { highway: 'primary', name: 'High Road', sidewalk: 'no' } : { highway: 'residential', name: rowName(i) };
    way(grid[i], tags);
  }
  // North-south streets; split some into separate segments with gaps so the grid is irregular
  for (let j = 0; j < size; j++) {
    const col = grid.map((r) => r[j]);
    if (j % 4 === 3) {
      way(col.slice(0, mid + 1), { highway: 'residential', name: colName(j) });
      way(col.slice(mid + 3), { highway: 'residential', name: colName(j) });
    } else {
      way(col, { highway: j === 2 ? 'tertiary' : 'residential', name: colName(j) });
    }
  }
  // A crossing over the busy road for footpaths
  way([grid[mid - 1][5], grid[mid][5], grid[mid + 1][5]], { highway: 'footway', footway: 'crossing' });
  // Park: diagonal footpaths in the NE block
  const pA = grid[size - 4][size - 4];
  const pB = grid[size - 2][size - 2];
  const pC = grid[size - 4][size - 2];
  const pD = grid[size - 2][size - 4];
  way([pA, grid[size - 3][size - 3], pB], { highway: 'footway' });
  way([pC, grid[size - 3][size - 3], pD], { highway: 'footway' });
  // Private drive and a foot=no path
  way([grid[2][2], grid[3][3]], { highway: 'service', access: 'private' });
  way([grid[4][4], grid[5][5]], { highway: 'path', foot: 'no' });
  // Steps
  way([grid[6][6], grid[7][7]], { highway: 'steps' });
  // An island (disconnected) footpath far away
  const isl1 = nid++;
  const isl2 = nid++;
  const far = proj.toLatLon(half + 600, half + 600);
  elements.push({ type: 'node', id: isl1, lat: far.lat, lon: far.lon }, { type: 'node', id: isl2, lat: far.lat + 0.001, lon: far.lon });
  way([isl1, isl2], { highway: 'footway' });

  // POIs scattered near intersections
  const kinds = [
    { amenity: 'cafe' }, { amenity: 'fountain' }, { amenity: 'place_of_worship' }, { leisure: 'park' }, { tourism: 'artwork' },
    { amenity: 'pub' }, { historic: 'memorial' }, { amenity: 'library' }, { shop: 'bakery' }, { amenity: 'toilets' },
  ];
  let pid = 100000;
  for (let i = 1; i < size - 1; i += 2) {
    for (let j = 1; j < size - 1; j += 2) {
      if (rng() < 0.45) continue;
      const k = kinds[Math.floor(rng() * kinds.length)];
      const base = elements.find((e) => e.id === grid[i][j]);
      const tags = { ...k };
      if (rng() < 0.7) {
        const names = POI_NAMES[Object.values(k)[0]];
        tags.name = names[poiIndex++ % names.length];
      }
      elements.push({ type: 'node', id: pid++, lat: base.lat + 0.00008, lon: base.lon + 0.00008, tags });
    }
  }
  // A park polygon (area) with geometry
  const corners = [pA, pC, pB, pD, pA].map((id) => elements.find((e) => e.id === id));
  elements.push({ type: 'way', id: wid++, tags: { leisure: 'park', name: 'Victoria Gardens' }, geometry: corners.map((c) => ({ lat: c.lat, lon: c.lon })) });
  return { version: 0.6, elements, center: { lat: lat0, lon: lon0 }, grid };
}
