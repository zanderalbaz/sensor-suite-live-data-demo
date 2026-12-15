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

Open `http://127.0.0.1:8080`. The Compose stack runs two hardened services: a
Gunicorn-served Flask application (`app`) and an Nginx reverse proxy (`proxy`).
The app port `8000` is exposed only on the internal Compose network and is never
published to the host.

### Local Python

```bash
pip install -r requirements.txt
python3 server.py
```

Open `http://127.0.0.1:8000`. The local entry point runs the Flask application with debug mode and the reloader disabled, binding to loopback by default.

### Production Gunicorn

```bash
gunicorn --config gunicorn.conf.py server:app
```

The base container config uses two synchronous workers, one thread per worker, and a
provisional 60-second worker timeout; `compose.small.yaml` sets a single worker for the
temporary `t3.small` deployment. The application keeps its 25-second
upstream retrieval deadline; the 60-second Gunicorn timeout and 70-second Nginx
upstream timeout leave room for post-processing on the 90-day workload, whose
benchmark peaked at 27.3 seconds and 785 MB process memory. Nginx and Gunicorn
both log to stdout/stderr, and the Compose logging driver rotates logs.

## Docker Deployment

`compose.yaml` defines exactly two services:

- `app`: non-root Gunicorn process built from `Dockerfile`, listening on
  `0.0.0.0:8000` inside the container only, with an `/api/health` container
  healthcheck, a read-only root filesystem, tmpfs-backed `/tmp`, all Linux
  capabilities dropped, and resource limits (1.5 CPU / 2 GB memory).
- `proxy`: unprivileged Nginx built from `nginx/Dockerfile`, the sole ingress,
  publishing `127.0.0.1:8080` locally with a 0.5 CPU / 128 MB limit. It is
  read-only with tmpfs `/tmp`, drops all capabilities, and checks its internal
  `127.0.0.1:8081/healthz` listener.

The proxy exposes only `/`, `/index.html`, `/app.js`, `/styles.css`,
`/image.png`, and `/api/telemetry`. `/api/windrose`, `/api/health`, source
files, documentation, configuration, tests, and unknown routes return `404`;
non-GET/HEAD methods return `405`. API responses keep `Cache-Control: no-store`.

Nginx applies shared rate limits to `/api/telemetry` and returns JSON `429`
responses with `Retry-After: 10`:

- Per viewer: 60 requests/minute, burst of 10, at most 4 concurrent requests.
- Aggregate: 5 requests/second, burst of 10, at most 8 concurrent requests.
- Static assets are exempt.

Because Nginx owns rate limiting in the Compose deployment and only sees Gunicorn
as its peer, `RMBL_APP_RATE_LIMIT_ENABLED=0` disables the redundant per-process
limiter in Compose. Standalone `python3 server.py` or direct Gunicorn runs keep
the application-level limiter enabled by default.

### Client Address Modes

- Local/default mode: `nginx/realip.conf` trusts no proxy ranges, so Nginx
  ignores incoming forwarding headers and uses the direct peer address. Before
  proxying, Nginx replaces `X-Forwarded-For` and `X-Real-IP` with that address
  and strips other forwarding headers.
- Production/CloudFront mode: `compose.prod.yaml` publishes port `80` (not
  `127.0.0.1:8080`), mounts `nginx/realip.prod.conf` over
  `/etc/nginx/realip.conf`, and mounts `./nginx` read-only for the operator
  `origin-verify.prod.secret`. Copy `nginx/realip.prod.conf.example` and populate
  only verified `CLOUDFRONT_ORIGIN_FACING` ranges with `real_ip_header
  X-Forwarded-For;` and `real_ip_recursive off;`. Copy
  `nginx/origin-verify.prod.secret.example` and replace it with exactly 64
  hexadecimal characters matching the CloudFront origin custom header
  `X-RMBL-Origin-Verify`; Nginx returns `403` unless the exact header value is
  present and strips the header before proxying. Startup fails if no real-IP range
  is configured, if a wildcard `0.0.0.0/0` or `::/0` is supplied, if the required
  directives are missing, or if the origin secret is missing, a placeholder, or
  malformed. Do not commit either operator file.

```bash
cp nginx/realip.prod.conf.example nginx/realip.prod.conf
# Edit nginx/realip.prod.conf with verified CLOUDFRONT_ORIGIN_FACING ranges.
umask 077 && openssl rand -hex 32 > nginx/origin-verify.prod.secret
docker compose -p rmbl-dashboard \
  -f compose.yaml -f compose.prod.yaml -f compose.small.yaml up -d --build
```

`compose.prod.yaml` uses the Compose `!override` YAML tag, so Docker Compose v2.24.4
or newer is required for the production configuration. `compose.small.yaml` adds the
single-worker Gunicorn settings and smaller limits for the temporary `t3.small` host.

The production listener is intentionally plain HTTP on port 80 and is restricted to
the AWS-managed CloudFront origin-facing prefix list
(`com.amazonaws.global.cloudfront.origin-facing`); TLS is terminated by CloudFront
and no HTTPS listener is configured in Nginx.

### Temporary Public Deployment

The temporary public dashboard is served at <https://d61651vwuxfnh.cloudfront.net>
from a dedicated `t3.small` Ubuntu Server 24.04 LTS EC2 instance in `us-west-2`
(default VPC, public subnet, Elastic IP). CloudFront uses the EC2 public DNS as a
public custom origin over HTTP port 80, with viewer HTTPS and HTTP-to-HTTPS redirect.
Releases are versioned git archives under
`/opt/rmbl/sensor-suite-dashboard/releases/<commit>` and use the `rmbl-dashboard`
Compose project name. See [DEPLOY.md](./DEPLOY.md) for release and rollback steps and
known limitations.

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
- `RMBL_APP_RATE_LIMIT_ENABLED` (default enabled; Compose sets `0` because Nginx enforces shared limits)
- `RMBL_REQUEST_DEADLINE_SECONDS` (default `25`, below the 60-second Gunicorn timeout)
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

When the limit is exceeded the standalone server returns `429` plus
`Retry-After`. In the Compose deployment Nginx enforces shared per-viewer and
aggregate limits at the proxy and returns `429` plus a meaningful `Retry-After`;
the application-level limiter is disabled there with
`RMBL_APP_RATE_LIMIT_ENABLED=0` so proxied viewers are not collapsed into one
client address.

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
- `compose.yaml`: two-service local Docker Compose stack
- `compose.prod.yaml`: production port-80, trusted-proxy, and origin-verification override
- `compose.small.yaml`: small-instance resource profile (single Gunicorn worker)
- `DEPLOY.md`: release, rollback, and operator configuration runbook for the temporary AWS deployment
- `Dockerfile`: non-root Gunicorn application image
- `gunicorn.conf.py`: Gunicorn binding, worker, timeout, and logging settings
- `nginx/`: unprivileged reverse proxy image, allowlist, rate limits, security headers, and client-address configuration

## Notes

- The dashboard uses Plotly from a CDN.
- The current remote is `origin https://github.com/zanderalbaz/sensor-suite-live-data-demo.git`.
