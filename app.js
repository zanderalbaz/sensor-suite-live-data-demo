const WEATHER_CARD_KEYS = [
  "SW_Downwelling",
  "Temperature",
  "Humidity",
  "Pressure",
  "WindSpeed",
  "WindDirection",
];

const FULL_CARD_KEYS = [
  "SW_Downwelling",
  "SW_Upwelling",
  "SW2_Downwelling",
  "SW2_Upwelling",
  "Temperature",
  "Humidity",
  "Pressure",
  "SnowDepth",
  "InclineX",
  "InclineY",
  "WindDirection",
  "WindSpeed",
];

const VALID_TABS = new Set(["weather", "full"]);

const CARD_ACCENTS = {
  SW_Downwelling: "#ff4f17",
  SW_Upwelling: "#ff7c3a",
  SW2_Downwelling: "#cc4718",
  SW2_Upwelling: "#f0a37f",
  Temperature: "#ff4f17",
  Humidity: "#9c856f",
  Pressure: "#26211d",
  SnowDepth: "#c0a48b",
  InclineX: "#925f43",
  InclineY: "#ba7a53",
  WindDirection: "#4a4038",
  WindSpeed: "#75675a",
};

const TRACE_COLORS = {
  SW_Downwelling: "#ff4f17",
  SW_Upwelling: "#ff7c3a",
  SW2_Downwelling: "#cc4718",
  SW2_Upwelling: "#f0a37f",
  LW_Downwelling: "#26211d",
  LW_Upwelling: "#6d6257",
  Temperature: "#ff4f17",
  Humidity: "#9c856f",
  Pressure: "#26211d",
  SnowDepth: "#c0a48b",
  InclineX: "#925f43",
  InclineY: "#ba7a53",
  WindDirection: "#4a4038",
  WindSpeed: "#75675a",
};

const BRAND_INK = "#241d17";
const BRAND_SOFT = "#65594f";
const BRAND_GRID = "rgba(36, 29, 23, 0.09)";
const BRAND_PANEL_TINT = "rgba(255, 249, 243, 0.45)";
const DEFAULT_UTC_OFFSET = "-06:00";
const DEFAULT_RANGE_PRESET = "24h";
const DEFAULT_CHART_AVERAGE = "raw";
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const RANGE_PRESET_DURATIONS_MS = {
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "72h": 72 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};
const CHART_AVERAGE_WINDOWS_MS = {
  raw: 0,
  "5m": 5 * 60 * 1000,
  "15m": 15 * 60 * 1000,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "3h": 3 * 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
};
const CHART_AVERAGE_LABELS = {
  raw: "Raw",
  "5m": "5 minute",
  "15m": "15 minute",
  "30m": "30 minute",
  "1h": "1 hour",
  "3h": "3 hour",
  "6h": "6 hour",
};
const ANGLE_METRIC_KEYS = new Set(["WindDirection"]);
const TRACE_GAP_FACTOR = 8;
const MIN_TRACE_GAP_MS = 15 * 60 * 1000;
const MAX_TRACE_GAP_MS = 6 * 60 * 60 * 1000;

const UNIT_LABELS = {
  "W/m2": "W/m²",
  "%RH": "%RH",
  C: "°C",
  kPa: "kPa",
  mm: "mm",
  degrees: "°",
  "m/s": "m/s",
};

const state = {
  payload: null,
  pollIntervalMs: 5 * 60 * 1000,
  timerId: null,
  countdownId: null,
  nextRefreshAt: null,
  paused: false,
  requestInFlight: false,
  activeTab: "weather",
  controls: {
    environment: "prod",
    station: "rut241-station-001",
    rangePreset: DEFAULT_RANGE_PRESET,
    chartAverage: DEFAULT_CHART_AVERAGE,
    customStartUtc: "",
    customEndUtc: "",
    utcOffset: DEFAULT_UTC_OFFSET,
  },
};

const elements = {
  form: document.getElementById("control-form"),
  environmentInput: document.getElementById("environment-input"),
  stationInput: document.getElementById("station-input"),
  pollIntervalInput: document.getElementById("poll-interval-input"),
  rangePresetInput: document.getElementById("range-preset-input"),
  chartAverageInput: document.getElementById("chart-average-input"),
  rangeStartInput: document.getElementById("range-start-input"),
  rangeEndInput: document.getElementById("range-end-input"),
  utcOffsetInput: document.getElementById("utc-offset-input"),
  refreshButton: document.getElementById("refresh-button"),
  pauseButton: document.getElementById("pause-button"),
  tabButtons: [...document.querySelectorAll("[data-tab-target]")],
  weatherView: document.getElementById("weather-view"),
  fullView: document.getElementById("full-view"),
  weatherMetricCards: document.getElementById("weather-metric-cards"),
  fullMetricCards: document.getElementById("full-metric-cards"),
  assumptionList: document.getElementById("assumption-list"),
  statusBar: document.getElementById("status-bar"),
  connectionStatus: document.getElementById("connection-status"),
  rowCount: document.getElementById("row-count"),
  latestEvent: document.getElementById("latest-event"),
  lastModified: document.getElementById("last-modified"),
  nextRefresh: document.getElementById("next-refresh"),
  sourceFiles: document.getElementById("source-files"),
  stationName: document.getElementById("station-name"),
  weatherShortwaveChart: document.getElementById("weather-shortwave-chart"),
  weatherAtmosphereChart: document.getElementById("weather-atmosphere-chart"),
  weatherPressureChart: document.getElementById("weather-pressure-chart"),
  weatherWindChart: document.getElementById("weather-wind-chart"),
  weatherLongwaveChart: document.getElementById("weather-longwave-chart"),
  shortwaveChart: document.getElementById("shortwave-chart"),
  atmosphereChart: document.getElementById("atmosphere-chart"),
  pressureChart: document.getElementById("pressure-chart"),
  tiltChart: document.getElementById("tilt-chart"),
  snowChart: document.getElementById("snow-chart"),
  windChart: document.getElementById("wind-chart"),
  longwaveChart: document.getElementById("longwave-chart"),
};

