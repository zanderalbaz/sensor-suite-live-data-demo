const assert = require('node:assert/strict');
const fs = require('node:fs');

const appSource = fs.readFileSync('app.js', 'utf8');
const indexHtml = fs.readFileSync('index.html', 'utf8');

function makeElement(id) {
  const classes = new Set();
  return {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    options: [],
    children: [],
    classList: {
      add(...names) {
        names.forEach((name) => classes.add(name));
      },
      remove(...names) {
        names.forEach((name) => classes.delete(name));
      },
      toggle(name, force) {
        const shouldAdd = force === undefined ? !classes.has(name) : Boolean(force);
        if (shouldAdd) classes.add(name);
        else classes.delete(name);
        return shouldAdd;
      },
      contains(name) {
        return classes.has(name);
      },
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    addEventListener() {},
    setAttribute() {},
    removeAttribute() {},
  };
}

const elementsById = new Map();
const document = {
  getElementById(id) {
    if (!elementsById.has(id)) {
      elementsById.set(id, makeElement(id));
    }
    return elementsById.get(id);
  },
  querySelectorAll() {
    return [];
  },
  createElement(tag) {
    return makeElement(tag);
  },
  addEventListener() {},
};
const plotlyCalls = { react: [], purge: [], resize: [] };
const fakePlotly = {
  react(target, traces, layout, config) {
    plotlyCalls.react.push({ target, traces, layout, config });
  },
  purge(target) {
    plotlyCalls.purge.push(target);
  },
  Plots: {
    resize(target) {
      plotlyCalls.resize.push(target);
    },
  },
};
const window = {
  location: { pathname: '/', search: '' },
  localStorage: { getItem: () => null, setItem: () => {} },
  addEventListener() {},
  innerWidth: 1280,
  Plotly: fakePlotly,
};
const factory = new Function(
  'window',
  'document',
  'history',
  'fetch',
  'URL',
  'requestAnimationFrame',
  'Plotly',
  `${appSource}
return {
  state,
  elements,
  normalizeWindDirection,
  windDirectionSectorIndex,
  windDirectionLabel,
  windSpeedBinIndex,
  validWindObservation,
  buildWindRose,
  buildWindRoseTraces,
  windRoseLayout,
  windRoseMetaText,
  renderWindRose,
  clearWindRoseChart,
  tracePoints,
  plotlyCalls: null,
  WIND_ROSE_SECTOR_CENTERS,
  WIND_ROSE_SECTOR_WIDTH_DEGREES,
  WIND_ROSE_SPEED_BINS,
  COMPASS_LABELS
};`
);
const app = factory(
  window,
  document,
  { replaceState() {} },
  () => { throw new Error('Unexpected fetch during wind rose calculation test'); },
  {},
  (callback) => callback(),
  fakePlotly
);

const testCases = [];
function testCase(name, fn) {
  testCases.push({ name, fn });
}

const timestamp = '2026-12-14T11:00:00Z';
function windRow(direction, speed, eventTimestamp = timestamp) {
  return {
    event_timestamp_utc: eventTimestamp,
    derived: { WindDirection: direction, WindSpeed: speed },
  };
}
const centers = [
  0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5,
  180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5,
];
const labels = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

testCase('1. all 16 compass sector centers', () => {
  assert.deepEqual(app.WIND_ROSE_SECTOR_CENTERS, centers);
  assert.equal(app.WIND_ROSE_SECTOR_WIDTH_DEGREES, 22.5);
  assert.deepEqual(app.COMPASS_LABELS, labels);
  centers.forEach((center, index) => {
    assert.equal(app.windDirectionSectorIndex(center), index);
    assert.equal(app.windDirectionLabel(center), labels[index]);
  });
});

testCase('2. 0 and 360 degrees map to North', () => {
  assert.equal(app.normalizeWindDirection(0), 0);
  assert.equal(app.normalizeWindDirection(360), 0);
  assert.equal(app.windDirectionLabel(0), 'N');
  assert.equal(app.windDirectionLabel(360), 'N');
  assert.equal(app.windDirectionSectorIndex(360), 0);
});

testCase('3. negative angles normalize modulo 360', () => {
  assert.equal(app.normalizeWindDirection(-45), 315);
  assert.equal(app.normalizeWindDirection(-90), 270);
  assert.equal(app.normalizeWindDirection(-360), 0);
  assert.equal(app.windDirectionLabel(-45), 'NW');
  assert.equal(app.windDirectionLabel(-90), 'W');
  assert.equal(app.windDirectionLabel(-360), 'N');
  assert.equal(app.normalizeWindDirection(NaN), null);
  assert.equal(app.windDirectionLabel(NaN), '--');
});

testCase('4. 315 degrees maps to Northwest', () => {
  assert.equal(app.windDirectionSectorIndex(315), 14);
  assert.equal(app.windDirectionLabel(315), 'NW');
});

testCase('5. 45 degrees maps to Northeast', () => {
  assert.equal(app.windDirectionSectorIndex(45), 2);
  assert.equal(app.windDirectionLabel(45), 'NE');
});

testCase('6. exact 348.75-degree boundary belongs to North', () => {
  assert.equal(app.windDirectionSectorIndex(348.75), 0);
  assert.equal(app.windDirectionLabel(348.75), 'N');
});

testCase('7. exact 11.25-degree boundary belongs to NNE', () => {
  assert.equal(app.windDirectionSectorIndex(11.25), 1);
  assert.equal(app.windDirectionLabel(11.25), 'NNE');
});

testCase('8. values immediately on either side of sector boundaries', () => {
  assert.equal(app.windDirectionLabel(11.249), 'N');
  assert.equal(app.windDirectionLabel(11.251), 'NNE');
  assert.equal(app.windDirectionLabel(33.749), 'NNE');
  assert.equal(app.windDirectionLabel(33.751), 'NE');
  assert.equal(app.windDirectionLabel(348.749), 'NNW');
  assert.equal(app.windDirectionLabel(348.751), 'N');
  assert.equal(app.windDirectionLabel(326.249), 'NW');
  assert.equal(app.windDirectionLabel(326.25), 'NNW');
});

testCase('9. all wind speed bin boundaries', () => {
  const boundaryCases = [
    [0, 0], [0.0001, 0], [1.999, 0], [2, 1], [4.999, 1],
    [5, 2], [9.999, 2], [10, 3], [14.999, 3], [15, 4],
    [24.999, 4], [25, 5], [1000, 5],
  ];
  boundaryCases.forEach(([speed, expected]) => {
    assert.equal(app.windSpeedBinIndex(speed), expected, `speed ${speed}`);
  });
  assert.equal(app.WIND_ROSE_SPEED_BINS.length, 6);
  assert.deepEqual(
    app.WIND_ROSE_SPEED_BINS.map((bin) => bin.label),
    ['0–2 mph', '2–5 mph', '5–10 mph', '10–15 mph', '15–25 mph', '25+ mph']
  );
  assert.deepEqual(
    app.WIND_ROSE_SPEED_BINS.map((bin) => bin.color),
    ['#DCE5D8', '#A8BFA5', '#597D63', '#D5A44B', '#C26B3E', '#873F32']
  );
  assert.equal(app.windSpeedBinIndex(-0.1), null);
  assert.equal(app.windSpeedBinIndex(NaN), null);
  assert.equal(app.windSpeedBinIndex(Infinity), null);
});

testCase('10. zero-speed observations are preserved', () => {
  const rose = app.buildWindRose([windRow(90, 0), windRow(270, 0)]);
  assert.equal(rose.totalValidObservations, 2);
  assert.equal(rose.counts[4][0], 1);
  assert.equal(rose.counts[12][0], 1);
  assert.equal(rose.percentages[4][0], 50);
  assert.equal(rose.percentages[12][0], 50);
  assert.equal(app.validWindObservation(windRow(90, 0))?.speed, 0);
});

testCase('11. missing speed, direction, and timestamps are excluded', () => {
  const rows = [
    windRow(null, 5),
    windRow(90, null),
    windRow(undefined, 5),
    windRow(90, undefined),
    { event_timestamp_utc: timestamp, derived: { WindSpeed: 5 } },
    { event_timestamp_utc: timestamp, derived: { WindDirection: 90 } },
    { derived: { WindDirection: 90, WindSpeed: 5 } },
    windRow(90, 5, 'not-a-timestamp'),
    windRow(90, 5, ''),
    null,
    undefined,
  ];
  assert.equal(app.buildWindRose(rows).totalValidObservations, 0);
  assert.equal(app.tracePoints(rows, 'WindDirection').length, 0);
  rows.forEach((row) => assert.equal(app.validWindObservation(row), null));
});

testCase('12. negative speeds are excluded but zero remains valid', () => {
  const rows = [windRow(90, -0.1), windRow(90, -9999), windRow(90, 0)];
  const rose = app.buildWindRose(rows);
  assert.equal(rose.totalValidObservations, 1);
  assert.equal(rose.counts[4][0], 1);
  assert.equal(app.validWindObservation(windRow(90, -0.1)), null);
  assert.equal(app.validWindObservation(windRow(90, -9999)), null);
});

testCase('13. nonfinite direction and speed values are excluded', () => {
  const rows = [
    windRow(NaN, 5),
    windRow(Infinity, 5),
    windRow(-Infinity, 5),
    windRow(90, NaN),
    windRow(90, Infinity),
    windRow(90, -Infinity),
    windRow(90, 5),
  ];
  const rose = app.buildWindRose(rows);
  assert.equal(rose.totalValidObservations, 1);
  assert.equal(rose.counts[4][2], 1);
  assert.equal(app.tracePoints(rows, 'WindDirection').length, 1);
});

testCase('14. empty observation arrays return zeroed percentages and no traces', () => {
  for (const rows of [[], undefined, null, {}]) {
    const rose = app.buildWindRose(rows);
    assert.equal(rose.totalValidObservations, 0);
    assert.equal(rose.counts.flat().every((count) => count === 0), true);
    assert.equal(rose.percentages.flat().every((value) => value === 0), true);
    assert.equal(rose.percentages.flat().every(Number.isFinite), true);
    assert.deepEqual(app.buildWindRoseTraces(rose), []);
  }
});

testCase('15. known fixture percentages and total normalization equal 100 percent', () => {
  const rows = [windRow(315, 2), windRow(315, 4), windRow(45, 5)];
  const rose = app.buildWindRose(rows);
  assert.equal(rose.totalValidObservations, 3);
  const nw = 14;
  const ne = 2;
  const nwPercent = rose.percentages[nw].reduce((sum, value) => sum + value, 0);
  const nePercent = rose.percentages[ne].reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(nwPercent - 66.66666666666667) < 1e-9);
  assert.ok(Math.abs(nePercent - 33.333333333333336) < 1e-9);
  assert.deepEqual(rose.counts[nw], [0, 2, 0, 0, 0, 0]);
  assert.deepEqual(rose.counts[ne], [0, 0, 1, 0, 0, 0]);
  rose.counts.forEach((sectorCounts, sectorIndex) => {
    if (sectorIndex !== nw && sectorIndex !== ne) {
      assert.deepEqual(sectorCounts, [0, 0, 0, 0, 0, 0]);
    }
  });
  assert.ok(Math.abs(rose.percentages.flat().reduce((sum, value) => sum + value, 0) - 100) < 1e-9);

  const allBins = [0.5, 3, 7, 12, 20, 30].map((speed, index) =>
    windRow(index * 45, speed)
  );
  const allBinsRose = app.buildWindRose(allBins);
  assert.equal(allBinsRose.totalValidObservations, 6);
  assert.ok(Math.abs(allBinsRose.percentages.flat().reduce((sum, value) => sum + value, 0) - 100) < 1e-9);
  assert.equal(allBinsRose.speedBins.every((_, speedIndex) =>
    allBinsRose.counts.reduce((sum, sectorCounts) => sum + sectorCounts[speedIndex], 0) === 1
  ), true);
});

