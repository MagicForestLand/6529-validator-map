/* Reusable 6529 validator network map.
 * One hexagonal lattice is generated from Natural Earth 1:50m polygons.
 * Locations are self-reported; no IP-derived location is used.
 */
import { NETWORK_GEOMETRY } from '../geometry/network-geometry.js';
import { mapTemplate } from './template.js';

export function createValidatorMap(root, options = {}) {
  if (!(root instanceof Element)) throw new TypeError('A map root element is required');
  const displayOption = (name, value, maximum) => {
    if (value === undefined) return null;
    if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
        value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new TypeError(`${name} must be a printable string of at most ${maximum} characters`);
    }
    return value;
  };
  const heading = displayOption('heading', options.heading, 96);
  const kicker = displayOption('kicker', options.kicker, 72);
  const { prefix, html } = mapTemplate();
  root.innerHTML = html;
  const doc = root.ownerDocument;

  const NS = 'http://www.w3.org/2000/svg';
  const SOURCE = options.dataUrl || './network-map.json';
  const MAX_AGE_MS = options.maxAgeMs ?? 15 * 60 * 1000;
  const fetchImpl = options.fetch || globalThis.fetch?.bind(globalThis);
  const validatorLabel = options.validatorLabel;
  if (validatorLabel !== undefined &&
      (typeof validatorLabel !== 'string' || !validatorLabel.trim() ||
       validatorLabel.length > 64 || /[\u0000-\u001f\u007f]/.test(validatorLabel))) {
    throw new TypeError('validatorLabel must be a printable string of at most 64 characters');
  }
  const TIMELINE_STEPS_PER_DAY = 1;
  const TIMELINE_PLAY_INCREMENT = 1;
  const ORDER = ['NORTH_AMERICA', 'EUROPE', 'ASIA', 'SOUTH_AMERICA', 'AFRICA', 'OCEANIA'];
  const DENSITY_COLORS = [
    { min: 10, color: 'var(--map-bead-high)' },
    { min: 5, color: 'var(--map-bead-medium)' },
    { min: 2, color: 'var(--map-bead-low)' },
    { min: 1, color: 'var(--map-bead-one)' }
  ];
  const state = {
    data: null, mode: 'validators', cells: null, viewport: null,
    interactionReady: false, scale: 1, translateX: 0, translateY: 0, drag: null,
    hoveredCell: null, lastTap: null, timelineIndex: null, timelineTimer: null,
    canonicalLayouts: new Map()
  };
  let destroyed = false;
  const regionNames = typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;

  const byId = (id) => root.querySelector(`#${prefix}${id}`);
  if (heading) byId('network-map-title').textContent = heading;
  if (kicker) byId('network-map-kicker').textContent = kicker;
  const safeInt = (value) => Number.isSafeInteger(value) && value >= 0;
  const fmt = (value) => Number(value).toLocaleString('en-GB');
  const fmtCompact = (value) => new Intl.NumberFormat('en-GB', {
    notation: 'compact', maximumFractionDigits: 1
  }).format(value);
  const pct = (part, total) => total > 0 ? (100 * part / total).toFixed(1) + '%' : '—';
  const metricPct = (basisPoints) => Number.isInteger(basisPoints)
    ? (basisPoints / 100).toFixed(basisPoints % 100 === 0 ? 0 : 1) + '%' : '—';
  const metricRange = (metric) => {
    const readings = metric.countries.flatMap(item => item.readings)
      .concat(metric.continents.flatMap(item => item.readings), metric.unknown.readings,
        metric.home ? [metric.home.reading] : []);
    const values = readings.map(reading => reading[0]).filter(Number.isInteger);
    return values.length ? { minimum: Math.min(...values), maximum: Math.max(...values) } : null;
  };
  const participationColor = (basisPoints, range) => {
    if (!Number.isInteger(basisPoints) || !range) return 'var(--map-uptime-none)';
    const span = range.maximum - range.minimum;
    const ratio = span > 0 ? (basisPoints - range.minimum) / span : 1;
    return `hsl(${275 - Math.max(0, Math.min(1, ratio)) * 90} 86% 60%)`;
  };
  const observedSince = (reading) => new Date(reading[2] * 1000).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric'
  });
  const metricStart = (metric) => {
    const readings = metric.countries.flatMap(item => item.readings)
      .concat(metric.continents.flatMap(item => item.readings), metric.unknown.readings,
        metric.home ? [metric.home.reading] : []);
    const measured = readings.filter(reading => reading[0] !== null);
    if (!measured.length) return 'Collecting';
    const first = Math.min(...measured.map(reading => reading[2]));
    return new Date(first * 1000).toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short'
    });
  };
  const lastWork = (timestamp) => {
    if (!safeInt(timestamp) || timestamp === 0) return 'no recorded work';
    const seconds = Math.max(0, Math.round(Date.now() / 1000 - timestamp));
    if (seconds < 90) return 'last work just now';
    if (seconds < 5400) return 'last work ' + Math.round(seconds / 60) + ' min ago';
    if (seconds < 129600) return 'last work ' + Math.round(seconds / 3600) + ' h ago';
    return 'last work ' + new Date(timestamp * 1000).toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short'
    });
  };
  const workCount = (value, singular) => fmt(value) + ' ' + singular +
    (value === 1 ? '' : 's');
  const tdhColor = (weight, minimum, maximum) => {
    const low = Math.log1p(minimum);
    const span = Math.log1p(maximum) - low;
    const ratio = span > 0 ? (Math.log1p(weight) - low) / span : 1;
    return `hsl(${275 - Math.max(0, Math.min(1, ratio)) * 90} 86% 60%)`;
  };
  const densityColor = (count) => (DENSITY_COLORS.find(level => count >= level.min) ||
    DENSITY_COLORS[DENSITY_COLORS.length - 1]).color;
  const countryName = (code) => {
    try { return regionNames?.of(code) || code; } catch { return code; }
  };
  const dayDate = (day, withYear = false) => new Date(day * 86400000).toLocaleDateString(
    'en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });

  function svg(tag, attrs = {}) {
    const node = doc.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    return node;
  }

  function parseReferences(compact, cells) {
    if (typeof compact !== 'string' || compact.length > 100000 ||
        !/^\d+(,\d+)*$/.test(compact)) return null;
    const ids = compact.split(',').map(Number);
    if (ids.length > cells.length || new Set(ids).size !== ids.length ||
        ids.some(id => !safeInt(id) || id >= cells.length)) return null;
    return ids.map(id => cells[id]);
  }

  function readGeometry() {
    const raw = options.geometry || NETWORK_GEOMETRY;
    if (!raw || raw.format !== 4 || !Array.isArray(raw.viewBox) ||
        raw.viewBox[0] !== 1000 || raw.viewBox[1] !== 440 || !raw.countries ||
        typeof raw.countries !== 'object' || !raw.continents ||
        typeof raw.continents !== 'object' || typeof raw.ocean !== 'string' || !raw.lattice ||
        raw.lattice.pitch !== 6.25 || raw.lattice.radius !== 3.05 ||
        !Array.isArray(raw.lattice.origin) || raw.lattice.origin.length !== 2 ||
        raw.lattice.origin.some(value => value !== 3.125) ||
        typeof raw.cells !== 'string' || raw.cells.length > 100000 ||
        !/^\d+,\d+(;\d+,\d+)*$/.test(raw.cells)) return null;
    const addresses = raw.cells.split(';');
    if (addresses.length < 1000 || addresses.length > 10000 ||
        new Set(addresses).size !== addresses.length) return null;
    const { pitch, radius, origin } = raw.lattice;
    const rowStep = pitch * Math.sqrt(3) / 2;
    const all = addresses.map(address => {
      const [column, row] = address.split(',').map(Number);
      return [origin[0] + (column + (row % 2) / 2) * pitch,
        origin[1] + row * rowStep];
    });
    if (all.some(([x, y]) => x - radius * Math.sqrt(3) / 2 < 0 ||
        x + radius * Math.sqrt(3) / 2 > 1000 ||
        y - radius < 0 || y + radius > 440)) return null;
    const countries = {};
    const continents = {};
    const claimed = new Set();
    for (const [code, value] of Object.entries(raw.countries)) {
      if (!/^[A-Z]{2}$/.test(code) || !Array.isArray(value) ||
          value.length !== 2 || !ORDER.includes(value[0])) return null;
      const parsed = parseReferences(value[1], all);
      if (!parsed || parsed.some(point => claimed.has(point))) return null;
      countries[code] = parsed;
      parsed.forEach(point => claimed.add(point));
    }
    for (const key of ORDER) {
      const parsed = parseReferences(raw.continents[key], all);
      if (!parsed || parsed.some(point => !claimed.has(point))) return null;
      continents[key] = parsed;
    }
    const ocean = parseReferences(raw.ocean, all);
    if (!ocean || ocean.length < 100 || ocean.some(point => claimed.has(point))) return null;
    if (Object.keys(countries).length < 200 || claimed.size < 1000) return null;
    const hexagon = Array.from({ length: 6 }, (_, index) => {
      const angle = (index * 60 - 90) * Math.PI / 180;
      return [radius * Math.cos(angle), radius * Math.sin(angle)].join(',');
    }).join(' ');
    return { countries, continents, ocean, oceanSet: new Set(ocean.map(point => point.join(','))),
      all, hexagon, pitch };
  }

  const geometry = readGeometry();

  function valid(payload) {
    if (!payload || payload.format !== 1 || !Array.isArray(payload.continents) ||
        payload.continents.length !== ORDER.length ||
        !Array.isArray(payload.country_totals) || !payload.unknown) return false;
    const generated = Date.parse(payload.generated_at || '');
    if (!Number.isFinite(generated) || generated > Date.now() + 60_000 ||
        (Number.isFinite(MAX_AGE_MS) && Date.now() - generated > MAX_AGE_MS)) return false;
    const numbers = ['cycle_day', 'accounts', 'machines', 'machines_declared',
      'countries_declared', 'countries', 'total_weight', 'declared_weight'];
    if (!numbers.every(key => safeInt(payload[key]))) return false;
    if (payload.cycle_day < 15000 || payload.cycle_day > 100000 ||
        payload.total_weight === 0 ||
        payload.machines_declared > payload.machines ||
        payload.declared_weight > payload.total_weight ||
        !safeInt(payload.unknown.machines) || !safeInt(payload.unknown.weight)) return false;
    const seen = new Set();
    for (const item of payload.continents) {
      if (!item || !ORDER.includes(item.key) || seen.has(item.key) ||
          typeof item.name !== 'string' || item.name.length > 32 ||
          !safeInt(item.machines) || !safeInt(item.weight)) return false;
      seen.add(item.key);
    }
    const countrySeen = new Set();
    for (const item of payload.country_totals) {
      if (!item || typeof item.key !== 'string' || !/^[A-Z]{2}$/.test(item.key) ||
          countrySeen.has(item.key) || !ORDER.includes(item.continent) ||
          !safeInt(item.machines) || !safeInt(item.weight)) return false;
      countrySeen.add(item.key);
    }
    const machines = payload.continents.reduce((sum, item) => sum + item.machines, 0);
    const weight = payload.continents.reduce((sum, item) => sum + item.weight, 0);
    const countryMachines = payload.country_totals.reduce((sum, item) => sum + item.machines, 0);
    const countryWeight = payload.country_totals.reduce((sum, item) => sum + item.weight, 0);
    const declaredByContinent = Object.fromEntries(ORDER.map(key =>
      [key, payload.country_totals.filter(item => item.continent === key).reduce(
        (sum, item) => ({ machines: sum.machines + item.machines,
          weight: sum.weight + item.weight }), { machines: 0, weight: 0 })]));
    const baseValid = countrySeen.size === payload.countries &&
      countryMachines === payload.countries_declared &&
      countryMachines <= machines && countryWeight <= weight &&
      machines === payload.machines_declared &&
      machines + payload.unknown.machines === payload.machines &&
      weight === payload.declared_weight &&
      weight + payload.unknown.weight === payload.total_weight &&
      payload.continents.every(item =>
        declaredByContinent[item.key].machines <= item.machines &&
        declaredByContinent[item.key].weight <= item.weight);
    return baseValid && validLocalValidator(payload.local_validator) &&
      validMachineWeights(payload.machine_weights, payload) &&
      validTimeline(payload.timeline, payload) &&
      validMetric(payload.activity, true) && validMetric(payload.signing, false);
  }

  function validLocalValidator(local) {
    return local === undefined || local === null || (typeof local === 'object' &&
      typeof local.label === 'string' && local.label.trim() === local.label &&
      local.label.length >= 1 && local.label.length <= 64 &&
      !/[\u0000-\u001f\u007f]/.test(local.label) &&
      (local.country === null || /^[A-Z]{2}$/.test(local.country)) &&
      (local.continent === null || ORDER.includes(local.continent)));
  }

  function validTimeline(timeline, payload) {
    if (timeline === undefined) return true;
    if (!timeline || timeline.source !== 'local_validator_with_public_roster_archive' ||
        !safeInt(timeline.first_day) || !safeInt(timeline.latest_day) ||
        timeline.latest_day !== payload.cycle_day || timeline.first_day > timeline.latest_day ||
        !Array.isArray(timeline.items) || timeline.items.length < 2 ||
        timeline.items.length > 400) return false;
    let previous = null;
    for (const item of timeline.items) {
      if (!item || !safeInt(item.day) || item.day < timeline.first_day ||
          item.day > timeline.latest_day || (previous !== null && item.day !== previous + 1) ||
          !(item.machines === null || safeInt(item.machines)) || !safeInt(item.known) ||
          !safeInt(item.unknown) || !safeInt(item.historical_unknown) ||
          item.historical_unknown > item.unknown || typeof item.home !== 'boolean' ||
          !['none', 'partial', 'exact'].includes(item.coverage) ||
          !Array.isArray(item.countries) || !Array.isArray(item.continents)) return false;
      previous = item.day;
      const countrySeen = new Set();
      let placed = 0;
      for (const row of item.countries) {
        if (!row || !/^[A-Z]{2}$/.test(row.key) || countrySeen.has(row.key) ||
            !ORDER.includes(row.continent) || !safeInt(row.machines)) return false;
        countrySeen.add(row.key);
        placed += row.machines;
      }
      const continentSeen = new Set();
      for (const row of item.continents) {
        if (!row || !ORDER.includes(row.key) || continentSeen.has(row.key) ||
            !safeInt(row.machines)) return false;
        continentSeen.add(row.key);
        placed += row.machines;
      }
      if (item.machines === null) {
        if (item.known !== 0 || item.unknown !== 0 || placed !== 0) return false;
      } else if (placed + item.unknown !== item.machines ||
          placed + item.unknown - item.historical_unknown !== item.known) return false;
      if (!(item.tdh === null || validTimelineTdh(item.tdh, item.machines))) return false;
      if (!(item.signing === undefined || item.signing === null ||
          validTimelineSigning(item.signing, item))) return false;
      if (!(item.signing_summary === undefined || item.signing_summary === null ||
          validTimelineSigningSummary(item.signing_summary, item))) return false;
      if (!(item.activity === undefined || item.activity === null ||
          validTimelineActivity(item.activity, item))) return false;
    }
    const last = timeline.items[timeline.items.length - 1];
    return timeline.items[0].day === timeline.first_day &&
      last.day === timeline.latest_day && last.machines === payload.machines;
  }

  function validTimelineTdh(metric, machines) {
    if (!metric || !safeInt(machines) || !Array.isArray(metric.countries) ||
        !Array.isArray(metric.continents) || !metric.unknown ||
        !Array.isArray(metric.unknown.weights)) return false;
    const values = metric.countries.flatMap(item => Array.isArray(item?.weights)
      ? item.weights : [NaN]).concat(metric.continents.flatMap(item =>
      Array.isArray(item?.weights) ? item.weights : [NaN]), metric.unknown.weights,
      metric.home ? [metric.home.weight] : []);
    return values.every(safeInt) && validMachineWeights(metric, {
      machines, total_weight: values.reduce((sum, value) => sum + value, 0)
    });
  }

  function validTimelineSigning(metric, item) {
    if (!metric || !safeInt(item.machines) || !safeInt(metric.signed) ||
        !safeInt(metric.not_signed) ||
        metric.signed + metric.not_signed !== item.machines ||
        !safeInt(metric.average_basis_points) || metric.average_basis_points > 10000 ||
        !Array.isArray(metric.countries) || !Array.isArray(metric.continents) ||
        metric.continents.length !== ORDER.length || !metric.unknown ||
        !Array.isArray(metric.unknown.readings)) return false;
    const countryCounts = Object.fromEntries(item.countries.map(row => [row.key, row.machines]));
    const continentCounts = Object.fromEntries(item.continents.map(row => [row.key, row.machines]));
    const countrySeen = new Set();
    for (const row of metric.countries) {
      if (!row || !/^[A-Z]{2}$/.test(row.key) || countrySeen.has(row.key) ||
          !ORDER.includes(row.continent) || !Array.isArray(row.readings) ||
          row.readings.length !== countryCounts[row.key] ||
          !row.readings.every(value => value === 0 || value === 10000)) return false;
      countrySeen.add(row.key);
    }
    if (countrySeen.size !== Object.keys(countryCounts).length) return false;
    const continentSeen = new Set();
    for (const row of metric.continents) {
      if (!row || !ORDER.includes(row.key) || continentSeen.has(row.key) ||
          typeof row.name !== 'string' || !Array.isArray(row.readings) ||
          row.readings.length !== (continentCounts[row.key] || 0) ||
          !row.readings.every(value => value === 0 || value === 10000)) return false;
      continentSeen.add(row.key);
    }
    if (continentSeen.size !== ORDER.length ||
        metric.unknown.readings.length !== item.unknown ||
        !metric.unknown.readings.every(value => value === 0 || value === 10000)) return false;
    const values = timelineSigningValues(metric);
    return values.length === item.machines &&
      values.filter(value => value === 10000).length === metric.signed &&
      metric.average_basis_points === Math.round(10000 * metric.signed / item.machines);
  }

  function validTimelineSigningSummary(metric, item) {
    return metric && safeInt(item.machines) && item.machines > 0 &&
      safeInt(metric.signed) && safeInt(metric.not_signed) &&
      metric.signed + metric.not_signed === item.machines &&
      safeInt(metric.average_basis_points) && metric.average_basis_points <= 10000 &&
      safeInt(metric.signed_weight) && safeInt(metric.total_weight) &&
      metric.signed_weight <= metric.total_weight &&
      metric.average_basis_points === Math.round(10000 * metric.signed / item.machines);
  }

  function validTimelineActivity(metric, item) {
    if (!metric || !safeInt(item.machines) || !safeInt(metric.minimum) ||
        !safeInt(metric.maximum) || metric.minimum > metric.maximum ||
        metric.maximum > 10000 || !safeInt(metric.average_basis_points) ||
        metric.average_basis_points > 10000 || !Array.isArray(metric.countries) ||
        !Array.isArray(metric.continents) || metric.continents.length !== ORDER.length ||
        !metric.unknown || !Array.isArray(metric.unknown.readings)) return false;
    const countryCounts = Object.fromEntries(item.countries.map(row => [row.key, row.machines]));
    const continentCounts = Object.fromEntries(item.continents.map(row => [row.key, row.machines]));
    const validReading = value => safeInt(value) && value <= 10000;
    const countrySeen = new Set();
    for (const row of metric.countries) {
      if (!row || !/^[A-Z]{2}$/.test(row.key) || countrySeen.has(row.key) ||
          !ORDER.includes(row.continent) || !Array.isArray(row.readings) ||
          row.readings.length !== countryCounts[row.key] ||
          !row.readings.every(validReading)) return false;
      countrySeen.add(row.key);
    }
    if (countrySeen.size !== Object.keys(countryCounts).length) return false;
    const continentSeen = new Set();
    for (const row of metric.continents) {
      if (!row || !ORDER.includes(row.key) || continentSeen.has(row.key) ||
          typeof row.name !== 'string' || !Array.isArray(row.readings) ||
          row.readings.length !== (continentCounts[row.key] || 0) ||
          !row.readings.every(validReading)) return false;
      continentSeen.add(row.key);
    }
    if (continentSeen.size !== ORDER.length ||
        metric.unknown.readings.length !== item.unknown ||
        !metric.unknown.readings.every(validReading)) return false;
    const values = timelineActivityValues(metric);
    return values.length === item.machines && Math.min(...values) === metric.minimum &&
      Math.max(...values) === metric.maximum &&
      Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) ===
        metric.average_basis_points;
  }

  function validMachineWeights(metric, payload) {
    if (metric === undefined) return true;
    if (!metric || !safeInt(metric.minimum) || !safeInt(metric.maximum) ||
        metric.minimum > metric.maximum || !Array.isArray(metric.countries) ||
        !Array.isArray(metric.continents) || metric.continents.length !== ORDER.length ||
        !metric.unknown || !Array.isArray(metric.unknown.weights)) return false;
    const countrySeen = new Set();
    for (const item of metric.countries) {
      if (!item || !/^[A-Z]{2}$/.test(item.key) || countrySeen.has(item.key) ||
          !ORDER.includes(item.continent) || !Array.isArray(item.weights) ||
          !item.weights.every(safeInt)) return false;
      countrySeen.add(item.key);
    }
    const continentSeen = new Set();
    for (const item of metric.continents) {
      if (!item || !ORDER.includes(item.key) || continentSeen.has(item.key) ||
          typeof item.name !== 'string' || !Array.isArray(item.weights) ||
          !item.weights.every(safeInt)) return false;
      continentSeen.add(item.key);
    }
    if (!metric.unknown.weights.every(safeInt)) return false;
    if (metric.home !== null && (!metric.home || !safeInt(metric.home.weight) ||
        !(metric.home.country === null || /^[A-Z]{2}$/.test(metric.home.country)) ||
        !(metric.home.continent === null || ORDER.includes(metric.home.continent)))) return false;
    const values = metric.countries.flatMap(item => item.weights)
      .concat(metric.continents.flatMap(item => item.weights), metric.unknown.weights,
        metric.home ? [metric.home.weight] : []);
    return values.length === payload.machines &&
      values.reduce((sum, value) => sum + value, 0) === payload.total_weight &&
      Math.min(...values) === metric.minimum && Math.max(...values) === metric.maximum;
  }

  function validMetric(metric, participation) {
    if (metric === undefined) return true;
    if (!metric || !['history', 'lifetime'].includes(metric.period) ||
        !safeInt(metric.minimum_samples) || metric.minimum_samples < 1 ||
        !safeInt(metric.tracked) || !safeInt(metric.measured) ||
        metric.measured > metric.tracked || !(metric.average_basis_points === null ||
          (safeInt(metric.average_basis_points) && metric.average_basis_points <= 10000)) ||
        !Array.isArray(metric.countries) || !Array.isArray(metric.continents) ||
        metric.continents.length !== ORDER.length || !metric.unknown ||
        !Array.isArray(metric.unknown.readings)) return false;
    if (participation && (metric.kind !== 'chain_participation' ||
        metric.source !== 'local_validator' || metric.window_seconds !== 900 ||
        metric.sample_seconds !== 120)) return false;
    const readingValid = reading => Array.isArray(reading) &&
      reading.length === (participation ? 6 : 3) &&
      (reading[0] === null || (safeInt(reading[0]) && reading[0] <= 10000)) &&
      safeInt(reading[1]) &&
      (reading[0] === null || reading[1] >= metric.minimum_samples) &&
      safeInt(reading[2]) && reading[2] <= Date.now() / 1000 + 60 &&
      (!participation || (safeInt(reading[3]) && reading[3] <= Date.now() / 1000 + 120 &&
        safeInt(reading[4]) && safeInt(reading[5])));
    const countrySeen = new Set();
    for (const item of metric.countries) {
      if (!item || typeof item.key !== 'string' || !/^[A-Z]{2}$/.test(item.key) ||
          countrySeen.has(item.key) || !ORDER.includes(item.continent) ||
          !Array.isArray(item.readings) || !item.readings.every(readingValid)) return false;
      countrySeen.add(item.key);
    }
    const continentSeen = new Set();
    for (const item of metric.continents) {
      if (!item || !ORDER.includes(item.key) || continentSeen.has(item.key) ||
          typeof item.name !== 'string' || !Array.isArray(item.readings) ||
          !item.readings.every(readingValid)) return false;
      continentSeen.add(item.key);
    }
    if (!metric.unknown.readings.every(readingValid)) return false;
    if (metric.home !== null && (!metric.home || !readingValid(metric.home.reading) ||
        !(metric.home.country === null || /^[A-Z]{2}$/.test(metric.home.country)) ||
        !(metric.home.continent === null || ORDER.includes(metric.home.continent)))) return false;
    const readings = metric.countries.flatMap(item => item.readings)
      .concat(metric.continents.flatMap(item => item.readings), metric.unknown.readings,
        metric.home ? [metric.home.reading] : []);
    return readings.length === metric.tracked &&
      readings.filter(reading => reading[0] !== null).length === metric.measured;
  }

  const pointKey = (point) => point.join(',');

  function tooltip(title, value, meta = '') {
    const descriptor = { title, value, meta };
    descriptor.text = [title, value, meta].filter(Boolean).join(' · ');
    return descriptor;
  }

  function machinePhrase(count) {
    return fmt(count) + ' ' + (count === 1 ? 'machine' : 'machines');
  }

  function tooltipDescriptor(value) {
    if (!value) return null;
    return typeof value === 'string' ? tooltip(value, '') : value;
  }

  function validatorCellTooltip(entity, count) {
    const cell = machinePhrase(count) + ' in this cell';
    if (entity.kind === 'country') {
      return tooltip(entity.label, cell,
        machinePhrase(entity.machines) + ' total in ' + entity.label);
    }
    if (entity.kind === 'continent') {
      return tooltip(entity.label, cell,
        machinePhrase(entity.machines) + ' total · Country not declared');
    }
    return tooltip('Location not declared', cell,
      machinePhrase(entity.machines) + ' total without location');
  }

  function localValidator(data) {
    const local = data.local_validator || data.machine_weights?.home;
    if (!local) return null;
    return {
      label: validatorLabel?.trim() || data.local_validator?.label || 'This validator',
      country: local.country ?? null,
      continent: local.continent ?? null
    };
  }

  function localValidatorPoint(data) {
    const local = localValidator(data);
    if (!local) return null;
    if (local.country && geometry.countries[local.country]?.length) {
      return geometry.countries[local.country][0];
    }
    if (local.continent && geometry.continents[local.continent]?.length) {
      return geometry.continents[local.continent][0];
    }
    return geometry.ocean[0] || null;
  }

  function localValidatorTooltip(data, value = '', meta = '') {
    const local = localValidator(data);
    if (!local) return null;
    const region = local.country ? countryName(local.country) :
      data.continents.find(item => item.key === local.continent)?.name;
    return tooltip(local.label, value || region || 'Location not declared',
      [value ? region : '', meta || 'Connected validator'].filter(Boolean).join(' · '));
  }

  // Country pools grow from their label point. Continent pools have a stable,
  // population-informed order. Use one cell per unit while there is room,
  // then encode extra units as colour on those same cells.
  function allocate(pool, units, occupied) {
    if (!pool || !pool.length || !safeInt(units) || units === 0) return [];
    const available = pool.filter(point => !occupied.has(pointKey(point)));
    const candidates = available.length ? available : pool;
    const count = Math.min(candidates.length, units);
    const selected = candidates.slice(0, count);
    const base = Math.floor(units / count);
    const extra = units % count;
    return selected.map((point, index) => ({
      point, weight: base + (index < extra ? 1 : 0)
    }));
  }

  function addAllocation(activity, allocation, entity) {
    for (const item of allocation) {
      const key = pointKey(item.point);
      const current = activity.get(key);
      if (current) {
        current.weight += item.weight;
        if (item.color) current.color = item.color;
        if (item.tooltip) current.tooltip = item.tooltip;
        if (entity.kind === 'country') {
          current.kind = 'country';
          current.tooltip = item.tooltip || entity.tooltip;
        }
      } else {
        activity.set(key, {
          weight: item.weight,
          kind: item.kind || entity.kind,
          color: item.color || null,
          tooltip: item.tooltip || entity.tooltip || null
        });
      }
    }
  }

  function mapEntities(data) {
    const placed = Object.fromEntries(ORDER.map(key => [key, { machines: 0, weight: 0 }]));
    const entities = [];
    data.country_totals.forEach(item => {
      const pool = geometry.countries[item.key];
      if (!pool) return;
      placed[item.continent].machines += item.machines;
      placed[item.continent].weight += item.weight;
      entities.push({
        id: 'country:' + item.key, kind: 'country', pool,
        machines: item.machines, weight: item.weight, units: 0,
        label: countryName(item.key)
      });
    });
    for (const item of data.continents) {
      const machines = item.machines - placed[item.key].machines;
      const weight = item.weight - placed[item.key].weight;
      if (machines < 0 || weight < 0) return null;
      entities.push({
        id: 'continent:' + item.key, kind: 'continent',
        pool: geometry.continents[item.key], machines, weight, units: 0,
        label: item.name
      });
    }
    entities.push({
      id: 'unknown', kind: 'unknown', pool: geometry.ocean,
      machines: data.unknown.machines, weight: data.unknown.weight, units: 0,
      label: data.unknown.tooltip || 'Location not declared'
    });
    entities.forEach(entity => { entity.units = entity.machines; });
    return entities;
  }

  function revealScore(key, layer) {
    let hash = (2166136261 ^ layer) >>> 0;
    for (let index = 0; index < key.length; index += 1) {
      hash ^= key.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash;
  }

  function canonicalModeLayout(mode, fullActivity) {
    if (state.canonicalLayouts.has(mode)) return state.canonicalLayouts.get(mode);
    const entries = [...fullActivity.entries()];
    const maximumWeight = entries.reduce((maximum, [, item]) =>
      Math.max(maximum, item.weight), 0);
    const units = [];
    for (let layer = 1; layer <= maximumWeight; layer += 1) {
      entries.filter(([, item]) => item.weight >= layer)
        .sort((left, right) => revealScore(left[0], layer) - revealScore(right[0], layer))
        .forEach(([key, item]) => units.push({ key, item }));
    }
    const canonical = { activity: fullActivity, units };
    state.canonicalLayouts.set(mode, canonical);
    return canonical;
  }

  function timelineTdhValues(metric) {
    return metric.countries.flatMap(row => row.weights)
      .concat(metric.continents.flatMap(row => row.weights), metric.unknown.weights,
        metric.home ? [metric.home.weight] : []);
  }

  function timelineSigningValues(metric) {
    return metric.countries.flatMap(row => row.readings)
      .concat(metric.continents.flatMap(row => row.readings), metric.unknown.readings);
  }

  function timelineActivityValues(metric) {
    return metric.countries.flatMap(row => row.readings)
      .concat(metric.continents.flatMap(row => row.readings), metric.unknown.readings);
  }

  function historicalModeActivity(item, fullActivity, mode) {
    const activity = new Map();
    if (!item || item.machines === null) return activity;
    const canonical = canonicalModeLayout(mode, fullActivity);
    const units = canonical.units.slice(0, item.machines);
    if (mode === 'validators') {
      for (const unit of units) {
        const current = activity.get(unit.key);
        if (current) current.weight += 1;
        else activity.set(unit.key, { ...unit.item, weight: 1 });
      }
      for (const current of activity.values()) {
        const title = tooltipDescriptor(current.tooltip)?.title || 'Historical roster';
        current.tooltip = tooltip(title, machinePhrase(current.weight) + ' in this cell',
          dayDate(item.day, true) + ' · Historical roster');
      }
      return activity;
    }
    const metric = mode === 'tdh' ? item.tdh :
      (mode === 'signing' ? item.signing : (mode === 'activity' ? item.activity : null));
    const values = metric
      ? (mode === 'tdh' ? timelineTdhValues(metric) :
        (mode === 'signing' ? timelineSigningValues(metric) : timelineActivityValues(metric)))
        .sort((a, b) => a - b)
      : [];
    for (const [index, unit] of units.entries()) {
      const current = activity.get(unit.key);
      if (current) {
        current.weight += 1;
        if (metric) current.values.push(values[index]);
      } else {
        activity.set(unit.key, {
          ...unit.item, weight: 1, values: metric ? [values[index]] : [],
          kind: mode === 'tdh' ? 'tdh' : 'uptime'
        });
      }
    }
    for (const current of activity.values()) {
      const count = current.weight;
      const title = tooltipDescriptor(current.tooltip)?.title || 'Historical snapshot';
      const date = dayDate(item.day, true);
      if (metric) {
        if (mode === 'tdh') {
          const maximum = Math.max(...current.values);
          current.color = tdhColor(maximum, metric.minimum, metric.maximum);
          current.tooltip = tooltip(title, fmt(maximum) + ' TDH',
            [machinePhrase(count) + ' in this cell', count > 1 ? 'Highest machine shown' : '',
              date].filter(Boolean).join(' · '));
        } else if (mode === 'signing') {
          const signed = current.values.filter(value => value === 10000).length;
          const basisPoints = Math.round(10000 * signed / count);
          current.color = participationColor(
            basisPoints, { minimum: 0, maximum: 10000 });
          current.tooltip = tooltip(title,
            count > 1 ? signed + ' of ' + count + ' signed' :
              (signed ? 'Signed' : 'Did not sign'),
            machinePhrase(count) + ' in this cell · ' + date);
        } else {
          const basisPoints = Math.round(current.values.reduce(
            (sum, value) => sum + value, 0) / count);
          current.color = participationColor(
            basisPoints, { minimum: metric.minimum, maximum: metric.maximum });
          current.tooltip = tooltip(title, metricPct(basisPoints) + ' participation',
            [machinePhrase(count) + ' in this cell', count > 1 ? 'Cell average' : '', date]
              .filter(Boolean).join(' · '));
        }
      } else {
        current.color = 'var(--map-uptime-none)';
        const summary = mode === 'signing' ? item.signing_summary : null;
        current.tooltip = summary
          ? tooltip(title, metricPct(summary.average_basis_points) + ' signed overall',
            'Per-machine breakdown unavailable · ' + date)
          : tooltip(title, 'No historical ' +
            (mode === 'activity' ? 'participation' : 'signing') + ' data', date);
      }
    }
    return activity;
  }

  const timelineItems = () => state.data?.timeline?.items || [];

  const timelineMaximum = () => Math.max(0,
    (timelineItems().length - 1) * TIMELINE_STEPS_PER_DAY);

  function selectedTimelineItem() {
    const items = timelineItems();
    if (!items.length) return null;
    const position = Math.max(0, Math.min(timelineMaximum(),
      state.timelineIndex ?? timelineMaximum()));
    return items[Math.round(position / TIMELINE_STEPS_PER_DAY)];
  }

  function historicalTimelineItem() {
    const item = selectedTimelineItem();
    const position = state.timelineIndex ?? timelineMaximum();
    return item && position < timelineMaximum() ? item : null;
  }

  function mapWeightEntities(data) {
    const metric = data.machine_weights;
    const entities = metric.countries.map(item => ({
      id: 'country:' + item.key, kind: 'country', pool: geometry.countries[item.key],
      fallback: geometry.continents[item.continent], values: item.weights,
      label: countryName(item.key)
    }));
    for (const item of metric.continents) {
      entities.push({
        id: 'continent:' + item.key, kind: 'continent',
        pool: geometry.continents[item.key], values: item.weights,
        label: item.name, locationMeta: 'Country not declared'
      });
    }
    entities.push({
      id: 'unknown', kind: 'unknown', pool: geometry.ocean,
      values: metric.unknown.weights, label: 'Location not declared',
      locationMeta: 'No declared country or continent'
    });
    return entities;
  }

  function mapMetricEntities(metric) {
    const entities = metric.countries.map(item => ({
      id: 'country:' + item.key,
      kind: 'country',
      pool: geometry.countries[item.key],
      fallback: geometry.continents[item.continent],
      readings: item.readings,
      label: countryName(item.key)
    }));
    for (const item of metric.continents) {
      entities.push({
        id: 'continent:' + item.key,
        kind: 'continent',
        pool: geometry.continents[item.key],
        readings: item.readings,
        label: item.name,
        locationMeta: 'Country not declared'
      });
    }
    entities.push({
      id: 'unknown', kind: 'unknown', pool: geometry.ocean,
      readings: metric.unknown.readings, label: 'Location not declared',
      locationMeta: 'No declared country or continent'
    });
    return entities;
  }

  function metricCandidates(pool, fallback, occupied) {
    const seen = new Set();
    return [...(pool || []), ...(fallback || [])].filter(point => {
      const key = pointKey(point);
      if (seen.has(key) || occupied.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function allocateMetric(pool, fallback, readings, occupied, label, locationMeta,
    participation, range) {
    if (!pool || !pool.length || !readings.length) return [];
    const available = metricCandidates(pool, fallback, occupied);
    const candidates = available.length ? available : pool;
    const count = Math.min(candidates.length, readings.length);
    const groups = Array.from({ length: count }, () => []);
    readings.forEach((reading, index) => groups[index % count].push(reading));
    return candidates.slice(0, count).map((point, index) => {
      const known = groups[index].filter(reading => reading[0] !== null);
      const basisPoints = known.length
        ? Math.round(known.reduce((sum, reading) => sum + reading[0], 0) / known.length)
        : null;
      const countCopy = groups[index].length;
      const value = Number.isInteger(basisPoints)
        ? metricPct(basisPoints) + (participation ? ' participation' : ' signing reliability')
        : (participation ? 'No recorded work' : 'No finished day');
      const details = [machinePhrase(countCopy) + ' in this cell'];
      if (countCopy > 1 && Number.isInteger(basisPoints)) details.push('Cell average');
      if (participation && known.length === 1) {
        details.push(workCount(known[0][4], 'vote'), workCount(known[0][5], 'block'),
          lastWork(known[0][3]));
      }
      if (known.length) details.push('Observed since ' + observedSince(known[0]));
      if (locationMeta) details.push(locationMeta);
      return {
        point,
        weight: countCopy,
        kind: 'uptime',
        color: participationColor(basisPoints, range),
        tooltip: tooltip(label, value, details.join(' · '))
      };
    });
  }

  function allocateWeights(pool, fallback, values, occupied, label, locationMeta, metric) {
    if (!pool || !pool.length || !values.length) return [];
    const available = metricCandidates(pool, fallback, occupied);
    const candidates = available.length ? available : pool;
    const count = Math.min(candidates.length, values.length);
    const groups = Array.from({ length: count }, () => []);
    values.forEach((value, index) => groups[index % count].push(value));
    return candidates.slice(0, count).map((point, index) => {
      const maximum = Math.max(...groups[index]);
      const countCopy = groups[index].length;
      const details = [machinePhrase(countCopy) + ' in this cell'];
      if (countCopy > 1) details.push('Highest machine shown');
      if (locationMeta) details.push(locationMeta);
      return {
        point, weight: countCopy, kind: 'tdh',
        color: tdhColor(maximum, metric.minimum, metric.maximum),
        tooltip: tooltip(label, fmt(maximum) + ' TDH', details.join(' · '))
      };
    });
  }

  function applyViewport() {
    if (!state.viewport) return;
    const minY = 440 * (1 - state.scale);
    if (state.scale <= 1) {
      state.translateX = 0;
    } else {
      const period = 1000 * state.scale;
      const wrapped = ((state.translateX % period) + period) % period;
      state.translateX = Math.abs(wrapped) < 1e-9 ? 0 : wrapped - period;
    }
    state.translateY = Math.max(minY, Math.min(0, state.translateY));
    state.viewport.setAttribute('transform',
      `translate(${state.translateX} ${state.translateY}) scale(${state.scale})`);
    root.querySelectorAll('[data-network-map-zoom]').forEach(button => {
      if (button.dataset.networkMapZoom === 'reset') {
        button.textContent = state.scale === 1 ? '1×' : state.scale.toFixed(1) + '×';
      }
      button.disabled = (button.dataset.networkMapZoom === 'out' && state.scale <= 1) ||
        (button.dataset.networkMapZoom === 'in' && state.scale >= 4.5);
    });
  }

  function zoomAt(nextScale, point = [500, 220]) {
    const scale = Math.max(1, Math.min(4.5, nextScale));
    const ratio = scale / state.scale;
    state.translateX = point[0] - (point[0] - state.translateX) * ratio;
    state.translateY = point[1] - (point[1] - state.translateY) * ratio;
    state.scale = scale;
    applyViewport();
  }

  function resetViewport() {
    state.scale = 1;
    state.translateX = 0;
    state.translateY = 0;
    applyViewport();
  }

  function mapPoint(host, event) {
    const rect = host.getBoundingClientRect();
    return [
      (event.clientX - rect.left) / rect.width * 1000,
      (event.clientY - rect.top) / rect.height * 440
    ];
  }

  function mapCell(target) {
    return target?.classList?.contains('network-map-cell') ? target : null;
  }

  function cellAtPointer(host, event) {
    const direct = mapCell(event.target);
    if (direct) return direct;
    const point = mapPoint(host, event);
    const rawX = (point[0] - state.translateX) / state.scale;
    const x = ((rawX % 1000) + 1000) % 1000;
    const y = (point[1] - state.translateY) / state.scale;
    let nearest = -1;
    let distance = geometry.pitch * 1.15;
    geometry.all.forEach((candidate, index) => {
      const directX = Math.abs(candidate[0] - x);
      const current = Math.hypot(Math.min(directX, 1000 - directX), candidate[1] - y);
      if (current < distance) {
        distance = current;
        nearest = index;
      }
    });
    return nearest >= 0 ? state.cells[nearest] : null;
  }

  function highlightCell(cell) {
    if (cell === state.hoveredCell) return;
    state.hoveredCell?.classList.remove('network-map-hover');
    state.hoveredCell = cell;
    state.hoveredCell?.classList.add('network-map-hover');
  }

  function setupInteraction(host) {
    if (state.interactionReady) return;
    const tooltip = byId('network-map-tooltip');
    const panel = host.closest?.('.network-map-panel');
    if (!tooltip || !panel) return;
    const hide = () => {
      tooltip.hidden = true;
      tooltip.setAttribute('aria-hidden', 'true');
    };
    const show = (event, cell = mapCell(event.target) || cellAtPointer(host, event)) => {
      const text = cell?.dataset?.tooltip;
      if (!text) {
        hide();
        return;
      }
      const rect = panel.getBoundingClientRect();
      const y = Math.max(32, event.clientY - rect.top);
      const title = doc.createElement('span');
      title.className = 'network-map-tooltip-title';
      title.textContent = cell.dataset.tooltipTitle || text;
      const value = doc.createElement('strong');
      value.textContent = cell.dataset.tooltipValue || '';
      const children = [title];
      if (value.textContent) children.push(value);
      if (cell.dataset.tooltipMeta) {
        const meta = doc.createElement('small');
        meta.textContent = cell.dataset.tooltipMeta;
        children.push(meta);
      }
      tooltip.replaceChildren(...children);
      tooltip.hidden = false;
      const desiredX = event.clientX - rect.left;
      const width = tooltip.offsetWidth || 220;
      const edge = 8;
      const half = width / 2;
      const anchoredX = Math.max(half + edge,
        Math.min(rect.width - half - edge, desiredX));
      const arrowX = Math.max(12, Math.min(width - 12,
        desiredX - anchoredX + half));
      tooltip.style.left = anchoredX + 'px';
      tooltip.style.top = y + 'px';
      tooltip.style.setProperty('--network-map-tooltip-anchor', arrowX + 'px');
      tooltip.setAttribute('aria-hidden', 'false');
    };
    host.addEventListener('pointermove', event => {
      if (state.drag) {
        highlightCell(null);
        const rect = host.getBoundingClientRect();
        if (Math.hypot(event.clientX - state.drag.clientX,
          event.clientY - state.drag.clientY) > 6) state.drag.moved = true;
        state.translateX = state.drag.x +
          (event.clientX - state.drag.clientX) / rect.width * 1000;
        state.translateY = state.drag.y +
          (event.clientY - state.drag.clientY) / rect.height * 440;
        applyViewport();
        hide();
        return;
      }
      const cell = cellAtPointer(host, event);
      highlightCell(cell);
      show(event, cell);
    });
    host.addEventListener('pointerdown', event => {
      if (state.scale <= 1 || (event.button !== undefined && event.button !== 0)) return;
      state.drag = {
        clientX: event.clientX, clientY: event.clientY,
        x: state.translateX, y: state.translateY, moved: false
      };
      host.classList.add('is-panning');
      try { host.setPointerCapture?.(event.pointerId); } catch (_) { /* synthetic pointer */ }
      event.preventDefault?.();
    });
    const endDrag = event => {
      if (!state.drag) return null;
      const drag = state.drag;
      state.drag = null;
      host.classList.remove('is-panning');
      try { host.releasePointerCapture?.(event.pointerId); } catch (_) { /* already released */ }
      return drag;
    };
    host.addEventListener('pointerup', event => {
      const drag = endDrag(event);
      if (!drag || drag.moved || event.pointerType !== 'touch') return;
      const when = Number.isFinite(event.timeStamp) ? event.timeStamp : Date.now();
      const previous = state.lastTap;
      if (previous && when - previous.when <= 360 &&
          Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 32) {
        state.lastTap = null;
        resetViewport();
        highlightCell(null);
        hide();
        event.preventDefault?.();
      } else {
        state.lastTap = { when, x: event.clientX, y: event.clientY };
      }
    });
    host.addEventListener('pointercancel', event => {
      endDrag(event); highlightCell(null); hide();
    });
    host.addEventListener('pointerleave', event => {
      highlightCell(null);
      if (!state.drag) hide(); else endDrag(event);
    });
    host.addEventListener('wheel', event => {
      event.preventDefault?.();
      const factor = Math.exp(-event.deltaY * 0.0015);
      zoomAt(state.scale * factor, mapPoint(host, event));
      hide();
    }, { passive: false });
    host.addEventListener('click', show);
    host.addEventListener('dblclick', event => {
      resetViewport();
      highlightCell(null);
      hide();
      event.preventDefault?.();
    });
    state.interactionReady = true;
  }

  function drawMap() {
    const host = byId('network-map-graphic');
    const data = state.data;
    if (!host || !data || !geometry) return;
    const activityMode = state.mode === 'activity';
    const signingMode = state.mode === 'signing';
    const metricMode = activityMode || signingMode;
    const metric = signingMode ? data.signing : data.activity;
    const historical = historicalTimelineItem();
    const historicalSigning = signingMode ? historical?.signing : null;
    const historicalActivity = activityMode ? historical?.activity : null;
    const range = historicalSigning ? { minimum: 0, maximum: 10000 } :
      (historicalActivity ? { minimum: historicalActivity.minimum,
        maximum: historicalActivity.maximum } :
      (metricMode && !historical ? metricRange(metric) : null));
    const valueLabel = signingMode ? 'daily signing reliability' : 'active consensus windows';
    const tdhMode = state.mode === 'tdh';
    const validatorMode = state.mode === 'validators';
    const entities = metricMode ? mapMetricEntities(metric) :
      (tdhMode ? mapWeightEntities(data) : mapEntities(data));
    if (!entities) return;

    // Build exactly one polygon per master cell. Modes update the fill of
    // those existing cells; there is no separate land layer or activity layer.
    if (!state.cells) {
      const viewport = svg('g', { class: 'network-map-viewport' });
      const mosaicId = `${prefix}network-map-mosaic`;
      const mosaic = svg('g', { id: mosaicId, class: 'network-map-cells',
        'aria-hidden': 'true' });
      state.cells = geometry.all.map(point => {
        const cell = svg('polygon', {
          points: geometry.hexagon, transform: `translate(${point[0]} ${point[1]})`
        });
        mosaic.append(cell);
        return cell;
      });
      viewport.append(mosaic);
      viewport.append(svg('use', { href: `#${mosaicId}`,
        transform: 'translate(1000 0)', class: 'network-map-world-copy',
        'aria-hidden': 'true' }));
      host.replaceChildren(viewport);
      state.viewport = viewport;
      applyViewport();
    }
    setupInteraction(host);

    const fullActivity = new Map();
    const occupied = new Set();
    const localPoint = localValidatorPoint(data);
    if (metricMode && metric.home && localPoint) {
      const reading = metric.home.reading;
      const basisPoints = reading[0];
      const localValue = Number.isInteger(basisPoints)
        ? metricPct(basisPoints) + (activityMode ? ' participation' : ' signing reliability')
        : (activityMode ? 'No recorded work' : 'No finished day');
      const localDetails = [];
      if (activityMode && Number.isInteger(basisPoints)) {
        localDetails.push(workCount(reading[4], 'vote'), workCount(reading[5], 'block'),
          lastWork(reading[3]));
      }
      if (Number.isInteger(basisPoints)) {
        localDetails.push('Observed since ' + observedSince(reading));
      }
      fullActivity.set(pointKey(localPoint), {
        weight: 1,
        kind: 'uptime',
        color: participationColor(basisPoints, range),
        tooltip: localValidatorTooltip(data, localValue, localDetails.join(' · '))
      });
      occupied.add(pointKey(localPoint));
    } else if (tdhMode && data.machine_weights.home && localPoint) {
      const weight = data.machine_weights.home.weight;
      fullActivity.set(pointKey(localPoint), {
        weight: 1, kind: 'tdh',
        color: tdhColor(weight, data.machine_weights.minimum, data.machine_weights.maximum),
        tooltip: localValidatorTooltip(data, fmt(weight) + ' TDH', 'Connected validator')
      });
      occupied.add(pointKey(localPoint));
    }
    for (const entity of entities) {
      const allocation = metricMode
        ? allocateMetric(entity.pool, entity.fallback, entity.readings, occupied,
          entity.label, entity.locationMeta, activityMode, range)
        : tdhMode
          ? allocateWeights(entity.pool, entity.fallback, entity.values, occupied, entity.label,
            entity.locationMeta, data.machine_weights)
          : allocate(entity.pool, entity.units, occupied);
      if (validatorMode) {
        allocation.forEach(item => { item.tooltip = validatorCellTooltip(entity, item.weight); });
      }
      addAllocation(fullActivity, allocation, entity);
      allocation.forEach(item => occupied.add(pointKey(item.point)));
    }
    const activity = historical
      ? historicalModeActivity(historical, fullActivity, state.mode) : fullActivity;

    const homeKey = localPoint ? pointKey(localPoint) : null;
    state.hoveredCell = null;
    for (const [index, point] of geometry.all.entries()) {
      const key = pointKey(point);
      const item = activity.get(key);
      const isHome = validatorMode && homeKey !== null && key === homeKey &&
        (!historical || historical.home);
      const classes = ['network-map-cell'];
      if (geometry.oceanSet.has(key)) classes.push('network-map-ocean');
      if (item) classes.push('network-map-active');
      if (isHome) classes.push('network-map-home');
      const cell = state.cells[index];
      cell.setAttribute('class', classes.join(' '));
      cell.setAttribute('style', item ? '--network-color:' +
        (item.color || (item.kind === 'unknown' ? 'var(--map-bead-unknown)' :
          densityColor(item.weight))) : '');
      const descriptor = tooltipDescriptor((metricMode || tdhMode) ? item?.tooltip :
        (isHome ? localValidatorTooltip(data) : item?.tooltip));
      cell.dataset.tooltip = descriptor?.text || '';
      cell.dataset.tooltipTitle = descriptor?.title || '';
      cell.dataset.tooltipValue = descriptor?.value || '';
      cell.dataset.tooltipMeta = descriptor?.meta || '';
    }

    host.setAttribute('data-mode', state.mode);
    const validatorCount = historical?.machines;
    const historicalTdh = historical?.tdh;
    host.setAttribute('aria-label', metricMode
      ? historical
        ? (historical.machines ?? 0) + ' machines in the roster for ' +
          dayDate(historical.day, true) +
          (historicalSigning
            ? '. ' + historicalSigning.signed + ' signed and ' +
              historicalSigning.not_signed +
              ' did not sign, verified against this validator.'
            : historicalActivity
              ? '. Coloured by exact daily consensus participation.'
            : '. Historical ' + (activityMode ? 'participation' : 'signing') +
              ' measurements are not available for this date.' +
              (historical.signing_summary
                ? ' The aggregate certificate is retained.' : ''))
        : metric.tracked + ' machines coloured by ' + valueLabel +
          '. Colours run continuously from purple at ' + metricPct(range?.minimum) +
          ' to cyan at ' + metricPct(range?.maximum) + ' across the observed range.'
      : tdhMode
      ? historical
        ? (historical.machines ?? 0) + ' machines in the roster for ' +
          dayDate(historical.day, true) + (historicalTdh
            ? ', coloured by their exact archived validating TDH.'
            : '. No historical TDH snapshot is available for this date.')
        : data.machines + ' machines coloured by their individual validating TDH. ' +
          'The brightest cyan cell has the highest TDH.'
      : validatorMode
      ? (validatorCount === null ? 'No recorded roster for ' + dayDate(historical.day) + '.' :
        (validatorCount ?? data.machines) + ' machines in an illustrative world map for ' +
        (historical ? dayDate(historical.day, true) : 'the latest roster') + '. ' +
        (historical ? (historical.coverage === 'exact'
          ? historical.unknown + ' machines did not declare a location in the retained roster.'
          : historical.historical_unknown + ' historical machines have no retained location.')
          : data.machines_declared + ' declared geography; ' +
          data.unknown.machines + ' without location.'))
      : 'Validator machines in an illustrative world map.');
    byId('network-density-standard').hidden = metricMode || tdhMode;
    byId('network-tdh-legend').hidden = !tdhMode;
    byId('network-uptime-legend').hidden = !activityMode;
    byId('network-signing-legend').hidden = !signingMode;
    if (activityMode) {
      byId('network-activity-min').textContent = metricPct(range?.minimum);
      byId('network-activity-max').textContent = metricPct(range?.maximum);
      byId('network-activity-title').textContent = historicalActivity
        ? 'Daily consensus participation · observed range'
        : 'Consensus participation · observed range';
      byId('network-activity-none').hidden = Boolean(historicalActivity);
    }
    if (signingMode) {
      byId('network-signing-min').textContent = metricPct(range?.minimum);
      byId('network-signing-max').textContent = metricPct(range?.maximum);
      byId('network-signing-title').textContent = historicalSigning
        ? 'Daily signing result · verified snapshot'
        : historical?.signing_summary
          ? 'Daily signing result · aggregate certificate'
          : 'Daily signing reliability · observed range';
      byId('network-signing-none').hidden = Boolean(historicalSigning);
      byId('network-signing-none-label').textContent = historical?.signing_summary
        ? 'Per-machine breakdown unavailable' : 'No finished day yet';
    }
    if (tdhMode) {
      byId('network-tdh-min').textContent = historical && !historicalTdh
        ? '—' : fmt((historicalTdh || data.machine_weights).minimum);
      byId('network-tdh-max').textContent = historical && !historicalTdh
        ? '—' : fmt((historicalTdh || data.machine_weights).maximum);
    }
    const localLegend = byId('network-map-local-validator');
    if (localLegend) localLegend.textContent = localValidator(data)?.label || 'This validator';
  }

  function renderRows() {
    const list = byId('network-continent-list');
    const data = state.data;
    if (!list || !data) return;
    list.replaceChildren();
    const historical = historicalTimelineItem();
    const historicalCounts = () => {
      const counts = Object.fromEntries(ORDER.map(key => [key, 0]));
      historical?.continents.forEach(row => { counts[row.key] += row.machines; });
      historical?.countries.forEach(row => { counts[row.continent] += row.machines; });
      return counts;
    };
    if (historical && state.mode === 'validators') {
      const counts = historicalCounts();
      const rows = data.continents.map(row => ({
        name: row.name, machines: counts[row.key]
      })).sort((a, b) => b.machines - a.machines);
      for (const item of rows) {
        const row = doc.createElement('li');
        const name = doc.createElement('span');
        const values = doc.createElement('span');
        const count = doc.createElement('strong');
        const share = doc.createElement('small');
        name.textContent = item.name;
        count.textContent = fmt(item.machines);
        share.textContent = 'retained placement';
        values.append(count, share);
        row.append(name, values);
        list.append(row);
      }
      return;
    }
    if (historical && state.mode === 'signing' && historical.signing) {
      const metric = historical.signing;
      const rows = metric.continents.map(item => {
        const readings = item.readings.concat(metric.countries
          .filter(country => country.continent === item.key)
          .flatMap(country => country.readings));
        const signed = readings.filter(value => value === 10000).length;
        return { name: item.name, machines: readings.length, signed,
          average: readings.length ? Math.round(10000 * signed / readings.length) : null };
      }).sort((a, b) => b.machines - a.machines);
      for (const item of rows) {
        const row = doc.createElement('li');
        const name = doc.createElement('span');
        const values = doc.createElement('span');
        const count = doc.createElement('strong');
        const share = doc.createElement('small');
        name.textContent = item.name;
        count.textContent = metricPct(item.average);
        share.textContent = item.machines
          ? fmt(item.signed) + ' of ' + fmt(item.machines) + ' signed'
          : '0 machines';
        values.append(count, share);
        row.append(name, values);
        list.append(row);
      }
      return;
    }
    if (historical && state.mode === 'activity' && historical.activity) {
      const metric = historical.activity;
      const rows = metric.continents.map(item => {
        const readings = item.readings.concat(metric.countries
          .filter(country => country.continent === item.key)
          .flatMap(country => country.readings));
        return { name: item.name, machines: readings.length,
          average: readings.length ? Math.round(readings.reduce(
            (sum, value) => sum + value, 0) / readings.length) : null };
      }).sort((a, b) => b.machines - a.machines);
      for (const item of rows) {
        const row = doc.createElement('li');
        const name = doc.createElement('span');
        const values = doc.createElement('span');
        const count = doc.createElement('strong');
        const share = doc.createElement('small');
        name.textContent = item.name;
        count.textContent = metricPct(item.average);
        share.textContent = fmt(item.machines) +
          (item.machines === 1 ? ' machine' : ' machines');
        values.append(count, share);
        row.append(name, values);
        list.append(row);
      }
      return;
    }
    if (historical && (state.mode === 'activity' || state.mode === 'signing')) {
      const counts = historicalCounts();
      const rows = data.continents.map(row => ({
        name: row.name, machines: counts[row.key]
      })).sort((a, b) => b.machines - a.machines);
      for (const item of rows) {
        const row = doc.createElement('li');
        const name = doc.createElement('span');
        const values = doc.createElement('span');
        const count = doc.createElement('strong');
        const share = doc.createElement('small');
        name.textContent = item.name;
        count.textContent = '—';
        share.textContent = fmt(item.machines) +
          (item.machines === 1 ? ' machine' : ' machines');
        values.append(count, share);
        row.append(name, values);
        list.append(row);
      }
      return;
    }
    if (state.mode === 'activity' || state.mode === 'signing') {
      const metric = state.mode === 'signing' ? data.signing : data.activity;
      const rows = metric.continents.map(item => {
        const readings = item.readings.concat(metric.countries
          .filter(country => country.continent === item.key)
          .flatMap(country => country.readings));
        if (metric.home?.continent === item.key) readings.push(metric.home.reading);
        const known = readings.filter(reading => reading[0] !== null);
        return { name: item.name, machines: readings.length,
          average: known.length ? Math.round(known.reduce(
            (sum, reading) => sum + reading[0], 0) / known.length) : null };
      }).sort((a, b) => b.machines - a.machines);
      for (const item of rows) {
        const row = doc.createElement('li');
        const name = doc.createElement('span');
        const values = doc.createElement('span');
        const count = doc.createElement('strong');
        const share = doc.createElement('small');
        name.textContent = item.name;
        count.textContent = metricPct(item.average);
        share.textContent = fmt(item.machines) + (item.machines === 1 ? ' machine' : ' machines');
        values.append(count, share);
        row.append(name, values);
        list.append(row);
      }
      return;
    }
    if (state.mode === 'tdh') {
      const metric = historical?.tdh || data.machine_weights;
      const counts = historical ? historicalCounts() : null;
      const rows = metric.continents.map(item => {
        const values = historical && !historical.tdh ? [] : item.weights.concat(
          metric.countries.filter(country => country.continent === item.key)
            .flatMap(country => country.weights));
        if (metric.home?.continent === item.key && !(historical && !historical.tdh)) {
          values.push(metric.home.weight);
        }
        return { key: item.key, name: item.name,
          machines: historical && !historical.tdh ? counts[item.key] : values.length,
          maximum: values.length ? Math.max(...values) : null };
      }).sort((a, b) => b.maximum - a.maximum);
      for (const item of rows) {
        const row = doc.createElement('li');
        const name = doc.createElement('span');
        const values = doc.createElement('span');
        const count = doc.createElement('strong');
        const share = doc.createElement('small');
        name.textContent = item.name;
        count.textContent = item.maximum === null ? '—' : fmt(item.maximum);
        share.textContent = (item.maximum === null ? '' : 'max · ') + fmt(item.machines) +
          (item.machines === 1 ? ' machine' : ' machines');
        values.append(count, share);
        row.append(name, values);
        list.append(row);
      }
      return;
    }
    const rows = data.continents.slice().sort((a, b) => b.machines - a.machines);
    for (const item of rows) {
      const row = doc.createElement('li');
      const name = doc.createElement('span');
      const values = doc.createElement('span');
      const count = doc.createElement('strong');
      const share = doc.createElement('small');
      name.textContent = item.name;
      count.textContent = fmt(item.machines);
      share.textContent = pct(item.weight, data.total_weight) + ' of TDH';
      values.append(count, share);
      row.append(name, values);
      list.append(row);
    }
  }

  function renderTimeline() {
    const timeline = state.data?.timeline;
    const frames = timelineItems();
    const host = byId('network-map-timeline');
    const input = byId('network-map-timeline-range');
    if (!host || !input || !timeline?.items?.length || !frames.length) {
      if (host) host.hidden = true;
      return;
    }
    host.hidden = false;
    if (state.timelineIndex === null) state.timelineIndex = timelineMaximum();
    state.timelineIndex = Math.max(0, Math.min(timelineMaximum(), state.timelineIndex));
    const item = selectedTimelineItem();
    input.max = String(timelineMaximum());
    input.value = String(state.timelineIndex);
    byId('network-map-timeline-date').textContent = dayDate(item.day, true);
    const play = byId('network-map-timeline-play');
    if (play) {
      const playing = state.timelineTimer !== null;
      play.classList.toggle('is-playing', playing);
      play.setAttribute('aria-pressed', String(playing));
      play.setAttribute('aria-label', playing
        ? 'Pause network growth timeline' : 'Play network growth timeline');
    }
  }

  function render() {
    const data = state.data;
    if (!data) return;
    const activityMode = state.mode === 'activity';
    const signingMode = state.mode === 'signing';
    const metricMode = activityMode || signingMode;
    const tdhMode = state.mode === 'tdh';
    const historical = historicalTimelineItem();
    const labels = ['network-map-label-machines', 'network-map-label-accounts',
      'network-map-label-declared', 'network-map-label-countries'].map(byId);
    if (historical && state.mode === 'validators') {
      byId('network-map-countries').classList.toggle('network-map-value-compact', true);
      byId('network-map-declared').title = '';
      byId('network-map-countries').title = '';
      labels.forEach((label, index) => { label.textContent =
        ['Machines', 'Placed', 'Located', 'Roster date'][index]; });
      byId('network-map-machines').textContent = historical.machines === null
        ? '—' : fmt(historical.machines);
      byId('network-map-accounts').textContent = fmt(historical.known);
      byId('network-map-declared').textContent = historical.machines === null
        ? '—' : fmt(historical.machines - historical.unknown);
      byId('network-map-countries').textContent = dayDate(historical.day);
      byId('network-map-unknown').textContent = historical.machines === null
        ? 'The network had started, but this validator has no recorded roster for that day.'
        : historical.coverage === 'exact'
          ? fmt(historical.unknown) +
            ' machines did not declare a location in this retained daily roster.'
          : fmt(historical.historical_unknown) +
            ' historical machines have no retained location. Their geography is not guessed.';
    } else if (historical && metricMode) {
      const historicalSigning = signingMode ? historical.signing : null;
      const historicalActivity = activityMode ? historical.activity : null;
      const signingSummary = signingMode ? historical.signing_summary : null;
      const historicalMetric = historicalSigning || historicalActivity;
      byId('network-map-countries').classList.toggle('network-map-value-compact', true);
      byId('network-map-declared').title = '';
      byId('network-map-countries').title = '';
      labels.forEach((label, index) => { label.textContent =
        ['Machines', historicalMetric ? 'Measured' : 'Breakdown',
          historicalSigning ? 'Signed' : historicalActivity ? 'Avg. participation' :
          (signingSummary ? 'Network signed' :
            (signingMode ? 'Avg. signed days' : 'Avg. participation')),
          'Roster date'][index]; });
      byId('network-map-machines').textContent = historical.machines === null
        ? '—' : fmt(historical.machines);
      byId('network-map-accounts').textContent = historicalMetric
        ? fmt(historical.machines) : '0';
      byId('network-map-declared').textContent = historicalMetric
        ? metricPct(historicalMetric.average_basis_points)
        : signingSummary ? metricPct(signingSummary.average_basis_points) : '—';
      byId('network-map-countries').textContent = dayDate(historical.day);
      byId('network-map-unknown').textContent = historicalSigning
        ? fmt(historicalSigning.signed) + ' signed · ' +
          fmt(historicalSigning.not_signed) +
          ' did not sign. The daily snapshot is verified against this validator’s certificate.'
        : historicalActivity
          ? 'Daily consensus participation reconstructed from complete recorded votes and block proposals.'
        : signingSummary
          ? fmt(signingSummary.signed) + ' of ' + fmt(historical.machines) +
            ' signed (' + metricPct(signingSummary.average_basis_points) +
            '). Aggregate certificate retained; per-machine breakdown unavailable.'
        : 'The roster is historical, but this validator did not retain per-machine ' +
          (signingMode ? 'signing' : 'participation') + ' measurements for this date.';
    } else if (historical && tdhMode) {
      const metric = historical.tdh;
      const values = metric ? timelineTdhValues(metric) : [];
      byId('network-map-countries').classList.toggle('network-map-value-compact', false);
      labels.forEach((label, index) => { label.textContent =
        ['Machines', 'Measured', 'Highest node', 'Total TDH'][index]; });
      byId('network-map-machines').textContent = historical.machines === null
        ? '—' : fmt(historical.machines);
      byId('network-map-accounts').textContent = fmt(values.length);
      byId('network-map-declared').textContent = metric ? fmtCompact(metric.maximum) : '—';
      byId('network-map-declared').title = metric ? fmt(metric.maximum) + ' TDH' : '';
      const total = values.reduce((sum, value) => sum + value, 0);
      byId('network-map-countries').textContent = metric ? fmtCompact(total) : '—';
      byId('network-map-countries').title = metric ? fmt(total) + ' TDH' : '';
      byId('network-map-unknown').textContent = metric
        ? 'Exact archived validating TDH for the roster on ' + dayDate(historical.day, true) + '.'
        : 'No verified historical TDH snapshot is available for this roster date.';
    } else if (metricMode) {
      const metric = signingMode ? data.signing : data.activity;
      byId('network-map-countries').classList.toggle('network-map-value-compact', true);
      byId('network-map-declared').title = '';
      byId('network-map-countries').title = '';
      labels.forEach((label, index) => { label.textContent =
        ['Machines', 'Measured', signingMode ? 'Avg. signed days' : 'Avg. participation',
          signingMode ? 'Period' : 'History since'][index]; });
      byId('network-map-machines').textContent = fmt(metric.tracked);
      byId('network-map-accounts').textContent = fmt(metric.measured);
      byId('network-map-declared').textContent = metricPct(metric.average_basis_points);
      byId('network-map-countries').textContent = signingMode ? 'Lifetime' : metricStart(metric);
      byId('network-map-unknown').textContent = signingMode
        ? 'Share of completed eligible days signed by each machine. Grey means no completed day yet.'
        : 'Useful work seen by this validator: a vote or block proposal in each rolling 15-minute window.';
    } else if (tdhMode) {
      byId('network-map-countries').classList.toggle('network-map-value-compact', false);
      labels.forEach((label, index) => { label.textContent =
        ['Machines', 'Accounts', 'Highest node', 'Total TDH'][index]; });
      byId('network-map-machines').textContent = fmt(data.machines);
      byId('network-map-accounts').textContent = fmt(data.accounts);
      byId('network-map-declared').textContent = fmtCompact(data.machine_weights.maximum);
      byId('network-map-declared').title = fmt(data.machine_weights.maximum) + ' TDH';
      byId('network-map-countries').textContent = fmtCompact(data.total_weight);
      byId('network-map-countries').title = fmt(data.total_weight) + ' TDH';
      byId('network-map-unknown').textContent =
        'Each cell is one machine. Colour shows its individual validating TDH on a logarithmic scale.';
    } else {
      byId('network-map-countries').classList.toggle('network-map-value-compact', false);
      byId('network-map-declared').title = '';
      byId('network-map-countries').title = '';
      labels.forEach((label, index) => { label.textContent =
        ['Machines', 'Accounts', 'Declared', 'Countries'][index]; });
      byId('network-map-machines').textContent = fmt(data.machines);
      byId('network-map-accounts').textContent = fmt(data.accounts);
      byId('network-map-declared').textContent = fmt(data.machines_declared);
      byId('network-map-countries').textContent = fmt(data.countries);
      byId('network-map-unknown').textContent =
        fmt(data.unknown.machines) + ' machines did not declare a continent · ' +
        pct(data.unknown.weight, data.total_weight) + ' of validating TDH';
    }
    byId('network-map-freshness').textContent =
      'Cycle ' + data.cycle_day + ' · updated ' +
      new Date(data.generated_at).toLocaleTimeString('en-GB', {
        hour: '2-digit', minute: '2-digit'
      });
    root.querySelectorAll('[data-network-map-mode]').forEach(button => {
      const active = button.dataset.networkMapMode === state.mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
      button.disabled = (button.dataset.networkMapMode === 'activity' && !data.activity) ||
        (button.dataset.networkMapMode === 'signing' && !data.signing) ||
        (button.dataset.networkMapMode === 'tdh' && !data.machine_weights);
    });
    renderTimeline();
    renderRows();
    drawMap();
  }

  root.querySelectorAll('[data-network-map-mode]').forEach(button => {
    button.addEventListener('click', () => {
      const mode = button.dataset.networkMapMode;
      if (!['validators', 'tdh', 'activity', 'signing'].includes(mode) || mode === state.mode ||
          (mode === 'activity' && !state.data?.activity) ||
          (mode === 'signing' && !state.data?.signing) ||
          (mode === 'tdh' && !state.data?.machine_weights)) return;
      stopTimeline();
      state.mode = mode;
      render();
    });
  });

  function stopTimeline() {
    if (state.timelineTimer !== null) {
      clearInterval(state.timelineTimer);
      state.timelineTimer = null;
    }
  }

  byId('network-map-timeline-range')?.addEventListener('input', event => {
    const items = timelineItems();
    const index = Number(event.target.value);
    if (!items?.length || !Number.isInteger(index) || index < 0 ||
        index > timelineMaximum()) return;
    stopTimeline();
    state.timelineIndex = index;
    render();
  });

  byId('network-map-timeline-play')?.addEventListener('click', () => {
    const items = timelineItems();
    if (!items?.length) return;
    if (state.timelineTimer !== null) {
      stopTimeline();
      renderTimeline();
      return;
    }
    if (state.timelineIndex === null || state.timelineIndex >= timelineMaximum()) {
      state.timelineIndex = 0;
    }
    state.timelineTimer = setInterval(() => {
      if (state.timelineIndex >= timelineMaximum()) {
        stopTimeline();
        renderTimeline();
        return;
      }
      state.timelineIndex = Math.min(timelineMaximum(),
        state.timelineIndex + TIMELINE_PLAY_INCREMENT);
      render();
    }, 400);
    render();
  });

  root.querySelectorAll('[data-network-map-zoom]').forEach(button => {
    button.addEventListener('click', () => {
      const action = button.dataset.networkMapZoom;
      if (action === 'reset') resetViewport();
      else zoomAt(state.scale * (action === 'in' ? 1.35 : 1 / 1.35));
    });
  });

  async function load() {
    const status = byId('network-map-status');
    const statusText = status.querySelector('span');
    try {
      if (!geometry) throw new Error('Invalid map geometry');
      if (options.data) {
        if (!valid(options.data)) throw new Error('Invalid map data');
        state.data = options.data;
        render();
        statusText.textContent = 'Validated network snapshot';
        status.dataset.state = 'live';
        return;
      }
      if (!fetchImpl) throw new Error('Fetch is unavailable');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      let response;
      try {
        response = await fetchImpl(SOURCE + '?t=' + Math.floor(Date.now() / 120000), {
          cache: 'no-store', credentials: 'omit', signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const payload = await response.json();
      if (!valid(payload)) throw new Error('Invalid or stale map data');
      if (destroyed) return;
      state.data = payload;
      render();
      statusText.textContent = 'Live public network view';
      status.dataset.state = 'live';
    } catch (error) {
      if (destroyed) return;
      statusText.textContent = 'Public network view unavailable';
      status.dataset.state = 'offline';
      byId('network-map-freshness').textContent = 'Waiting for a fresh validated roster';
      options.onError?.(error);
    }
  }

  load();
  return {
    reload: load,
    destroy() {
      destroyed = true;
      stopTimeline();
      root.replaceChildren();
    },
  };
}
