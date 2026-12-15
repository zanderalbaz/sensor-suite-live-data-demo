#!/usr/bin/env python3
"""Read-only, low-volume smoke test for the RMBL Sensor Suite deployment.

The test sends at most five GET requests to an operator-supplied dashboard URL:

  /, /app.js, /styles.css, /image.png, and one short-range /api/telemetry request.

It uses only the Python standard library, does not use AWS credentials, does not
modify application state, does not probe unpublished routes, and does not retry
or run load tests. HTTPS is required, except loopback HTTP URLs are allowed for
deterministic local fixture testing. A successful run exits 0; any failed check
exits 1. Warnings do not fail the run unless they indicate unavailable data.
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any

MAX_BODY_BYTES = 16 * 1024 * 1024
DEFAULT_TIMEOUT_SECONDS = 45.0
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
STATIONS = {
    "rut241-station-001": "Research Meadow",
    "rut241-station-002": "billy barr",
}
REQUIRED_METRICS = {"SW_Downwelling", "Temperature", "WindSpeed", "WindDirection"}
EXCEPTION_MARKERS = (
    "Traceback (most recent call last)",
    "Internal Server Error",
)
USER_AGENT = "rmbl-sensor-suite-deployment-smoke-test/1.0"


class SmokeFailure(Exception):
    """A check failed; the message is safe to print to the operator."""


class Reporter:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.warnings: list[str] = []
        self.requests = 0

    def ok(self, name: str, detail: str = "") -> None:
        print(f"[PASS] {name}" + (f": {detail}" if detail else ""))

    def fail(self, name: str, detail: str) -> None:
        self.failures.append(f"{name}: {detail}")
        print(f"[FAIL] {name}: {detail}")

    def warn(self, name: str, detail: str) -> None:
        self.warnings.append(f"{name}: {detail}")
        print(f"[WARN] {name}: {detail}")

    def check(self, condition: bool, name: str, detail: str) -> bool:
        if condition:
            self.ok(name, detail)
            return True
        self.fail(name, detail)
        return False


def validate_dashboard_url(raw_url: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(raw_url.strip())
        port = parsed.port
    except ValueError as error:
        raise SmokeFailure(f"dashboard URL is not valid: {error}") from error

    if parsed.username is not None or parsed.password is not None:
        raise SmokeFailure("dashboard URL must not contain embedded credentials")
    if parsed.scheme not in {"http", "https"}:
        raise SmokeFailure("dashboard URL must use https:// (loopback http:// is allowed for local tests)")
    if not parsed.hostname:
        raise SmokeFailure("dashboard URL must include a hostname")
    if parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
        raise SmokeFailure("provide the dashboard origin/root URL without a path, query, or fragment")

    hostname = parsed.hostname.lower()
    if parsed.scheme == "http" and hostname not in LOOPBACK_HOSTS:
        raise SmokeFailure("HTTPS is required for non-loopback dashboard URLs")
    if port is not None and not (1 <= port <= 65535):
        raise SmokeFailure("dashboard URL port is out of range")
    return f"{parsed.scheme}://{parsed.netloc}"


def request_once(url: str, timeout: float) -> tuple[int, dict[str, str], str, bytes]:
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "*/*",
        "Accept-Encoding": "gzip",
        "Connection": "close",
    }
    request = urllib.request.Request(url, headers=headers, method="GET")
    context = ssl.create_default_context() if url.startswith("https://") else None
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
            status = response.status
            response_headers = {key.lower(): value for key, value in response.headers.items()}
            final_url = response.geturl()
            body = response.read(MAX_BODY_BYTES + 1)
    except urllib.error.HTTPError as error:
        status = error.code
        response_headers = {key.lower(): value for key, value in (error.headers or {}).items()}
        final_url = error.geturl()
        body = error.read(MAX_BODY_BYTES + 1)
    except urllib.error.URLError as error:
        raise SmokeFailure(f"request failed for {urllib.parse.urlsplit(url).path or '/'}: {error.reason}") from error
    except (TimeoutError, OSError) as error:
        raise SmokeFailure(f"request failed for {urllib.parse.urlsplit(url).path or '/'}: {error}") from error

    if len(body) > MAX_BODY_BYTES:
        raise SmokeFailure(f"response exceeded {MAX_BODY_BYTES} bytes")
    return status, response_headers, final_url, body


def decode_payload(encoded: bytes, headers: dict[str, str], name: str) -> bytes:
    encoding = headers.get("content-encoding", "").strip().lower()
    if encoding in {"", "identity"}:
        return encoded
    if encoding == "gzip":
        try:
            return gzip.decompress(encoded)
        except OSError as error:
            raise SmokeFailure(f"{name} returned invalid gzip content") from error
    raise SmokeFailure(f"{name} returned unsupported Content-Encoding {encoding!r}")


def media_type(headers: dict[str, str]) -> str:
    return headers.get("content-type", "").split(";", 1)[0].strip().lower()


def ensure_same_origin_and_secure(final_url: str, base_url: str, name: str) -> None:
    base = urllib.parse.urlsplit(base_url)
    final = urllib.parse.urlsplit(final_url)
    expected_scheme = "https" if base.hostname and base.hostname.lower() not in LOOPBACK_HOSTS else base.scheme
    if final.scheme != expected_scheme or final.netloc != base.netloc:
        raise SmokeFailure(f"{name} redirected unexpectedly to {final.scheme}://{final.netloc}")


def ensure_no_exception_markers(text: str, name: str) -> None:
    for marker in EXCEPTION_MARKERS:
        if marker in text:
            raise SmokeFailure(f"{name} contains application exception text ({marker})")


def parse_utc_timestamp(value: Any, field_name: str) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise SmokeFailure(f"{field_name} is missing or not a string")
    candidate = value[:-1] + "+00:00" if value.endswith(("Z", "z")) else value
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError as error:
        raise SmokeFailure(f"{field_name} is not a valid ISO 8601 timestamp: {value!r}") from error
    if parsed.tzinfo is None or parsed.utcoffset() != timedelta(0):
        raise SmokeFailure(f"{field_name} must be a UTC timestamp: {value!r}")
    return parsed.astimezone(timezone.utc)


def fetch_resource(
    reporter: Reporter,
    base_url: str,
    path: str,
    *,
    timeout: float,
    expected_media: set[str] | None = None,
) -> tuple[dict[str, str], bytes, str]:
    url = base_url.rstrip("/") + path
    reporter.requests += 1
    try:
        status, headers, final_url, encoded = request_once(url, timeout)
        ensure_same_origin_and_secure(final_url, base_url, path)
    except SmokeFailure as error:
        raise SmokeFailure(f"{path}: {error}") from error

    if status != 200:
        raise SmokeFailure(f"{path} returned HTTP {status}, expected 200")
    if expected_media and media_type(headers) not in expected_media:
        raise SmokeFailure(
            f"{path} returned Content-Type {media_type(headers)!r}, expected one of {sorted(expected_media)}"
        )

    decoded = decode_payload(encoded, headers, path)
    try:
        text = decoded.decode("utf-8")
    except UnicodeDecodeError as error:
        if expected_media == {"image/png"}:
            text = ""
        else:
            raise SmokeFailure(f"{path} was not valid UTF-8") from error
    if expected_media != {"image/png"}:
        ensure_no_exception_markers(text, path)
    return headers, decoded, text


def check_dashboard(reporter: Reporter, base_url: str, timeout: float) -> None:
    headers, _decoded, html = fetch_resource(
        reporter, base_url, "/", timeout=timeout, expected_media={"text/html"}
    )
    reporter.ok("dashboard availability", f"HTTP 200 {media_type(headers)}")
    checks = [
        ("<!doctype html" in html.lower(), "HTML doctype"),
        ("RMBL Live Weather" in html, "dashboard title"),
        ("app.js" in html, "app.js reference"),
        ("styles.css" in html, "styles.css reference"),
        ("image.png" in html, "image.png reference"),
    ]
    for condition, label in checks:
        reporter.check(condition, f"dashboard content ({label})", "present" if condition else "missing")


def check_static_assets(reporter: Reporter, base_url: str, timeout: float) -> None:
    for path, expected in (
        ("/app.js", {"text/javascript", "application/javascript", "application/x-javascript"}),
        ("/styles.css", {"text/css"}),
    ):
        try:
            headers, decoded, _text = fetch_resource(
                reporter, base_url, path, timeout=timeout, expected_media=expected
            )
            reporter.check(
                len(decoded) > 0,
                f"static asset {path}",
                f"HTTP 200 {media_type(headers)}, {len(decoded)} bytes",
            )
        except SmokeFailure as error:
            reporter.fail(f"static asset {path}", str(error))

    try:
        headers, decoded, _text = fetch_resource(
            reporter, base_url, "/image.png", timeout=timeout, expected_media={"image/png"}
        )
        is_png = decoded.startswith(b"\x89PNG\r\n\x1a\n") and len(decoded) > 8
        reporter.check(
            is_png,
            "static asset /image.png",
            f"HTTP 200 PNG signature, {len(decoded)} bytes" if is_png else "missing PNG signature",
        )
    except SmokeFailure as error:
        reporter.fail("static asset /image.png", str(error))


def check_station_metadata(metadata: dict[str, Any], station_id: str, station_label: str) -> None:
    if metadata.get("station") != station_id:
        raise SmokeFailure(f"metadata.station is {metadata.get('station')!r}, expected {station_id!r}")
    if metadata.get("station_label") != station_label:
        raise SmokeFailure(
            f"metadata.station_label is {metadata.get('station_label')!r}, expected {station_label!r}"
        )

    available = metadata.get("available_stations")
    if not isinstance(available, list) or not available:
        raise SmokeFailure("metadata.available_stations is missing or empty")
    by_id = {
        item.get("id"): item.get("label")
        for item in available
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    }
    for expected_id, expected_label in STATIONS.items():
        if by_id.get(expected_id) != expected_label:
            raise SmokeFailure(
                f"metadata.available_stations missing {expected_id!r} = {expected_label!r}"
            )


def check_telemetry(reporter: Reporter, base_url: str, timeout: float) -> None:
    station_id = "rut241-station-001"
    station_label = STATIONS[station_id]
    params = {
        "station": station_id,
        "range": "6h",
        "resolution": "raw",
        "timezone": "America/Denver",
        "_": str(int(time.time() * 1000)),
    }
    path = "/api/telemetry?" + urllib.parse.urlencode(params)
    try:
        headers, decoded, text = fetch_resource(
            reporter, base_url, path, timeout=timeout, expected_media={"application/json"}
        )
    except SmokeFailure as error:
        reporter.fail("short-range telemetry request", str(error))
        return
    reporter.ok(
        "short-range telemetry request",
        f"HTTP 200 application/json, {len(decoded)} bytes, encoding={headers.get('content-encoding', 'identity')}",
    )

    cache_control = headers.get("cache-control", "").lower()
    reporter.check(
        "no-store" in cache_control,
        "telemetry Cache-Control no-store",
        cache_control or "header missing",
    )

    try:
        payload = json.loads(text)
    except json.JSONDecodeError as error:
        reporter.fail("telemetry JSON structure", f"invalid JSON: {error}")
        return
    if not isinstance(payload, dict):
        reporter.fail("telemetry JSON structure", "top-level JSON value is not an object")
        return
    if "error" in payload:
        reporter.fail("telemetry JSON structure", "successful response contains an error field")
        return

    missing_top_level = [
        key for key in ("metadata", "profile", "metrics", "latest", "rows") if key not in payload
    ]
    if missing_top_level:
        reporter.fail("telemetry JSON structure", f"missing top-level keys: {', '.join(missing_top_level)}")
        return
    reporter.ok("telemetry JSON structure", "metadata, profile, metrics, latest, and rows present")

    metadata = payload.get("metadata")
    if not isinstance(metadata, dict):
        reporter.fail("telemetry metadata structure", "metadata is not an object")
        return

    required_metadata = (
        "generated_at_utc",
        "environment",
        "station",
        "station_label",
        "source_mode",
        "latest_event_timestamp_utc",
        "latest_ingest_timestamp_utc",
        "requested_start_timestamp_utc",
        "requested_end_timestamp_utc",
        "range_preset",
        "requested_resolution",
        "applied_resolution",
        "source_files",
        "available_stations",
        "warnings",
    )
    missing_metadata = [key for key in required_metadata if key not in metadata]
    if missing_metadata:
        reporter.fail("telemetry metadata structure", f"missing keys: {', '.join(missing_metadata)}")
        return
    reporter.ok("telemetry metadata structure", "required metadata keys present")

    try:
        check_station_metadata(metadata, station_id, station_label)
        reporter.ok("station metadata", f"{station_id} = {station_label}; both available stations listed")
    except SmokeFailure as error:
        reporter.fail("station metadata", str(error))

    if metadata.get("environment") != "prod":
        reporter.fail(
            "telemetry environment", f"metadata.environment is {metadata.get('environment')!r}, expected 'prod'"
        )
    else:
        reporter.ok("telemetry environment", "prod")

    if metadata.get("range_preset") != "6h":
        reporter.fail("telemetry range metadata", f"range_preset is {metadata.get('range_preset')!r}, expected '6h'")
    elif metadata.get("requested_resolution") != "raw" or metadata.get("applied_resolution") != "raw":
        reporter.fail(
            "telemetry resolution metadata",
            f"requested/applied resolution is {metadata.get('requested_resolution')!r}/"
            f"{metadata.get('applied_resolution')!r}, expected raw/raw",
        )
    else:
        reporter.ok("telemetry range/resolution metadata", "6h / raw / raw")


    try:
        parse_utc_timestamp(metadata.get("generated_at_utc"), "metadata.generated_at_utc")
        start = parse_utc_timestamp(
            metadata.get("requested_start_timestamp_utc"), "metadata.requested_start_timestamp_utc"
        )
        end = parse_utc_timestamp(
            metadata.get("requested_end_timestamp_utc"), "metadata.requested_end_timestamp_utc"
        )
        if end < start:
            raise SmokeFailure("requested end timestamp is earlier than requested start timestamp")
        duration_seconds = (end - start).total_seconds()
        if abs(duration_seconds - 6 * 60 * 60) > 300:
            raise SmokeFailure(
                f"6h response window is {duration_seconds:.0f} seconds, expected about 21600"
            )
        reporter.ok(
            "requested window timestamps",
            f"{start.isoformat()} to {end.isoformat()} ({duration_seconds:.0f}s)",
        )
    except SmokeFailure as error:
        reporter.fail("requested window timestamps", str(error))
        start = end = None

    source_mode = metadata.get("source_mode")
    warnings = metadata.get("warnings")
    if not isinstance(warnings, list):
        reporter.fail("telemetry warnings structure", "metadata.warnings is not a list")
        warnings = []
    if warnings:
        for warning in warnings:
            reporter.warn("telemetry warning", str(warning)[:300])
    if source_mode not in {"live-s3", "partial-live", "unavailable"}:
        reporter.fail("telemetry source mode", f"unexpected source_mode {source_mode!r}")
    elif source_mode == "unavailable":
        reporter.fail("telemetry source mode", "unavailable: no live telemetry was retrieved")
    elif source_mode == "partial-live":
        reporter.warn("telemetry source mode", "partial-live: some requested telemetry was unavailable")
    else:
        reporter.ok("telemetry source mode", "live-s3")

    source_files = metadata.get("source_files")
    if not isinstance(source_files, list) or not source_files:
        reporter.fail("telemetry source_files", "source_files is missing or empty")
    else:
        invalid = [
            index
            for index, entry in enumerate(source_files)
            if not isinstance(entry, dict)
            or not isinstance(entry.get("name"), str)
            or "missing" not in entry
            or "source_kind" not in entry
        ]
        if invalid:
            reporter.fail("telemetry source_files", f"malformed entries at indexes {invalid[:5]}")
        else:
            reporter.ok("telemetry source_files", f"{len(source_files)} source entries")

    rows = payload.get("rows")
    metrics = payload.get("metrics")
    latest = payload.get("latest")
    profile = payload.get("profile")
    if not isinstance(profile, dict) or not profile.get("profile_id"):
        reporter.fail("telemetry profile structure", "profile is missing profile_id")
    else:
        reporter.ok("telemetry profile structure", str(profile.get("profile_id")))

    if not isinstance(metrics, list) or not metrics:
        reporter.fail("telemetry metrics structure", "metrics is missing or empty")
    else:
        malformed_metrics = [
            index
            for index, metric in enumerate(metrics)
            if not isinstance(metric, dict)
            or not isinstance(metric.get("key"), str)
            or not isinstance(metric.get("label"), str)
            or not isinstance(metric.get("unit"), str)
        ]
        metric_keys = {metric.get("key") for metric in metrics if isinstance(metric, dict)}
        if malformed_metrics:
            reporter.fail("telemetry metrics structure", f"malformed metrics at indexes {malformed_metrics[:5]}")
        elif not REQUIRED_METRICS.issubset(metric_keys):
            missing = sorted(REQUIRED_METRICS - metric_keys)
            reporter.fail("telemetry metrics structure", f"missing required metrics: {', '.join(missing)}")
        else:
            reporter.ok("telemetry metrics structure", f"{len(metrics)} metrics, required metrics present")

    if not isinstance(latest, dict):
        reporter.fail("telemetry latest structure", "latest is not an object")
    else:
        missing_latest = sorted(key for key in REQUIRED_METRICS if key not in latest)
        if missing_latest:
            reporter.fail("telemetry latest structure", f"missing required keys: {', '.join(missing_latest)}")
        else:
            reporter.ok("telemetry latest structure", "required latest values present")

    if not isinstance(rows, list) or not rows:
        reporter.fail("telemetry rows", "rows is missing or empty; no telemetry was returned")
        return
    reporter.ok("telemetry rows", f"{len(rows)} returned rows")


    try:
        latest_event = parse_utc_timestamp(
            metadata.get("latest_event_timestamp_utc"), "metadata.latest_event_timestamp_utc"
        )
        latest_ingest = parse_utc_timestamp(
            metadata.get("latest_ingest_timestamp_utc"), "metadata.latest_ingest_timestamp_utc"
        )
        if start and end and not (start - timedelta(seconds=1) <= latest_event <= end + timedelta(seconds=1)):
            raise SmokeFailure("metadata.latest_event_timestamp_utc is outside the requested window")
        reporter.ok(
            "latest timestamps",
            f"event={latest_event.isoformat()}, ingest={latest_ingest.isoformat()}",
        )
    except SmokeFailure as error:
        reporter.fail("latest timestamps", str(error))

    row_errors: list[str] = []
    checked_rows = 0
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            row_errors.append(f"row {index} is not an object")
            continue
        for key in ("event_timestamp_utc", "thing_name", "station_label", "source_file", "derived", "raw", "sources"):
            if key not in row:
                row_errors.append(f"row {index} missing {key}")
        try:
            event_time = parse_utc_timestamp(row.get("event_timestamp_utc"), f"rows[{index}].event_timestamp_utc")
            if start and end and not (start - timedelta(seconds=1) <= event_time <= end + timedelta(seconds=1)):
                row_errors.append(f"row {index} event timestamp is outside the requested window")
        except SmokeFailure as error:
            row_errors.append(str(error))
        if row.get("thing_name") != station_id:
            row_errors.append(f"row {index} thing_name is {row.get('thing_name')!r}")
        if row.get("station_label") != station_label:
            row_errors.append(f"row {index} station_label is {row.get('station_label')!r}")
        if not isinstance(row.get("derived"), dict) or not isinstance(row.get("raw"), dict):
            row_errors.append(f"row {index} derived/raw is not an object")
        if isinstance(row.get("derived"), dict):
            missing_derived = sorted(key for key in REQUIRED_METRICS if key not in row["derived"])
            if missing_derived:
                row_errors.append(f"row {index} derived missing {', '.join(missing_derived)}")
        checked_rows += 1
        if len(row_errors) >= 10:
            break
    if row_errors:
        reporter.fail("telemetry row structure/timestamps", "; ".join(row_errors[:10]))
    else:
        reporter.ok("telemetry row structure/timestamps", f"{checked_rows} rows checked")


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Read-only low-volume smoke test for the RMBL Sensor Suite deployment.",
        epilog=(
            "Sends five GET requests: /, /app.js, /styles.css, /image.png, and one "
            "/api/telemetry?station=rut241-station-001&range=6h&resolution=raw query. "
            "HTTPS is required; loopback http:// is accepted only for local fixture testing."
        ),
    )
    parser.add_argument("dashboard_url", help="Dashboard https://<distribution>.cloudfront.net URL")
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SECONDS,
        help=f"Per-request timeout in seconds (default: {DEFAULT_TIMEOUT_SECONDS:g})",
    )
    args = parser.parse_args(argv)
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        parser.error("--timeout must be a positive finite number")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    reporter = Reporter()
    try:
        base_url = validate_dashboard_url(args.dashboard_url)
    except SmokeFailure as error:
        print(f"[FAIL] dashboard URL: {error}")
        return 1

    print(f"Dashboard host: {urllib.parse.urlsplit(base_url).netloc}")
    try:
        check_dashboard(reporter, base_url, args.timeout)
    except SmokeFailure as error:
        reporter.fail("dashboard availability", str(error))
        print(f"Requests made: {reporter.requests}")
        print(f"Smoke test FAILED ({len(reporter.failures)} failure(s), {len(reporter.warnings)} warning(s))")
        return 1

    check_static_assets(reporter, base_url, args.timeout)
    check_telemetry(reporter, base_url, args.timeout)

    print(f"Requests made: {reporter.requests}")
    if reporter.failures:
        print(f"Smoke test FAILED ({len(reporter.failures)} failure(s), {len(reporter.warnings)} warning(s))")
        return 1
    print(f"Smoke test PASSED ({len(reporter.warnings)} warning(s))")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("Smoke test interrupted.", file=sys.stderr)
        sys.exit(130)