testCase('16. direction scatter and wind rose share identical valid populations', () => {
  const rows = [
    windRow(315, 2),
    windRow(0, 0),
    windRow(-45, 7),
    windRow(360, 5),
    windRow(null, 5),
    windRow(90, null),
    windRow(90, -1),
    windRow(NaN, 5),
    windRow(90, Infinity),
    windRow(90, 5, 'bad-time'),
    null,
    { event_timestamp_utc: timestamp, derived: {} },
  ];
  const points = app.tracePoints(rows, 'WindDirection');
  const rose = app.buildWindRose(rows);
  assert.equal(points.length, 4);
  assert.equal(rose.totalValidObservations, 4);
  assert.deepEqual(points.map((point) => point.y), [315, 0, 315, 0]);
  assert.equal(points.length, rose.totalValidObservations);
  const scatterSectorTotals = Array(16).fill(0);
  points.forEach((point) => {
    scatterSectorTotals[app.windDirectionSectorIndex(point.y)] += 1;
  });
  assert.deepEqual(
    rose.counts.map((sectorCounts) => sectorCounts.reduce((sum, count) => sum + count, 0)),
    scatterSectorTotals
  );
});

function payloadFor(rows, metadata = {}) {
  return {
    metadata: {
      station: 'rut241-station-001',
      range_preset: '24h',
      applied_resolution: 'raw',
      requested_start_timestamp_utc: '2026-12-13T12:00:00Z',
      requested_end_timestamp_utc: '2026-12-14T12:00:00Z',
      ...metadata,
    },
    rows,
  };
}

