# sensor-suite-live-data-demo

RMBL Sensor Suite Weather is a lightweight live-data dashboard for RMBL station telemetry.

It serves a browser UI plus a same-origin JSON API that polls each station's live S3 `latest.csv`
object, parses already-engineered measurements directly, and renders weather plus full-suite plots
for Signal Peak and Gothic.

Live repo:

```text
https://github.com/zanderalbaz/sensor-suite-live-data-demo
```

## Highlights

- Live polling of S3 `latest.csv` feeds for both stations
- Friendly station mapping:
  - `rut241-station-001` = `Signal Peak`
  - `rut241-station-002` = `Gothic`
- Weather and Full Suite tabs
- Plots for shortwave, longwave, temperature, humidity, pressure, wind, inclinometer, and snow depth
- Client-side UTC offset selector for local time viewing
- Local CSV fallback if a live S3 request fails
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

- The server polls each station's live S3 `latest.csv` object on every request.
- CSV values are treated as already-engineered measurements.
- `debug_json` is merged into each row so optional fields like `SW2_*` stay available.
- `-9999` sentinel values are treated as missing data.
- If a live fetch fails, the bundled local snapshot files are used as fallback.

## Project Files

- `server.py`: static file server plus `/api/telemetry` and `/api/health`
- `index.html`: dashboard markup
- `app.js`: polling, controls, chart rendering, timezone adjustment
- `styles.css`: RMBL-themed UI styling
- `compose.yaml`: Docker Compose entrypoint
- `Dockerfile`: container build

## Notes

- The dashboard uses Plotly from a CDN.
- The repo includes sample/local fallback CSV files for station snapshots.
- The current remote is `origin https://github.com/zanderalbaz/sensor-suite-live-data-demo.git`.
