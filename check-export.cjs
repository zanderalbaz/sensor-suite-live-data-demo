const assert = require('node:assert/strict');
const fs = require('node:fs');

const appSource = fs.readFileSync('app.js', 'utf8');
const indexHtml = fs.readFileSync('index.html', 'utf8');
const stylesCss = fs.readFileSync('styles.css', 'utf8');

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = String(tagName).toUpperCase();
    this.value = '';
    this.textContent = '';
    this._innerHTML = '';
    this.disabled = false;
    this.open = false;
    this.options = [];
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.clickCount = 0;
    this.removed = false;
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, force) => {
        const shouldAdd = force === undefined ? !classes.has(name) : Boolean(force);
        if (shouldAdd) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
        return shouldAdd;
      },
      contains: (name) => classes.has(name),
    };
    this.style = {
      setProperty(name, value) {
        this[name] = value;
      },
      removeProperty(name) {
        delete this[name];
      },
    };
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    this.children = [];
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, []);
    }
    this.listeners.get(type).push(handler);
  }

  dispatch(type, event = {}) {
    const payload = {
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...event,
    };
    for (const handler of [...(this.listeners.get(type) || [])]) {
      handler(payload);
    }
    return payload;
  }

  click() {
    this.clickCount += 1;
    return this.dispatch('click');
  }

  remove() {
    this.removed = true;
  }

  scrollIntoView() {}
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeResponse(status, body, headers = {}) {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([key, value]) => [String(key).toLowerCase(), String(value)])
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        return normalizedHeaders.has(key) ? normalizedHeaders.get(key) : null;
      },
    },
    async json() {
      return typeof body === 'string' ? JSON.parse(body) : body;
    },
  };
}

function FakeBlob(parts, options = {}) {
  this.parts = parts;
  this.type = options.type || '';
  this.size = parts.join('').length;
}