const hasRangeControls = Boolean(elements.rangePresetInput && elements.rangeStartInput && elements.rangeEndInput);
const hasUtcOffsetControl = Boolean(elements.utcOffsetInput);

function metricMap(metrics = []) {
  return Object.fromEntries(metrics.map((metric) => [metric.key, metric]));
}

function unitLabel(unit) {
  return UNIT_LABELS[unit] || unit || "";
}

function chartAverageWindowMs(value = state.controls.chartAverage) {
  return CHART_AVERAGE_WINDOWS_MS[value] ?? 0;
}

function chartAverageLabel(value = state.controls.chartAverage) {
  return CHART_AVERAGE_LABELS[value] || CHART_AVERAGE_LABELS.raw;
}

function formatValue(metric, value) {
  if (value === null || value === undefined) {
    return "--";
  }

  if (metric?.unit === "degrees") {
    return `${value.toFixed(1)}°`;
  }
  if (metric?.unit === "C") {
    return `${value.toFixed(2)}°C`;
  }
  if (metric?.unit === "%RH") {
    return `${value.toFixed(1)}%`;
  }
  if (metric?.unit === "m/s") {
    return `${value.toFixed(2)}`;
  }
  if (metric?.unit === "W/m2") {
    return `${value.toFixed(2)}`;
  }
  if (metric?.unit === "kPa") {
    return `${value.toFixed(2)}`;
  }
  if (metric?.unit === "mm") {
    return `${value.toFixed(0)}`;
  }
  return value.toFixed(2);
}

function formatTimestamp(value) {
  if (!value) {
    return "--";
  }

  const date = offsetDate(value, state.controls.utcOffset);
  if (!date) {
    return value;
  }

  const month = MONTH_LABELS[date.getUTCMonth()];
  const day = String(date.getUTCDate()).padStart(2, "0");
  const year = date.getUTCFullYear();
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  const second = String(date.getUTCSeconds()).padStart(2, "0");
  return `${month} ${day}, ${year}, ${hour}:${minute}:${second} ${utcOffsetLabel(state.controls.utcOffset)}`;
}

function utcDateToIsoString(date) {
  return date ? date.toISOString().replace(".000Z", "Z") : "";
}

function formatDateTimeLocalInputValue(value) {
  const date = offsetDate(value, state.controls.utcOffset);
  if (!date) {
    return "";
  }

  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

function localDateTimeInputToUtc(value) {
  if (!value) {
    return "";
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) {
    return "";
  }

  const [, year, month, day, hour, minute] = match;
  const baseUtcMs = Date.UTC(
    Number.parseInt(year, 10),
    Number.parseInt(month, 10) - 1,
    Number.parseInt(day, 10),
    Number.parseInt(hour, 10),
    Number.parseInt(minute, 10)
  );
  const adjustedUtcMs = baseUtcMs - utcOffsetToMinutes(state.controls.utcOffset) * 60_000;
  return utcDateToIsoString(new Date(adjustedUtcMs));
}

function startOfUtcYear(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), 0, 1, 0, 0, 0));
}

function resolvedFetchBounds(preset = state.controls.rangePreset) {
  const now = new Date();

  if (preset === "all") {
    return { start: startOfUtcYear(now), end: now };
  }

  if (preset === "custom") {
    let start = state.controls.customStartUtc ? new Date(state.controls.customStartUtc) : null;
    let end = state.controls.customEndUtc ? new Date(state.controls.customEndUtc) : null;

    if (start && Number.isNaN(start.getTime())) {
      start = null;
    }
    if (end && Number.isNaN(end.getTime())) {
      end = null;
    }

    if (start && end && end < start) {
      [start, end] = [end, start];
    }
    if (!start && end) {
      start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate(), 0, 0, 0));
    }
    if (start && !end) {
      end = now;
    }

    return { start, end };
  }

  const durationMs = RANGE_PRESET_DURATIONS_MS[preset];
  if (!durationMs) {
    return { start: null, end: now };
  }

  return {
    start: new Date(now.getTime() - durationMs),
    end: now,
  };
}

function rangeBoundsForPreset(rows = [], preset = state.controls.rangePreset) {
  if (preset === "all") {
    return { start: null, end: null };
  }

  return resolvedFetchBounds(preset);
}

