# sensor-suite-live-data-demo

RMBL Sensor Suite Weather is a lightweight live-data dashboard for RMBL station telemetry.

It serves a browser UI plus a same-origin JSON API that polls each station's UTC-partitioned daily
telemetry CSVs from S3, parses already-engineered measurements directly, and renders weather plus
full-suite plots for Signal Peak and Gothic.

Live repo:

```text
https://github.com/zanderalbaz/sensor-suite-live-data-demo
```

## Highlights

- Live polling of UTC-dated S3 telemetry files for both stations
- Friendly station mapping:
  - `rut241-station-001` = `Signal Peak`
  - `rut241-station-002` = `Gothic`
- Weather and Full Suite tabs
- Plots for shortwave, longwave, temperature, humidity, pressure, wind, inclinometer, and snow depth
- Client-side UTC offset selector for local time viewing
- Time-range presets plus custom start/end filtering
- Historical windows pull the matching daily objects using the pattern
  `station-name=.../year=YYYY/month=MM/day=DD/telemetry_YYYY-MM-DD.csv`
- The `Year to Date` preset fetches from January 1 of the current UTC year through now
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

### Docker Compose

```bash
docker compose up --build
```

Open `http://127.0.0.1:8000`.

### Docker

```bash
docker build -t sensor-suite-live-data-demo .
docker run --rm -p 8000:8000 sensor-suite-live-data-demo
```

Open `http://127.0.0.1:8000`.

### Local Python

```bash
python3 server.py
```

Open `http://127.0.0.1:8000`.

## GitHub Handoff

Typical client flow:

```bash
git clone https://github.com/zanderalbaz/sensor-suite-live-data-demo.git
cd sensor-suite-live-data-demo
docker compose up --build
```

If they are on Windows, make sure Docker Desktop is open and fully running before starting.

## Configuration

The app supports these environment variables:

- `RMBL_HOST`
- `RMBL_PORT`
- `RMBL_ENVIRONMENT`
- `RMBL_STATION`
- `RMBL_POLL_INTERVAL_SECONDS`

Defaults are already set for local development and Docker use.

## Data Behavior

- The server polls UTC-dated S3 telemetry objects on every request.
- Wider ranges fetch the full set of daily files needed to cover the selected UTC window.
- CSV values are treated as already-engineered measurements.
- `debug_json` is merged into each row so optional fields like `SW2_*` stay available.
- `-9999` sentinel values are treated as missing data.
- There is no local CSV fallback; the dashboard only uses the live S3 feed.

## Project Files

- `server.py`: static file server plus `/api/telemetry` and `/api/health`
- `index.html`: dashboard markup
- `app.js`: polling, controls, chart rendering, timezone adjustment
- `styles.css`: RMBL-themed UI styling
- `compose.yaml`: Docker Compose entrypoint
- `Dockerfile`: container build

## Notes

- The dashboard uses Plotly from a CDN.
- The current remote is `origin https://github.com/zanderalbaz/sensor-suite-live-data-demo.git`.