function createEnvironment(options = {}) {
  const env = {
    fetchCalls: [],
    fetchHandler: null,
    createdBlobs: [],
    revokedBlobs: [],
    createdAnchors: [],
    documentListeners: new Map(),
    windowListeners: new Map(),
    elements: new Map(),
    storage: new Map(),
  };

  env.document = {
    hidden: false,
    visibilityState: 'visible',
    body: new FakeElement('body'),
    getElementById(id) {
      if (!env.elements.has(id)) {
        env.elements.set(id, new FakeElement('div'));
      }
      return env.elements.get(id);
    },
    querySelectorAll() {
      return [];
    },
    createElement(tagName) {
      const element = new FakeElement(tagName);
      if (String(tagName).toLowerCase() === 'a') {
        env.createdAnchors.push(element);
      }
      return element;
    },
    addEventListener(type, handler) {
      if (!env.documentListeners.has(type)) {
        env.documentListeners.set(type, []);
      }
      env.documentListeners.get(type).push(handler);
    },
  };

  env.window = {
    location: { pathname: '/', search: options.search || '' },
    localStorage: {
      getItem(key) {
        return env.storage.has(key) ? env.storage.get(key) : null;
      },
      setItem(key, value) {
        env.storage.set(key, String(value));
      },
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 2,
    clearInterval: () => {},
    addEventListener(type, handler) {
      if (!env.windowListeners.has(type)) {
        env.windowListeners.set(type, []);
      }
      env.windowListeners.get(type).push(handler);
    },
    Plotly: {
      react() {},
      purge() {},
      Plots: { resize() {} },
    },
  };

  env.history = { replaceState() {} };
  env.URL = {
    createObjectURL(blob) {
      const url = `blob:fake-${env.createdBlobs.length + 1}`;
      env.createdBlobs.push({ url, blob });
      return url;
    },
    revokeObjectURL(url) {
      env.revokedBlobs.push(url);
    },
  };
  env.requestAnimationFrame = (callback) => {
    callback();
    return 1;
  };
  env.fetch = (url, init = {}) => {
    const call = { url: String(url), init, index: env.fetchCalls.length };
    env.fetchCalls.push(call);
    if (!env.fetchHandler) {
      throw new Error('No fetch handler installed');
    }
    return env.fetchHandler(call, env);
  };
  return env;
}

function createApp(env) {
  const factory = new Function(
    'window',
    'document',
    'history',
    'fetch',
    'URL',
    'requestAnimationFrame',
    'Plotly',
    'Blob',
    `${appSource}
return {
  state,
  elements,
  initialize,
  initializeEvents,
  loadTelemetry,
  scheduleFilterLoad,
  localDateInputToUtcStart,
  localDateInputToUtcEnd,
  CSV_MISSING_NUMBER,
  CSV_BASE_HEADERS,
  isPlainCsvNumberText,
  neutralizeCsvFormula,
  escapeCsvField,
  formatCsvMetricCell,
  telemetryCsvColumns,
  buildTelemetryCsv,
  csvFilenamePart,
  csvDateSegment,
  buildDownloadFilename,
  downloadCsvAvailability,
  downloadStatusText,
  updateDownloadState,
  handleDownloadCsvClick
};`
  );
  const app = factory(
    env.window,
    env.document,
    env.history,
    env.fetch,
    env.URL,
    env.requestAnimationFrame,
    env.window.Plotly,
    FakeBlob
  );
  const { elements } = app;
  elements.stationInput.value = 'rut241-station-001';
  elements.rangePresetInput.options = ['6h', '24h', '72h', '7d', '30d', '90d', 'custom'].map((value) => ({
    value,
    disabled: false,
  }));
  elements.rangePresetInput.value = '24h';
  elements.chartAverageInput.options = ['raw', '5m', '15m', '30m', '1h', '3h', '6h', '24h'].map((value) => ({
    value,
    disabled: false,
  }));
  elements.chartAverageInput.value = 'raw';
  elements.utcOffsetInput.value = 'America/Denver';
  elements.pollIntervalInput.value = '5m';
  return app;
}

const DEFAULT_METRICS = [
  { key: 'SW_Downwelling', label: 'Shortwave Downwelling', unit: 'W/m2' },
  { key: 'Albedo', label: 'Albedo', unit: '%' },
  { key: 'Temperature', label: 'Air Temperature', unit: 'C' },
  { key: 'WindSpeed', label: 'Wind Speed', unit: 'mph' },
  { key: 'WindDirection', label: 'Wind Direction', unit: 'degrees' },
];

function makeRows() {
  return [
    {
      thing_name: 'rut241-station-001',
      station_label: 'Research, "Meadow"',
      event_timestamp_utc: '2026-12-14T11:00:00Z',
      ingest_timestamp_utc: '2026-12-14T11:01:00Z',
      derived: {
        SW_Downwelling: 123.456789,
        Albedo: -9999,
        Temperature: 5.125,
        WindSpeed: 0,
        WindDirection: 315,
        ExtraDerived: '=CMD()',
      },
    },
    {
      thing_name: '+station',
      station_label: '=HYPERLINK("http://example.com","x")',
      event_timestamp_utc: '2026-12-14T12:00:00Z',
      ingest_timestamp_utc: null,
      derived: {
        SW_Downwelling: null,
        Albedo: 42.5,
        Temperature: '-9999',
        WindSpeed: ' 2.500 ',
        WindDirection: '=1+1',
      },
    },
  ];
}

function makePayload(options = {}) {
  const rows = Object.prototype.hasOwnProperty.call(options, 'rows') ? options.rows : makeRows();
  const appliedResolution = options.appliedResolution || 'raw';
  const metadata = {
    generated_at_utc: '2026-12-14T12:00:00Z',
    environment: 'test',
    station: 'rut241-station-001',
    station_label: 'Research Meadow',
    source_mode: 'live-s3',
    raw_row_count: rows.length,
    returned_row_count: rows.length,
    requested_start_timestamp_utc: '2026-12-13T12:00:00Z',
    requested_end_timestamp_utc: '2026-12-14T12:00:00Z',
    range_preset: '24h',
    requested_resolution: appliedResolution,
    minimum_resolution: appliedResolution,
    applied_resolution: appliedResolution,
    source_files: [],
    available_stations: [
      { id: 'rut241-station-001', label: 'Research Meadow' },
      { id: 'rut241-station-002', label: 'billy barr' },
    ],
    warnings: options.warnings || [],
    ...(options.metadata || {}),
  };
  return {
    metadata,
    profile: { profile_id: 'test', display_name: 'Test', assumptions: [] },
    metrics: options.metrics || DEFAULT_METRICS,
    latest: {},
    rows,
  };
}

function setupValid(env, options = {}) {
  const app = createApp(env);
  const payload = makePayload(options);
  app.state.payload = payload;
  app.state.controls.station = payload.metadata.station;
  app.state.controls.rangePreset = payload.metadata.range_preset;
  app.state.controls.chartAverage = payload.metadata.applied_resolution;
  return { app, payload };
}

function parseCsv(text) {
  const records = [];
  let record = [];
  let field = '';
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      record.push(field);
      field = '';
    } else if (char === '\r' && text[index + 1] === '\n') {
      record.push(field);
      records.push(record);
      record = [];
      field = '';
      index += 1;
    } else {
      field += char;
    }
  }
  if (inQuotes) {
    throw new Error('Unterminated CSV quote');
  }
  if (field || record.length) {
    record.push(field);
    records.push(record);
  }
  return records;
}

