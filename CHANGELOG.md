# Changelog

All meaningful changes to this project should be recorded in this file.

The format is based on Keep a Changelog and the project uses Semantic Versioning.

## [Unreleased]

### Added

- Added a Data Hub-style module shell with RMBL topbar navigation and explicit Weather / Full Suite views
- Added a weather-summary wind rose panel powered by the existing `/api/windrose` endpoint
- Added in-memory rate limiting for `/api/telemetry` and `/api/windrose`, including `429` responses with `Retry-After`

### Changed

- Reworked the dashboard into an RMBL Live Weather module aligned to the `data.rmbl.org` shell style
- Formalized public metric names such as `Shortwave Downwelling`, `Longwave Downwelling`, `Relative Humidity`, and `Air Pressure`
- Moved chart-resolution control to the server so longer ranges are aggregated before rows are returned to the browser
- Enforced minimum chart resolutions by range: raw for `6h` and `24h`, `5m` for `72h`, `15m` for `7d`, `1h` for `30d`, and `3h` for `Year to Date`
- Extended telemetry metadata to report requested versus applied resolution and raw versus returned row counts
- Simplified the control surface by removing environment and polling controls and locking the module to in-place `prod` updates every 5 minutes
- Replaced visible custom datetime inputs with a compact date-only custom range disclosure
- Converted Weather and Full Suite navigation to tab-aware interactions and added per-tab jump-to-graph selectors
- Changed wind direction charts to use compass-point axis labels instead of raw degree ticks
- Raised the visual prominence of the per-tab `Jump to Graph` controls and changed live wind direction cards to show the compass bearing first with exact degrees de-emphasized
- Switched all charts to full-width panels and added active-tab resize handling to prevent Plotly overflow and bad hidden-tab measurements

### Docs

- Updated the README and project context to describe the Data Hub module positioning, query guardrails, wind rose behavior, and rate limiting

## [0.1.0] - 2026-04-20

### Added

- Introduced `PROJECT_CONTEXT.md` as the living internal-builder brief for project goals, architecture, framework choices, constraints, and future direction
- Established `CHANGELOG.md` as the repo's human-readable release history

### Changed

- Documented a Semantic Versioning policy for future releases beginning at `0.1.0`

### Docs

- Updated `README.md` to point contributors to the project context document and changelog
- Captured the current repo shape, operational assumptions, and productionization-oriented roadmap in the new documentation baseline