function getVisibleRows(rows = []) {
  const { start, end } = rangeBoundsForPreset(rows);
  if (!start && !end) {
    return rows;
  }

  return rows.filter((row) => {
    const rowDate = new Date(row.event_timestamp_utc);
    if (Number.isNaN(rowDate.getTime())) {
      return false;
    }
    if (start && rowDate < start) {
      return false;
    }
    if (end && rowDate > end) {
      return false;
    }
    return true;
  });
}

function createMetricAccumulator(metricKey) {
  if (ANGLE_METRIC_KEYS.has(metricKey)) {
    return { count: 0, sumSin: 0, sumCos: 0 };
  }
  return { count: 0, sum: 0 };
}

function addMetricAccumulatorSample(metricKey, accumulator, value) {
  if (ANGLE_METRIC_KEYS.has(metricKey)) {
    const radians = (value * Math.PI) / 180;
    accumulator.sumSin += Math.sin(radians);
    accumulator.sumCos += Math.cos(radians);
    accumulator.count += 1;
    return;
  }

  accumulator.sum += value;
  accumulator.count += 1;
}

function finalizeMetricAccumulator(metricKey, accumulator) {
  if (!accumulator?.count) {
    return null;
  }

  if (ANGLE_METRIC_KEYS.has(metricKey)) {
    if (Math.abs(accumulator.sumSin) < 1e-9 && Math.abs(accumulator.sumCos) < 1e-9) {
      return null;
    }

    let degrees = (Math.atan2(accumulator.sumSin, accumulator.sumCos) * 180) / Math.PI;
    if (degrees < 0) {
      degrees += 360;
    }
    return degrees;
  }

  return accumulator.sum / accumulator.count;
}

function getChartRows(payload) {
  const visibleRows = getVisibleRows(payload.rows || []);
  const windowMs = chartAverageWindowMs();
  if (!windowMs) {
    return visibleRows;
  }

  const buckets = new Map();
  visibleRows.forEach((row) => {
    const eventDate = new Date(row.event_timestamp_utc);
    if (Number.isNaN(eventDate.getTime())) {
      return;
    }

    const bucketStartMs = Math.floor(eventDate.getTime() / windowMs) * windowMs;
    let bucket = buckets.get(bucketStartMs);
    if (!bucket) {
      bucket = {
        bucketStartMs,
        event_timestamp_utc: row.event_timestamp_utc,
        ingest_timestamp_utc: row.ingest_timestamp_utc,
        rtc_timestamp_utc: row.rtc_timestamp_utc,
        environment: row.environment,
        thing_name: row.thing_name,
        station_label: row.station_label,
        source_file: `aggregated:${state.controls.chartAverage}`,
        derived: {},
        raw: {},
        sources: {},
        metricAccumulators: {},
      };
      buckets.set(bucketStartMs, bucket);
    }

    if (row.event_timestamp_utc > bucket.event_timestamp_utc) {
      bucket.event_timestamp_utc = row.event_timestamp_utc;
      bucket.rtc_timestamp_utc = row.rtc_timestamp_utc;
    }
    if (row.ingest_timestamp_utc && (!bucket.ingest_timestamp_utc || row.ingest_timestamp_utc > bucket.ingest_timestamp_utc)) {
      bucket.ingest_timestamp_utc = row.ingest_timestamp_utc;
    }

    Object.entries(row.derived || {}).forEach(([metricKey, value]) => {
      if (value === null || value === undefined) {
        return;
      }

      if (!bucket.metricAccumulators[metricKey]) {
        bucket.metricAccumulators[metricKey] = createMetricAccumulator(metricKey);
      }
      addMetricAccumulatorSample(metricKey, bucket.metricAccumulators[metricKey], value);
    });
  });

  return [...buckets.values()]
    .sort((left, right) => left.bucketStartMs - right.bucketStartMs)
    .map((bucket) => {
      Object.entries(bucket.metricAccumulators).forEach(([metricKey, accumulator]) => {
        bucket.derived[metricKey] = finalizeMetricAccumulator(metricKey, accumulator);
      });

      delete bucket.metricAccumulators;
      delete bucket.bucketStartMs;
      return bucket;
    });
}

function buildStatusMessages(payload, chartRows = getChartRows(payload)) {
  const messages = [];
  const rawVisibleRows = getVisibleRows(payload.rows || []);

  if (chartAverageWindowMs() && chartRows.length && rawVisibleRows.length) {
    messages.push({
      text: `Charts are showing ${chartAverageLabel()} mean buckets (${chartRows.length} plotted points from ${rawVisibleRows.length} raw rows). Cards still use the raw latest values.`,
    });
  }

  return [
    ...messages,
    ...(payload.metadata?.warnings || []).map((text) => ({
      level: "is-warning",
      text,
    })),
  ];
}

function setConnectionStatus(mode, label) {
  elements.connectionStatus.textContent = label;
  elements.connectionStatus.className = `status-pill ${mode}`;
}

function updateStatusBar(messages = []) {
  elements.statusBar.innerHTML = "";
  messages.forEach((message) => {
    const node = document.createElement("div");
    node.className = `status-message ${message.level || ""}`.trim();
    node.textContent = message.text;
    elements.statusBar.appendChild(node);
  });
}

