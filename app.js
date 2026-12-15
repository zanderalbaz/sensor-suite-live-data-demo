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
  "Albedo",
  "NetShortwaveRadiation",
  "NetLongwaveRadiation",
  "NetRadiation",
  "Temperature",
  "Humidity",
  "Pressure",
  "SnowDepth",
  "InclineX",
  "InclineY",
  "WindDirection",
  "WindSpeed",
];

const WEATHER_CHART_ELEMENT_KEYS = [
  "weatherShortwaveChart",
  "weatherAtmosphereChart",
  "weatherPressureChart",
  "weatherWindChart",
  "weatherWindDirectionChart",
  "weatherLongwaveChart",
];

const FULL_CHART_ELEMENT_KEYS = [
  "shortwaveChart",
  "albedoChart",
  "netShortwaveChart",
  "atmosphereChart",
  "pressureChart",
  "tiltChart",
  "snowChart",
  "windChart",
  "windDirectionChart",
  "longwaveChart",
  "netLongwaveChart",
  "netRadiationChart",
];

const VALID_TABS = new Set(["weather", "full"]);
const BRAND_INK = "#241d17";
const BRAND_SOFT = "#65594f";
const BRAND_GRID = "rgba(36, 29, 23, 0.09)";
const BRAND_PANEL_TINT = "rgba(255, 249, 243, 0.45)";
const DEFAULT_UTC_OFFSET = "America/Denver";
const denverClock = new Intl.DateTimeFormat("en-US", {
  timeZone: DEFAULT_UTC_OFFSET, timeZoneName: "longOffset",
});
const offsetCache = new Map();

function offsetAt(date, zone) {
  if (zone !== DEFAULT_UTC_OFFSET) return zone;
  // Denver's modern DST transitions occur on UTC hour boundaries.
  const hour = Math.floor(date.getTime() / 3600000);
  if (!offsetCache.has(hour)) {
    const part = denverClock.formatToParts(date).find(p => p.type === "timeZoneName");
    offsetCache.set(hour, part.value.slice(3));
  }
  return offsetCache.get(hour);
}
const DEFAULT_RANGE_PRESET = "24h";
const DEFAULT_RESOLUTION = "raw";
const DEFAULT_POLL_INTERVAL_MS = 5 * 60 * 1000;
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const RANGE_PRESET_DURATIONS_MS = {
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "72h": 72 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};
const LEGACY_RANGE_PRESET_ALIASES = {
  all: "90d",
};
const RESOLUTION_ORDER = ["raw", "5m", "15m", "30m", "1h", "3h", "6h", "24h"];
const RESOLUTION_LABELS = {
  raw: "Raw",
  "5m": "5 minute",
  "15m": "15 minute",
  "30m": "30 minute",
  "1h": "1 hour",
  "3h": "3 hour",
  "6h": "6 hour",
  "24h": "24 hour",
};
const RANGE_MINIMUM_RESOLUTION = {
  "6h": "raw",
  "24h": "raw",
  "72h": "5m",
  "7d": "15m",
  "30d": "1h",
  "90d": "3h",
};
const MAX_CUSTOM_CALENDAR_DAYS = 30;
const CARD_ACCENTS = {
  SW_Downwelling: "#f05028",
  SW_Upwelling: "#ff7c3a",
  Albedo: "#c86b33",
  NetShortwaveRadiation: "#b5544d",
  NetLongwaveRadiation: "#6d6257",
  NetRadiation: "#925f43",
  Temperature: "#f05028",
  Humidity: "#9c856f",
  Pressure: "#26211d",
  SnowDepth: "#c0a48b",
  InclineX: "#925f43",
  InclineY: "#ba7a53",
  WindDirection: "#4a4038",
  WindSpeed: "#75675a",
};
const TRACE_COLORS = {
  SW_Downwelling: "#f05028",
  SW_Upwelling: "#ff7c3a",
  Albedo: "#c86b33",
  NetShortwaveRadiation: "#b5544d",
  LW_Downwelling: "#26211d",
  LW_Upwelling: "#6d6257",
  NetLongwaveRadiation: "#8d6e63",
  NetRadiation: "#925f43",
  Temperature: "#f05028",
  Humidity: "#9c856f",
  Pressure: "#26211d",
  SnowDepth: "#c0a48b",
  InclineX: "#925f43",
  InclineY: "#ba7a53",
  WindDirection: "#4a4038",
  WindSpeed: "#75675a",
};
const UNIT_LABELS = {
  "W/m2": "W/m²",
  "%RH": "%",
  "%": "%",
  C: "°C",
  kPa: "kPa",
  mm: "mm",
  degrees: "°",
  "mph": "mph",
};
const COMPASS_TICK_VALS = [0, 45, 90, 135, 180, 225, 270, 315, 360];
const COMPASS_TICK_TEXT = ["N", "NE", "E", "SE", "S", "SW", "W", "NW", "N"];
const COMPASS_LABELS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

const state = {
  payload: null,
  timerId: null,
  countdownId: null,
  nextRefreshAt: null,
  requestInFlight: false,
  windRoseUrl: null,
  activeTab: "weather",
  controls: {
    station: "rut241-station-001",
    rangePreset: DEFAULT_RANGE_PRESET,
    chartAverage: DEFAULT_RESOLUTION,
    customStartUtc: "",
    customEndUtc: "",
    utcOffset: DEFAULT_UTC_OFFSET,
  },
};

