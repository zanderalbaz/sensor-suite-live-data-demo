# Project Context

## Project Overview

`sensor-suite-live-data-demo` is now positioned as an RMBL Data Hub live-weather module rather than a standalone demo dashboard. It serves a browser-based module shell and a same-origin JSON API that reads UTC-partitioned telemetry CSV files from S3, exposes processed telemetry to the frontend, and renders public-facing weather plus deeper full-suite station views.

This document is the internal builder brief for the project. It is meant to answer:

- What this project is trying to accomplish
- How the current system works
- Why the current framework choices were made
- Where the project should head next

The current implementation supports two named stations:

- `rut241-station-001` as `Research Meadow`
- `rut241-station-002` as `billy barr`

## Goals And Aspirations

### Current Goals

- Provide a dependable live weather module for RMBL station telemetry
- Fit the visual and navigation language of `data.rmbl.org`
- Make station data accessible through a simple browser UI with no separate frontend build step
- Protect the module from oversized requests through server-enforced query guardrails

### Aspirations

- Evolve from a lightweight live module into a more production-ready monitoring surface
- Improve reliability, observability, and release discipline without losing the project’s small footprint
- Make it easier for future collaborators to understand the architecture, constraints, and roadmap quickly
- Keep a clean documentation and versioning trail as the module grows

## Current System Architecture

### High-Level Flow

1. The Python server serves static assets and same-origin API endpoints.
2. The server reads station telemetry from UTC-dated CSV objects in S3.
3. The server parses direct CSV fields, merges optional values from `debug_json`, and normalizes missing-value sentinels.
4. The server enforces minimum chart resolutions for large date windows before serializing chart rows.
5. The frontend fetches telemetry payloads, renders cards and charts, and builds the wind rose client-side with Plotly barpolar from the same accepted telemetry rows and valid-observation predicate as the wind direction scatter.

### Runtime Components

- `server.py`
  - Main Flask WSGI application
  - Serves static assets plus `/api/telemetry`, `/api/windrose`, and `/api/health`
  - Polls S3-hosted telemetry files on demand
  - Handles metric definitions, time-range expansion, server-side aggregation, legacy wind rose image generation for local comparison, and default-on in-memory rate limiting (`RMBL_APP_RATE_LIMIT_ENABLED`)
- `gunicorn.conf.py`
  - Gunicorn binding, configurable sync workers (two by default, one via `compose.small.yaml`), provisional 60-second timeout, graceful shutdown, and stdout/stderr logging
- `index.html`
  - Data Hub-style module markup and control layout
- `app.js`
  - Client-side state, polling, controls, range selection, query-string state, UTC offset handling, Plotly chart rendering, and client-side wind rose binning/rendering
- `styles.css`
  - Data Hub-style module styling
- `Dockerfile`
  - Non-root Gunicorn application image with healthcheck and read-only-friendly temporary directories
- `compose.yaml`
  - Two-service local stack: internal `app` (Gunicorn) plus the sole ingress `proxy` (Nginx) published on `127.0.0.1:8080`
- `compose.prod.yaml`
  - Production override publishing port `80`, mounting an operator-supplied verified CloudFront real-IP configuration, and mounting `./nginx` read-only for the origin-verification secret
- `compose.small.yaml`
  - Small-instance override for a 2 vCPU / 1.9 GiB host: one synchronous Gunicorn worker, longer healthcheck tolerances, and reduced app/proxy limits
- `nginx/`
  - Unprivileged Nginx image, public route allowlist, shared per-viewer and aggregate `/api/telemetry` rate/concurrency limits, security headers, gzip, and local/production client-address modes
- `requirements.txt`
  - Python dependencies for the Flask app, Gunicorn, and legacy wind rose rendering

### Data Flow Notes

- Source files are daily UTC-partitioned CSV objects in S3
- Wider date windows require fetching multiple daily objects
- CSV rows are treated as already-engineered measurements
- `debug_json` is still merged into each row when present so optional source fields remain accessible if needed
- `-9999` is treated as missing data
- There is currently no local fallback dataset; the live module depends on S3 availability

## Query Guardrail Model

The main operational change in this redesign is that range protection now happens on the server before chart rows are returned.

### Default Resolution Floors

- `6h` and `24h`: raw allowed
- `72h`: minimum `5m`
- `7d`: minimum `15m`
- `30d`: minimum `1h`
- `90 Days`: minimum `3h`
- `Custom Range`: inferred from duration using the same thresholds

### Behavior

- The client can still request a resolution, but the server may auto-coarsen it
- The applied resolution is returned in telemetry metadata
- The frontend disables finer options that violate the current floor
- Cards continue to use the latest raw values even when chart rows are aggregated

## Framework And Tooling Choices

### Current Choices