function renderCards(payload, target, keys) {
  const metricsByKey = metricMap(payload.metrics);
  const latest = payload.latest || {};

  target.innerHTML = "";
  keys.forEach((key) => {
    const metric = metricsByKey[key];
    if (!metric) {
      return;
    }

    const card = document.createElement("article");
    card.className = "panel metric-card";
    card.style.setProperty("--metric-accent", CARD_ACCENTS[key] || "#3a86ff");

    const label = document.createElement("h3");
    label.textContent = metric.label;

    const value = document.createElement("div");
    value.className = "metric-value";
    value.textContent = formatValue(metric, latest[key]);

    const meta = document.createElement("div");
    meta.className = "metric-meta";
    meta.innerHTML = `<span>${unitLabel(metric.unit)}</span><span>${metric.category}</span>`;

    card.append(label, value, meta);
    target.appendChild(card);
  });
}

function renderAssumptions(payload) {
  const items = payload.profile?.assumptions || [];
  elements.assumptionList.innerHTML = "";
  items.forEach((item) => {
    const node = document.createElement("li");
    node.textContent = item;
    elements.assumptionList.appendChild(node);
  });
}

function utcOffsetLabel(offset) {
  return `UTC${offset}`;
}

function utcOffsetOptions() {
  const options = [];
  for (let minutes = -12 * 60; minutes <= 14 * 60; minutes += 15) {
    options.push(minutesToUtcOffset(minutes));
  }
  return options;
}

function minutesToUtcOffset(totalMinutes) {
  const sign = totalMinutes < 0 ? "-" : "+";
  const absoluteMinutes = Math.abs(totalMinutes);
  const hours = String(Math.floor(absoluteMinutes / 60)).padStart(2, "0");
  const minutes = String(absoluteMinutes % 60).padStart(2, "0");
  return `${sign}${hours}:${minutes}`;
}

function utcOffsetToMinutes(offset) {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(offset || "");
  if (!match) {
    return utcOffsetToMinutes(DEFAULT_UTC_OFFSET);
  }

  const [, sign, hours, minutes] = match;
  const totalMinutes = Number.parseInt(hours, 10) * 60 + Number.parseInt(minutes, 10);
  return sign === "-" ? -totalMinutes : totalMinutes;
}

function offsetDate(value, utcOffset) {
  if (!value) {
    return null;
  }

  const baseDate = new Date(value);
  if (Number.isNaN(baseDate.getTime())) {
    return null;
  }
  return new Date(baseDate.getTime() + utcOffsetToMinutes(utcOffset) * 60_000);
}

function plotTimestamp(value) {
  const date = offsetDate(value, state.controls.utcOffset);
  return date ? date.toISOString() : value;
}

function populateUtcOffsetOptions() {
  if (!hasUtcOffsetControl) {
    return;
  }
  const requestedValue = state.controls.utcOffset || DEFAULT_UTC_OFFSET;
  const supportedOffsets = utcOffsetOptions();
  elements.utcOffsetInput.innerHTML = "";

  supportedOffsets.forEach((offset) => {
    const option = document.createElement("option");
    option.value = offset;
    option.textContent = utcOffsetLabel(offset);
    elements.utcOffsetInput.appendChild(option);
  });

  elements.utcOffsetInput.value = supportedOffsets.includes(requestedValue) ? requestedValue : DEFAULT_UTC_OFFSET;
}

function latestVisibleIngestTimestamp(rows = []) {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index].ingest_timestamp_utc) {
      return rows[index].ingest_timestamp_utc;
    }
  }
  return null;
}

function ensureCustomRangeFromRows(rows = [], seedPreset = "24h") {
  if (state.controls.customStartUtc || state.controls.customEndUtc) {
    return;
  }

  const { start, end } = rangeBoundsForPreset(rows, seedPreset);
  if (start) {
    state.controls.customStartUtc = utcDateToIsoString(start);
  }
  if (end) {
    state.controls.customEndUtc = utcDateToIsoString(end);
  }
}

function syncRangeInputsFromState(rows = state.payload?.rows || []) {
  if (!hasRangeControls) {
    return;
  }
  const isCustomRange = state.controls.rangePreset === "custom";
  if (isCustomRange) {
    ensureCustomRangeFromRows(rows);
  }

  elements.rangePresetInput.value = state.controls.rangePreset;
  elements.rangeStartInput.disabled = !isCustomRange;
  elements.rangeEndInput.disabled = !isCustomRange;
  elements.rangeStartInput.value = isCustomRange ? formatDateTimeLocalInputValue(state.controls.customStartUtc) : "";
  elements.rangeEndInput.value = isCustomRange ? formatDateTimeLocalInputValue(state.controls.customEndUtc) : "";
}

function syncCustomRangeFromInputs() {
  if (!hasRangeControls) {
    return;
  }
  state.controls.customStartUtc = localDateTimeInputToUtc(elements.rangeStartInput.value);
  state.controls.customEndUtc = localDateTimeInputToUtc(elements.rangeEndInput.value);
}

