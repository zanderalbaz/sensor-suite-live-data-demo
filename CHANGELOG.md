# Changelog

All meaningful changes to this project should be recorded in this file.

The format is based on Keep a Changelog and the project uses Semantic Versioning.

## [Unreleased]

### Added

- Added a Data Hub-style module shell with RMBL topbar navigation and explicit Weather / Full Suite views
- Added a client-side Plotly wind rose panel derived from the same accepted telemetry rows as the direction scatter, with pure 16-sector binning, mph speed bands, and percentage normalization
- Added in-memory rate limiting for `/api/telemetry` and `/api/windrose`, including `429` responses with `Retry-After`
- Added a frontend refresh interval selector (`Off`, `1 Minute`, `5 Minutes` default, `15 Minutes`) with `localStorage` persistence, a manual `Refresh` button, and a next-poll countdown indicator
- Added range-aware automatic refresh suspension, tab-visibility pause/resume behavior, and client-side `429`/`Retry-After` cooldown handling
- Added a deterministic Node test harness (`check-polling.cjs`) covering timers, debounce, stale-response suppression, aborts, rate limits, visibility, and range suspension
- Added wind rose calculation and rendering tests (`check-wind-rose.cjs`) covering sector boundaries, speed bins, normalization, orientation configuration, empty states, and single-request behavior
- Added a two-service Docker Compose deployment with a non-root Gunicorn application image, an unprivileged Nginx reverse proxy, container healthchecks, read-only filesystems, dropped capabilities, resource limits, log rotation, security headers, gzip, and an explicit public route allowlist
- Added shared Nginx per-viewer and aggregate rate/concurrency limits for `/api/telemetry`, JSON `429` responses with `Retry-After`, local and production client-address modes, and an operator-supplied production trusted-proxy configuration with startup validation
- Added repository `.gitattributes` rules enforcing LF line endings for shell scripts, Dockerfiles, Nginx configuration, Python, and YAML files while keeping binary assets binary

### Changed

- Replaced the single-service Compose file with local Compose publishing only `127.0.0.1:8080` through Nginx while keeping Gunicorn port `8000` internal; added `compose.prod.yaml` for a port-80 origin listener restricted to CloudFront
- Switched the container entrypoint to two synchronous Gunicorn workers with a provisional 60-second timeout, graceful shutdown, stdout/stderr logging, and a configurable `RMBL_APP_RATE_LIMIT_ENABLED` switch that is disabled behind Nginx while preserving standalone protection
- Removed automatic frontend `/api/windrose` PNG requests, wind rose URL/blob creation and revocation, image-specific loading state, and image-only CSS while retaining the Python endpoint for local comparison
- Hardened public telemetry queries with strict pre-fetch validation, authoritative server-resolved preset windows, 30-local-calendar-day custom ranges, rolling 90-day preset handling, bounded concurrent S3 retrieval with deadlines, and sanitized responses
- Replaced the Year-to-Date preset (`range=all`) with a rolling 90-day preset (`range=90d`) capped at 91 UTC daily objects; legacy dashboard share links map `range=all` to `90 Days`, while direct API `range=all` requests are rejected
- Added a local synthetic workload benchmark for the public telemetry ranges, including a 1-minute-density 90-day workload and host-memory safety monitoring
- Reworked the dashboard into an RMBL Live Weather module aligned to the `data.rmbl.org` shell style
- Formalized public metric names such as `Shortwave Downwelling`, `Longwave Downwelling`, `Relative Humidity`, and `Air Pressure`
- Moved chart-resolution control to the server so longer ranges are aggregated before rows are returned to the browser
- Enforced minimum chart resolutions by range: raw for `6h` and `24h`, `5m` for `72h`, `15m` for `7d`, `1h` for `30d`, and `3h` for `90 Days`
- Extended telemetry metadata to report requested versus applied resolution and raw versus returned row counts
- Simplified the control surface by removing environment controls and locking the module to in-place `prod` updates with a 5-minute default frontend refresh cadence
- Replaced visible custom datetime inputs with a compact date-only custom range disclosure
- Converted Weather and Full Suite navigation to tab-aware interactions and added per-tab jump-to-graph selectors
- Changed wind direction charts to use compass-point axis labels instead of raw degree ticks
- Raised the visual prominence of the per-tab `Jump to Graph` controls and changed live wind direction cards to show the compass bearing first with exact degrees de-emphasized
- Switched all charts to full-width panels and added active-tab resize handling to prevent Plotly overflow and bad hidden-tab measurements

### Docs

- Updated the README and project context to describe the Data Hub module positioning, query guardrails, wind rose behavior, rate limiting, the two-service container topology, proxy allowlist, client-address modes, and production CloudFront override
- Documented that the production `!override` Compose configuration requires Docker Compose v2.24.0 or newer
- Replaced the obsolete shared-host/VPC-origin deployment runbook with the current temporary AWS deployment: dedicated `t3.small` Ubuntu 24.04 host in `us-west-2`, default VPC/public subnet/Elastic IP, CloudFront public custom origin over HTTP port 80, origin-facing prefix-list ingress, `X-RMBL-Origin-Verify` enforcement, production real-IP config, Nginx rate limiting, single-worker small-instance profile, `git archive`/SCP releases under `/opt/rmbl/sensor-suite-dashboard/releases/<commit>`, rollback, and known limitations; corrected the Compose minimum to v2.24.4

## [0.1.0] - 2026-04-20

### Added

- Introduced `PROJECT_CONTEXT.md` as the living internal-builder brief for project goals, architecture, framework choices, constraints, and future direction
- Established `CHANGELOG.md` as the repo's human-readable release history

### Changed

- Documented a Semantic Versioning policy for future releases beginning at `0.1.0`

### Docs

- Updated `README.md` to point contributors to the project context document and changelog
- Captured the current repo shape, operational assumptions, and productionization-oriented roadmap in the new documentation baseline