const elements = {
  form: document.getElementById("control-form"),
  stationInput: document.getElementById("station-input"),
  rangePresetInput: document.getElementById("range-preset-input"),
  chartAverageInput: document.getElementById("chart-average-input"),
  rangeStartInput: document.getElementById("range-start-input"),
  rangeEndInput: document.getElementById("range-end-input"),
  customRangeShell: document.getElementById("custom-range-shell"),
  customRangeDisclosure: document.getElementById("custom-range-disclosure"),
  customRangeSummary: document.getElementById("custom-range-summary"),
  utcOffsetInput: document.getElementById("utc-offset-input"),
  tabButtons: [...document.querySelectorAll("[data-tab-target]")],
  tabNavLinks: [...document.querySelectorAll("[data-tab-nav]")],
  weatherJumpInput: document.getElementById("weather-jump-input"),
  fullJumpInput: document.getElementById("full-jump-input"),
  weatherView: document.getElementById("weather-view"),
  fullView: document.getElementById("full-view"),
  weatherMetricCards: document.getElementById("weather-metric-cards"),
  fullMetricCards: document.getElementById("full-metric-cards"),
  assumptionList: document.getElementById("assumption-list"),
  statusBar: document.getElementById("status-bar"),
  resolutionGuidance: document.getElementById("resolution-guidance"),
  connectionStatus: document.getElementById("connection-status"),
  rowCount: document.getElementById("row-count"),
  latestEvent: document.getElementById("latest-event"),
  lastModified: document.getElementById("last-modified"),
  nextRefresh: document.getElementById("next-refresh"),
  sourceFiles: document.getElementById("source-files"),
  stationName: document.getElementById("station-name"),
  moduleState: document.getElementById("module-state"),
  appliedResolution: document.getElementById("applied-resolution"),
  weatherShortwaveChart: document.getElementById("weather-shortwave-chart"),
  weatherAtmosphereChart: document.getElementById("weather-atmosphere-chart"),
  weatherPressureChart: document.getElementById("weather-pressure-chart"),
  weatherWindChart: document.getElementById("weather-wind-chart"),
  weatherWindDirectionChart: document.getElementById("weather-wind-direction-chart"),
  weatherLongwaveChart: document.getElementById("weather-longwave-chart"),
  weatherWindRoseImage: document.getElementById("weather-wind-rose-image"),
  weatherWindRoseEmpty: document.getElementById("weather-wind-rose-empty"),
  shortwaveChart: document.getElementById("shortwave-chart"),
  albedoChart: document.getElementById("albedo-chart"),
  netShortwaveChart: document.getElementById("net-shortwave-chart"),
  atmosphereChart: document.getElementById("atmosphere-chart"),
  pressureChart: document.getElementById("pressure-chart"),
  tiltChart: document.getElementById("tilt-chart"),
  snowChart: document.getElementById("snow-chart"),
  windChart: document.getElementById("wind-chart"),
  windDirectionChart: document.getElementById("wind-direction-chart"),
  longwaveChart: document.getElementById("longwave-chart"),
  netLongwaveChart: document.getElementById("net-longwave-chart"),
  netRadiationChart: document.getElementById("net-radiation-chart"),
};

const hasRangeControls = Boolean(elements.rangePresetInput && elements.rangeStartInput && elements.rangeEndInput);
const hasUtcOffsetControl = Boolean(elements.utcOffsetInput);

function metricMap(metrics = []) {
  return Object.fromEntries(metrics.map((metric) => [metric.key, metric]));
}

function unitLabel(unit) {
  return UNIT_LABELS[unit] || unit || "";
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
  if (metric?.unit === "%RH" || metric?.unit === "%") {
    return `${value.toFixed(1)}%`;
  }
  if (metric?.unit === "mm") {
    return `${value.toFixed(0)}`;
  }
  return value.toFixed(2);
}

function formatCardValue(metric, value) {
  if (value === null || value === undefined) {
    return "--";
  }
  if (metric?.unit === "degrees") {
    return value.toFixed(1);
  }
  if (metric?.unit === "C") {
    return value.toFixed(2);
  }
  if (metric?.unit === "%RH" || metric?.unit === "%") {
    return value.toFixed(1);
  }
  if (metric?.unit === "mm") {
    return value.toFixed(0);
  }
  return value.toFixed(2);
}

function utcOffsetLabel(offset) {
  return offset === DEFAULT_UTC_OFFSET ? offset : `UTC${offset}`;
}

function utcOffsetOptions() {
  const options = [DEFAULT_UTC_OFFSET];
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
    throw new Error("Invalid UTC offset");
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
  return new Date(baseDate.getTime() + utcOffsetToMinutes(offsetAt(baseDate, utcOffset)) * 60_000);
}

function plotTimestamp(value) {
  const date = offsetDate(value, state.controls.utcOffset);
  return date ? date.toISOString() : value;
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
  return `${month} ${day}, ${year}, ${hour}:${minute}:${second} ${utcOffsetLabel(offsetAt(new Date(value), state.controls.utcOffset))}`;
}

function utcDateToIsoString(date) {
  return date ? date.toISOString().replace(".000Z", "Z") : "";
}