async function flush(turns = 80) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

const testCases = [];
function testCase(name, fn) {
  testCases.push({ name, fn });
}

testCase('1. RFC 4180 escaping and formula neutralization helpers', () => {
  const env = createEnvironment();
  const app = createApp(env);
  assert.equal(app.escapeCsvField('plain'), 'plain');
  assert.equal(app.escapeCsvField('a,b'), '"a,b"');
  assert.equal(app.escapeCsvField('He said "hi"'), '"He said ""hi"""');
  assert.equal(app.escapeCsvField('line1\nline2'), '"line1\nline2"');
  assert.equal(app.escapeCsvField('line1\r\nline2'), '"line1\r\nline2"');
  assert.equal(app.escapeCsvField(null), '');
  assert.equal(app.escapeCsvField(undefined), '');
  assert.equal(app.escapeCsvField('=SUM(A1:A2)', true), "'=SUM(A1:A2)");
  assert.equal(app.escapeCsvField('+1', true), "'+1");
  assert.equal(app.escapeCsvField('-1', true), "'-1");
  assert.equal(app.escapeCsvField('@cmd', true), "'@cmd");
  assert.equal(app.escapeCsvField('\t=1', true), "'\t=1");
  assert.equal(app.escapeCsvField('\r=1', true), `"'\r=1"`);
  assert.equal(app.escapeCsvField('  =1', true), "'  =1");
  assert.equal(app.escapeCsvField('=SUM(A1,A2)', true), `"'=SUM(A1,A2)"`);
  assert.equal(app.escapeCsvField('=SUM(A1:A2)', false), '=SUM(A1:A2)');
  assert.equal(app.neutralizeCsvFormula('=1+1'), "'=1+1");
  assert.equal(app.neutralizeCsvFormula('  -2+3'), "'  -2+3");
  assert.equal(app.neutralizeCsvFormula('safe text'), 'safe text');
  assert.equal(app.isPlainCsvNumberText('+1'), true);
  assert.equal(app.isPlainCsvNumberText('-9999.0'), true);
  assert.equal(app.isPlainCsvNumberText('1e3'), true);
  assert.equal(app.isPlainCsvNumberText('=1+1'), false);
});

