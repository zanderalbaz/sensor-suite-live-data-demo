# sensor-suite-live-data-demo

RMBL Live Weather is a lightweight `data.rmbl.org`-style module for live RMBL station telemetry.

It serves a browser UI plus a same-origin JSON API that polls each station's UTC-partitioned daily
telemetry CSVs from S3, parses already-engineered measurements directly, and renders weather plus
full-suite views for Research Meadow and billy barr.

Additional project documentation:

- [PROJECT_CONTEXT.md](./PROJECT_CONTEXT.md) for goals, architecture, framework choices, and future direction
- [CHANGELOG.md](./CHANGELOG.md) for versioned change history

Live repo:

```text
https://github.com/zanderalbaz/sensor-suite-live-data-demo
```

## Highlights

- Data Hub-style module shell with RMBL topbar and weather/full-suite views
- Friendly station mapping:
  - `rut241-station-001` = `Research Meadow`
  - `rut241-station-002` = `billy barr`
- Public-facing metric names such as `Shortwave Downwelling`, `Air Temperature`, and `Air Pressure`
- Client-side Plotly wind rose built from the same accepted `/api/telemetry` rows and valid-observation predicate as the wind direction scatter, with 16 meteorological sectors, mph speed bands, and percentage normalization
- Server-enforced chart-resolution guardrails for large windows
- Strict API query validation with `America/Denver` (or explicit fixed-offset) timezone handling
- Bounded concurrent S3 retrieval with per-object and per-request deadlines
- In-memory rate limiting for `/api/telemetry` and `/api/windrose`, with client-side `Retry-After` cooldowns
- Configurable frontend refresh interval (`Off`, `1 Minute`, `5 Minutes` default, `15 Minutes`), manual refresh, and next-poll countdown
- Automatic refresh pauses while the tab is hidden, resumes with a catch-up refresh when due, and is suspended for `30 Days`, `90 Days`, and `Custom Range` selections
- Local timezone selector for local time viewing
- Time-range presets through 90 days plus custom start/end filtering through 30 local calendar days
- Historical windows pull the matching daily objects using the pattern
  `station-name=.../year=YYYY/month=MM/day=DD/telemetry_YYYY-MM-DD.csv`
- Docker and Docker Compose support for easy client handoff

## Quick Start

Assumes the user already has access to the GitHub repo.

### Clone And Run

```bash
git clone https://github.com/zanderalbaz/sensor-suite-live-data-demo.git
cd sensor-suite-live-data-demo
docker compose up --build
```

Open `http://127.0.0.1:8000`.

### Local Python

```bash
pip install -r requirements.txt
python3 server.py
```

Open `http://127.0.0.1:8000`. The local entry point runs the Flask application with debug mode and the reloader disabled, binding to loopback by default.

### Production Gunicorn

```bash
gunicorn --bind 0.0.0.0:8000 --workers 2 --threads 1 --timeout 30 server:app
```

The worker and timeout settings are initial defaults pending performance measurement.

## Configuration

The app supports these environment variables:

- `RMBL_HOST`
- `RMBL_PORT`
- `RMBL_ENVIRONMENT`
- `RMBL_STATION`
- `RMBL_STALE_SOURCE_THRESHOLD_SECONDS` (default `1800`)
- `RMBL_MAX_RANGE_FETCH_DAYS` (default and hard maximum `91` UTC file dates; environment overrides cannot raise this ceiling, and custom ranges remain capped at 30 local calendar days)
- `RMBL_RATE_LIMIT_WINDOW_SECONDS`
- `RMBL_TELEMETRY_RATE_LIMIT`
- `RMBL_WINDROSE_RATE_LIMIT`
- `RMBL_REQUEST_DEADLINE_SECONDS` (default `25`, below the 30-second Gunicorn timeout)
- `RMBL_UPSTREAM_OBJECT_TIMEOUT_SECONDS` (default `6`)
- `RMBL_UPSTREAM_MAX_CONCURRENCY` (default `4`)
- `RMBL_MAX_DAILY_OBJECT_BYTES` (provisional default `5242880` / 5 MiB per daily CSV)
- `RMBL_LOG_LEVEL` (default `INFO`)

Defaults are already set for local development and Docker use. The daily object size cap is
provisional and should be tuned after measuring representative production files.

## Query Guardrails

The shared parser validates the full query string before any S3 retrieval. Unknown, duplicate,
empty, or malformed parameters, unsupported stations or environments, timezone-naive timestamps,
reversed ranges, and invalid range/resolution values return `400` with a JSON `error`.
`station` must be one of the two configured station IDs. Preset windows are resolved and bounded on
the server. Custom ranges are limited to 30 local calendar days, inclusive (which may span up to 31
UTC daily objects). The rolling 90-day preset (`range=90d`) is resolved authoritatively as a
90 × 24-hour window ending at the current time and may span up to 91 UTC daily objects.
Caller-supplied `90d` boundaries must match that rolling window within the existing preset clock-skew
tolerance. The Year-to-Date preset has been removed: direct `range=all` requests return `400`, while
legacy dashboard share links using `range=all` map to the `90 Days` selection.