function localBoundary(value, nextDay = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const midnight = Date.parse(value + "T00:00:00Z") + (nextDay ? 86400000 : 0);
  if (!Number.isFinite(midnight)) return "";
  let epoch = midnight;
  for (let i = 0; i < 2; i++) {
    const offset = offsetAt(new Date(epoch), state.controls.utcOffset);
    epoch = midnight - utcOffsetToMinutes(offset) * 60000;
  }
  return utcDateToIsoString(new Date(epoch - (nextDay ? 1000 : 0)));
}

function localDateInputToUtcStart(value) { return localBoundary(value); }
function localDateInputToUtcEnd(value) { return localBoundary(value, true); }

function formatDateInputValueFromUtc(value) {
  return offsetDate(value, state.controls.utcOffset)?.toISOString().slice(0, 10) || "";
}

function localCalendarDayCount(startDate, endDate) {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return null;
  }
  return Math.round((endMs - startMs) / 86400000) + 1;
}

function addCalendarDaysIso(isoDate, days) {
  const value = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(value.getTime())) {
    return "";
  }
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function customRangeInputBounds(startDate, endDate) {
  return {
    startMin: endDate ? addCalendarDaysIso(endDate, -(MAX_CUSTOM_CALENDAR_DAYS - 1)) : "",
    startMax: endDate || "",
    endMin: startDate || "",
    endMax: startDate ? addCalendarDaysIso(startDate, MAX_CUSTOM_CALENDAR_DAYS - 1) : "",
  };
}

function customRangeValidationMessage() {
  if (state.controls.rangePreset !== "custom") {
    return "";
  }
  const startDate = formatDateInputValueFromUtc(state.controls.customStartUtc);
  const endDate = formatDateInputValueFromUtc(state.controls.customEndUtc);
  if (!startDate || !endDate) {
    return "Choose both a start date and an end date for a custom range.";
  }
  if (endDate < startDate) {
    return "The end date must not be earlier than the start date.";
  }
  const dayCount = localCalendarDayCount(startDate, endDate);
  if (dayCount === null) {
    return "Choose valid start and end dates for the custom range.";
  }
  if (dayCount > MAX_CUSTOM_CALENDAR_DAYS) {
    return `Custom ranges are limited to ${MAX_CUSTOM_CALENDAR_DAYS} local calendar days, inclusive.`;
  }
  return "";
}

function normalizeRangePresetValue(value) {
  return Object.prototype.hasOwnProperty.call(LEGACY_RANGE_PRESET_ALIASES, value)
    ? LEGACY_RANGE_PRESET_ALIASES[value]
    : value;
}

function resolvedFetchBounds(preset = state.controls.rangePreset) {
  const now = new Date();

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
      [start, end] = [
        new Date(localDateInputToUtcStart(formatDateInputValueFromUtc(end))),
        new Date(localDateInputToUtcEnd(formatDateInputValueFromUtc(start))),
      ];
    }
    if (!start && end) {
      start = new Date(localDateInputToUtcStart(formatDateInputValueFromUtc(end)));
    }
    if (start && !end) {
      end = new Date(localDateInputToUtcEnd(formatDateInputValueFromUtc(start)));
    }
    return { start, end };
  }

  const durationMs = RANGE_PRESET_DURATIONS_MS[preset];
  if (!durationMs) {
    return { start: null, end: now };
  }
  return { start: new Date(now.getTime() - durationMs), end: now };
}

function minimumResolutionForSelection() {
  const preset = state.controls.rangePreset;
  if (RANGE_MINIMUM_RESOLUTION[preset]) {
    return RANGE_MINIMUM_RESOLUTION[preset];
  }
  const { start, end } = resolvedFetchBounds(preset);
  if (!start || !end) {
    return DEFAULT_RESOLUTION;
  }
  const durationMs = Math.max(end.getTime() - start.getTime(), 0);
  if (durationMs <= 24 * 60 * 60 * 1000) {
    return "raw";
  }
  if (durationMs <= 72 * 60 * 60 * 1000) {
    return "5m";
  }
  if (durationMs <= 7 * 24 * 60 * 60 * 1000) {
    return "15m";
  }
  if (durationMs <= 30 * 24 * 60 * 60 * 1000) {
    return "1h";
  }
  return "3h";
}