- Backend runtime: Python 3 with Flask, served by Gunicorn in containers (two sync workers, one thread, provisional 60-second timeout) behind an unprivileged Nginx reverse proxy
- Frontend: static HTML, CSS, and plain JavaScript
- Charting: Plotly loaded from a CDN in the browser
- Wind rose rendering: client-side Plotly barpolar in the dashboard; the legacy server-side `matplotlib` plus `windrose` endpoint remains available for local comparison but is blocked by the production proxy
- Packaging and handoff: Docker and Docker Compose (single EC2-sized stack of app plus proxy)
- Data source: S3-hosted UTC-partitioned telemetry CSV files

### Why These Choices Fit The Current Project

- The project stays easy to run because there is no frontend build pipeline
- Python is a strong fit for lightweight HTTP serving plus telemetry parsing and scientific plotting
- Same-origin APIs avoid cross-origin and deployment complexity
- Docker gives collaborators a predictable startup path
- The current stack is small enough to move quickly while the product direction is still being refined

### Tradeoffs To Keep In Mind

- Standard-library serving is simple but limited compared with a more production-focused web framework
- CDN-delivered charting reduces setup but adds a third-party runtime dependency in the browser
- On-request S3 fetching keeps storage simple but can increase latency and operational coupling
- A buildless frontend is easy to maintain early on, but can become harder to scale as UI complexity grows
- In-memory rate limiting is lightweight and useful for standalone local use, but production enforcement is shared at the Nginx proxy; the proxy assumes a single origin instance rather than a multi-instance shared store
- The proxy is intentionally HTTP-only in this phase; TLS termination belongs to the fronting CloudFront distribution, origin ingress is restricted to the AWS-managed CloudFront origin-facing prefix list, and a shared `X-RMBL-Origin-Verify` header is enforced by Nginx
- The temporary `t3.small` deployment runs a single Gunicorn worker, so concurrent telemetry requests queue behind one another, and long historical ranges (30/90 days) are expensive to fetch and aggregate in memory

## Operational Constraints And Assumptions

- The module assumes access to the configured S3 bucket and daily object naming convention
- Station support is currently tied to the station label mapping maintained in `server.py`
- Polling cadence is selected in the browser (`Off`, `1 Minute`, `5 Minutes` default, `15 Minutes`), while the app still follows a live-fetch model rather than a cached ingestion pipeline; automatic refresh suspends for long/custom ranges, pauses on hidden tabs, and honors `429` `Retry-After` cooldowns
- Environment configuration is intentionally lightweight and currently centered on:
  - `RMBL_HOST`
  - `RMBL_PORT`
  - `RMBL_ENVIRONMENT`
  - `RMBL_STATION`
  - `RMBL_RATE_LIMIT_WINDOW_SECONDS`
  - `RMBL_TELEMETRY_RATE_LIMIT`
  - `RMBL_WINDROSE_RATE_LIMIT`
  - `RMBL_APP_RATE_LIMIT_ENABLED` (default enabled; Compose disables the app limiter because Nginx enforces shared limits)
- Local and container execution are first-class; the container topology is a hardened two-service Gunicorn plus Nginx stack with local and CloudFront-origin Compose modes
- Temporary public deployment: dedicated `t3.small` Ubuntu Server 24.04 LTS host in `us-west-2` behind a CloudFront public custom origin at <https://d61651vwuxfnh.cloudfront.net>; see `DEPLOY.md` for releases and rollback

## Future Directions

### Primary Near-Term Direction: Productionize The Module

- Make runtime behavior more predictable across local, container, and hosted deployments
- Improve observability around data freshness, source failures, and degraded station availability
- Tighten documentation so onboarding and handoff do not rely on tribal knowledge
- Establish a clear release history and versioning habit

### Likely Next Improvements

- Add a documented release checklist and tag-based release cadence
- Separate operational configuration from code defaults more clearly
- Add tests around telemetry parsing, range expansion, aggregation enforcement, and API response shaping
- Clarify error states when S3 data is stale, unavailable, or partially missing
- Evaluate whether some server concerns should move to a more formal application structure over time

### Longer-Term Possibilities

- Support more stations and richer telemetry products
- Introduce more formal architecture boundaries between data access, API shaping, and presentation
- Add historical analysis or export workflows beyond dashboard viewing
- Consider a more scalable deployment and monitoring story if usage expands

## Documentation And Release Practice

### Documentation Roles

- `README.md` stays focused on setup, usage, and quick operational orientation
- `PROJECT_CONTEXT.md` is the living internal-builder brief for project goals, architecture, and direction
- `CHANGELOG.md` is the human-readable record of meaningful changes across versions

### Working Agreement For Future Changes

- Update `CHANGELOG.md` for every meaningful repo change
- Keep entries short, human-readable, and grouped under `Added`, `Changed`, `Fixed`, or `Docs`
- Use git history as the low-level implementation record, but treat the changelog as the release narrative
- Prefer updating this context document when project intent, architecture, or roadmap meaningfully changes
