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
- Weather-view wind rose powered by the existing same-origin `/api/windrose` endpoint
- Server-enforced chart-resolution guardrails for large windows
- In-memory rate limiting for `/api/telemetry` and `/api/windrose`
- Client-side UTC offset selector for local time viewing
- Time-range presets plus custom start/end filtering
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
- `RMBL_POLL_INTERVAL_SECONDS`
- `RMBL_MAX_RANGE_FETCH_DAYS`
- `RMBL_RATE_LIMIT_WINDOW_SECONDS`
- `RMBL_TELEMETRY_RATE_LIMIT`
- `RMBL_WINDROSE_RATE_LIMIT`

Defaults are already set for local development and Docker use.

## Query Guardrails

The server now enforces minimum chart resolutions before rows are returned to the browser.

- `6h` and `24h`: raw allowed
- `72h`: minimum `5m`
- `7d`: minimum `15m`
- `30d`: minimum `1h`
- `Year to Date`: minimum `3h`
- `Custom Range`: inferred from the selected duration using the same thresholds

If the user requests a finer resolution than allowed, the server automatically upgrades the request,
returns the applied resolution in response metadata, and the UI disables finer options for that range.

Cards still reflect the latest raw values even when chart rows are aggregated.

## Rate Limiting

Two same-origin API endpoints are protected by lightweight in-memory rate limiting:

- `/api/telemetry`: general live telemetry requests
- `/api/windrose`: stricter expensive-query limit

When the limit is exceeded the server returns `429` plus `Retry-After`.

## Data Behavior

- The server polls UTC-dated S3 telemetry objects on every request.
- Wider ranges fetch the full set of daily files needed to cover the selected UTC window.
- CSV values are treated as already-engineered measurements.
- `debug_json` is still merged into each row when present, but the module only renders the active public metric set.
- `-9999` sentinel values are treated as missing data.
- There is no local CSV fallback; the module only uses the live S3 feed.

## Project Files

- `server.py`: Flask WSGI application serving static assets plus `/api/telemetry`, `/api/windrose`, and `/api/health`
- `index.html`: module markup
- `app.js`: polling, controls, query-string state, chart rendering, and wind rose fetching
- `styles.css`: Data Hub-style module styling
- `compose.yaml`: Docker Compose entrypoint
- `Dockerfile`: container build

## Notes

- The dashboard uses Plotly from a CDN.
- The current remote is `origin https://github.com/zanderalbaz/sensor-suite-live-data-demo.git`.