testCase('17. Plotly angular-axis configuration and rendered trace payload', () => {
  plotlyCalls.react.length = 0;
  plotlyCalls.purge.length = 0;
  const payload = payloadFor([windRow(315, 2), windRow(315, 4), windRow(45, 5)]);
  app.state.payload = payload;
  app.renderWindRose(payload);

  const chart = elementsById.get('weather-wind-rose-chart');
  const empty = elementsById.get('weather-wind-rose-empty');
  const meta = elementsById.get('weather-wind-rose-meta');
  assert.equal(chart.classList.contains('is-hidden'), false);
  assert.equal(empty.classList.contains('is-hidden'), true);
  assert.equal(meta.textContent, '3 valid wind observations · Raw resolution');
  const call = plotlyCalls.react.at(-1);
  assert.ok(call);
  assert.deepEqual(call.config, { responsive: true, displaylogo: false });
  assert.equal(call.traces.length, 6);
  assert.ok(call.traces.every((trace) => trace.type === 'barpolar'));
  assert.deepEqual(call.traces.map((trace) => trace.name), [
    '0–2 mph', '2–5 mph', '5–10 mph', '10–15 mph', '15–25 mph', '25+ mph',
  ]);
  assert.deepEqual(call.traces.map((trace) => trace.marker.color), [
    '#DCE5D8', '#A8BFA5', '#597D63', '#D5A44B', '#C26B3E', '#873F32',
  ]);
  call.traces.forEach((trace) => {
    assert.deepEqual(trace.theta, centers);
    assert.equal(trace.hovertemplate.includes('%{customdata[0]}'), true);
    assert.equal(trace.hovertemplate.includes('%{customdata[1]'), true);
    assert.equal(trace.hovertemplate.includes('Wind speed'), true);
    assert.equal(trace.hovertemplate.includes('Observations'), true);
    assert.equal(trace.hovertemplate.includes('Percent of all valid observations'), true);
    assert.equal(trace.hovertemplate.includes('Total valid observations'), true);
  });
  const trace25 = call.traces.find((trace) => trace.name === '2–5 mph');
  const trace510 = call.traces.find((trace) => trace.name === '5–10 mph');
  const nw = 14;
  const ne = 2;
  assert.ok(Math.abs(trace25.r[nw] - 200 / 3) < 1e-9);
  assert.ok(Math.abs(trace510.r[ne] - 100 / 3) < 1e-9);
  const nwHover = trace25.customdata[nw];
  assert.equal(nwHover[0], 'NW');
  assert.equal(nwHover[1], 315);
  assert.equal(nwHover[2], '2–5 mph');
  assert.equal(nwHover[3], 2);
  assert.ok(Math.abs(nwHover[4] - 200 / 3) < 1e-9);
  assert.equal(nwHover[5], 3);
  assert.ok(
    Math.abs(
      call.traces.reduce(
        (sum, trace) => sum + trace.r.reduce((traceSum, value) => traceSum + value, 0),
        0
      ) - 100
    ) < 1e-9
  );

  const layout = call.layout;
  assert.equal(layout.polar.angularaxis.direction, 'clockwise');
  assert.equal(layout.polar.angularaxis.rotation, 90);
  assert.deepEqual(layout.polar.angularaxis.tickvals, centers);
  assert.deepEqual(layout.polar.angularaxis.ticktext, labels);
  assert.equal(layout.polar.barmode, 'stack');
  assert.ok(layout.polar.bargap > 0 && layout.polar.bargap < 0.2);
  assert.equal(layout.polar.radialaxis.ticksuffix, '%');
  assert.equal(layout.showlegend, true);
  assert.equal(layout.legend.orientation, 'h');
  assert.equal(layout.font.family, 'Jost, sans-serif');
  assert.equal(layout.paper_bgcolor, 'rgba(0,0,0,0)');
  assert.equal(layout.plot_bgcolor, layout.polar.bgcolor);
  assert.equal(layout.polar.angularaxis.gridcolor, layout.polar.radialaxis.gridcolor);
  assert.equal(plotlyCalls.purge.length, 0);

  const rose = app.buildWindRose([windRow(315, 2), windRow(315, 4), windRow(45, 5)]);
  const aggregatedMeta = app.windRoseMetaText(rose, { applied_resolution: '1h' });
  assert.equal(aggregatedMeta.includes('1 hour mean resolution'), true);
  assert.equal(aggregatedMeta.includes('interval-averaged observations'), true);
  assert.equal(aggregatedMeta.includes('not instantaneous gusts or raw wind frequency'), true);
  assert.equal(app.windRoseMetaText(rose, { applied_resolution: 'raw' }).includes('interval-averaged'), false);
});