testCase('2. missing sentinel values become empty cells without corrupting numbers', () => {
  const env = createEnvironment();
  const app = createApp(env);
  assert.equal(app.formatCsvMetricCell(null), '');
  assert.equal(app.formatCsvMetricCell(undefined), '');
  assert.equal(app.formatCsvMetricCell(''), '');
  assert.equal(app.formatCsvMetricCell(-9999), '');
  assert.equal(app.formatCsvMetricCell('-9999'), '');
  assert.equal(app.formatCsvMetricCell('-9999.0'), '');
  assert.equal(app.formatCsvMetricCell(Number.NaN), '');
  assert.equal(app.formatCsvMetricCell(Number.POSITIVE_INFINITY), '');
  assert.equal(app.formatCsvMetricCell(0), '0');
  assert.equal(app.formatCsvMetricCell(-12.5), '-12.5');
  assert.equal(app.formatCsvMetricCell(' 2.500 '), '2.500');
  assert.equal(app.formatCsvMetricCell('=2+2'), "'=2+2");
  assert.equal(app.formatCsvMetricCell('text,with comma'), '"text,with comma"');
});

testCase('3. CSV columns follow metric definitions and append extra derived keys', () => {
  const env = createEnvironment();
  const app = createApp(env);
  const payload = {
    metrics: [
      { key: 'Temperature', label: 'Air Temperature', unit: 'C' },
      { key: 'Humidity', label: 'Relative Humidity', unit: '%RH' },
      { key: 'Custom', label: 'Custom Metric', unit: 'furlongs' },
      { key: 'NoUnit', label: '', unit: '' },
      { key: 'Temperature', label: 'Duplicate', unit: 'C' },
    ],
    rows: [
      { derived: { Temperature: 1, Extra: 2 } },
      { derived: { Extra: 3, Another: 4 } },
    ],
  };
  assert.deepEqual(app.telemetryCsvColumns(payload), [
    { key: 'Temperature', header: 'Air Temperature (°C)' },
    { key: 'Humidity', header: 'Relative Humidity (%)' },
    { key: 'Custom', header: 'Custom Metric (furlongs)' },
    { key: 'NoUnit', header: 'NoUnit' },
    { key: 'Extra', header: 'Extra' },
    { key: 'Another', header: 'Another' },
  ]);
});

testCase('4. built CSV has deterministic headers, CRLF records, escaping, and blanks', () => {
  const env = createEnvironment();
  const app = createApp(env);
  const payload = makePayload();
  const csv = app.buildTelemetryCsv(payload);
  assert.equal(csv.endsWith('\r\n'), true);
  assert.equal(csv.replace(/\r\n/g, '').includes('\n'), false);
  assert.equal(csv.replace(/\r\n/g, '').includes('\r'), false);
  assert.equal(csv.includes('=SUM('), false);
  assert.equal(csv.includes("'=HYPERLINK"), true);
  assert.equal(csv.includes("'=CMD()"), true);
  assert.equal(csv.includes("'=1+1"), true);
  assert.deepEqual(parseCsv(csv), [
    [
      'Station ID',
      'Station Name',
      'Event Timestamp (UTC)',
      'Ingest Timestamp (UTC)',
      'Shortwave Downwelling (W/m²)',
      'Albedo (%)',
      'Air Temperature (°C)',
      'Wind Speed (mph)',
      'Wind Direction (°)',
      'ExtraDerived',
    ],
    [
      'rut241-station-001',
      'Research, "Meadow"',
      '2026-12-14T11:00:00Z',
      '2026-12-14T11:01:00Z',
      '123.456789',
      '',
      '5.125',
      '0',
      '315',
      "'=CMD()",
    ],
    [
      "'+station",
      "'=HYPERLINK(\"http://example.com\",\"x\")",
      '2026-12-14T12:00:00Z',
      '',
      '',
      '42.5',
      '',
      '2.500',
      "'=1+1",
      '',
    ],
  ]);
  assert.equal(parseCsv(csv).every((record) => record.length === 10), true);
});

