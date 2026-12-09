#!/usr/bin/env node
/*
 * Build the single hexagonal lattice and its country/continent cell pools.
 *
 * Inputs: Natural Earth v5.1.2 ne_50m_admin_0_countries and
 * ne_50m_populated_places_simple GeoJSON. Commercial shipping support is a
 * compact derivative of the World Bank/IMF AIS raster bundled in scripts/data.
 * SHA-256 (countries): 3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb
 * SHA-256 (places): 8e70756b39fae9bcdc1e332bfc510c024c5edd3a13203ffd20092ee37b61d978
 * Source: https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2
 */
import fs from 'node:fs';
import crypto from 'node:crypto';

const [countriesInput, placesInput, output = 'geometry/network-geometry.js'] =
  process.argv.slice(2);
if (!countriesInput || !placesInput) {
  console.error('Usage: node scripts/build-network-geometry.mjs ' +
    '<natural-earth-countries.geojson> <natural-earth-populated-places.geojson> [output.js]');
  process.exit(2);
}

const EXPECTED_COUNTRIES_SHA = '3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb';
const EXPECTED_PLACES_SHA = '8e70756b39fae9bcdc1e332bfc510c024c5edd3a13203ffd20092ee37b61d978';
const EXPECTED_SHIPPING_SHA = '0cfdce41d9934982bbc8f16bd92ce7545cc088839327cbaa9b0ed1469dda31e8';
function readSource(input, expectedSha, label) {
  const blob = fs.readFileSync(input);
  const sha = crypto.createHash('sha256').update(blob).digest('hex');
  if (sha !== expectedSha) throw new Error(`Unexpected Natural Earth ${label} SHA-256: ${sha}`);
  return JSON.parse(blob.toString('utf8'));
}
const source = readSource(countriesInput, EXPECTED_COUNTRIES_SHA, 'countries');
const placesSource = readSource(placesInput, EXPECTED_PLACES_SHA, 'populated places');
const shippingSource = JSON.parse(fs.readFileSync(new URL(
  './commercial-shipping-hex-support.json', import.meta.url), 'utf8'));
if (!source || source.type !== 'FeatureCollection' || !Array.isArray(source.features)) {
  throw new Error('Invalid Natural Earth countries FeatureCollection');
}
if (!placesSource || placesSource.type !== 'FeatureCollection' ||
    !Array.isArray(placesSource.features)) {
  throw new Error('Invalid Natural Earth populated places FeatureCollection');
}
if (!shippingSource || shippingSource.format !== 1 ||
    shippingSource.source_sha256 !== EXPECTED_SHIPPING_SHA ||
    !shippingSource.samples || typeof shippingSource.samples !== 'object') {
  throw new Error('Invalid World Bank commercial-shipping support data');
}

const WIDTH = 1000;
const HEIGHT = 440;
// Pointy-top regular hexagons on one screen-space triangular lattice. Keep
// centres unrounded: rounding projected lon/lat breaks the regular gaps.
const PITCH = 6.25;
const ROW_STEP = PITCH * Math.sqrt(3) / 2;
const RADIUS = 3.05;
const ORIGIN = [PITCH / 2, PITCH / 2];
const MIN_COMPONENT_AREA = 0.05;
const MIN_PLACE_POPULATION = 100000;
const POPULATION_RADIUS = 18;
const POPULATION_RADIUS_SQUARED = POPULATION_RADIUS * POPULATION_RADIUS;
const POPULATION_DECAY_SQUARED = 45;
const OCEAN_CELL_COUNT = 700;
const OCEAN_LAND_CLEARANCE_SQUARED = (PITCH * 1.7) ** 2;
const CONTINENTS = new Map([
  ['North America', 'NORTH_AMERICA'], ['Europe', 'EUROPE'], ['Asia', 'ASIA'],
  ['South America', 'SOUTH_AMERICA'], ['Africa', 'AFRICA'], ['Oceania', 'OCEANIA']
]);
// Natural Earth puts these inhabited islands in "Seven seas (open ocean)".
// Keep them on the map and give their ISO country pools a geographic region.
const ISLAND_CONTINENTS = new Map([
  ['MV', 'ASIA'], ['IO', 'ASIA'], ['MU', 'AFRICA'], ['SC', 'AFRICA'], ['SH', 'AFRICA']
]);
// These landlocked countries can fall wholly between this grid's centres.
// Only they may reserve a neighbouring land cell; islands always use a free
// ocean cell, even when their immediate ring is occupied by other islands.
const LANDLOCKED_FALLBACKS = new Set([
  'AD', 'AM', 'BI', 'BT', 'LI', 'LS', 'LU', 'SM', 'SZ', 'VA', 'XK'
]);
// Country declarations use Natural Earth's own label point. Continent-only
// declarations use a separate population-informed pool built around real
// towns and cities, rather than being scattered across empty land.
const project = (lon, lat) => [
  (lon + 180) / 360 * WIDTH,
  (90 - lat) / 180 * HEIGHT
];

