#!/usr/bin/env python3
from __future__ import annotations

import argparse
import csv
import io
import json
import os
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlparse
from urllib.request import Request, urlopen

BASE_DIR = Path(__file__).resolve().parent
S3_BUCKET_BASE_URL = (
    "https://rmbl-sensor-suite-weather-telemetry-495040696980-us-west-2.s3.us-west-2.amazonaws.com"
)

STATION_LABELS = {
    "rut241-station-001": "Signal Peak",
    "rut241-station-002": "Gothic",
}

LOCAL_FALLBACK_PATHS = {
    "rut241-station-001": BASE_DIR / "latest (2).csv",
    "rut241-station-002": BASE_DIR / "latest (3).csv",
}


def env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


DEFAULT_ENVIRONMENT = os.getenv("RMBL_ENVIRONMENT", "prod")
DEFAULT_STATION = os.getenv("RMBL_STATION", "rut241-station-001")
DEFAULT_HOST = os.getenv("RMBL_HOST", "127.0.0.1")
DEFAULT_PORT = env_int("RMBL_PORT", env_int("PORT", 8000))
DEFAULT_POLL_INTERVAL_SECONDS = env_int("RMBL_POLL_INTERVAL_SECONDS", 30)


def metric_definition(
    key: str,
    label: str,
    unit: str,
    category: str,
    source_fields: list[str],
    notes: str,
) -> dict[str, Any]:
    return {
        "key": key,
        "label": label,
        "unit": unit,
        "category": category,
        "source_fields": source_fields,
        "notes": notes,
    }


METRIC_DEFINITIONS = [
    metric_definition("SW_Downwelling", "SW1 Downwelling", "W/m2", "Shortwave", ["sw_downwelling"], "Direct CSV field."),
    metric_definition("SW_Upwelling", "SW1 Upwelling", "W/m2", "Shortwave", ["sw_upwelling"], "Direct CSV field."),
    metric_definition("SW2_Downwelling", "SW2 Downwelling", "W/m2", "Shortwave", ["SW2_Downwelling"], "Merged from debug_json."),
    metric_definition("SW2_Upwelling", "SW2 Upwelling", "W/m2", "Shortwave", ["SW2_Upwelling"], "Merged from debug_json."),
    metric_definition("LW_Downwelling", "LW Downwelling", "W/m2", "Longwave", ["lw_downwelling"], "Direct CSV field."),
    metric_definition("LW_Upwelling", "LW Upwelling", "W/m2", "Longwave", ["lw_upwelling"], "Direct CSV field."),
    metric_definition("Temperature", "Air Temperature", "C", "Atmosphere", ["temperature"], "Direct CSV field."),
    metric_definition("Humidity", "Humidity", "%RH", "Atmosphere", ["humidity"], "Direct CSV field."),
    metric_definition("Pressure", "Pressure", "kPa", "Atmosphere", ["pressure"], "Direct CSV field."),
    metric_definition("SnowDepth", "Snow Depth", "mm", "Snow", ["snow_depth"], "Direct CSV field."),
    metric_definition("InclineX", "Tilt X", "degrees", "Inclinometer", ["inclinometer_x"], "Direct CSV field."),
    metric_definition("InclineY", "Tilt Y", "degrees", "Inclinometer", ["inclinometer_y"], "Direct CSV field."),
    metric_definition("WindSpeed", "Wind Speed", "m/s", "Wind", ["wind_speed"], "Direct CSV field."),
    metric_definition("WindDirection", "Wind Direction", "degrees", "Wind", ["wind_direction"], "Direct CSV field."),
]


def iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def timestamp_from_epoch(epoch_seconds: float | None) -> str | None:
    if epoch_seconds is None:
        return None
    return datetime.fromtimestamp(epoch_seconds, tz=timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def safe_float(value: Any) -> float | None:
    if value in ("", None):
        return None
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    if numeric == -9999:
        return None
    return numeric


def station_label(station_id: str | None) -> str:
    if not station_id:
        return "Unknown Station"
    return STATION_LABELS.get(station_id, station_id)


def source_value_for_metric(metric: dict[str, Any], numeric_values: dict[str, float]) -> tuple[str | None, float | None]:
    for source_key in metric.get("source_fields", []):
        if source_key in numeric_values and numeric_values[source_key] is not None:
            return source_key, numeric_values[source_key]
    return None, None


def build_latest_object_url(environment: str, station_id: str) -> str:
    key = f"{environment}/station-name={station_id}/latest.csv"
    encoded_key = "/".join(quote(part, safe="") for part in key.split("/"))
    return f"{S3_BUCKET_BASE_URL}/{encoded_key}"


def parse_header_timestamp(value: str | None) -> str | None:
    if not value:
        return None
    try:
        parsed = parsedate_to_datetime(value)
    except (TypeError, ValueError, IndexError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def fetch_live_csv_text(url: str) -> tuple[str, dict[str, str]]:
    request = Request(
        url,
        headers={
            "Cache-Control": "no-cache",
            "Pragma": "no-cache",
            "User-Agent": "rmbl-station-snapshot-console/1.0",
        },
    )
    with urlopen(request, timeout=20) as response:
        body = response.read().decode("utf-8")
        headers = {key: value for key, value in response.headers.items()}
    return body, headers


def parse_snapshot_text(
    csv_text: str,
    source_name: str,
    *,
    source_kind: str,
    source_url: str | None = None,
    modified_at_utc: str | None = None,
    etag: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    reader = csv.DictReader(io.StringIO(csv_text))
    for row in reader:
        timestamp = row.get("event_timestamp_utc")
        if not timestamp:
            continue

        clean_row = {key: value.strip() if isinstance(value, str) else value for key, value in row.items()}
        debug_payload: dict[str, Any] = {}
        debug_raw = clean_row.get("debug_json") or ""
        if debug_raw:
            try:
                debug_payload = json.loads(debug_raw)
            except json.JSONDecodeError:
                debug_payload = {}

        numeric_values = {
            key: value
            for key, raw_value in clean_row.items()
            if (value := safe_float(raw_value)) is not None
        }
        numeric_values.update(
            {
                key: value
                for key, raw_value in debug_payload.items()
                if (value := safe_float(raw_value)) is not None
            }
        )

        thing_name = clean_row.get("thing_name")
        rtc_epoch = numeric_values.get("RTC_TIME_EPOCH")
        rows.append(
            {
                "event_timestamp_utc": timestamp,
                "ingest_timestamp_utc": clean_row.get("ingest_timestamp_utc"),
                "rtc_timestamp_utc": timestamp_from_epoch(rtc_epoch),
                "environment": clean_row.get("environment"),
                "thing_name": thing_name,
                "station_label": station_label(thing_name),
                "source_file": source_name,
                "raw": clean_row,
                "debug": debug_payload,
                "numeric": numeric_values,
            }
        )

    return rows, {
        "name": source_name,
        "missing": False,
        "source_kind": source_kind,
        "source_url": source_url,
        "row_count": len(rows),
        "modified_at_utc": modified_at_utc,
        "etag": etag,
    }


def parse_snapshot_file(path: Path) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    if not path.exists():
        return rows, {
            "name": path.name,
            "missing": True,
            "source_kind": "local-fallback",
            "source_url": None,
            "row_count": 0,
            "modified_at_utc": None,
            "etag": None,
        }

    file_text = path.read_text(encoding="utf-8")
    modified_at_utc = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc).replace(microsecond=0).isoformat().replace(
        "+00:00", "Z"
    )
    return parse_snapshot_text(
        file_text,
        path.name,
        source_kind="local-fallback",
        modified_at_utc=modified_at_utc,
    )


def load_snapshot_rows(environment: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    all_rows: list[dict[str, Any]] = []
    source_files: list[dict[str, Any]] = []
    warnings: list[str] = []

    for station_id in sorted(STATION_LABELS):
        object_url = build_latest_object_url(environment, station_id)
        source_name = f"station-name={station_id}/latest.csv"
        try:
            csv_text, headers = fetch_live_csv_text(object_url)
            rows, source_info = parse_snapshot_text(
                csv_text,
                source_name,
                source_kind="live-s3",
                source_url=object_url,
                modified_at_utc=parse_header_timestamp(headers.get("Last-Modified")),
                etag=(headers.get("ETag") or "").strip('"') or None,
            )
            source_files.append(source_info)
            all_rows.extend(rows)
        except (HTTPError, URLError, TimeoutError, OSError) as error:
            fallback_path = LOCAL_FALLBACK_PATHS.get(station_id)
            warnings.append(
                f"Live fetch failed for {station_label(station_id)} ({station_id}): {error}. Trying local fallback."
            )
            if not fallback_path:
                source_files.append(
                    {
                        "name": source_name,
                        "missing": True,
                        "source_kind": "live-s3",
                        "source_url": object_url,
                        "row_count": 0,
                        "modified_at_utc": None,
                        "etag": None,
                    }
                )
                continue

            rows, source_info = parse_snapshot_file(fallback_path)
            source_info["requested_name"] = source_name
            source_info["source_url"] = object_url
            source_info["station_id"] = station_id
            source_files.append(source_info)
            all_rows.extend(rows)
            if source_info["missing"]:
                warnings.append(f"Local fallback missing for {station_label(station_id)}: {fallback_path.name}")

    all_rows.sort(key=lambda item: (item["thing_name"] or "", item["event_timestamp_utc"] or ""))
    return all_rows, source_files, warnings


def latest_non_null(rows: list[dict[str, Any]], metric_key: str) -> float | None:
    for row in reversed(rows):
        value = row["derived"].get(metric_key)
        if value is not None:
            return value
    return None


def build_payload(environment: str, station: str) -> dict[str, Any]:
    all_rows, source_files, warnings = load_snapshot_rows(environment)
    available_station_ids = sorted({row["thing_name"] for row in all_rows if row.get("thing_name")})
    available_stations = [
        {
            "id": station_id,
            "label": station_label(station_id),
            "row_count": sum(1 for row in all_rows if row.get("thing_name") == station_id),
        }
        for station_id in available_station_ids
    ]

    filtered_rows = [
        row
        for row in all_rows
        if (not environment or row.get("environment") == environment)
        and (station == "all" or row.get("thing_name") == station)
    ]

    response_rows: list[dict[str, Any]] = []
    for row in filtered_rows:
        derived: dict[str, float | None] = {}
        source_map: dict[str, str | None] = {}
        for metric in METRIC_DEFINITIONS:
            source_key, source_value = source_value_for_metric(metric, row["numeric"])
            derived[metric["key"]] = round(source_value, 6) if source_value is not None else None
            source_map[metric["key"]] = source_key

        response_rows.append(
            {
                "event_timestamp_utc": row["event_timestamp_utc"],
                "ingest_timestamp_utc": row["ingest_timestamp_utc"],
                "rtc_timestamp_utc": row["rtc_timestamp_utc"],
                "environment": row["environment"],
                "thing_name": row["thing_name"],
                "station_label": row["station_label"],
                "source_file": row["source_file"],
                "derived": derived,
                "raw": row["numeric"],
                "sources": source_map,
            }
        )

    response_rows.sort(key=lambda item: item["event_timestamp_utc"])
    latest = {metric["key"]: latest_non_null(response_rows, metric["key"]) for metric in METRIC_DEFINITIONS}
    latest_event_timestamp = response_rows[-1]["event_timestamp_utc"] if response_rows else None
    latest_ingest_timestamp = next(
        (row["ingest_timestamp_utc"] for row in reversed(response_rows) if row["ingest_timestamp_utc"]),
        None,
    )

    if not response_rows:
        warnings.append("No rows matched the current station/environment selection.")

    selected_station_label = "All stations" if station == "all" else station_label(station)
    live_source_count = sum(1 for source in source_files if source.get("source_kind") == "live-s3" and not source.get("missing"))
    fallback_source_count = sum(
        1 for source in source_files if source.get("source_kind") == "local-fallback" and not source.get("missing")
    )
    if live_source_count == len(source_files) and source_files:
        source_mode = "live-s3"
    elif live_source_count and fallback_source_count:
        source_mode = "mixed"
    elif fallback_source_count:
        source_mode = "local-fallback"
    else:
        source_mode = "unavailable"

    assumptions = [
        "The dashboard now treats the CSVs as already-engineered measurements and does not apply any transforms.",
        "Rows with `-9999` are treated as missing values and omitted from charts/cards.",
        "Fields in `debug_json` are merged into the row so optional channels like SW2 remain available.",
        "The API polls each station's S3 `latest.csv` object first and only uses the bundled local CSV as a fallback.",
    ]

    return {
        "metadata": {
            "generated_at_utc": iso_now(),
            "environment": environment,
            "station": station,
            "station_label": selected_station_label,
            "source_mode": source_mode,
            "row_count": len(response_rows),
            "latest_event_timestamp_utc": latest_event_timestamp,
            "latest_ingest_timestamp_utc": latest_ingest_timestamp,
            "poll_interval_seconds": DEFAULT_POLL_INTERVAL_SECONDS,
            "source_files": source_files,
            "available_stations": available_stations,
            "warnings": warnings,
        },
        "profile": {
            "profile_id": "rmbl-direct-station-snapshots",
            "display_name": "RMBL Direct Station Snapshots",
            "description": "Direct parse of each station's live S3 latest.csv object with no transform layer.",
            "assumptions": assumptions,
        },
        "metrics": METRIC_DEFINITIONS,
        "latest": latest,
        "rows": response_rows,
    }


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/telemetry":
            self.handle_telemetry(parsed.query)
            return
        if parsed.path == "/api/health":
            self.respond_json({"status": "ok", "generated_at_utc": iso_now()})
            return
        if parsed.path == "/":
            self.path = "/index.html"
        super().do_GET()

    def handle_telemetry(self, query: str) -> None:
        params = parse_qs(query)
        environment = params.get("environment", [DEFAULT_ENVIRONMENT])[0] or DEFAULT_ENVIRONMENT
        station = params.get("station", [DEFAULT_STATION])[0] or DEFAULT_STATION
        payload = build_payload(environment, station)
        self.respond_json(payload)

    def respond_json(self, payload: dict[str, Any], status_code: int = 200) -> None:
        encoded = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)


def run_server(host: str, port: int) -> None:
    server = ThreadingHTTPServer((host, port), DashboardHandler)
    print(f"Dashboard available at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description="RMBL sensor suite live dashboard server")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"Bind host (default: {DEFAULT_HOST})")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Bind port (default: {DEFAULT_PORT})")
    args = parser.parse_args()
    run_server(args.host, args.port)


if __name__ == "__main__":
    main()