function inferTraceGapThresholdMs(points = []) {
  if (points.length < 2) {
    return MIN_TRACE_GAP_MS;
  }

  const deltas = [];
  for (let index = 1; index < points.length; index += 1) {
    const deltaMs = points[index].timestampMs - points[index - 1].timestampMs;
    if (deltaMs > 0) {
      deltas.push(deltaMs);
    }
  }

  if (!deltas.length) {
    return MIN_TRACE_GAP_MS;
  }

  deltas.sort((left, right) => left - right);
  const medianDeltaMs = deltas[Math.floor(deltas.length / 2)];
  return Math.min(Math.max(medianDeltaMs * TRACE_GAP_FACTOR, MIN_TRACE_GAP_MS), MAX_TRACE_GAP_MS);
}

function buildTrace(rows, metricsByKey, key, extra = {}) {
  const metric = metricsByKey[key];
  if (!metric) {
    return null;
  }

  const points = [];
  rows.forEach((row) => {
    const value = row.derived?.[key];
    if (value === null || value === undefined) {
      return;
    }
    const eventDate = new Date(row.event_timestamp_utc);
    if (Number.isNaN(eventDate.getTime())) {
      return;
    }
    points.push({
      timestampMs: eventDate.getTime(),
      x: plotTimestamp(row.event_timestamp_utc),
      y: value,
      label: formatTimestamp(row.event_timestamp_utc),
    });
  });

  if (!points.length) {
    return null;
  }

  const gapThresholdMs = inferTraceGapThresholdMs(points);
  const x = [];
  const y = [];
  const customdata = [];
  let gapCount = 0;

  points.forEach((point, index) => {
    if (index > 0) {
      const previousPoint = points[index - 1];
      if (point.timestampMs - previousPoint.timestampMs > gapThresholdMs) {
        x.push(null);
        y.push(null);
        customdata.push("");
        gapCount += 1;
      }
    }

    x.push(point.x);
    y.push(point.y);
    customdata.push(point.label);
  });

  const trace = {
    type: "scatter",
    mode: gapCount ? "lines+markers" : "lines",
    name: metric.label,
    x,
    y,
    connectgaps: false,
    line: {
      color: TRACE_COLORS[key] || "#3a86ff",
      width: 2.6,
      shape: "linear",
    },
    customdata,
    hovertemplate: `%{customdata}<br>${metric.label}: %{y:.3f} ${unitLabel(metric.unit)}<extra></extra>`,
  };

  if (gapCount) {
    trace.marker = { size: 4, opacity: 0.72 };
  }

  return {
    ...trace,
    ...extra,
  };
}

function baseLayout(titleText, options = {}) {
  return {
    margin: { t: 18, r: 54, b: 48, l: 58 },
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: BRAND_PANEL_TINT,
    showlegend: true,
    font: { family: "Space Grotesk, sans-serif", color: BRAND_INK },
    title: {
      text: titleText,
      x: 0,
      xanchor: "left",
      font: { size: 16, color: BRAND_INK },
    },
    xaxis: {
      title: `Event time (${utcOffsetLabel(state.controls.utcOffset)})`,
      gridcolor: BRAND_GRID,
      zerolinecolor: "rgba(36, 29, 23, 0.12)",
    },
    yaxis: {
      gridcolor: BRAND_GRID,
      zerolinecolor: "rgba(36, 29, 23, 0.12)",
    },
    legend: {
      orientation: "h",
      x: 0,
      y: 1.075,
      bgcolor: "rgba(255,255,255,0)",
    },
    ...options,
  };
}

function renderEmptyPlot(target, titleText, message) {
  Plotly.react(
    target,
    [],
    {
      ...baseLayout(titleText),
      annotations: [
        {
          text: message,
          x: 0.5,
          y: 0.5,
          xref: "paper",
          yref: "paper",
          showarrow: false,
          font: { color: BRAND_SOFT, size: 14 },
        },
      ],
    },
    { responsive: true, displaylogo: false }
  );
}

function renderPlot(target, titleText, traces, layoutOptions, emptyMessage) {
  if (traces.length) {
    Plotly.react(target, traces, baseLayout(titleText, layoutOptions), {
      responsive: true,
      displaylogo: false,
    });
    return;
  }
  renderEmptyPlot(target, titleText, emptyMessage);
}