The server enforces minimum chart resolutions before rows are returned to the browser:

- `6h` and `24h`: raw allowed
- `72h`: minimum `5m`
- `7d`: minimum `15m`
- `30d`: minimum `1h`
- `90d`: minimum `3h`
- `Custom Range`: inferred from the selected duration using the same thresholds

If the user requests a finer resolution than allowed, the server automatically upgrades the request,
returns the applied resolution in response metadata, and the UI disables finer options for that range.

Cards still reflect the latest raw values even when chart rows are aggregated.

## Rate Limiting

Two same-origin API endpoints are protected by lightweight in-memory rate limiting:

- `/api/telemetry`: general live telemetry requests
- `/api/windrose`: legacy server-rendered PNG endpoint retained for local comparison; the dashboard no longer calls it

When the limit is exceeded the server returns `429` plus `Retry-After`.

## Refresh Behavior

- The browser refresh interval is selectable between `Off`, `1 Minute`, `5 Minutes` (default), and
  `15 Minutes`, persisted in `localStorage` as `rmbl.pollInterval`.
- A single scheduled timer drives automatic polling; the next request is scheduled only after the
  current request finishes, so requests never overlap.
- The manual `Refresh` button is disabled while a request is in flight and still works when automatic
  refresh is off or suspended.
- Filter changes are debounced by 250 ms, and stale in-flight telemetry requests are aborted or ignored
  so the latest selection wins. Every weather chart, including the wind rose, renders from the same
  accepted telemetry response without an additional wind-rose request.
- The wind rose uses meteorological wind-from directions, North at the top and clockwise bearings, with
  six mph speed bands normalized to the total count of valid wind observations. Aggregated selections
  are labeled as distributions of interval-averaged observations.
- Automatic refresh is suspended for `30 Days`, `90 Days`, and `Custom Range` selections and pauses
  while the browser tab is hidden. Returning to the tab restores the remaining countdown or performs
  one catch-up refresh if the due time has passed.
- A `429` response pauses automatic refresh for the honored `Retry-After` duration (default `60`
  seconds when the header is absent, capped at `300` seconds) and blocks manual retries until the
  cooldown expires.

## Data Behavior

- The server polls UTC-dated S3 telemetry objects on every request.
- Wider ranges fetch the full set of daily files needed to cover the selected UTC window, using a
  bounded per-process worker pool and stopping at the per-object timeout or total request deadline.
- Retrieval is concurrency-bounded per process (`RMBL_UPSTREAM_MAX_CONCURRENCY`, default `4`);
  all parsed observations are retained in memory until response aggregation completes, so memory
  use grows with the number of rows in the selected window.
- Incomplete retrievals return partial data with explicit warnings and a `missing_reason` entry in
  `source_files` for each unavailable UTC day; responses never include upstream URLs, tracebacks, or
  raw exception text.
- CSV values are treated as already-engineered measurements.
- `debug_json` is still merged into each row when present, but the module only renders the active public metric set.
- `-9999` sentinel values are treated as missing data.
- There is no local CSV fallback; the module only uses the live S3 feed.

## Local Benchmark

A repeatable local benchmark exercises the telemetry workload without contacting S3:

`python benchmark_public_workload.py`

It generates deterministic synthetic daily CSV fixtures in memory and runs `24h`, `7d`, `30d`, and
`90d` workloads in fresh processes. The default fixture assumption is one station, 1-minute
observations (1440 rows per UTC day), 12 numeric telemetry fields plus a small `debug_json` object,
and 100 ms simulated upstream latency per daily object. Use `--interval-minutes` to test another
density and `--latencies` or `--latency-ms` to change the latency runs. Available host memory is
monitored before and between workloads; the benchmark stops safely if available memory falls below
the safety threshold (override with `RMBL_BENCHMARK_MIN_AVAILABLE_MEMORY_MB`). Benchmark results are
synthetic and are not a substitute for measuring representative production files.

## Project Files

- `server.py`: Flask WSGI application serving static assets plus `/api/telemetry`, `/api/windrose`, and `/api/health`
- `index.html`: module markup
- `app.js`: polling, controls, query-string state, client-side Plotly chart rendering, and wind rose binning/rendering
- `styles.css`: Data Hub-style module styling
- `benchmark_public_workload.py`: repeatable local synthetic benchmark for the public telemetry ranges
- `compose.yaml`: Docker Compose entrypoint
- `Dockerfile`: container build

## Notes

- The dashboard uses Plotly from a CDN.
- The current remote is `origin https://github.com/zanderalbaz/sensor-suite-live-data-demo.git`.