testCase('17b. stale wind rose data is cleared on empty or mismatched selections', () => {
  app.state.controls.station = 'rut241-station-001';
  plotlyCalls.react.length = 0;
  plotlyCalls.purge.length = 0;
  const fixture = payloadFor([windRow(315, 2), windRow(315, 4), windRow(45, 5)]);
  const chart = elementsById.get('weather-wind-rose-chart');
  const empty = elementsById.get('weather-wind-rose-empty');
  const meta = elementsById.get('weather-wind-rose-meta');
  app.renderWindRose(fixture);
  assert.equal(chart.classList.contains('is-hidden'), false);
  assert.equal(empty.classList.contains('is-hidden'), true);

  app.renderWindRose(payloadFor([]));
  assert.ok(plotlyCalls.purge.length >= 1);
  assert.equal(chart.classList.contains('is-hidden'), true);
  assert.equal(empty.classList.contains('is-hidden'), false);
  assert.equal(empty.textContent, 'No valid wind observations for the current selection.');
  assert.equal(meta.textContent, '');

  app.renderWindRose(fixture);
  assert.equal(chart.classList.contains('is-hidden'), false);
  const purgeBeforeMismatch = plotlyCalls.purge.length;
  app.state.controls.station = 'rut241-station-002';
  app.renderWindRose(fixture);
  assert.ok(plotlyCalls.purge.length > purgeBeforeMismatch);
  assert.equal(chart.classList.contains('is-hidden'), true);
  assert.equal(empty.textContent, 'Loading wind rose.');
  assert.equal(meta.textContent, '');
  app.state.controls.station = 'rut241-station-001';
});