testCase('5. download filename derives from metadata and sanitizes station labels', () => {
  const env = createEnvironment();
  const app = createApp(env);
  assert.equal(
    app.buildDownloadFilename(makePayload()),
    'RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv'
  );
  assert.equal(
    app.buildDownloadFilename(makePayload({ appliedResolution: '1h' })),
    'RMBL_Research-Meadow_2026-12-13_2026-12-14_1h.csv'
  );
  const special = makePayload({
    metadata: { station_label: ' billy barr / #2 ', applied_resolution: '3h' },
  });
  assert.equal(
    app.buildDownloadFilename(special),
    'RMBL_billy-barr-2_2026-12-13_2026-12-14_3h.csv'
  );
  const fallback = makePayload({
    metadata: {
      station: '',
      station_label: '',
      requested_start_timestamp_utc: null,
      requested_end_timestamp_utc: null,
      applied_resolution: '',
    },
  });
  app.state.controls.chartAverage = '5m';
  assert.equal(
    app.buildDownloadFilename(fallback),
    'RMBL_Research-Meadow_2026-12-14_2026-12-14_5m.csv'
  );
  assert.equal(app.csvFilenamePart('  ', 'fallback'), 'fallback');
  assert.equal(app.csvDateSegment('bad', '2026-01-02T03:04:05Z'), '2026-01-02');
});

testCase('6. availability gates each disabled state and exposes the export status', () => {
  {
    const env = createEnvironment();
    const app = createApp(env);
    const availability = app.downloadCsvAvailability();
    assert.equal(availability.enabled, false);
    assert.equal(availability.reason, 'Load telemetry to enable the CSV download.');
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.requestInFlight = true;
    assert.equal(app.downloadCsvAvailability().reason, 'Loading telemetry for the current selection...');
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.filterLoadTimerId = 7;
    assert.equal(app.downloadCsvAvailability().reason, 'Loading telemetry for the current selection...');
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.controls.rangePreset = 'custom';
    app.state.controls.customStartUtc = '';
    app.state.controls.customEndUtc = '';
    assert.equal(
      app.downloadCsvAvailability().reason,
      'Choose both a start date and an end date for a custom range.'
    );
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.rateLimitedUntil = Date.now() + 60_000;
    assert.equal(
      app.downloadCsvAvailability().reason,
      'CSV download is unavailable while the API rate limit is active.'
    );
  }
  {
    const env = createEnvironment();
    const app = createApp(env);
    app.state.lastTelemetryFailed = true;
    assert.equal(
      app.downloadCsvAvailability().reason,
      'The latest telemetry request failed. CSV download is unavailable.'
    );
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.lastTelemetryFailed = true;
    assert.equal(
      app.downloadCsvAvailability().reason,
      'The latest telemetry request failed. CSV download will return after a successful refresh.'
    );
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.controls.station = 'rut241-station-002';
    assert.equal(
      app.downloadCsvAvailability().reason,
      'The loaded telemetry does not match the current selection yet.'
    );
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.controls.rangePreset = '6h';
    assert.equal(app.downloadCsvAvailability().enabled, false);
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.state.controls.chartAverage = '5m';
    assert.equal(app.downloadCsvAvailability().enabled, false);
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    const start = app.localDateInputToUtcStart('2026-12-01');
    const end = app.localDateInputToUtcEnd('2026-12-10');
    const payload = makePayload({
      metadata: {
        range_preset: 'custom',
        requested_start_timestamp_utc: start,
        requested_end_timestamp_utc: end,
      },
    });
    app.state.payload = payload;
    app.state.controls.rangePreset = 'custom';
    app.state.controls.customStartUtc = start;
    app.state.controls.customEndUtc = end;
    assert.equal(app.downloadCsvAvailability().enabled, true);
    app.state.controls.customEndUtc = app.localDateInputToUtcEnd('2026-12-11');
    assert.equal(
      app.downloadCsvAvailability().reason,
      'The loaded telemetry does not match the current selection yet.'
    );
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env, { rows: [] });
    assert.equal(
      app.downloadCsvAvailability().reason,
      'No telemetry rows are available for the current selection.'
    );
  }
  {
    const env = createEnvironment();
    const { app, payload } = setupValid(env, {
      warnings: ['No daily telemetry file was found for 2026-12-12.'],
    });
    const availability = app.downloadCsvAvailability();
    assert.equal(availability.enabled, true);
    assert.equal(availability.filename, 'RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv');
    assert.equal(
      app.downloadStatusText(availability),
      'Ready to export 2 rows for Research Meadow at Raw resolution '
        + '(RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv). '
        + 'Warning: No daily telemetry file was found for 2026-12-12.'
    );
    const single = app.downloadStatusText({
      enabled: true,
      payload: makePayload({ rows: [payload.rows[0]] }),
      filename: 'single.csv',
    });
    assert.equal(single.startsWith('Ready to export 1 row for Research Meadow at Raw resolution'), true);
  }
});

