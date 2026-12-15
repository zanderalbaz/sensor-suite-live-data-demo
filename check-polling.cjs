const assert = require('node:assert/strict');
const fs = require('node:fs');

const appSource = fs.readFileSync('app.js', 'utf8');
const indexHtml = fs.readFileSync('index.html', 'utf8');

const realDateNow = Date.now;
let currentEnv = null;
Date.now = () => (currentEnv ? currentEnv.now : realDateNow());

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = String(tagName).toUpperCase();
    this.value = '';
    this.textContent = '';
    this._innerHTML = '';
    this.disabled = false;
    this.src = '';
    this.open = false;
    this.options = [];
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.scrollIntoViewCalls = [];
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
      values: () => [...classes],
    };
    this.style = {
      properties: new Map(),
      setProperty: (name, value) => this.style.properties.set(name, String(value)),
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
    this.dispatch('click');
  }

  change() {
    this.dispatch('change');
  }

  scrollIntoView(options) {
    this.scrollIntoViewCalls.push(options);
  }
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
    statusText: status === 429 ? 'Too Many Requests' : '',
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        return normalizedHeaders.has(key) ? normalizedHeaders.get(key) : null;
      },
    },
    async json() {
      return typeof body === 'string' ? JSON.parse(body) : body;
    },
    async blob() {
      return body;
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

function makePayload(options = {}) {
  const station = options.station || 'rut241-station-001';
  const rangePreset = options.rangePreset || '24h';
  const appliedResolution = options.appliedResolution || 'raw';
  const minimumResolution = options.minimumResolution || appliedResolution;
  const metadata = {
    generated_at_utc: '2026-12-14T12:00:00Z',
    environment: 'test',
    station,
    station_label: station === 'rut241-station-002' ? 'billy barr' : 'Research Meadow',
    source_mode: options.sourceMode || 'live-s3',
    raw_row_count: 1,
    returned_row_count: 1,
    latest_event_timestamp_utc: '2026-12-14T11:55:00Z',
    latest_ingest_timestamp_utc: '2026-12-14T12:00:00Z',
    requested_start_timestamp_utc: options.requestedStart || '2026-12-13T12:00:00Z',
    requested_end_timestamp_utc: options.requestedEnd || '2026-12-14T12:00:00Z',
    requested_day_count: options.requestedDayCount ?? 1,
    requested_window_duration_seconds: options.windowSeconds ?? 86400,
    range_preset: rangePreset,
    requested_resolution: options.requestedResolution || appliedResolution,
    minimum_resolution: minimumResolution,
    applied_resolution: appliedResolution,
    resolution_auto_coarsened: false,
    source_files: [
      {
        name: `${station}-2026-12-14.csv`,
        missing: false,
        source_kind: 'live-s3',
        row_count: 1,
        modified_at_utc: '2026-12-14T12:00:00Z',
        station_id: station,
        requested_day_utc: '2026-12-14',
      },
    ],
    available_stations: [
      { id: 'rut241-station-001', label: 'Research Meadow' },
      { id: 'rut241-station-002', label: 'billy barr' },
    ],
    warnings: options.warnings || [],
    ...(options.metadata || {}),
  };
  return {
    metadata,
    profile: {
      profile_id: 'test',
      display_name: 'Test',
      description: '',
      assumptions: options.assumptions || [],
    },
    metrics: options.metrics || [],
    latest: options.latest || {},
    rows: options.rows || [],
  };
}

function createEnvironment(options = {}) {
  const env = {
    now: Date.parse('2026-12-14T12:00:00Z'),
    timers: new Map(),
    nextTimerId: 1,
    fetchCalls: [],
    fetchHandler: null,
    createdBlobs: [],
    revokedBlobs: [],
    plotlyCalls: { react: [], purge: [], resize: [] },
    lastHistoryUrl: null,
    lastHistoryState: null,
    storage: new Map(),
    storageThrows: Boolean(options.localStorageThrows),
    hidden: Boolean(options.hidden),
    documentListeners: new Map(),
    windowListeners: new Map(),
    elements: new Map(),
    tabButtons: [],
    tabNavLinks: [],
  };
  if (Object.prototype.hasOwnProperty.call(options, 'storedPollInterval') && options.storedPollInterval !== null) {
    env.storage.set('rmbl.pollInterval', String(options.storedPollInterval));
  }

  env.setTimeout = (callback, delay = 0, ...args) => {
    const id = env.nextTimerId++;
    const ms = Math.max(Number(delay) || 0, 0);
    env.timers.set(id, { id, callback, args, at: env.now + ms, interval: null });
    return id;
  };
  env.clearTimeout = (id) => {
    env.timers.delete(id);
  };
  env.setInterval = (callback, delay = 0, ...args) => {
    const id = env.nextTimerId++;
    const ms = Math.max(Number(delay) || 0, 1);
    env.timers.set(id, { id, callback, args, at: env.now + ms, interval: ms });
    return id;
  };
  env.clearInterval = env.clearTimeout;
  env.flush = async () => {
    for (let i = 0; i < 40; i += 1) {
      await Promise.resolve();
    }
  };
  env.advanceTime = async (ms) => {
    const target = env.now + ms;
    let guard = 0;
    while (true) {
      let next = null;
      for (const timer of env.timers.values()) {
        if (timer.at <= target && (!next || timer.at < next.at || (timer.at === next.at && timer.id < next.id))) {
          next = timer;
        }
      }
      if (!next) {
        break;
      }
      guard += 1;
      if (guard > 5000) {
        throw new Error('Fake timer loop did not converge.');
      }
      env.now = next.at;
      if (next.interval !== null) {
        next.at = env.now + next.interval;
      } else {
        env.timers.delete(next.id);
      }
      next.callback(...next.args);
      await env.flush();
    }
    env.now = target;
    await env.flush();
  };

  env.document = {
    get hidden() {
      return env.hidden;
    },
    get visibilityState() {
      return env.hidden ? 'hidden' : 'visible';
    },
    getElementById(id) {
      if (!env.elements.has(id)) {
        env.elements.set(id, new FakeElement('div'));
      }
      return env.elements.get(id);
    },
    querySelectorAll(selector) {
      if (selector === '[data-tab-target]') {
        return env.tabButtons;
      }
      if (selector === '[data-tab-nav]') {
        return env.tabNavLinks;
      }
      return [];
    },
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    addEventListener(type, handler) {
      if (!env.documentListeners.has(type)) {
        env.documentListeners.set(type, []);
      }
      env.documentListeners.get(type).push(handler);
    },
  };
  env.setVisibility = (hidden) => {
    env.hidden = hidden;
    for (const handler of [...(env.documentListeners.get('visibilitychange') || [])]) {
      handler({});
    }
  };
  for (const tab of ['weather', 'full']) {
    const button = new FakeElement('button');
    button.dataset.tabTarget = tab;
    env.tabButtons.push(button);
    const link = new FakeElement('a');
    link.dataset.tabNav = tab;
    env.tabNavLinks.push(link);
  }

  env.window = {
    location: { pathname: '/', search: options.search || '' },
    localStorage: {
      getItem(key) {
        if (env.storageThrows) {
          throw new Error('localStorage unavailable');
        }
        return env.storage.has(key) ? env.storage.get(key) : null;
      },
      setItem(key, value) {
        if (env.storageThrows) {
          throw new Error('localStorage unavailable');
        }
        env.storage.set(key, String(value));
      },
    },
    setTimeout: env.setTimeout,
    clearTimeout: env.clearTimeout,
    setInterval: env.setInterval,
    clearInterval: env.clearInterval,
    addEventListener(type, handler) {
      if (!env.windowListeners.has(type)) {
        env.windowListeners.set(type, []);
      }
      env.windowListeners.get(type).push(handler);
    },
    Plotly: {
      react(target, traces, layout, config) {
        env.plotlyCalls.react.push({ target, traces, layout, config });
      },
      purge(target) {
        env.plotlyCalls.purge.push(target);
      },
      Plots: {
        resize(target) {
          env.plotlyCalls.resize.push(target);
        },
      },
    },
  };
  env.history = {
    replaceState(state, title, url) {
      env.lastHistoryState = state;
      env.lastHistoryUrl = url;
    },
  };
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

function parseQuery(url) {
  const index = url.indexOf('?');
  return new URLSearchParams(index >= 0 ? url.slice(index + 1) : '');
}

function telemetryCalls(env) {
  return env.fetchCalls.filter((call) => call.url.startsWith('/api/telemetry'));
}

function windRoseCalls(env) {
  return env.fetchCalls.filter((call) => call.url.startsWith('/api/windrose'));
}

function defaultFetchHandler(env, options = {}) {
  return (call) => {
    if (!call.url.startsWith('/api/telemetry')) {
      throw new Error(`Unexpected request URL: ${call.url}`);
    }
    const params = parseQuery(call.url);
    const payload = makePayload({
      station: params.get('station') || 'rut241-station-001',
      rangePreset: params.get('range') || '24h',
      appliedResolution: params.get('resolution') || 'raw',
      minimumResolution: params.get('resolution') || 'raw',
    });
    return Promise.resolve(fakeResponse(200, payload));
  };
}

function createApp(env) {
  currentEnv = env;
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
  initialize,
  initializeEvents,
  loadTelemetry,
  renderWindRose,
  setActiveTab,
  scheduleFilterLoad,
  scheduleNextPoll,
  handlePollTimer,
  handleVisibilityChange,
  renderNextPollIndicator,
  parseRetryAfterSeconds,
  clampRetryAfterSeconds,
  normalizePollIntervalValue,
  selectedPollIntervalMs,
  automaticRefreshSuspensionReason,
  telemetrySelectionKey,
  apiUrl,
  updateQueryString,
  clearPollingTimers,
  POLL_INTERVAL_OPTIONS,
  POLL_INTERVAL_STORAGE_KEY,
  FILTER_CHANGE_DEBOUNCE_MS
};`
  );
  const app = factory(
    env.window,
    env.document,
    env.history,
    env.fetch,
    env.URL,
    env.requestAnimationFrame,
    env.window.Plotly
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
  elements.pollIntervalInput.options = ['off', '1m', '5m', '15m'].map((value) => ({ value, disabled: false }));
  elements.pollIntervalInput.value = '5m';
  elements.rangeStartInput.value = '';
  elements.rangeEndInput.value = '';
  return app;
}

async function startApp(options = {}, fetchHandler = null) {
  const env = createEnvironment(options);
  const app = createApp(env);
  env.fetchHandler = fetchHandler || defaultFetchHandler(env, options.fetchOptions || {});
  app.initialize();
  await env.flush();
  return { env, app };
}

function createControlledFetch() {
  const telemetry = [];
  const handler = (call) => {
    if (call.url.startsWith('/api/telemetry')) {
      const entry = { call, ...deferred() };
      telemetry.push(entry);
      return entry.promise;
    }
    throw new Error(`Unexpected request URL: ${call.url}`);
  };
  return { telemetry, handler };
}

const testCases = [];
function testCase(name, fn) {
  testCases.push({ name, fn });
}

testCase('index exposes refresh interval options and manual refresh control', async () => {
  assert.match(indexHtml, /id="poll-interval-input"/);
  assert.match(indexHtml, /id="manual-refresh-button"/);
  assert.match(indexHtml, /<option value="off">Off<\/option>/);
  assert.match(indexHtml, /<option value="1m">1 Minute<\/option>/);
  assert.match(indexHtml, /<option value="5m" selected>5 Minutes<\/option>/);
  assert.match(indexHtml, /<option value="15m">15 Minutes<\/option>/);
  assert.match(indexHtml, /id="next-refresh"/);
});

testCase('defaults to 5 minute polling and schedules after completion', async () => {
  const { env, app } = await startApp();
  assert.equal(app.state.controls.pollInterval, '5m');
  assert.equal(app.elements.pollIntervalInput.value, '5m');
  assert.equal(app.elements.nextRefresh.textContent, '300s');
  assert.equal(telemetryCalls(env).length, 1);
  assert.equal(windRoseCalls(env).length, 0);
  assert.equal(env.createdBlobs.length, 0);
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(env.timers.size, 2);

  await env.advanceTime(299999);
  assert.equal(telemetryCalls(env).length, 1);
  await env.advanceTime(1);
  assert.equal(telemetryCalls(env).length, 2);
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(app.elements.nextRefresh.textContent, '300s');
});

testCase('restores stored interval, falls back for invalid storage, and persists changes', async () => {
  const restored = await startApp({ storedPollInterval: '15m' });
  assert.equal(restored.app.state.controls.pollInterval, '15m');
  assert.equal(restored.app.elements.pollIntervalInput.value, '15m');
  assert.equal(restored.app.elements.nextRefresh.textContent, '900s');
  assert.equal(restored.app.state.nextRefreshAt, restored.env.now + 900000);

  const invalid = await startApp({ storedPollInterval: 'bogus' });
  assert.equal(invalid.app.state.controls.pollInterval, '5m');
  assert.equal(invalid.app.elements.pollIntervalInput.value, '5m');
  assert.equal(invalid.app.elements.nextRefresh.textContent, '300s');

  const blocked = await startApp({ storedPollInterval: '15m', localStorageThrows: true });
  assert.equal(blocked.app.state.controls.pollInterval, '5m');
  blocked.app.elements.pollIntervalInput.value = '1m';
  blocked.app.elements.pollIntervalInput.change();
  assert.equal(blocked.app.state.controls.pollInterval, '1m');
  assert.equal(blocked.app.elements.nextRefresh.textContent, '60s');

  restored.app.elements.pollIntervalInput.value = '1m';
  restored.app.elements.pollIntervalInput.change();
  assert.equal(restored.app.state.controls.pollInterval, '1m');
  assert.equal(restored.env.storage.get('rmbl.pollInterval'), '1m');
  assert.equal(restored.app.elements.nextRefresh.textContent, '60s');
  assert.equal(restored.app.state.nextRefreshAt, restored.env.now + 60000);
  await restored.env.advanceTime(59999);
  assert.equal(telemetryCalls(restored.env).length, 1);
  await restored.env.advanceTime(1);
  assert.equal(telemetryCalls(restored.env).length, 2);
});

testCase('Off disables automatic polling while manual refresh still works', async () => {
  const { env, app } = await startApp();
  app.elements.pollIntervalInput.value = 'off';
  app.elements.pollIntervalInput.change();
  assert.equal(app.state.controls.pollInterval, 'off');
  assert.equal(app.elements.nextRefresh.textContent, 'Off');
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 0);

  await env.advanceTime(15 * 60 * 1000);
  assert.equal(telemetryCalls(env).length, 1);

  app.elements.manualRefreshButton.click();
  assert.equal(telemetryCalls(env).length, 2);
  await env.flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.elements.manualRefreshButton.disabled, false);
  assert.equal(app.elements.nextRefresh.textContent, 'Off');
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 0);
  await env.advanceTime(15 * 60 * 1000);
  assert.equal(telemetryCalls(env).length, 2);
});

testCase('manual refresh disables while in flight and ignores duplicate clicks', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  assert.equal(controlled.telemetry.length, 1);
  assert.equal(app.state.requestInFlight, true);
  assert.equal(app.elements.manualRefreshButton.disabled, true);
  assert.equal(app.elements.nextRefresh.textContent, 'Refreshing...');

  app.elements.manualRefreshButton.click();
  assert.equal(controlled.telemetry.length, 1);

  controlled.telemetry[0].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.elements.manualRefreshButton.disabled, false);
  assert.equal(app.elements.nextRefresh.textContent, '300s');

  app.elements.manualRefreshButton.click();
  assert.equal(controlled.telemetry.length, 2);
  assert.equal(app.elements.manualRefreshButton.disabled, true);
  app.elements.manualRefreshButton.click();
  assert.equal(controlled.telemetry.length, 2);

  controlled.telemetry[1].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.elements.manualRefreshButton.disabled, false);
  assert.equal(app.elements.nextRefresh.textContent, '300s');
});

testCase('manual refresh preserves selection, tab, timezone, and custom dates', async () => {
  const { env, app } = await startApp();
  assert.equal(app.state.activeTab, 'weather');
  app.elements.tabButtons[1].click();
  assert.equal(app.state.activeTab, 'full');

  app.elements.utcOffsetInput.value = '+05:30';
  app.elements.utcOffsetInput.change();
  await env.flush();
  assert.equal(app.state.controls.utcOffset, '+05:30');
  assert.equal(telemetryCalls(env).length, 1);
  assert.equal(app.state.nextRefreshAt, env.now + 300000);

  app.elements.stationInput.value = 'rut241-station-002';
  app.elements.rangePresetInput.value = 'custom';
  app.elements.rangeStartInput.value = '2026-12-01';
  app.elements.rangeEndInput.value = '2026-12-10';
  app.elements.chartAverageInput.value = '1h';

  app.elements.manualRefreshButton.click();
  assert.equal(telemetryCalls(env).length, 2);
  const query = parseQuery(telemetryCalls(env)[1].url);
  assert.equal(query.get('station'), 'rut241-station-002');
  assert.equal(query.get('range'), 'custom');
  assert.equal(query.get('resolution'), '1h');
  assert.equal(query.get('timezone'), '+05:30');
  assert.ok(query.get('start').startsWith('2026-11-30'));
  assert.ok(query.get('end').startsWith('2026-12-10'));
  await env.flush();
  assert.equal(app.state.activeTab, 'full');
  assert.equal(windRoseCalls(env).length, 0);
  assert.equal(env.createdBlobs.length, 0);
  assert.equal(app.state.payload.metadata.station, 'rut241-station-002');
  assert.equal(app.state.controls.utcOffset, '+05:30');
  assert.equal(app.elements.nextRefresh.textContent, 'Suspended (Custom Range)');
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 0);
  const historyQuery = parseQuery(env.lastHistoryUrl);
  assert.equal(historyQuery.get('utcOffset'), '+05:30');
  assert.equal(historyQuery.get('range'), 'custom');
});

testCase('changing interval while a request is in flight waits for completion', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  controlled.telemetry[0].resolve(fakeResponse(200, makePayload()));
  await env.flush();

  app.elements.pollIntervalInput.value = '1m';
  app.elements.pollIntervalInput.change();
  assert.equal(env.storage.get('rmbl.pollInterval'), '1m');
  assert.equal(app.state.nextRefreshAt, env.now + 60000);
  assert.equal(app.elements.nextRefresh.textContent, '60s');

  await env.advanceTime(60000);
  assert.equal(controlled.telemetry.length, 2);
  assert.equal(app.state.requestInFlight, true);
  assert.equal(app.state.nextRefreshAt, null);

  app.elements.pollIntervalInput.value = '15m';
  app.elements.pollIntervalInput.change();
  assert.equal(env.storage.get('rmbl.pollInterval'), '15m');
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 0);
  assert.equal(app.elements.nextRefresh.textContent, 'Refreshing...');

  controlled.telemetry[1].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.state.nextRefreshAt, env.now + 900000);
  assert.equal(app.elements.nextRefresh.textContent, '900s');
  assert.equal(env.timers.size, 2);
  await env.advanceTime(899999);
  assert.equal(controlled.telemetry.length, 2);
  await env.advanceTime(1);
  assert.equal(controlled.telemetry.length, 3);
});

testCase('filter changes debounce and coalesce rapid station/date/average updates', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  controlled.telemetry[0].resolve(fakeResponse(200, makePayload()));
  await env.flush();

  app.elements.stationInput.value = 'rut241-station-002';
  app.elements.stationInput.change();
  app.elements.rangePresetInput.value = 'custom';
  app.elements.rangePresetInput.change();
  app.elements.rangeStartInput.value = '2026-12-02';
  app.elements.rangeStartInput.change();
  app.elements.rangeEndInput.value = '2026-12-05';
  app.elements.rangeEndInput.change();
  app.elements.chartAverageInput.value = '15m';
  app.elements.chartAverageInput.change();
  assert.equal(controlled.telemetry.length, 1);
  assert.ok(app.state.filterLoadTimerId !== null);

  await env.advanceTime(249);
  assert.equal(controlled.telemetry.length, 1);
  await env.advanceTime(1);
  assert.equal(controlled.telemetry.length, 2);
  const query = parseQuery(controlled.telemetry[1].call.url);
  assert.equal(query.get('station'), 'rut241-station-002');
  assert.equal(query.get('range'), 'custom');
  assert.equal(query.get('resolution'), '15m');
  assert.ok(query.get('start').startsWith('2026-12-02'));
  assert.ok(query.get('end').startsWith('2026-12-06'));

  controlled.telemetry[1].resolve(
    fakeResponse(
      200,
      makePayload({
        station: 'rut241-station-002',
        rangePreset: 'custom',
        appliedResolution: '15m',
        minimumResolution: '15m',
      })
    )
  );
  await env.flush();

  app.elements.stationInput.value = 'rut241-station-001';
  app.elements.rangePresetInput.value = '7d';
  app.elements.chartAverageInput.value = '15m';
  app.elements.form.dispatch('submit');
  assert.equal(controlled.telemetry.length, 3);

  app.elements.stationInput.value = 'rut241-station-002';
  app.elements.form.dispatch('submit');
  assert.equal(controlled.telemetry.length, 4);
  assert.equal(controlled.telemetry[2].call.init.signal.aborted, true);

  controlled.telemetry[3].resolve(
    fakeResponse(
      200,
      makePayload({
        station: 'rut241-station-002',
        rangePreset: '7d',
        appliedResolution: '15m',
        minimumResolution: '15m',
      })
    )
  );
  await env.flush();
  assert.equal(app.state.payload.metadata.station, 'rut241-station-002');
  assert.equal(app.elements.stationName.textContent, 'billy barr');
  assert.equal(app.elements.connectionStatus.textContent, 'Live');
  assert.equal(app.state.nextRefreshAt, env.now + 300000);

  const scheduledAfterLatest = app.state.nextRefreshAt;
  controlled.telemetry[2].resolve(
    fakeResponse(
      200,
      makePayload({
        station: 'rut241-station-001',
        rangePreset: '7d',
        appliedResolution: '15m',
        minimumResolution: '15m',
      })
    )
  );
  await env.flush();
  assert.equal(app.state.payload.metadata.station, 'rut241-station-002');
  assert.equal(app.elements.stationName.textContent, 'billy barr');
  assert.equal(app.elements.connectionStatus.textContent, 'Live');
  assert.equal(app.state.nextRefreshAt, scheduledAfterLatest);
});

testCase('aborting an in-flight request suppresses errors and stale scheduling', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  controlled.telemetry[0].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.elements.connectionStatus.textContent, 'Live');

  app.elements.stationInput.value = 'rut241-station-002';
  app.elements.stationInput.change();
  await env.advanceTime(250);
  assert.equal(controlled.telemetry.length, 2);
  assert.equal(app.state.requestInFlight, true);

  app.elements.stationInput.value = 'rut241-station-001';
  app.elements.stationInput.change();
  assert.equal(controlled.telemetry[1].call.init.signal.aborted, true);
  assert.equal(app.state.activeTelemetryRequest, null);
  assert.equal(app.state.nextRefreshAt, null);
  const statusChildBeforeAbort = app.elements.statusBar.children[0];

  controlled.telemetry[1].reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  await env.flush();
  assert.equal(app.elements.connectionStatus.textContent, 'Live');
  assert.equal(app.elements.statusBar.children[0], statusChildBeforeAbort);
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(controlled.telemetry.length, 2);
  assert.equal(app.elements.nextRefresh.textContent, 'Refreshing...');

  await env.advanceTime(250);
  assert.equal(controlled.telemetry.length, 3);
  controlled.telemetry[2].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(app.elements.nextRefresh.textContent, '300s');
  assert.equal(env.timers.size, 2);
});

testCase('429 with numeric Retry-After sets cooldown and blocks manual retry', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  app.elements.pollIntervalInput.value = '1m';
  app.elements.pollIntervalInput.change();
  controlled.telemetry[0].resolve(fakeResponse(429, { error: 'rate limited' }, { 'Retry-After': '120' }));
  await env.flush();

  assert.equal(app.elements.connectionStatus.textContent, 'Rate limited');
  assert.equal(app.elements.nextRefresh.textContent, 'Rate limited (120s)');
  assert.equal(app.state.nextRefreshAt, env.now + 120000);
  assert.equal(app.state.requestInFlight, false);
  assert.equal(controlled.telemetry.length, 1);
  assert.equal(env.timers.size, 2);

  await env.advanceTime(10000);
  assert.equal(app.elements.nextRefresh.textContent, 'Rate limited (110s)');
  app.elements.manualRefreshButton.click();
  await env.flush();
  assert.equal(controlled.telemetry.length, 1);
  assert.equal(app.elements.connectionStatus.textContent, 'Rate limited');
  assert.equal(app.elements.nextRefresh.textContent, 'Rate limited (110s)');
  assert.equal(app.state.nextRefreshAt, env.now + 110000);
  assert.equal(
    app.elements.statusBar.children[0].textContent,
    'Rate limit cooldown is still active for 110 more seconds. Please wait before retrying.'
  );
  assert.equal(env.timers.size, 2);

  await env.advanceTime(110000);
  assert.equal(controlled.telemetry.length, 2);
  assert.equal(app.state.requestInFlight, true);
  controlled.telemetry[1].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.elements.connectionStatus.textContent, 'Live');
  assert.equal(app.elements.nextRefresh.textContent, '60s');
  assert.equal(app.state.nextRefreshAt, env.now + 60000);
});

testCase('429 honors HTTP-date Retry-After and absent header defaults to 60s', async () => {
  const dated = createControlledFetch();
  const dateApp = await startApp({}, dated.handler);
  dateApp.app.elements.pollIntervalInput.value = '1m';
  dateApp.app.elements.pollIntervalInput.change();
  const retryAt = new Date(dateApp.env.now + 90000).toUTCString();
  dated.telemetry[0].resolve(fakeResponse(429, { error: 'slow down' }, { 'Retry-After': retryAt }));
  await dateApp.env.flush();
  assert.equal(dateApp.app.elements.nextRefresh.textContent, 'Rate limited (90s)');
  assert.equal(dateApp.app.state.nextRefreshAt, dateApp.env.now + 90000);
  assert.equal(dateApp.env.timers.size, 2);
  await dateApp.env.advanceTime(90000);
  assert.equal(dated.telemetry.length, 2);

  const absent = createControlledFetch();
  const absentApp = await startApp({}, absent.handler);
  absent.telemetry[0].resolve(fakeResponse(429, { error: 'slow down' }));
  await absentApp.env.flush();
  assert.equal(absentApp.app.elements.nextRefresh.textContent, 'Rate limited (60s)');
  assert.equal(absentApp.app.state.nextRefreshAt, absentApp.env.now + 300000);
  assert.equal(absentApp.env.timers.size, 2);
  await absentApp.env.advanceTime(60000);
  assert.equal(absentApp.app.elements.nextRefresh.textContent, '240s');
  assert.equal(absent.telemetry.length, 1);
  await absentApp.env.advanceTime(240000);
  assert.equal(absent.telemetry.length, 2);

  assert.equal(absentApp.app.parseRetryAfterSeconds(null), 60);
  assert.equal(absentApp.app.parseRetryAfterSeconds(''), 60);
  assert.equal(absentApp.app.parseRetryAfterSeconds('bogus'), 60);
  assert.equal(absentApp.app.parseRetryAfterSeconds('0'), 60);
  assert.equal(absentApp.app.parseRetryAfterSeconds('45'), 45);
  assert.equal(absentApp.app.parseRetryAfterSeconds('9999'), 300);
  assert.equal(absentApp.app.clampRetryAfterSeconds(0), 1);
});

testCase('hidden tab at startup pauses polling and visibility resumes countdown', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({ hidden: true }, controlled.handler);
  controlled.telemetry[0].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(app.elements.nextRefresh.textContent, 'Paused (tab hidden)');
  assert.equal(env.timers.size, 0);

  env.setVisibility(false);
  await env.flush();
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(app.elements.nextRefresh.textContent, '300s');
  assert.equal(env.timers.size, 2);
  await env.advanceTime(300000);
  assert.equal(controlled.telemetry.length, 2);
});

testCase('hiding suspends timers and resuming before due restores remaining countdown', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  controlled.telemetry[0].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  const dueAt = app.state.nextRefreshAt;

  await env.advanceTime(100000);
  env.setVisibility(true);
  assert.equal(app.elements.nextRefresh.textContent, 'Paused (tab hidden)');
  assert.equal(app.state.nextRefreshAt, dueAt);
  assert.equal(env.timers.size, 0);
  await env.advanceTime(60000);
  assert.equal(controlled.telemetry.length, 1);

  env.setVisibility(false);
  await env.flush();
  assert.equal(app.state.nextRefreshAt, dueAt);
  assert.equal(app.elements.nextRefresh.textContent, '140s');
  assert.equal(env.timers.size, 2);
  await env.advanceTime(139999);
  assert.equal(controlled.telemetry.length, 1);
  await env.advanceTime(1);
  assert.equal(controlled.telemetry.length, 2);
  controlled.telemetry[1].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(app.elements.nextRefresh.textContent, '300s');
});

testCase('resuming after the due time performs one catch-up refresh', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  controlled.telemetry[0].resolve(fakeResponse(200, makePayload()));
  await env.flush();

  env.setVisibility(true);
  await env.advanceTime(400000);
  assert.equal(controlled.telemetry.length, 1);
  env.setVisibility(false);
  await env.flush();
  assert.equal(controlled.telemetry.length, 2);
  assert.equal(app.state.requestInFlight, true);
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(app.elements.nextRefresh.textContent, 'Refreshing...');
  assert.equal(env.timers.size, 0);

  controlled.telemetry[1].resolve(fakeResponse(200, makePayload()));
  await env.flush();
  assert.equal(app.state.requestInFlight, false);
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(app.elements.nextRefresh.textContent, '300s');
  assert.equal(env.timers.size, 2);
  await env.advanceTime(300000);
  assert.equal(controlled.telemetry.length, 3);
});

testCase('long and custom ranges suspend automatic refresh while manual refresh still works', async () => {
  const { env, app } = await startApp();
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(env.timers.size, 2);

  app.elements.rangePresetInput.value = '30d';
  app.elements.rangePresetInput.change();
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 1);
  await env.advanceTime(250);
  await env.flush();
  assert.equal(telemetryCalls(env).length, 2);
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(app.elements.nextRefresh.textContent, 'Suspended (30 Days)');
  assert.equal(env.timers.size, 0);

  app.elements.manualRefreshButton.click();
  await env.flush();
  assert.equal(telemetryCalls(env).length, 3);
  assert.equal(app.elements.nextRefresh.textContent, 'Suspended (30 Days)');
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 0);

  app.elements.rangePresetInput.value = '90d';
  app.elements.rangePresetInput.change();
  await env.advanceTime(250);
  await env.flush();
  assert.equal(telemetryCalls(env).length, 4);
  assert.equal(app.elements.nextRefresh.textContent, 'Suspended (90 Days)');
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 0);

  app.elements.rangePresetInput.value = 'custom';
  app.elements.rangePresetInput.change();
  app.elements.rangeStartInput.value = '2026-12-10';
  app.elements.rangeStartInput.change();
  app.elements.rangeEndInput.value = '2026-12-13';
  app.elements.rangeEndInput.change();
  await env.advanceTime(250);
  await env.flush();
  assert.equal(telemetryCalls(env).length, 5);
  assert.equal(app.elements.nextRefresh.textContent, 'Suspended (Custom Range)');
  assert.equal(app.state.nextRefreshAt, null);
  assert.equal(env.timers.size, 0);

  app.elements.rangePresetInput.value = '24h';
  app.elements.rangePresetInput.change();
  await env.advanceTime(250);
  await env.flush();
  assert.equal(telemetryCalls(env).length, 6);
  assert.equal(app.elements.nextRefresh.textContent, '300s');
  assert.equal(app.state.nextRefreshAt, env.now + 300000);
  assert.equal(env.timers.size, 2);

  await env.advanceTime(300000);
  assert.equal(telemetryCalls(env).length, 7);
});

testCase('wind rose renders from accepted telemetry with one request and no PNG lifecycle', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  const windRows = [
    { event_timestamp_utc: '2026-12-14T11:00:00Z', derived: { WindDirection: 315, WindSpeed: 2 } },
    { event_timestamp_utc: '2026-12-14T11:01:00Z', derived: { WindDirection: 315, WindSpeed: 4 } },
    { event_timestamp_utc: '2026-12-14T11:02:00Z', derived: { WindDirection: 45, WindSpeed: 5 } },
  ];
  controlled.telemetry[0].resolve(fakeResponse(200, makePayload({ rows: windRows })));
  await env.flush();

  assert.equal(controlled.telemetry.length, 1);
  assert.equal(windRoseCalls(env).length, 0);
  assert.equal(env.createdBlobs.length, 0);
  assert.equal(env.revokedBlobs.length, 0);

  const roseCall = [...env.plotlyCalls.react]
    .reverse()
    .find((call) => call.target === app.elements.weatherWindRoseChart);
  assert.ok(roseCall);
  assert.equal(roseCall.traces.length, 6);
  assert.ok(roseCall.traces.every((trace) => trace.type === 'barpolar'));
  assert.equal(roseCall.layout.polar.barmode, 'stack');
  assert.equal(roseCall.layout.polar.angularaxis.direction, 'clockwise');
  assert.equal(roseCall.layout.polar.angularaxis.rotation, 90);
  assert.deepEqual(roseCall.traces[0].theta, [
    0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5, 180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5,
  ]);
  const nwIndex = 14;
  const neIndex = 2;
  assert.ok(Math.abs(roseCall.traces[1].r[nwIndex] - 200 / 3) < 1e-9);
  assert.ok(Math.abs(roseCall.traces[2].r[neIndex] - 100 / 3) < 1e-9);
  assert.equal(app.elements.weatherWindRoseChart.classList.contains('is-hidden'), false);
  assert.equal(app.elements.weatherWindRoseEmpty.classList.contains('is-hidden'), true);
  assert.equal(app.elements.weatherWindRoseMeta.textContent, '3 valid wind observations · Raw resolution');
  assert.equal(env.timers.size, 2);

  app.elements.tabButtons[1].click();
  assert.equal(app.state.activeTab, 'full');
  app.elements.tabButtons[0].click();
  assert.equal(app.state.activeTab, 'weather');
  await env.flush();
  assert.equal(controlled.telemetry.length, 1);
  assert.equal(windRoseCalls(env).length, 0);
  assert.ok(
    env.plotlyCalls.react.filter((call) => call.target === app.elements.weatherWindRoseChart).length >= 2
  );

  app.elements.stationInput.value = 'rut241-station-002';
  app.elements.stationInput.change();
  assert.equal(app.elements.weatherWindRoseChart.classList.contains('is-hidden'), true);
  assert.equal(app.elements.weatherWindRoseEmpty.textContent, 'Loading wind rose.');
  await env.advanceTime(250);
  assert.equal(controlled.telemetry.length, 2);
  controlled.telemetry[1].resolve(
    fakeResponse(200, makePayload({ station: 'rut241-station-002', rows: [] }))
  );
  await env.flush();
  assert.equal(windRoseCalls(env).length, 0);
  assert.equal(app.elements.weatherWindRoseChart.classList.contains('is-hidden'), true);
  assert.equal(app.elements.weatherWindRoseEmpty.classList.contains('is-hidden'), false);
  assert.equal(app.elements.weatherWindRoseEmpty.textContent, 'No valid wind observations for the current selection.');
  assert.equal(app.elements.weatherWindRoseMeta.textContent, '');
  assert.ok(env.plotlyCalls.purge.length >= 1);
  assert.equal(env.createdBlobs.length, 0);
});

testCase('wind rose updates across timezone, resolution, range, manual, automatic, and resize flows', async () => {
  const controlled = createControlledFetch();
  const { env, app } = await startApp({}, controlled.handler);
  const windRows = [
    { event_timestamp_utc: '2026-12-14T11:00:00Z', derived: { WindDirection: 315, WindSpeed: 2 } },
    { event_timestamp_utc: '2026-12-14T11:01:00Z', derived: { WindDirection: 315, WindSpeed: 4 } },
    { event_timestamp_utc: '2026-12-14T11:02:00Z', derived: { WindDirection: 45, WindSpeed: 5 } },
  ];
  const roseCalls = () =>
    env.plotlyCalls.react.filter((call) => call.target === app.elements.weatherWindRoseChart);

  controlled.telemetry[0].resolve(fakeResponse(200, makePayload({ rows: windRows })));
  await env.flush();
  assert.equal(roseCalls().length, 1);
  assert.equal(controlled.telemetry.length, 1);

  app.elements.utcOffsetInput.value = '+05:30';
  app.elements.utcOffsetInput.change();
  await env.flush();
  assert.equal(roseCalls().length, 2);
  assert.equal(controlled.telemetry.length, 1);
  assert.equal(app.elements.weatherWindRoseMeta.textContent, '3 valid wind observations · Raw resolution');

  app.elements.chartAverageInput.value = '5m';
  app.elements.chartAverageInput.change();
  await env.advanceTime(250);
  assert.equal(controlled.telemetry.length, 2);
  controlled.telemetry[1].resolve(
    fakeResponse(200, makePayload({
      requestedResolution: '5m',
      appliedResolution: '5m',
      minimumResolution: '5m',
      rows: windRows,
    }))
  );
  await env.flush();
  assert.equal(roseCalls().length, 3);
  assert.match(app.elements.weatherWindRoseMeta.textContent, /5 minute mean resolution/);
  assert.match(app.elements.weatherWindRoseMeta.textContent, /interval-averaged observations/);

  app.elements.rangePresetInput.value = '72h';
  app.elements.rangePresetInput.change();
  await env.advanceTime(250);
  assert.equal(controlled.telemetry.length, 3);
  controlled.telemetry[2].resolve(
    fakeResponse(200, makePayload({
      rangePreset: '72h',
      requestedResolution: '5m',
      appliedResolution: '5m',
      minimumResolution: '5m',
      rows: windRows,
    }))
  );
  await env.flush();
  assert.equal(roseCalls().length, 4);
  assert.match(app.elements.weatherWindRoseMeta.textContent, /5 minute mean resolution/);

  app.elements.manualRefreshButton.click();
  assert.equal(controlled.telemetry.length, 4);
  controlled.telemetry[3].resolve(
    fakeResponse(200, makePayload({
      rangePreset: '72h',
      requestedResolution: '5m',
      appliedResolution: '5m',
      minimumResolution: '5m',
      rows: windRows,
    }))
  );
  await env.flush();
  assert.equal(roseCalls().length, 5);

  app.elements.pollIntervalInput.value = '1m';
  app.elements.pollIntervalInput.change();
  await env.advanceTime(60000);
  assert.equal(controlled.telemetry.length, 5);
  controlled.telemetry[4].resolve(
    fakeResponse(200, makePayload({
      rangePreset: '72h',
      requestedResolution: '5m',
      appliedResolution: '5m',
      minimumResolution: '5m',
      rows: windRows,
    }))
  );
  await env.flush();
  assert.equal(roseCalls().length, 6);

  const resizeHandlers = env.windowListeners.get('resize') || [];
  assert.ok(resizeHandlers.length >= 1);
  resizeHandlers.forEach((handler) => handler({}));
  assert.ok(env.plotlyCalls.resize.includes(app.elements.weatherWindRoseChart));
  assert.equal(windRoseCalls(env).length, 0);
  assert.equal(env.createdBlobs.length, 0);
});

(async () => {
  let passed = 0;
  const failures = [];
  for (const { name, fn } of testCases) {
    try {
      await fn();
      passed += 1;
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push({ name, error });
      console.log(`FAIL ${name}`);
      console.log(error?.stack || String(error));
    }
  }
  console.log(`\n${passed}/${testCases.length} polling checks passed.`);
  if (failures.length) {
    process.exitCode = 1;
  }
})();