function visualDistance(point, anchor) {
  const projected = project(anchor[0], anchor[1]);
  const directX = Math.abs(point[0] - projected[0]);
  const dx = Math.min(directX, WIDTH - directX);
  const dy = point[1] - projected[1];
  return dx * dx + dy * dy;
}

function sortFromAnchor(points, anchor) {
  return points.slice().sort((a, b) =>
    visualDistance(a, anchor) - visualDistance(b, anchor) ||
    a[1] - b[1] || a[0] - b[0]);
}

function pointDistance(a, b) {
  const directX = Math.abs(a[0] - b[0]);
  const dx = Math.min(directX, WIDTH - directX);
  const dy = a[1] - b[1];
  return dx * dx + dy * dy;
}

function stableScore(point, salt) {
  const value = `${salt}:${point[0]},${point[1]}`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function populationOrder(entries, salt) {
  return entries.slice().sort((a, b) => {
    // A deterministic exponential-race key gives populous areas more places
    // in every prefix without hard-coding countries or moving points between
    // rebuilds of the same source data.
    const unitA = (stableScore(a.point, salt) + 1) / 4294967297;
    const unitB = (stableScore(b.point, salt) + 1) / 4294967297;
    const keyA = -Math.log(unitA) / a.support;
    const keyB = -Math.log(unitB) / b.support;
    return keyA - keyB || a.point[1] - b.point[1] || a.point[0] - b.point[0];
  }).map(entry => entry.point);
}

function codeFor(feature) {
  const p = feature.properties || {};
  // POSTAL is not an ISO code: Northern Cyprus -> CN, Siachen -> SG and
  // Somaliland -> SL would silently pollute three unrelated country pools.
  // No-ISO features retain their silhouette but cannot place country reports.
  return [p.ISO_A2_EH, p.ISO_A2]
    .find(value => typeof value === 'string' && /^[A-Z]{2}$/.test(value)) || null;
}

function ringContains(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = Number(ring[i][0]);
    const xj = Number(ring[j][0]);
    const yi = Number(ring[i][1]);
    const yj = Number(ring[j][1]);
    if (((yi > lat) !== (yj > lat)) &&
        lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygonContains(polygon, lon, lat) {
  if (!Array.isArray(polygon) || !polygon.length || !ringContains(polygon[0], lon, lat)) return false;
  for (let index = 1; index < polygon.length; index += 1) {
    if (ringContains(polygon[index], lon, lat)) return false;
  }
  return true;
}

function geometryContains(geometry, lon, lat) {
  if (!geometry) return false;
  if (geometry.type === 'Polygon') return polygonContains(geometry.coordinates, lon, lat);
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.some(polygon => polygonContains(polygon, lon, lat));
  }
  return false;
}

function polygonArea(polygon) {
  const ring = polygon?.[0];
  if (!Array.isArray(ring) || ring.length < 3) return 0;
  let area = 0;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    area += Number(ring[previous][0]) * Number(ring[index][1]) -
      Number(ring[index][0]) * Number(ring[previous][1]);
  }
  return Math.abs(area) / 2;
}

function representativePoint(polygon) {
  const ring = polygon?.[0];
  if (!Array.isArray(ring) || !ring.length) return null;
  const xs = ring.map(point => Number(point[0]));
  const ys = ring.map(point => Number(point[1]));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const candidates = [];
  for (let y = 0; y <= 12; y += 1) {
    for (let x = 0; x <= 12; x += 1) {
      const lon = minX + (maxX - minX) * (x + 0.5) / 13;
      const lat = minY + (maxY - minY) * (y + 0.5) / 13;
      candidates.push([lon, lat]);
    }
  }
  const centre = [(minX + maxX) / 2, (minY + maxY) / 2];
  candidates.sort((a, b) =>
    (a[0] - centre[0]) ** 2 + (a[1] - centre[1]) ** 2 -
    ((b[0] - centre[0]) ** 2 + (b[1] - centre[1]) ** 2));
  return candidates.find(point => polygonContains(polygon, point[0], point[1])) || null;
}

const unproject = point => [
  point[0] / WIDTH * 360 - 180,
  90 - point[1] / HEIGHT * 180
];

const features = source.features.map(feature => ({
  feature,
  code: codeFor(feature),
  continent: CONTINENTS.get(feature.properties?.CONTINENT) ||
    ISLAND_CONTINENTS.get(codeFor(feature)) || null
})).filter(item => item.continent && item.feature.geometry);

const countryPoints = new Map();
const countryContinents = new Map();
const countryAnchors = new Map();
const countryPopulations = new Map();
for (const item of features) {
  if (!item.code) continue;
  if (!countryPoints.has(item.code)) countryPoints.set(item.code, []);
  countryContinents.set(item.code, item.continent);
  const p = item.feature.properties || {};
  const population = Number(p.POP_EST);
  if (Number.isFinite(population) && population > (countryPopulations.get(item.code) || 0)) {
    countryPopulations.set(item.code, population);
  }
  const anchor = (Number.isFinite(p.LABEL_X) && Number.isFinite(p.LABEL_Y)
      ? [p.LABEL_X, p.LABEL_Y] : null);
  if (anchor && !countryAnchors.has(item.code)) countryAnchors.set(item.code, anchor);
}

const lattice = [];
const occupied = new Map();
const cellKey = cell => `${cell.column},${cell.row}`;
for (let row = 0; ORIGIN[1] + row * ROW_STEP + RADIUS <= HEIGHT; row += 1) {
  for (let column = 0; ; column += 1) {
    const point = [ORIGIN[0] + (column + (row % 2) / 2) * PITCH,
      ORIGIN[1] + row * ROW_STEP];
    if (point[0] + RADIUS * Math.sqrt(3) / 2 > WIDTH) break;
    const [lon, lat] = unproject(point);
    const cell = { column, row, point, code: null, reserved: false };
    lattice.push(cell);
    const match = features.find(item => geometryContains(item.feature.geometry, lon, lat));
    if (match) {
      cell.code = match.code;
      occupied.set(cellKey(cell), cell);
    }
  }
}

function nearestCells(anchor, reach = 1.25) {
  return lattice.map(cell => ({ cell, distance: visualDistance(cell.point, anchor) }))
    .filter(item => item.distance <= (PITCH * reach) ** 2)
    .sort((a, b) => a.distance - b.distance ||
      a.cell.row - b.cell.row || a.cell.column - b.cell.column)
    .map(item => item.cell);
}

function reserveCell(item, anchor, component, countryFallback = false) {
  const candidates = nearestCells(anchor);
  // Islands snap to nearby unoccupied ocean lattice cells, never to a
  // mainland cell or to an arbitrary off-grid point. At this scale some
  // adjacent small islands necessarily share the same visible cluster.
  let cell = candidates.find(candidate => !occupied.has(cellKey(candidate)));
  if (!cell && countryFallback && LANDLOCKED_FALLBACKS.has(item.code)) {
    // A landlocked microstate can lie wholly between grid centres. Reserve
    // its closest non-reserved cell locally instead of moving it to the sea.
    const counts = new Map();
    for (const current of occupied.values()) {
      counts.set(current.code, (counts.get(current.code) || 0) + 1);
    }
    cell = candidates.find(candidate => !candidate.reserved &&
      (counts.get(candidate.code) || 0) > 1);
  }
  if (!cell && countryFallback) {
    // Closely spaced Caribbean micro-territories can exhaust the immediate
    // ring. Keep each in its archipelago, within two pitches, on a free cell.
    cell = nearestCells(anchor, 2)
      .find(candidate => !occupied.has(cellKey(candidate)));
  }
  if (!cell) return false;
  cell.code = item.code;
  cell.reserved = true;
  cell.component = component;
  occupied.set(cellKey(cell), cell);
  return true;
}

// Countries below this display resolution still get one local cell. Use an
// interior point of their largest component; some cartographic label points
// are offshore and would move a small island away from its actual position.
// Reserve these first so optional island components cannot exhaust the
// nearby free cells of a small sovereign country.
for (const item of features) {
  if (!item.code || [...occupied.values()].some(cell => cell.code === item.code)) continue;
  const polygons = item.feature.geometry.type === 'Polygon'
    ? [item.feature.geometry.coordinates] : item.feature.geometry.coordinates;
  const largest = polygons.slice().sort((a, b) => polygonArea(b) - polygonArea(a))[0];
  const representative = representativePoint(largest);
  if (!representative || !reserveCell(item, representative, largest, true)) {
    throw new Error(`No local lattice cell available for ${item.code}`);
  }
}

// Preserve meaningful detached components, including the Canaries,
// Balearics, Madeira, Corsica and Hawaii, on the SAME global lattice.
for (const item of features) {
  const polygons = item.feature.geometry.type === 'Polygon'
    ? [item.feature.geometry.coordinates]
    : item.feature.geometry.coordinates;
  for (const polygon of polygons) {
    if (polygonArea(polygon) < MIN_COMPONENT_AREA) continue;
    const covered = [...occupied.values()].some(cell => {
      if (cell.component === polygon) return true;
      if (cell.code !== item.code) return false;
      const [lon, lat] = unproject(cell.point);
      return polygonContains(polygon, lon, lat);
    });
    if (covered) continue;
    const representative = representativePoint(polygon);
    if (representative) reserveCell(item, representative, polygon);
  }
}

function oceanBasin([lon, lat]) {
  // Keep illustrative unknown-location markers in recognisable open-ocean
  // regions. Closed seas, large lakes, polar water and the map seam are
  // deliberately excluded.
  if (lat >= 5 && lat <= 62) {
    if (lon >= 115 || lon <= -95) return 'NORTH_PACIFIC';
    if (lon >= -70 && lon <= -10) return 'NORTH_ATLANTIC';
  }
  if (lat >= -50 && lat < 5) {
    if (lon >= 120 || lon <= -70) return 'SOUTH_PACIFIC';
    if (lon >= -60 && lon <= 20) return 'SOUTH_ATLANTIC';
    if (lon >= 25 && lon < 120) return 'INDIAN';
  }
  return null;
}

function shippingOrder(entries) {
  return entries.slice().sort((a, b) => {
    // Deterministic weighted sampling without replacement. Every prefix is
    // driven by commercial AIS activity while retaining lower-volume routes.
    const unitA = (stableScore(a.point, 'commercial-shipping') + 1) / 4294967297;
    const unitB = (stableScore(b.point, 'commercial-shipping') + 1) / 4294967297;
    const keyA = -Math.log(unitA) / a.support;
    const keyB = -Math.log(unitB) / b.support;
    return keyA - keyB || a.point[1] - b.point[1] || a.point[0] - b.point[0];
  }).map(entry => entry.point);
}

const landPoints = [...occupied.values()].map(cell => cell.point);
const oceanCandidates = [];
for (const cell of lattice) {
  if (occupied.has(cellKey(cell))) continue;
  const basin = oceanBasin(unproject(cell.point));
  if (!basin || landPoints.some(point =>
    pointDistance(cell.point, point) < OCEAN_LAND_CLEARANCE_SQUARED)) continue;
  const support = Number(shippingSource.samples[cellKey(cell)]);
  if (!Number.isFinite(support) || support < 0) {
    throw new Error(`Missing commercial-shipping support for ocean cell ${cellKey(cell)}`);
  }
  if (support > 0) oceanCandidates.push({ point: cell.point, support });
}
if (oceanCandidates.length < OCEAN_CELL_COUNT) {
  throw new Error('Not enough AIS-supported open-ocean lattice cells');
}
const oceanPoints = shippingOrder(oceanCandidates).slice(0, OCEAN_CELL_COUNT);

// The master set is ordered geometrically; all pools below contain only IDs
// into this set. There is never a second source of rendering coordinates.
const oceanPointKeys = new Set(oceanPoints.map(point => point.join(',')));
const oceanCells = lattice.filter(cell => oceanPointKeys.has(cell.point.join(',')));
const cells = [...occupied.values(), ...oceanCells].sort((a, b) =>
  a.row - b.row || a.column - b.column);
const pointIds = new Map(cells.map((cell, index) => [cell.point, index]));
for (const cell of cells) {
  if (cell.code) countryPoints.get(cell.code).push(cell.point);
}
const references = points => points.map(point => pointIds.get(point)).join(',');

const countrySorted = new Map();
const countries = {};
for (const code of [...countryPoints.keys()].sort()) {
  const unique = [...new Map(countryPoints.get(code).map(point => [point.join(','), point])).values()];
  const anchor = countryAnchors.get(code);
  const sorted = anchor ? sortFromAnchor(unique, anchor) :
    unique.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  if (!sorted.length) continue;
  countrySorted.set(code, sorted);
  countries[code] = [countryContinents.get(code), references(sorted)];
}

function displayContinent(code, point, fallback) {
  if (code !== 'RU') return fallback;
  const lon = point[0] / WIDTH * 360 - 180;
  // Natural Earth classifies all of Russia as Europe. Split its cell pool at
  // the Urals so European continent-only reports cannot fill Siberia, while
  // Asian reports can still use the Asian land mass.
  return lon >= 19 && lon < 60 ? 'EUROPE' : 'ASIA';
}

const populatedPlaces = new Map();
for (const feature of placesSource.features) {
  const properties = feature?.properties || {};
  const rawCode = properties.iso_a2;
  const population = Number(properties.pop_max);
  const coordinates = feature?.geometry?.type === 'Point' ? feature.geometry.coordinates : null;
  if (typeof rawCode !== 'string' || !/^[A-Za-z]{2}$/.test(rawCode) ||
      !Number.isFinite(population) || population < MIN_PLACE_POPULATION ||
      !Array.isArray(coordinates) || coordinates.length < 2 ||
      !coordinates.slice(0, 2).every(Number.isFinite)) continue;
  const code = rawCode.toUpperCase();
  if (!countrySorted.has(code)) continue;
  const point = project(coordinates[0], coordinates[1]);
  const continent = displayContinent(code, point, countryContinents.get(code));
  if (!populatedPlaces.has(code)) populatedPlaces.set(code, []);
  populatedPlaces.get(code).push({ point, population, continent });
}

function populationSupport(point, places) {
  let support = 0;
  for (const place of places) {
    const distance = pointDistance(point, place.point);
    if (distance > POPULATION_RADIUS_SQUARED) continue;
    support += place.population * Math.exp(-distance / POPULATION_DECAY_SQUARED);
  }
  return support;
}

function interleaveRegions(regions) {
  const active = regions.map(region => ({ ...region, used: 0 }));
  const ordered = [];
  const seen = new Set();
  while (active.some(region => region.used < region.points.length)) {
    let best = null;
    for (const region of active) {
      if (region.used >= region.points.length) continue;
      // Sainte-Lague-style priorities preserve population proportions while
      // avoiding a visually implausible all-in-one-country opening prefix.
      const priority = (region.used + 0.5) / region.population;
      if (!best || priority < best.priority ||
          (priority === best.priority && region.key.localeCompare(best.region.key) < 0)) {
        best = { region, priority };
      }
    }
    const point = best.region.points[best.region.used];
    best.region.used += 1;
    const key = point.join(',');
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(point);
    }
  }
  return ordered;
}