function coarsestResolution(requested, minimum) {
  const requestedValue = RESOLUTION_ORDER.includes(requested) ? requested : DEFAULT_RESOLUTION;
  return RESOLUTION_ORDER[Math.max(RESOLUTION_ORDER.indexOf(requestedValue), RESOLUTION_ORDER.indexOf(minimum))];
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

function setResolutionOptionsState(minimumResolution, appliedResolution = null) {
  if (!elements.chartAverageInput) {
    return;
  }
  const minimumIndex = RESOLUTION_ORDER.indexOf(minimumResolution);
  [...elements.chartAverageInput.options].forEach((option) => {
    const disabled = RESOLUTION_ORDER.indexOf(option.value) < minimumIndex;
    option.disabled = disabled;
  });

  const effectiveValue = appliedResolution || coarsestResolution(state.controls.chartAverage, minimumResolution);
  if ([...elements.chartAverageInput.options].some((option) => option.value === effectiveValue)) {
    elements.chartAverageInput.value = effectiveValue;
    state.controls.chartAverage = effectiveValue;
  }

  elements.resolutionGuidance.textContent = `Minimum resolution for the current range: ${RESOLUTION_LABELS[minimumResolution]}. Finer options are disabled to protect the dashboard.`;
}

function formatCustomRangeSummary() {
  const start = formatDateInputValueFromUtc(state.controls.customStartUtc, "start");
  const end = formatDateInputValueFromUtc(state.controls.customEndUtc, "end");
  if (start && end) {
    return `${start} to ${end}`;
  }
  if (start) {
    return `${start} to same day`;
  }
  return "Choose start and end dates";
}

function syncRangeInputsFromState() {
  if (!hasRangeControls) {
    return;
  }
  const isCustomRange = state.controls.rangePreset === "custom";
  elements.rangePresetInput.value = state.controls.rangePreset;
  elements.customRangeShell.classList.toggle("is-hidden", !isCustomRange);
  elements.rangeStartInput.disabled = !isCustomRange;
  elements.rangeEndInput.disabled = !isCustomRange;
  elements.rangeStartInput.value = isCustomRange ? formatDateInputValueFromUtc(state.controls.customStartUtc, "start") : "";
  elements.rangeEndInput.value = isCustomRange ? formatDateInputValueFromUtc(state.controls.customEndUtc, "end") : "";
  elements.customRangeSummary.textContent = formatCustomRangeSummary();

  if (!isCustomRange) {
    elements.customRangeDisclosure.open = false;
  }
}

function syncCustomRangeFromInputs() {
  if (!hasRangeControls) {
    return;
  }
  state.controls.customStartUtc = localDateInputToUtcStart(elements.rangeStartInput.value);
  state.controls.customEndUtc = localDateInputToUtcEnd(elements.rangeEndInput.value);
  const startDate = elements.rangeStartInput.value;
  const endDate = elements.rangeEndInput.value;
  const bounds = customRangeInputBounds(startDate, endDate);
  for (const [input, attribute, value] of [
    [elements.rangeStartInput, "min", bounds.startMin],
    [elements.rangeStartInput, "max", bounds.startMax],
    [elements.rangeEndInput, "min", bounds.endMin],
    [elements.rangeEndInput, "max", bounds.endMax],
  ]) {
    if (value) {
      input.setAttribute(attribute, value);
    } else {
      input.removeAttribute(attribute);
    }
  }
  elements.customRangeSummary.textContent = formatCustomRangeSummary();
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

function buildStatusMessages(payload) {
  const metadata = payload.metadata || {};
  const messages = [];

  if (metadata.returned_row_count && metadata.raw_row_count && metadata.applied_resolution !== "raw") {
    messages.push({
      text: `Charts are showing ${RESOLUTION_LABELS[metadata.applied_resolution]} mean buckets (${metadata.returned_row_count} plotted points from ${metadata.raw_row_count} raw rows). Cards still use the raw latest values.`,
    });
  }

  if (metadata.resolution_auto_coarsened) {
    messages.push({
      level: "is-warning",
      text: `The selected range required a coarser chart resolution. The request was upgraded from ${RESOLUTION_LABELS[metadata.requested_resolution]} to ${RESOLUTION_LABELS[metadata.applied_resolution]}.`,
    });
  }

  return [
    ...messages,
    ...(metadata.warnings || []).map((text) => ({
      level: "is-warning",
      text,
    })),
  ];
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
    card.style.setProperty("--metric-accent", CARD_ACCENTS[key] || "#f05028");

    const label = document.createElement("h3");
    label.textContent = metric.label;

    const value = document.createElement("div");
    value.className = "metric-value";
    if (key === "WindDirection") {
      const primary = document.createElement("span");
      primary.className = "metric-value-primary";
      primary.textContent = windDirectionLabel(latest[key]);

      const secondary = document.createElement("span");
      secondary.className = "metric-value-secondary";
      secondary.textContent = formatCardValue(metric, latest[key]);

      value.append(primary, secondary);
    } else {
      value.textContent = formatCardValue(metric, latest[key]);
    }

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

function windDirectionLabel(value) {
  if (!Number.isFinite(value)) {
    return "--";
  }
  const normalized = ((value % 360) + 360) % 360;
  const bucket = Math.round(normalized / 22.5) % 16;
  return COMPASS_LABELS[bucket];
}

function baseLayout(titleText, options = {}) {
  return {
    margin: { t: 18, r: 54, b: 48, l: 58 },
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: BRAND_PANEL_TINT,
    showlegend: true,
    font: { family: "Jost, sans-serif", color: BRAND_INK },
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

function tracePoints(rows, key) {
  const points = [];
  rows.forEach((row) => {
    const value = row.derived?.[key];
    if (value === null || value === undefined) {
      return;
    }
    if (key === "WindDirection" &&
        (!Number.isFinite(value) || !Number.isFinite(row.derived.WindSpeed) || row.derived.WindSpeed < 0)) return;
    const eventDate = new Date(row.event_timestamp_utc);
    if (Number.isNaN(eventDate.getTime())) {
      return;
    }
    points.push({
      x: plotTimestamp(row.event_timestamp_utc),
      y: key === "WindDirection" ? ((value % 360) + 360) % 360 : value,
      label: formatTimestamp(row.event_timestamp_utc),
      rawValue: value,
    });
  });
  return points;
}

function buildLineTrace(rows, metricsByKey, key, extra = {}) {
  const metric = metricsByKey[key];
  if (!metric) {
    return null;
  }
  const points = tracePoints(rows, key);
  if (!points.length) {
    return null;
  }
  const hovertemplate = key === "WindDirection"
    ? "%{customdata}<br>Wind Direction: %{text} (%{y:.1f}°)<extra></extra>"
    : `%{customdata}<br>${metric.label}: %{y:.3f} ${unitLabel(metric.unit)}<extra></extra>`;

  return {
    type: "scatter",
    mode: "lines",
    name: metric.label,
    x: points.map((point) => point.x),
    y: points.map((point) => point.y),
    text: key === "WindDirection" ? points.map((point) => windDirectionLabel(point.rawValue)) : undefined,
    line: {
      color: TRACE_COLORS[key] || "#f05028",
      width: 2.5,
    },
    customdata: points.map((point) => point.label),
    hovertemplate,
    ...extra,
  };
}

function buildScatterTrace(rows, metricsByKey, key, extra = {}) {
  const metric = metricsByKey[key];
  if (!metric) {
    return null;
  }
  const points = tracePoints(rows, key);
  if (!points.length) {
    return null;
  }
  const hovertemplate = key === "WindDirection"
    ? "%{customdata}<br>Wind Direction: %{text} (%{y:.1f}°)<extra></extra>"
    : `%{customdata}<br>${metric.label}: %{y:.3f} ${unitLabel(metric.unit)}<extra></extra>`;

  return {
    type: "scatter",
    mode: "markers",
    name: metric.label,
    x: points.map((point) => point.x),
    y: points.map((point) => point.y),
    text: key === "WindDirection" ? points.map((point) => windDirectionLabel(point.rawValue)) : undefined,
    marker: {
      color: TRACE_COLORS[key] || "#f05028",
      size: 6,
      opacity: 0.75,
    },
    customdata: points.map((point) => point.label),
    hovertemplate,
    ...extra,
  };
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

function windDirectionAxisOptions() {
  return {
    title: "",
    range: [0, 360],
    tickmode: "array",
    tickvals: COMPASS_TICK_VALS,
    ticktext: COMPASS_TICK_TEXT,
    gridcolor: BRAND_GRID,
  };
}

function renderWeatherCharts(payload) {
  const metricsByKey = metricMap(payload.metrics);
  const rows = payload.rows || [];

  renderPlot(
    elements.weatherShortwaveChart,
    "W/m²",
    [
      buildLineTrace(rows, metricsByKey, "SW_Downwelling"),
      buildLineTrace(rows, metricsByKey, "SW_Upwelling"),
    ].filter(Boolean),
    { yaxis: { title: "W/m²", gridcolor: BRAND_GRID } },
    "Waiting for shortwave data."
  );

  renderPlot(
    elements.weatherAtmosphereChart,
    "Air temperature and relative humidity",
    [
      buildLineTrace(rows, metricsByKey, "Temperature"),
      buildLineTrace(rows, metricsByKey, "Humidity", { yaxis: "y2" }),
    ].filter(Boolean),
    {
      yaxis: { title: "°C", gridcolor: BRAND_GRID },
      yaxis2: {
        title: "%",
        overlaying: "y",
        side: "right",
        showgrid: false,
      },
    },
    "Waiting for atmosphere data."
  );

  renderPlot(
    elements.weatherPressureChart,
    "Air pressure",
    [buildLineTrace(rows, metricsByKey, "Pressure")].filter(Boolean),
    { yaxis: { title: "kPa", gridcolor: BRAND_GRID } },
    "Waiting for air pressure data."
  );

  renderPlot(
    elements.weatherWindChart,
    "Wind speed",
    [buildLineTrace(rows, metricsByKey, "WindSpeed")].filter(Boolean),
    { yaxis: { title: "mph", gridcolor: BRAND_GRID } },
    "Waiting for wind speed data."
  );

  renderPlot(
    elements.weatherWindDirectionChart,
    "Wind direction",
    [buildScatterTrace(rows, metricsByKey, "WindDirection")].filter(Boolean),
    { yaxis: windDirectionAxisOptions() },
    "Waiting for wind direction data."
  );

  renderPlot(
    elements.weatherLongwaveChart,
    "W/m²",
    [
      buildLineTrace(rows, metricsByKey, "LW_Downwelling"),
      buildLineTrace(rows, metricsByKey, "LW_Upwelling"),
    ].filter(Boolean),
    { yaxis: { title: "W/m²", gridcolor: BRAND_GRID } },
    "Waiting for longwave data."
  );
}

function renderFullCharts(payload) {
  const metricsByKey = metricMap(payload.metrics);
  const rows = payload.rows || [];

  renderPlot(
    elements.shortwaveChart,
    "W/m²",
    [
      buildLineTrace(rows, metricsByKey, "SW_Downwelling"),
      buildLineTrace(rows, metricsByKey, "SW_Upwelling"),
    ].filter(Boolean),
    { yaxis: { title: "W/m²", gridcolor: BRAND_GRID } },
    "Waiting for shortwave data."
  );

  renderPlot(
    elements.albedoChart,
    "Albedo",
    [buildLineTrace(rows, metricsByKey, "Albedo")].filter(Boolean),
    { yaxis: { title: "%", gridcolor: BRAND_GRID } },
    "Waiting for daytime shortwave data."
  );

  renderPlot(
    elements.netShortwaveChart,
    "Net shortwave radiation",
    [buildLineTrace(rows, metricsByKey, "NetShortwaveRadiation")].filter(Boolean),
    { yaxis: { title: "W/m²", gridcolor: BRAND_GRID } },
    "Waiting for net shortwave data."
  );

  renderPlot(
    elements.atmosphereChart,
    "Air temperature and relative humidity",
    [
      buildLineTrace(rows, metricsByKey, "Temperature"),
      buildLineTrace(rows, metricsByKey, "Humidity", { yaxis: "y2" }),
    ].filter(Boolean),
    {
      yaxis: { title: "°C", gridcolor: BRAND_GRID },
      yaxis2: { title: "%", overlaying: "y", side: "right", showgrid: false },
    },
    "Waiting for atmosphere data."
  );

  renderPlot(
    elements.pressureChart,
    "Air pressure",
    [buildLineTrace(rows, metricsByKey, "Pressure")].filter(Boolean),
    { yaxis: { title: "kPa", gridcolor: BRAND_GRID } },
    "Waiting for air pressure data."
  );

  renderPlot(
    elements.tiltChart,
    "Tilt",
    [
      buildLineTrace(rows, metricsByKey, "InclineX"),
      buildLineTrace(rows, metricsByKey, "InclineY"),
    ].filter(Boolean),
    { yaxis: { title: "°", gridcolor: BRAND_GRID } },
    "Waiting for tilt data."
  );

  renderPlot(
    elements.snowChart,
    "Snow depth",
    [buildLineTrace(rows, metricsByKey, "SnowDepth")].filter(Boolean),
    { yaxis: { title: "mm", gridcolor: BRAND_GRID } },
    "Waiting for snow depth data."
  );

  renderPlot(
    elements.windChart,
    "Wind speed",
    [buildLineTrace(rows, metricsByKey, "WindSpeed")].filter(Boolean),
    { yaxis: { title: "mph", gridcolor: BRAND_GRID } },
    "Waiting for wind speed data."
  );

  renderPlot(
    elements.windDirectionChart,
    "Wind direction",
    [buildScatterTrace(rows, metricsByKey, "WindDirection")].filter(Boolean),
    { yaxis: windDirectionAxisOptions() },
    "Waiting for wind direction data."
  );

  renderPlot(
    elements.longwaveChart,
    "W/m²",
    [
      buildLineTrace(rows, metricsByKey, "LW_Downwelling"),
      buildLineTrace(rows, metricsByKey, "LW_Upwelling"),
    ].filter(Boolean),
    { yaxis: { title: "W/m²", gridcolor: BRAND_GRID } },
    "Waiting for longwave data."
  );

  renderPlot(
    elements.netLongwaveChart,
    "Net longwave radiation",
    [buildLineTrace(rows, metricsByKey, "NetLongwaveRadiation")].filter(Boolean),
    { yaxis: { title: "W/m²", gridcolor: BRAND_GRID } },
    "Waiting for net longwave data."
  );

  renderPlot(
    elements.netRadiationChart,
    "Total net radiation",
    [buildLineTrace(rows, metricsByKey, "NetRadiation")].filter(Boolean),
    { yaxis: { title: "W/m²", gridcolor: BRAND_GRID } },
    "Waiting for total net radiation data."
  );
}

function activeChartElements(tab = state.activeTab) {
  const keys = tab === "full" ? FULL_CHART_ELEMENT_KEYS : WEATHER_CHART_ELEMENT_KEYS;
  return keys.map((key) => elements[key]).filter(Boolean);
}

function resizeCharts(tab = state.activeTab) {
  if (!window.Plotly?.Plots) {
    return;
  }
  requestAnimationFrame(() => {
    activeChartElements(tab).forEach((chart) => {
      window.Plotly.Plots.resize(chart);
    });
  });
}

function renderCharts(payload, tab = state.activeTab) {
  if (!window.Plotly) {
    updateStatusBar([{ level: "is-error", text: "Plotly failed to load, so the charts could not render." }]);
    return;
  }

  if (tab === "full") {
    renderFullCharts(payload);
  } else {
    renderWeatherCharts(payload);
  }
  resizeCharts(tab);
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
  elements.rowCount.textContent = metadata.returned_row_count
    ? `${metadata.returned_row_count} / ${metadata.raw_row_count || metadata.returned_row_count}`
    : "--";
  elements.latestEvent.textContent = formatTimestamp(metadata.latest_event_timestamp_utc);
  elements.lastModified.textContent = formatTimestamp(metadata.latest_ingest_timestamp_utc);
  elements.sourceFiles.textContent = (metadata.source_files || [])
    .filter((file) => !file.missing)
    .map((file) => file.name)
    .join(" | ") || "--";
  elements.stationName.textContent = metadata.station_label || "--";
  elements.appliedResolution.textContent = metadata.applied_resolution
    ? `${RESOLUTION_LABELS[metadata.applied_resolution]} minimum`
    : "--";
  elements.moduleState.textContent = metadata.applied_resolution
    ? `${metadata.range_preset} | requested ${metadata.requested_resolution} | applied ${metadata.applied_resolution}`
    : "--";

  if (metadata.source_mode === "live-s3") {
    setConnectionStatus("is-live", "Live");
  } else if (metadata.source_mode === "partial-live") {
    setConnectionStatus("is-warning", "Partial");
  } else if (metadata.source_mode === "unavailable") {
    setConnectionStatus("is-error", "Offline");
  } else {
    setConnectionStatus("is-loading", "Loading");
  }
}

function updateQueryString() {
  const params = new URLSearchParams();
  params.set("station", state.controls.station);
  params.set("tab", state.activeTab);
  params.set("range", state.controls.rangePreset);
  params.set("resolution", state.controls.chartAverage);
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
  params.set("station", state.controls.station);
  params.set("range", state.controls.rangePreset);
  params.set("resolution", state.controls.chartAverage);
  params.set("timezone", state.controls.utcOffset);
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

function windRoseUrl() {
  const meta = state.payload.metadata;
  const params = new URLSearchParams(state.telemetryQuery);
  params.set("resolution", meta.applied_resolution);
  params.set("start", meta.requested_start_timestamp_utc);
  params.set("end", meta.requested_end_timestamp_utc);
  params.set("_", Date.now().toString());
  return `/api/windrose?${params.toString()}`;
}

function syncControlsFromInputs() {
  state.controls.station = elements.stationInput.value;
  state.controls.rangePreset = hasRangeControls ? elements.rangePresetInput.value || DEFAULT_RANGE_PRESET : DEFAULT_RANGE_PRESET;
  state.controls.chartAverage = elements.chartAverageInput?.value || DEFAULT_RESOLUTION;
  state.controls.utcOffset = hasUtcOffsetControl ? elements.utcOffsetInput.value || DEFAULT_UTC_OFFSET : DEFAULT_UTC_OFFSET;
}

function scrollToPanel(panelId) {
  if (!panelId) {
    return;
  }
  const target = document.getElementById(panelId);
  if (target) {
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function setActiveTab(tab, syncHistory = true, shouldScroll = false) {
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

  if (state.payload) {
    renderCharts(state.payload, tab);
    if (tab === "weather") {
      renderWindRose();
    }
  }

  if (syncHistory) {
    updateQueryString();
  }
  if (shouldScroll) {
    const targetId = tab === "full" ? "full-view" : "weather-view";
    scrollToPanel(targetId);
  }
}

function syncInputsFromQueryString() {
  const params = new URLSearchParams(window.location.search);
  const station = params.get("station");
  const rangeValue = params.get("range");
  const resolution = params.get("resolution") || params.get("chartAverage");
  const customStartUtc = params.get("start");
  const customEndUtc = params.get("end");
  const tab = params.get("tab");
  const utcOffset = params.get("timezone") || params.get("utcOffset");

  if (station) {
    elements.stationInput.value = station;
  }
  const normalizedRangeValue = normalizeRangePresetValue(rangeValue);
  if (normalizedRangeValue && [...elements.rangePresetInput.options].some((option) => option.value === normalizedRangeValue)) {
    state.controls.rangePreset = normalizedRangeValue;
  }
  if (resolution && RESOLUTION_ORDER.includes(resolution)) {
    state.controls.chartAverage = resolution;
    elements.chartAverageInput.value = resolution;
  }
  if (customStartUtc) {
    state.controls.customStartUtc = customStartUtc;
  }
  if (customEndUtc) {
    state.controls.customEndUtc = customEndUtc;
  }
  if (utcOffset && utcOffsetOptions().includes(utcOffset)) {
    state.controls.utcOffset = utcOffset;
  }

  populateUtcOffsetOptions();
  syncRangeInputsFromState();
  setResolutionOptionsState(minimumResolutionForSelection());
  syncControlsFromInputs();
  setActiveTab(VALID_TABS.has(tab) ? tab : "weather", false, false);
}

function schedulePolling() {
  clearTimeout(state.timerId);
  clearInterval(state.countdownId);

  state.nextRefreshAt = Date.now() + DEFAULT_POLL_INTERVAL_MS;
  elements.nextRefresh.textContent = `${Math.round(DEFAULT_POLL_INTERVAL_MS / 1000)}s`;

  state.countdownId = window.setInterval(() => {
    const remainingMs = Math.max(state.nextRefreshAt - Date.now(), 0);
    elements.nextRefresh.textContent = `${Math.ceil(remainingMs / 1000)}s`;
  }, 1000);

  state.timerId = window.setTimeout(() => {
    loadTelemetry({ preserveMessages: true });
  }, DEFAULT_POLL_INTERVAL_MS);
}

function clearWindRoseObjectUrl() {
  if (state.windRoseUrl) {
    URL.revokeObjectURL(state.windRoseUrl);
    state.windRoseUrl = null;
  }
}

async function renderWindRose() {
  if (state.activeTab !== "weather") {
    return;
  }

  clearWindRoseObjectUrl();
  elements.weatherWindRoseImage.classList.add("is-hidden");
  elements.weatherWindRoseEmpty.textContent = "Loading wind rose.";

  try {
    const response = await fetch(windRoseUrl(), { cache: "no-store" });
    if (!response.ok) {
      let errorMessage = "Wind rose request failed.";
      try {
        const payload = await response.json();
        errorMessage = payload.error || errorMessage;
      } catch (error) {
        errorMessage = response.statusText || errorMessage;
      }
      throw new Error(errorMessage);
    }

    const blob = await response.blob();
    state.windRoseUrl = URL.createObjectURL(blob);
    elements.weatherWindRoseImage.src = state.windRoseUrl;
    elements.weatherWindRoseImage.classList.remove("is-hidden");
    elements.weatherWindRoseEmpty.textContent = "";
  } catch (error) {
    elements.weatherWindRoseEmpty.textContent = error.message || "Wind rose unavailable for the current selection.";
  }
}

async function loadTelemetry({ preserveMessages = false } = {}) {
  if (state.requestInFlight) {
    return;
  }

  const customValidationError = customRangeValidationMessage();
  if (customValidationError) {
    setConnectionStatus("is-error", "Error");
    updateStatusBar([{ level: "is-error", text: customValidationError }]);
    return;
  }

  state.requestInFlight = true;
  if (!preserveMessages) {
    updateStatusBar([]);
  }

  try {
    const url = apiUrl();
    const response = await fetch(url, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Telemetry request failed");
    }

    updateStationOptions(payload);
    state.telemetryQuery = url.split("?")[1];
    state.payload = payload;
    const metadata = payload.metadata || {};
    state.controls.chartAverage = metadata.applied_resolution || state.controls.chartAverage;
    elements.chartAverageInput.value = state.controls.chartAverage;
    setResolutionOptionsState(metadata.minimum_resolution || minimumResolutionForSelection(), state.controls.chartAverage);
    renderCards(payload, elements.weatherMetricCards, WEATHER_CARD_KEYS);
    renderCards(payload, elements.fullMetricCards, FULL_CARD_KEYS);
    renderAssumptions(payload);
    updateMetadata(payload);
    renderCharts(payload, state.activeTab);
    updateStatusBar(buildStatusMessages(payload));
    updateQueryString();

    if (state.activeTab === "weather") {
      await renderWindRose();
    }
  } catch (error) {
    setConnectionStatus("is-error", "Error");
    updateStatusBar([{ level: "is-error", text: error.message || "Unknown error while loading telemetry." }]);
    elements.weatherWindRoseImage.classList.add("is-hidden");
    elements.weatherWindRoseEmpty.textContent = "Wind rose unavailable while telemetry is failing.";
  } finally {
    state.requestInFlight = false;
    schedulePolling();
  }
}

function applyResolutionGuardrailFromInputs() {
  if (state.controls.rangePreset === "custom") {
    syncCustomRangeFromInputs();
  }
  const minimum = minimumResolutionForSelection();
  const effective = coarsestResolution(state.controls.chartAverage, minimum);
  setResolutionOptionsState(minimum, effective);
}

function handleJumpSelection(event) {
  const panelId = event.target.value;
  if (!panelId) {
    return;
  }
  scrollToPanel(panelId);
}

function initializeEvents() {
  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
    syncControlsFromInputs();
    applyResolutionGuardrailFromInputs();
    updateQueryString();
    loadTelemetry();
  });

  if (hasRangeControls) {
    elements.rangePresetInput.addEventListener("change", () => {
      syncControlsFromInputs();
      if (state.controls.rangePreset === "custom" && !state.controls.customStartUtc && state.payload?.metadata?.requested_start_timestamp_utc) {
        state.controls.customStartUtc = state.payload.metadata.requested_start_timestamp_utc;
        state.controls.customEndUtc = state.payload.metadata.requested_end_timestamp_utc || "";
        elements.customRangeDisclosure.open = true;
      }
      syncRangeInputsFromState();
      applyResolutionGuardrailFromInputs();
      updateQueryString();
      loadTelemetry({ preserveMessages: true });
    });

    elements.rangeStartInput.addEventListener("change", () => {
      syncCustomRangeFromInputs();
      applyResolutionGuardrailFromInputs();
      updateQueryString();
      loadTelemetry({ preserveMessages: true });
    });

    elements.rangeEndInput.addEventListener("change", () => {
      syncCustomRangeFromInputs();
      applyResolutionGuardrailFromInputs();
      updateQueryString();
      loadTelemetry({ preserveMessages: true });
    });
  }

  elements.stationInput.addEventListener("change", () => {
    syncControlsFromInputs();
    updateQueryString();
    loadTelemetry({ preserveMessages: true });
  });

  if (hasUtcOffsetControl) {
    elements.utcOffsetInput.addEventListener("change", () => {
      syncControlsFromInputs();
      if (state.controls.rangePreset === "custom") {
        applyResolutionGuardrailFromInputs();
        loadTelemetry();
        return;
      }
      syncRangeInputsFromState();
      if (state.payload) {
        updateMetadata(state.payload);
        renderCharts(state.payload, state.activeTab);
      }
      updateQueryString();
    });
  }

  if (elements.chartAverageInput) {
    elements.chartAverageInput.addEventListener("change", () => {
      syncControlsFromInputs();
      applyResolutionGuardrailFromInputs();
      updateQueryString();
      loadTelemetry({ preserveMessages: true });
    });
  }

  elements.tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      setActiveTab(button.dataset.tabTarget, true, false);
    });
  });

  elements.tabNavLinks.forEach((link) => {
    link.addEventListener("click", (event) => {
      const tab = link.dataset.tabNav;
      if (!tab) {
        return;
      }
      event.preventDefault();
      setActiveTab(tab, true, true);
    });
  });

  elements.weatherJumpInput.addEventListener("change", handleJumpSelection);
  elements.fullJumpInput.addEventListener("change", handleJumpSelection);

  window.addEventListener("resize", () => {
    resizeCharts(state.activeTab);
  });
}

function initialize() {
  populateUtcOffsetOptions();
  syncInputsFromQueryString();
  initializeEvents();
  loadTelemetry();
}

window.addEventListener("beforeunload", clearWindRoseObjectUrl);
window.addEventListener("load", initialize);