function renderWeatherCharts(payload, chartRows) {
  const metricsByKey = metricMap(payload.metrics);
  const rows = chartRows;

  renderPlot(
    elements.weatherShortwaveChart,
    "W/m²",
    [
      buildTrace(rows, metricsByKey, "SW_Downwelling"),
      buildTrace(rows, metricsByKey, "SW_Upwelling"),
      buildTrace(rows, metricsByKey, "SW2_Downwelling"),
      buildTrace(rows, metricsByKey, "SW2_Upwelling"),
    ].filter(Boolean),
    {
      yaxis: { title: "W/m²", gridcolor: BRAND_GRID },
    },
    "Waiting for shortwave data."
  );

  renderPlot(
    elements.weatherAtmosphereChart,
    "Temperature vs humidity",
    [
      buildTrace(rows, metricsByKey, "Temperature"),
      buildTrace(rows, metricsByKey, "Humidity", { yaxis: "y2" }),
    ].filter(Boolean),
    {
      yaxis: { title: "°C", gridcolor: BRAND_GRID },
      yaxis2: {
        title: "%RH",
        overlaying: "y",
        side: "right",
        showgrid: false,
      },
    },
    "Waiting for atmosphere data."
  );

  renderPlot(
    elements.weatherPressureChart,
    "Pressure",
    [buildTrace(rows, metricsByKey, "Pressure")].filter(Boolean),
    {
      yaxis: { title: "kPa", gridcolor: BRAND_GRID },
    },
    "Waiting for pressure data."
  );

  renderPlot(
    elements.weatherWindChart,
    "Direction with speed overlay",
    [
      buildTrace(rows, metricsByKey, "WindDirection"),
      buildTrace(rows, metricsByKey, "WindSpeed", { yaxis: "y2" }),
    ].filter(Boolean),
    {
      yaxis: {
        title: "°",
        range: [0, 360],
        gridcolor: BRAND_GRID,
      },
      yaxis2: {
        title: "m/s",
        overlaying: "y",
        side: "right",
        showgrid: false,
      },
    },
    "Waiting for wind telemetry."
  );

  renderPlot(
    elements.weatherLongwaveChart,
    "Longwave",
    [
      buildTrace(rows, metricsByKey, "LW_Downwelling"),
      buildTrace(rows, metricsByKey, "LW_Upwelling"),
    ].filter(Boolean),
    {
      yaxis: { title: "W/m²", gridcolor: BRAND_GRID },
    },
    "No longwave values in the current feed yet."
  );
}

function renderFullCharts(payload, chartRows) {
  const metricsByKey = metricMap(payload.metrics);
  const rows = chartRows;

  renderPlot(
    elements.shortwaveChart,
    "W/m²",
    [
      buildTrace(rows, metricsByKey, "SW_Downwelling"),
      buildTrace(rows, metricsByKey, "SW_Upwelling"),
      buildTrace(rows, metricsByKey, "SW2_Downwelling"),
      buildTrace(rows, metricsByKey, "SW2_Upwelling"),
    ].filter(Boolean),
    {
      yaxis: { title: "W/m²", gridcolor: BRAND_GRID },
    },
    "Waiting for shortwave data."
  );

  renderPlot(
    elements.atmosphereChart,
    "Temperature vs humidity",
    [
      buildTrace(rows, metricsByKey, "Temperature"),
      buildTrace(rows, metricsByKey, "Humidity", { yaxis: "y2" }),
    ].filter(Boolean),
    {
      yaxis: { title: "°C", gridcolor: BRAND_GRID },
      yaxis2: {
        title: "%RH",
        overlaying: "y",
        side: "right",
        showgrid: false,
      },
    },
    "Waiting for atmosphere data."
  );

  renderPlot(
    elements.pressureChart,
    "Pressure",
    [buildTrace(rows, metricsByKey, "Pressure")].filter(Boolean),
    {
      yaxis: { title: "kPa", gridcolor: BRAND_GRID },
    },
    "Waiting for pressure data."
  );

  renderPlot(
    elements.tiltChart,
    "Tilt",
    [
      buildTrace(rows, metricsByKey, "InclineX"),
      buildTrace(rows, metricsByKey, "InclineY"),
    ].filter(Boolean),
    {
      yaxis: { title: "°", gridcolor: BRAND_GRID },
    },
    "Inclinometer values have not appeared yet."
  );

  renderPlot(
    elements.snowChart,
    "Snow depth",
    [buildTrace(rows, metricsByKey, "SnowDepth")].filter(Boolean),
    {
      yaxis: { title: "mm", gridcolor: BRAND_GRID },
    },
    "Waiting for snow depth telemetry."
  );

  renderPlot(
    elements.windChart,
    "Direction with speed overlay",
    [
      buildTrace(rows, metricsByKey, "WindDirection"),
      buildTrace(rows, metricsByKey, "WindSpeed", { yaxis: "y2" }),
    ].filter(Boolean),
    {
      yaxis: {
        title: "°",
        range: [0, 360],
        gridcolor: BRAND_GRID,
      },
      yaxis2: {
        title: "m/s",
        overlaying: "y",
        side: "right",
        showgrid: false,
      },
    },
    "Waiting for wind telemetry."
  );

  renderPlot(
    elements.longwaveChart,
    "Longwave",
    [
      buildTrace(rows, metricsByKey, "LW_Downwelling"),
      buildTrace(rows, metricsByKey, "LW_Upwelling"),
    ].filter(Boolean),
    {
      yaxis: { title: "W/m²", gridcolor: BRAND_GRID },
    },
    "No longwave values in the current feed yet."
  );
}

function renderCharts(payload, chartRows = getChartRows(payload)) {
  if (!window.Plotly) {
    updateStatusBar([{ level: "is-error", text: "Plotly failed to load, so the charts could not render." }]);
    return;
  }

  renderWeatherCharts(payload, chartRows);
  renderFullCharts(payload, chartRows);
}