testCase('7. updateDownloadState toggles link attributes for disabled and ready states', () => {
  const env = createEnvironment();
  const app = createApp(env);
  const link = app.elements.downloadCsvLink;
  app.updateDownloadState();
  assert.equal(link.disabled, true);
  assert.equal(link.classList.contains('is-disabled'), true);
  assert.equal(link.classList.contains('is-ready'), false);
  assert.equal(link.getAttribute('aria-disabled'), 'true');
  assert.equal(link.getAttribute('tabindex'), '-1');
  assert.equal(link.hasAttribute('download'), false);
  assert.equal(link.download, '');
  assert.equal(
    app.elements.downloadCsvStatus.textContent,
    'Load telemetry to enable the CSV download.'
  );

  const payload = makePayload();
  app.state.payload = payload;
  app.updateDownloadState();
  assert.equal(link.disabled, false);
  assert.equal(link.classList.contains('is-disabled'), false);
  assert.equal(link.classList.contains('is-ready'), true);
  assert.equal(link.getAttribute('aria-disabled'), 'false');
  assert.equal(link.hasAttribute('tabindex'), false);
  assert.equal(link.hasAttribute('download'), true);
  assert.equal(link.getAttribute('download'), 'RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv');
  assert.equal(link.download, 'RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv');
  assert.equal(
    app.elements.downloadCsvStatus.textContent,
    'Ready to export 2 rows for Research Meadow at Raw resolution '
      + '(RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv).'
  );
});

testCase('8. enabled click downloads one Blob URL locally with no network request', () => {
  const env = createEnvironment();
  const { app, payload } = setupValid(env);
  app.initializeEvents();
  app.updateDownloadState();
  assert.equal(env.fetchCalls.length, 0);
  const event = app.elements.downloadCsvLink.click();
  assert.equal(event.defaultPrevented, true);
  assert.equal(env.fetchCalls.length, 0);
  assert.equal(env.createdBlobs.length, 1);
  assert.equal(env.createdBlobs[0].blob.type, 'text/csv;charset=utf-8');
  assert.deepEqual(env.createdBlobs[0].blob.parts, [app.buildTelemetryCsv(payload)]);
  assert.equal(env.createdAnchors.length, 1);
  const anchor = env.createdAnchors[0];
  assert.equal(anchor.href, env.createdBlobs[0].url);
  assert.equal(anchor.download, 'RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv');
  assert.equal(anchor.style.display, 'none');
  assert.equal(anchor.clickCount, 1);
  assert.equal(anchor.removed, true);
  assert.equal(env.document.body.children.includes(anchor), true);
  assert.deepEqual(env.revokedBlobs, [env.createdBlobs[0].url]);
});

