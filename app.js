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
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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
  pollIntervalMs: 30000,
  timerId: null,
  countdownId: null,
  nextRefreshAt: null,
  paused: false,
  requestInFlight: false,
  activeTab: "weather",
  controls: {
    environment: "prod",
    station: "rut241-station-001",
    window: "all",
    utcOffset: DEFAULT_UTC_OFFSET,
  },
};

const elements = {
  form: document.getElementById("control-form"),
  environmentInput: document.getElementById("environment-input"),
  stationInput: document.getElementById("station-input"),
  pollIntervalInput: document.getElementById("poll-interval-input"),
  windowInput: document.getElementById("window-input"),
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

function getVisibleRows(rows = []) {
  if (state.controls.window === "all") {
    return rows;
  }
  const count = Number.parseInt(state.controls.window, 10);
  if (!Number.isFinite(count) || count <= 0) {
    return rows;
  }
  return rows.slice(-count);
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

function buildTrace(rows, metricsByKey, key, extra = {}) {
  const metric = metricsByKey[key];
  if (!metric) {
    return null;
  }

  const x = [];
  const y = [];
  const customdata = [];
  rows.forEach((row) => {
    const value = row.derived?.[key];
    if (value === null || value === undefined) {
      return;
    }
    x.push(plotTimestamp(row.event_timestamp_utc));
    y.push(value);
    customdata.push(formatTimestamp(row.event_timestamp_utc));
  });

  if (!x.length) {
    return null;
  }

  return {
    type: "scatter",
    mode: "lines",
    name: metric.label,
    x,
    y,
    line: {
      color: TRACE_COLORS[key] || "#3a86ff",
      width: 2.6,
      shape: "spline",
      smoothing: 0.45,
    },
    customdata,
    hovertemplate: `%{customdata}<br>${metric.label}: %{y:.3f} ${unitLabel(metric.unit)}<extra></extra>`,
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

function renderWeatherCharts(payload) {
  const metricsByKey = metricMap(payload.metrics);
  const rows = getVisibleRows(payload.rows);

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

function renderFullCharts(payload) {
  const metricsByKey = metricMap(payload.metrics);
  const rows = getVisibleRows(payload.rows);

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

function renderCharts(payload) {
  if (!window.Plotly) {
    updateStatusBar([{ level: "is-error", text: "Plotly failed to load, so the charts could not render." }]);
    return;
  }

  renderWeatherCharts(payload);
  renderFullCharts(payload);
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
  elements.rowCount.textContent = metadata.row_count ?? "--";
  elements.latestEvent.textContent = formatTimestamp(metadata.latest_event_timestamp_utc);
  elements.lastModified.textContent = formatTimestamp(metadata.latest_ingest_timestamp_utc);
  elements.sourceFiles.textContent = (metadata.source_files || [])
    .filter((file) => !file.missing)
    .map((file) => {
      const suffix = file.source_kind === "local-fallback" ? " (fallback)" : "";
      return `${file.name}${suffix}`;
    })
    .join(" | ") || "--";
  elements.stationName.textContent = metadata.station_label || "--";

  if (metadata.source_mode === "live-s3") {
    setConnectionStatus("is-live", "Live");
    return;
  }
  if (metadata.source_mode === "mixed") {
    setConnectionStatus("is-loading", "Mixed");
    return;
  }
  if (metadata.source_mode === "local-fallback") {
    setConnectionStatus("is-fallback", "Fallback");
    return;
  }
  setConnectionStatus("is-loading", "Loading");
}

function updateQueryString() {
  const params = new URLSearchParams();
  params.set("environment", state.controls.environment);
  params.set("station", state.controls.station);
  params.set("tab", state.activeTab);
  params.set("utcOffset", state.controls.utcOffset);
  if (state.controls.window !== "all") {
    params.set("window", state.controls.window);
  }
  const queryString = params.toString();
  history.replaceState({}, "", queryString ? `${window.location.pathname}?${queryString}` : window.location.pathname);
}

function apiUrl() {
  const params = new URLSearchParams();
  params.set("environment", state.controls.environment);
  params.set("station", state.controls.station);
  params.set("_", Date.now().toString());
  return `/api/telemetry?${params.toString()}`;
}

function syncControlsFromInputs() {
  state.controls.environment = elements.environmentInput.value.trim() || "prod";
  state.controls.station = elements.stationInput.value;
  state.controls.window = elements.windowInput.value;
  state.controls.utcOffset = elements.utcOffsetInput.value || DEFAULT_UTC_OFFSET;
  state.pollIntervalMs = Number.parseInt(elements.pollIntervalInput.value, 10) || 30000;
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
  const windowValue = params.get("window");
  const tab = params.get("tab");
  const utcOffset = params.get("utcOffset");

  if (environment) {
    elements.environmentInput.value = environment;
  }
  if (station) {
    elements.stationInput.value = station;
  }
  if (windowValue && [...elements.windowInput.options].some((option) => option.value === windowValue)) {
    elements.windowInput.value = windowValue;
  }
  if (utcOffset && utcOffsetOptions().includes(utcOffset)) {
    state.controls.utcOffset = utcOffset;
  }

  populateUtcOffsetOptions();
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
    renderCards(payload, elements.weatherMetricCards, WEATHER_CARD_KEYS);
    renderCards(payload, elements.fullMetricCards, FULL_CARD_KEYS);
    renderAssumptions(payload);
    updateMetadata(payload);
    renderCharts(payload);

    const warnings = (payload.metadata?.warnings || []).map((text) => ({
      level: "is-warning",
      text,
    }));
    updateStatusBar(warnings);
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
    loadTelemetry();
  });

  elements.refreshButton.addEventListener("click", () => {
    syncControlsFromInputs();
    loadTelemetry();
  });

  elements.pauseButton.addEventListener("click", togglePause);
  elements.windowInput.addEventListener("change", () => {
    syncControlsFromInputs();
    if (state.payload) {
      updateMetadata(state.payload);
      renderCharts(state.payload);
    }
  });
  elements.utcOffsetInput.addEventListener("change", () => {
    syncControlsFromInputs();
    if (state.payload) {
      updateMetadata(state.payload);
      renderCharts(state.payload);
    }
  });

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