function updateStationOptions(payload) {
  const availableStations = payload.metadata?.available_stations || [];
  if (!availableStations.length) {
    return;
  }

  const previousValue = state.controls.station;
  elements.stationInput.innerHTML = "";

  availableStations.forEach((station) => {
    const option = document.createElement("option");
    option.value = station.id;
    option.textContent = station.label;
    elements.stationInput.appendChild(option);
  });

  const hasPrevious = availableStations.some((station) => station.id === previousValue);
  elements.stationInput.value = hasPrevious ? previousValue : availableStations[0].id;
  state.controls.station = elements.stationInput.value;
}

function updateMetadata(payload) {
  const metadata = payload.metadata || {};
  const visibleRows = getVisibleRows(payload.rows || []);
  const totalRows = payload.rows?.length ?? 0;
  elements.rowCount.textContent =
    visibleRows.length === totalRows ? `${visibleRows.length}` : `${visibleRows.length} / ${totalRows}`;
  elements.latestEvent.textContent = visibleRows.length
    ? formatTimestamp(visibleRows[visibleRows.length - 1].event_timestamp_utc)
    : "--";
  elements.lastModified.textContent = visibleRows.length ? formatTimestamp(latestVisibleIngestTimestamp(visibleRows)) : "--";
  elements.sourceFiles.textContent = (metadata.source_files || [])
    .filter((file) => !file.missing)
    .map((file) => file.name)
    .join(" | ") || "--";
  elements.stationName.textContent = metadata.station_label || "--";

  if (metadata.source_mode === "live-s3") {
    setConnectionStatus("is-live", "Live");
    return;
  }
  if (metadata.source_mode === "partial-live") {
    setConnectionStatus("is-loading", "Partial");
    return;
  }
  if (metadata.source_mode === "unavailable") {
    setConnectionStatus("is-error", "Offline");
    return;
  }
  setConnectionStatus("is-loading", "Loading");
}

function updateQueryString() {
  const params = new URLSearchParams();
  params.set("environment", state.controls.environment);
  params.set("station", state.controls.station);
  params.set("tab", state.activeTab);
  params.set("range", state.controls.rangePreset);
  params.set("chartAverage", state.controls.chartAverage);
  params.set("utcOffset", state.controls.utcOffset);
  if (state.controls.rangePreset === "custom" && state.controls.customStartUtc) {
    params.set("start", state.controls.customStartUtc);
  }
  if (state.controls.rangePreset === "custom" && state.controls.customEndUtc) {
    params.set("end", state.controls.customEndUtc);
  }
  const queryString = params.toString();
  history.replaceState({}, "", queryString ? `${window.location.pathname}?${queryString}` : window.location.pathname);
}

function apiUrl() {
  const params = new URLSearchParams();
  params.set("environment", state.controls.environment);
  params.set("station", state.controls.station);
  const { start, end } = resolvedFetchBounds();
  if (start) {
    params.set("start", utcDateToIsoString(start));
  }
  if (end) {
    params.set("end", utcDateToIsoString(end));
  }
  params.set("_", Date.now().toString());
  return `/api/telemetry?${params.toString()}`;
}

function syncControlsFromInputs() {
  state.controls.environment = elements.environmentInput.value.trim() || "prod";
  state.controls.station = elements.stationInput.value;
  state.controls.rangePreset = hasRangeControls ? elements.rangePresetInput.value || DEFAULT_RANGE_PRESET : DEFAULT_RANGE_PRESET;
  state.controls.chartAverage = elements.chartAverageInput?.value || DEFAULT_CHART_AVERAGE;
  state.controls.utcOffset = hasUtcOffsetControl ? elements.utcOffsetInput.value || DEFAULT_UTC_OFFSET : DEFAULT_UTC_OFFSET;
  state.pollIntervalMs = Number.parseInt(elements.pollIntervalInput.value, 10) || 5 * 60 * 1000;
  updateQueryString();
}

function setActiveTab(tab, syncHistory = true) {
  if (!VALID_TABS.has(tab)) {
    return;
  }

  state.activeTab = tab;
  elements.weatherView.classList.toggle("is-active", tab === "weather");
  elements.fullView.classList.toggle("is-active", tab === "full");

  elements.tabButtons.forEach((button) => {
    const isActive = button.dataset.tabTarget === tab;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });

  if (syncHistory) {
    updateQueryString();
  }
}

function syncInputsFromQueryString() {
  const params = new URLSearchParams(window.location.search);
  const environment = params.get("environment");
  const station = params.get("station");
  const rangeValue = params.get("range");
  const chartAverage = params.get("chartAverage");
  const legacyWindowValue = params.get("window");
  const customStartUtc = params.get("start");
  const customEndUtc = params.get("end");
  const tab = params.get("tab");
  const utcOffset = params.get("utcOffset");

  if (environment) {
    elements.environmentInput.value = environment;
  }
  if (station) {
    elements.stationInput.value = station;
  }
  if (hasRangeControls && rangeValue && [...elements.rangePresetInput.options].some((option) => option.value === rangeValue)) {
    state.controls.rangePreset = rangeValue;
  } else if (legacyWindowValue === "all") {
    state.controls.rangePreset = "all";
  }
  if (chartAverage && elements.chartAverageInput && [...elements.chartAverageInput.options].some((option) => option.value === chartAverage)) {
    state.controls.chartAverage = chartAverage;
    elements.chartAverageInput.value = chartAverage;
  }
  if (utcOffset && utcOffsetOptions().includes(utcOffset)) {
    state.controls.utcOffset = utcOffset;
  }
  if (customStartUtc) {
    state.controls.customStartUtc = customStartUtc;
  }
  if (customEndUtc) {
    state.controls.customEndUtc = customEndUtc;
  }

  populateUtcOffsetOptions();
  syncRangeInputsFromState();
  syncControlsFromInputs();
  setActiveTab(VALID_TABS.has(tab) ? tab : "weather", false);
}