const continentRegions = new Map(
  [...new Set(CONTINENTS.values())].map(key => [key, []]));
for (const [code, points] of countrySorted) {
  const fallback = countryContinents.get(code);
  const places = populatedPlaces.get(code) || [];
  const placePopulation = places.reduce((sum, place) => sum + place.population, 0);
  for (const continent of continentRegions.keys()) {
    const regionalPlaces = places.filter(place => place.continent === continent);
    if (!regionalPlaces.length) continue;
    const entries = points.filter(point => displayContinent(code, point, fallback) === continent)
      .map(point => ({ point, support: populationSupport(point, regionalPlaces) }))
      .filter(entry => entry.support > 0);
    if (!entries.length) continue;
    const share = code === 'RU' && placePopulation > 0
      ? regionalPlaces.reduce((sum, place) => sum + place.population, 0) / placePopulation
      : 1;
    const population = (countryPopulations.get(code) || placePopulation) * share;
    continentRegions.get(continent).push({
      key: `${code}:${continent}`,
      population,
      points: populationOrder(entries, `${continent}:${code}`)
    });
  }
}
const continents = {};
for (const [key, regions] of continentRegions) {
  const sorted = interleaveRegions(regions);
  if (!sorted.length) throw new Error(`Natural Earth populated pool is empty for ${key}`);
  continents[key] = references(sorted);
}
// Machines that did not declare even a continent float in a separate stable
// open-ocean pool informed by commercial shipping density. This is
// display-only and never becomes an inferred location claim.
const ocean = references(oceanPoints);

const payload = {
  format: 4,
  source: 'Natural Earth v5.1.2 countries and populated places · World Bank/IMF commercial AIS density',
  viewBox: [WIDTH, HEIGHT],
  lattice: { pitch: PITCH, radius: RADIUS, origin: ORIGIN },
  cells: cells.map(cell => cellKey(cell)).join(';'),
  countries,
  continents,
  ocean
};
const contents = `/* Generated by scripts/build-network-geometry.mjs. Natural Earth public domain; World Bank data CC BY 4.0. */\n` +
  `export const NETWORK_GEOMETRY = ${JSON.stringify(payload)};\n`;
fs.writeFileSync(output, contents);

const pointCount = Object.values(countries).reduce((sum, item) =>
  sum + item[1].split(',').filter(Boolean).length, 0);
console.log(`Hex map: ${cells.length} master cells, ${Object.keys(countries).length} countries, ${pointCount} country cells, ` +
  `${Object.keys(continents).length} population-informed continent pools (` +
  Object.entries(continents).map(([key, value]) =>
    `${key} ${value.split(',').filter(Boolean).length}`).join(', ') + `), ocean ${ocean.split(',').length}`);
