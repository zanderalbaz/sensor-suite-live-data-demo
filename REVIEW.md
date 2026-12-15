# Historical code review · 2026-12-14

This copy changes labels, Denver time handling and wind display. The Compose polling override has been removed. See the public handoff for the current deployment plan. Do not expose port 8000 publicly.

## Data path

Plotly and plain JS poll Python every five minutes. The browser owns the timer. Python downloads daily UTC CSVs over unsigned HTTPS, filters and aggregates in memory, then returns JSON. Weather also requests a PNG that repeats the work. A 367-day single-station selection can issue 734 sequential object requests across the two endpoints. Each read has a 20-second URL timeout. Coarsening reduces response size after retrieval. Health checks establish HTTP liveness only.

## Correctness checks

After installing requirements, run `node check-dashboard.cjs` and `python check_rose.py`. The fixture has two NW and one NE valid samples. The fourth scatter candidate lacks speed. The direction plots now require finite direction and finite nonnegative speed. Zero speed remains included. Rose percentages count observations at the applied resolution. Coarse windows represent circular means, not raw gust frequency. Compare raw data first. Validate a known field day against the station CSV and vane orientation before drawing conclusions about true north.

The rose reuses the telemetry query and resolved bounds. Separate reads can still see different CSV revisions. During a request the UI can drop a new selection. Queue the latest selection or cancel superseded requests and reject stale results. Prefer deriving rose bins from the same returned rows. Keep the PNG endpoint for existing consumers if needed.

Denver is the default for new links. Explicit offsets remain intentional overrides. Local calendar dates and year start convert to UTC. Aggregation buckets remain UTC-aligned. Plotly uses shifted wall-clock coordinates, so fall-back hours can overlap. Hover offsets distinguish them. Select UTC+00:00 for elapsed-time analysis.