testCase('9. disabled clicks prevent navigation and never create Blob or anchor side effects', () => {
  const scenarios = [
    () => {},
    (app) => {
      app.state.payload = makePayload();
      app.state.requestInFlight = true;
    },
    (app) => {
      app.state.payload = makePayload();
      app.state.lastTelemetryFailed = true;
    },
    (app) => {
      app.state.payload = makePayload();
      app.state.filterLoadTimerId = 3;
    },
  ];
  for (const configure of scenarios) {
    const env = createEnvironment();
    const app = createApp(env);
    app.initializeEvents();
    configure(app);
    app.updateDownloadState();
    const event = app.elements.downloadCsvLink.click();
    assert.equal(event.defaultPrevented, true);
    assert.equal(env.fetchCalls.length, 0);
    assert.equal(env.createdBlobs.length, 0);
    assert.equal(env.revokedBlobs.length, 0);
    assert.equal(env.createdAnchors.length, 0);
    assert.equal(app.elements.downloadCsvLink.classList.contains('is-disabled'), true);
  }
});

testCase('10. initialize disables download during load and enables it after success', async () => {
  const env = createEnvironment();
  const app = createApp(env);
  const payload = makePayload();
  env.fetchHandler = () => Promise.resolve(fakeResponse(200, payload));
  app.initialize();
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(app.state.requestInFlight, true);
  assert.equal(app.elements.downloadCsvLink.disabled, true);
  assert.equal(
    app.elements.downloadCsvStatus.textContent,
    'Loading telemetry for the current selection...'
  );
  await flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.state.payload, payload);
  assert.equal(app.state.lastTelemetryFailed, false);
  assert.equal(app.elements.downloadCsvLink.disabled, false);
  assert.equal(app.elements.downloadCsvLink.classList.contains('is-ready'), true);
  assert.equal(
    app.elements.downloadCsvLink.getAttribute('download'),
    'RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv'
  );
  assert.equal(
    app.elements.downloadCsvStatus.textContent,
    'Ready to export 2 rows for Research Meadow at Raw resolution '
      + '(RMBL_Research-Meadow_2026-12-13_2026-12-14_raw.csv).'
  );
});

testCase('11. failed refresh disables the previous payload until a later success', async () => {
  const env = createEnvironment();
  const { app, payload } = setupValid(env);
  app.initializeEvents();
  app.updateDownloadState();
  assert.equal(app.elements.downloadCsvLink.disabled, false);
  env.fetchHandler = () => Promise.resolve(fakeResponse(500, { error: 'boom' }));
  const failed = await app.loadTelemetry({ preserveMessages: true, source: 'manual' });
  assert.equal(failed, false);
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(app.state.payload, payload);
  assert.equal(app.state.lastTelemetryFailed, true);
  assert.equal(app.elements.downloadCsvLink.disabled, true);
  assert.equal(app.elements.downloadCsvLink.classList.contains('is-disabled'), true);
  assert.equal(app.elements.downloadCsvLink.getAttribute('aria-disabled'), 'true');
  assert.equal(
    app.elements.downloadCsvStatus.textContent,
    'The latest telemetry request failed. CSV download will return after a successful refresh.'
  );
  const blockedClick = app.elements.downloadCsvLink.click();
  assert.equal(blockedClick.defaultPrevented, true);
  assert.equal(env.createdBlobs.length, 0);

  env.fetchHandler = () => Promise.resolve(fakeResponse(200, makePayload()));
  const recovered = await app.loadTelemetry({ preserveMessages: true, source: 'manual' });
  assert.equal(recovered, true);
  assert.equal(env.fetchCalls.length, 2);
  assert.equal(app.state.lastTelemetryFailed, false);
  assert.equal(app.elements.downloadCsvLink.disabled, false);
  assert.equal(app.elements.downloadCsvLink.classList.contains('is-ready'), true);
  assert.equal(
    app.elements.downloadCsvStatus.textContent.startsWith('Ready to export 2 rows'),
    true
  );
});