function schedulePolling() {
  clearTimeout(state.timerId);
  clearInterval(state.countdownId);

  if (state.paused) {
    elements.nextRefresh.textContent = "Paused";
    return;
  }

  state.nextRefreshAt = Date.now() + state.pollIntervalMs;
  elements.nextRefresh.textContent = `${Math.round(state.pollIntervalMs / 1000)}s`;

  state.countdownId = window.setInterval(() => {
    const remainingMs = Math.max(state.nextRefreshAt - Date.now(), 0);
    elements.nextRefresh.textContent = `${Math.ceil(remainingMs / 1000)}s`;
  }, 1000);

  state.timerId = window.setTimeout(() => {
    loadTelemetry({ preserveMessages: true });
  }, state.pollIntervalMs);
}

async function loadTelemetry({ preserveMessages = false } = {}) {
  if (state.requestInFlight) {
    return;
  }

  state.requestInFlight = true;
  if (!preserveMessages) {
    updateStatusBar([]);
  }

  try {
    const response = await fetch(apiUrl(), { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Telemetry request failed");
    }

    updateStationOptions(payload);
    state.payload = payload;
    syncRangeInputsFromState(payload.rows || []);
    const chartRows = getChartRows(payload);
    renderCards(payload, elements.weatherMetricCards, WEATHER_CARD_KEYS);
    renderCards(payload, elements.fullMetricCards, FULL_CARD_KEYS);
    renderAssumptions(payload);
    updateMetadata(payload);
    renderCharts(payload, chartRows);
    updateStatusBar(buildStatusMessages(payload, chartRows));
  } catch (error) {
    setConnectionStatus("is-error", "Error");
    updateStatusBar([{ level: "is-error", text: error.message || "Unknown error while loading telemetry." }]);
  } finally {
    state.requestInFlight = false;
    schedulePolling();
  }
}

function togglePause() {
  state.paused = !state.paused;
  elements.pauseButton.textContent = state.paused ? "Resume Polling" : "Pause Polling";
  schedulePolling();
  if (!state.paused) {
    loadTelemetry({ preserveMessages: true });
  }
}

function initializeEvents() {
  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
    syncControlsFromInputs();
    if (state.controls.rangePreset === "custom") {
      syncCustomRangeFromInputs();
    }
    updateQueryString();
    loadTelemetry();
  });

  elements.refreshButton.addEventListener("click", () => {
    syncControlsFromInputs();
    if (state.controls.rangePreset === "custom") {
      syncCustomRangeFromInputs();
    }
    updateQueryString();
    loadTelemetry();
  });

  elements.pauseButton.addEventListener("click", togglePause);
  if (hasRangeControls) {
    elements.rangePresetInput.addEventListener("change", () => {
      const previousRangePreset = state.controls.rangePreset;
      syncControlsFromInputs();
      if (state.controls.rangePreset === "custom") {
        ensureCustomRangeFromRows(state.payload?.rows || [], previousRangePreset);
      }
      syncRangeInputsFromState(state.payload?.rows || []);
      updateQueryString();
      loadTelemetry({ preserveMessages: true });
    });
    elements.rangeStartInput.addEventListener("change", () => {
      syncCustomRangeFromInputs();
      updateQueryString();
      loadTelemetry({ preserveMessages: true });
    });
    elements.rangeEndInput.addEventListener("change", () => {
      syncCustomRangeFromInputs();
      updateQueryString();
      loadTelemetry({ preserveMessages: true });
    });
  }
  if (hasUtcOffsetControl) {
    elements.utcOffsetInput.addEventListener("change", () => {
      syncControlsFromInputs();
      syncRangeInputsFromState(state.payload?.rows || []);
      if (state.payload) {
        const chartRows = getChartRows(state.payload);
        updateMetadata(state.payload);
        renderCharts(state.payload, chartRows);
        updateStatusBar(buildStatusMessages(state.payload, chartRows));
      }
    });
  }
  if (elements.chartAverageInput) {
    elements.chartAverageInput.addEventListener("change", () => {
      syncControlsFromInputs();
      if (state.payload) {
        const chartRows = getChartRows(state.payload);
        renderCharts(state.payload, chartRows);
        updateStatusBar(buildStatusMessages(state.payload, chartRows));
      }
    });
  }

  elements.tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      setActiveTab(button.dataset.tabTarget);
    });
  });
}

function initialize() {
  syncInputsFromQueryString();
  initializeEvents();
  loadTelemetry();
}

window.addEventListener("load", initialize);