testCase('18. no automatic wind rose PNG request or image lifecycle remains', () => {
  assert.equal(appSource.includes('/api/windrose'), false);
  assert.equal((appSource.match(/\bcreateObjectURL\b/g) || []).length, 1);
  assert.equal((appSource.match(/\brevokeObjectURL\b/g) || []).length, 1);
  assert.equal(appSource.includes('image/png'), false);
  assert.equal(appSource.includes('downloadImage'), false);
  assert.equal(appSource.includes('weather-wind-rose-image'), false);
  assert.equal(appSource.includes('windRoseUrl'), false);
  assert.equal(appSource.includes('windRoseRequest'), false);
  assert.equal(indexHtml.includes('weather-wind-rose-image'), false);
  assert.equal(indexHtml.includes('weather-wind-rose-chart'), true);
  assert.equal(indexHtml.includes('weather-wind-rose-meta'), true);
  assert.equal(appSource.includes('/api/telemetry'), true);
});

(async () => {
  let passed = 0;
  const failures = [];
  for (const { name, fn } of testCases) {
    try {
      fn();
      passed += 1;
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push({ name, error });
      console.log(`FAIL ${name}`);
      console.log(error?.stack || String(error));
    }
  }
  console.log(`\n${passed}/${testCases.length} wind rose checks passed.`);
  if (failures.length) {
    process.exitCode = 1;
  }
})();