testCase('12. filter changes and invalid custom ranges disable stale exports', async () => {
  {
    const env = createEnvironment();
    const { app, payload } = setupValid(env);
    app.initializeEvents();
    app.updateDownloadState();
    assert.equal(app.elements.downloadCsvLink.disabled, false);
    app.elements.stationInput.value = 'rut241-station-002';
    app.elements.stationInput.dispatch('change');
    assert.equal(app.state.controls.station, 'rut241-station-002');
    assert.equal(app.state.filterLoadTimerId, 1);
    assert.equal(app.state.payload, payload);
    assert.equal(app.elements.downloadCsvLink.disabled, true);
    assert.equal(
      app.elements.downloadCsvStatus.textContent,
      'Loading telemetry for the current selection...'
    );
    const event = app.elements.downloadCsvLink.click();
    assert.equal(event.defaultPrevented, true);
    assert.equal(env.createdBlobs.length, 0);
    assert.equal(env.createdAnchors.length, 0);
    assert.equal(env.fetchCalls.length, 0);
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.initializeEvents();
    app.state.controls.rangePreset = 'custom';
    app.state.controls.customStartUtc = app.localDateInputToUtcStart('2026-12-10');
    app.state.controls.customEndUtc = app.localDateInputToUtcEnd('2026-12-01');
    app.updateDownloadState();
    assert.equal(app.elements.downloadCsvLink.disabled, true);
    assert.equal(
      app.elements.downloadCsvStatus.textContent,
      'The end date must not be earlier than the start date.'
    );
    const event = app.elements.downloadCsvLink.click();
    assert.equal(event.defaultPrevented, true);
    assert.equal(env.createdBlobs.length, 0);
    const loaded = await app.loadTelemetry();
    assert.equal(loaded, false);
    assert.equal(env.fetchCalls.length, 0);
    assert.equal(app.state.lastTelemetryFailed, true);
    assert.equal(app.elements.downloadCsvLink.disabled, true);
  }
  {
    const env = createEnvironment();
    const { app } = setupValid(env);
    app.initializeEvents();
    app.state.controls.rangePreset = 'custom';
    app.state.controls.customStartUtc = '';
    app.state.controls.customEndUtc = '';
    app.updateDownloadState();
    assert.equal(app.elements.downloadCsvLink.disabled, true);
    assert.equal(
      app.elements.downloadCsvStatus.textContent,
      'Choose both a start date and an end date for a custom range.'
    );
  }
});

testCase('13. markup, styles, and local-only Blob implementation are wired correctly', () => {
  assert.equal(indexHtml.includes('class="panel download-panel"'), true);
  assert.equal(indexHtml.includes('id="download-csv-link"'), true);
  assert.equal(indexHtml.includes('class="action-button download-link is-disabled"'), true);
  assert.equal(indexHtml.includes('id="download-csv-status"'), true);
  assert.equal(indexHtml.includes('Download current window (CSV)'), true);
  assert.equal(/src="app\.js\?v=20261215a"/.test(indexHtml), true);
  assert.equal(/href="styles\.css\?v=20261215a"/.test(indexHtml), true);
  assert.equal(indexHtml.indexOf('download-panel') > indexHtml.indexOf('assumption-list'), true);
  assert.equal(indexHtml.indexOf('download-panel') < indexHtml.indexOf('<footer'), true);

  for (const selector of [
    '.download-panel',
    '.download-panel-copy',
    '.download-panel-actions',
    '.download-link.is-disabled',
    '.download-link.is-ready',
    '.download-status',
  ]) {
    assert.equal(stylesCss.includes(selector), true, `styles.css must include ${selector}`);
  }

  assert.equal((appSource.match(/URL\.createObjectURL/g) || []).length, 1);
  assert.equal((appSource.match(/URL\.revokeObjectURL/g) || []).length, 1);
  assert.equal((appSource.match(/new Blob\(/g) || []).length, 1);
  assert.equal(appSource.includes('image/png'), false);
  assert.equal(appSource.includes('downloadImage'), false);
  assert.equal(appSource.includes('type: "text/csv;charset=utf-8"'), true);
});

(async () => {
  let failed = 0;
  for (const { name, fn } of testCases) {
    try {
      await fn();
      console.log(`PASS ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${name}`);
      console.error(error);
    }
  }
  console.log(`\n${testCases.length - failed}/${testCases.length} export checks passed.`);
  process.exitCode = failed ? 1 : 0;
})();







