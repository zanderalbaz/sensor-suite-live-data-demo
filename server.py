#!/usr/bin/env python3
from __future__ import annotations

import argparse
import csv
import io
import json
import math
import os
import threading
import time
from datetime import date, datetime, timedelta, timezone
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
    "rut241-station-001": "Research Meadow",
    "rut241-station-002": "billy barr",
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
DEFAULT_POLL_INTERVAL_SECONDS = env_int("RMBL_POLL_INTERVAL_SECONDS", 5 * 60)
STALE_SOURCE_THRESHOLD_SECONDS = env_int("RMBL_STALE_SOURCE_THRESHOLD_SECONDS", 30 * 60)
MAX_RANGE_FETCH_DAYS = max(env_int("RMBL_MAX_RANGE_FETCH_DAYS", 367), 1)
RATE_LIMIT_WINDOW_SECONDS = max(env_int("RMBL_RATE_LIMIT_WINDOW_SECONDS", 60), 1)
TELEMETRY_RATE_LIMIT = max(env_int("RMBL_TELEMETRY_RATE_LIMIT", 60), 1)
WINDROSE_RATE_LIMIT = max(env_int("RMBL_WINDROSE_RATE_LIMIT", 30), 1)
ALBEDO_MIN_DOWNWELLING_W_M2 = 20.0
CHART_AVERAGE_WINDOWS_MS = {
    "raw": 0,
    "5m": 5 * 60 * 1000,
    "15m": 15 * 60 * 1000,
    "30m": 30 * 60 * 1000,
    "1h": 60 * 60 * 1000,
    "3h": 3 * 60 * 60 * 1000,
    "6h": 6 * 60 * 60 * 1000,
    "24h": 24 * 60 * 60 * 1000,
}
CHART_AVERAGE_ORDER = ["raw", "5m", "15m", "30m", "1h", "3h", "6h", "24h"]
RANGE_MINIMUM_RESOLUTION = {
    "6h": "raw",
    "24h": "raw",
    "72h": "5m",
    "7d": "15m",
    "30d": "1h",
    "all": "3h",
}
RATE_LIMIT_STORE: dict[str, list[float]] = {}
RATE_LIMIT_LOCK = threading.Lock()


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
    metric_definition(
        "SW_Downwelling",
        "Shortwave Downwelling",
        "W/m2",
        "Shortwave",
        ["sw_downwelling"],
        "Direct CSV field.",
    ),
    metric_definition(
        "SW_Upwelling",
        "Shortwave Upwelling",
        "W/m2",
        "Shortwave",
        ["sw_upwelling"],
        "Direct CSV field.",
    ),
    metric_definition(
        "Albedo",
        "Albedo",
        "%",
        "Radiation",
        [],
        "Computed as 100 * Shortwave Upwelling / Shortwave Downwelling when shortwave downwelling exceeds 20 W/m2.",
    ),
    metric_definition(
        "NetShortwaveRadiation",
        "Net Shortwave Radiation",
        "W/m2",
        "Radiation",
        [],
        "Computed as Shortwave Downwelling - Shortwave Upwelling.",
    ),
    metric_definition(
        "LW_Downwelling",
        "Longwave Downwelling",
        "W/m2",
        "Longwave",
        ["lw_downwelling"],
        "Direct CSV field.",
    ),
    metric_definition(
        "LW_Upwelling",
        "Longwave Upwelling",
        "W/m2",
        "Longwave",
        ["lw_upwelling"],
        "Direct CSV field.",
    ),
    metric_definition(
        "NetLongwaveRadiation",
        "Net Longwave Radiation",
        "W/m2",
        "Radiation",
        [],
        "Computed as Longwave Downwelling - Longwave Upwelling.",
    ),
    metric_definition(
        "NetRadiation",
        "Total Net Radiation",
        "W/m2",
        "Radiation",
        [],
        "Computed as net shortwave radiation plus net longwave radiation.",
    ),
    metric_definition("Temperature", "Air Temperature", "C", "Atmosphere", ["temperature"], "Direct CSV field."),
    metric_definition("Humidity", "Relative Humidity", "%RH", "Atmosphere", ["humidity"], "Direct CSV field."),
    metric_definition("Pressure", "Air Pressure", "kPa", "Atmosphere", ["pressure"], "Direct CSV field."),
    metric_definition("SnowDepth", "Snow Depth", "mm", "Snow", ["snow_depth"], "Direct CSV field."),
    metric_definition("InclineX", "Tilt X", "degrees", "Inclinometer", ["inclinometer_x"], "Direct CSV field."),
    metric_definition("InclineY", "Tilt Y", "degrees", "Inclinometer", ["inclinometer_y"], "Direct CSV field."),
    metric_definition("WindSpeed", "Wind Speed", "mph", "Wind", ["wind_speed"], "Direct CSV field."),
    metric_definition("WindDirection", "Wind Direction", "degrees", "Wind", ["wind_direction"], "Direct CSV field."),
]


def iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def iso_timestamp(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def timestamp_from_epoch(epoch_seconds: float | None) -> str | None:
    if epoch_seconds is None:
        return None
    return datetime.fromtimestamp(epoch_seconds, tz=timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_iso_timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        return None


def chart_average_window_ms(value: str | None) -> int:
    if not value:
        return 0
    return CHART_AVERAGE_WINDOWS_MS.get(value, 0)


def duration_to_minimum_resolution(duration_seconds: float) -> str:
    if duration_seconds <= 24 * 60 * 60:
        return "raw"
    if duration_seconds <= 72 * 60 * 60:
        return "5m"
    if duration_seconds <= 7 * 24 * 60 * 60:
        return "15m"
    if duration_seconds <= 30 * 24 * 60 * 60:
        return "1h"
    return "3h"


def minimum_resolution_for_request(
    range_name: str | None,
    start_utc: datetime | None,
    end_utc: datetime | None,
) -> str:
    normalized_range = (range_name or "").strip()
    if normalized_range in RANGE_MINIMUM_RESOLUTION:
        return RANGE_MINIMUM_RESOLUTION[normalized_range]

    if start_utc and end_utc:
        duration_seconds = max((end_utc - start_utc).total_seconds(), 0.0)
        return duration_to_minimum_resolution(duration_seconds)

    return "raw"


def coarsest_resolution(requested: str | None, minimum: str) -> str:
    requested_value = requested if requested in CHART_AVERAGE_ORDER else "raw"
    minimum_index = CHART_AVERAGE_ORDER.index(minimum)
    requested_index = CHART_AVERAGE_ORDER.index(requested_value)
    return CHART_AVERAGE_ORDER[max(requested_index, minimum_index)]


def create_metric_accumulator(metric_key: str) -> dict[str, float | int]:
    if metric_key == "WindDirection":
        return {"count": 0, "sumSin": 0.0, "sumCos": 0.0}
    if metric_key == "Albedo":
        return {"count": 0, "sumUp": 0.0, "sumDown": 0.0}
    return {"count": 0, "sum": 0.0}


def add_metric_accumulator_sample(metric_key: str, accumulator: dict[str, float | int], value: float, row: dict[str, Any]) -> None:
    if metric_key == "WindDirection":
        radians = math.radians(value)
        accumulator["sumSin"] += math.sin(radians)
        accumulator["sumCos"] += math.cos(radians)
        accumulator["count"] += 1
        return

    if metric_key == "Albedo":
        raw_values = row.get("raw") or {}
        sw_up = raw_values.get("sw_upwelling")
        sw_down = raw_values.get("sw_downwelling")
        if (
            isinstance(sw_up, (int, float))
            and isinstance(sw_down, (int, float))
            and math.isfinite(sw_up)
            and math.isfinite(sw_down)
            and sw_down > ALBEDO_MIN_DOWNWELLING_W_M2
        ):
            accumulator["sumUp"] += sw_up
            accumulator["sumDown"] += sw_down
            accumulator["count"] += 1
        return

    accumulator["sum"] += value
    accumulator["count"] += 1


def finalize_metric_accumulator(metric_key: str, accumulator: dict[str, float | int]) -> float | None:
    count = int(accumulator.get("count", 0))
    if not count:
        return None

    if metric_key == "WindDirection":
        sum_sin = float(accumulator.get("sumSin", 0.0))
        sum_cos = float(accumulator.get("sumCos", 0.0))
        if abs(sum_sin) < 1e-9 and abs(sum_cos) < 1e-9:
            return None
        degrees = math.degrees(math.atan2(sum_sin, sum_cos))
        if degrees < 0:
            degrees += 360
        return degrees

    if metric_key == "Albedo":
        sum_up = float(accumulator.get("sumUp", 0.0))
        sum_down = float(accumulator.get("sumDown", 0.0))
        if sum_down <= 0:
            return None
        return 100.0 * (sum_up / sum_down)

    return float(accumulator["sum"]) / count


def aggregate_rows_for_resolution(rows: list[dict[str, Any]], resolution: str | None) -> list[dict[str, Any]]:
    window_ms = chart_average_window_ms(resolution)
    if not window_ms:
        return rows

    buckets: dict[int, dict[str, Any]] = {}
    for row in rows:
        event_ts = parse_iso_timestamp(row.get("event_timestamp_utc"))
        if not event_ts:
            continue
        event_ms = int(event_ts.timestamp() * 1000)
        bucket_start_ms = (event_ms // window_ms) * window_ms

        bucket = buckets.get(bucket_start_ms)
        if bucket is None:
            bucket = {
                "bucketStartMs": bucket_start_ms,
                "event_timestamp_utc": row.get("event_timestamp_utc"),
                "ingest_timestamp_utc": row.get("ingest_timestamp_utc"),
                "rtc_timestamp_utc": row.get("rtc_timestamp_utc"),
                "environment": row.get("environment"),
                "thing_name": row.get("thing_name"),
                "station_label": row.get("station_label"),
                "source_file": f"aggregated:{resolution}",
                "derived": {},
                "raw": {},
                "sources": {},
                "metricAccumulators": {},
            }
            buckets[bucket_start_ms] = bucket

        if (row.get("event_timestamp_utc") or "") > (bucket.get("event_timestamp_utc") or ""):
            bucket["event_timestamp_utc"] = row.get("event_timestamp_utc")
            bucket["rtc_timestamp_utc"] = row.get("rtc_timestamp_utc")
        if row.get("ingest_timestamp_utc") and (
            not bucket.get("ingest_timestamp_utc") or row.get("ingest_timestamp_utc") > bucket.get("ingest_timestamp_utc")
        ):
            bucket["ingest_timestamp_utc"] = row.get("ingest_timestamp_utc")

        for metric_key, value in (row.get("derived") or {}).items():
            if value is None:
                continue
            if metric_key not in bucket["metricAccumulators"]:
                bucket["metricAccumulators"][metric_key] = create_metric_accumulator(metric_key)
            add_metric_accumulator_sample(metric_key, bucket["metricAccumulators"][metric_key], float(value), row)

    aggregated_rows: list[dict[str, Any]] = []
    for bucket in sorted(buckets.values(), key=lambda item: item["bucketStartMs"]):
        for metric_key, accumulator in bucket["metricAccumulators"].items():
            bucket["derived"][metric_key] = finalize_metric_accumulator(metric_key, accumulator)
        bucket.pop("metricAccumulators", None)
        bucket.pop("bucketStartMs", None)
        aggregated_rows.append(bucket)

    return aggregated_rows


def format_duration(total_seconds: int) -> str:
    remaining_seconds = max(total_seconds, 0)
    hours, remainder = divmod(remaining_seconds, 3600)
    minutes, seconds = divmod(remainder, 60)

    parts: list[str] = []
    if hours:
        parts.append(f"{hours}h")
    if minutes:
        parts.append(f"{minutes}m")
    if seconds and not hours:
        parts.append(f"{seconds}s")
    if not parts:
        parts.append("0s")
    return " ".join(parts)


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


def rounded_metric_value(value: float | None) -> float | None:
    return round(value, 6) if value is not None else None


def computed_metric_value(metric_key: str, numeric_values: dict[str, float]) -> tuple[str | None, float | None]:
    sw_down = numeric_values.get("sw_downwelling")
    sw_up = numeric_values.get("sw_upwelling")
    lw_down = numeric_values.get("lw_downwelling")
    lw_up = numeric_values.get("lw_upwelling")

    if metric_key == "Albedo":
        if sw_down is None or sw_up is None or sw_down <= ALBEDO_MIN_DOWNWELLING_W_M2:
            return "formula:100*sw_upwelling/sw_downwelling when sw_downwelling>20", None
        return "formula:100*sw_upwelling/sw_downwelling when sw_downwelling>20", 100.0 * (sw_up / sw_down)

    if metric_key == "NetShortwaveRadiation":
        if sw_down is None or sw_up is None:
            return "formula:sw_downwelling-sw_upwelling", None
        return "formula:sw_downwelling-sw_upwelling", sw_down - sw_up

    if metric_key == "NetLongwaveRadiation":
        if lw_down is None or lw_up is None:
            return "formula:lw_downwelling-lw_upwelling", None
        return "formula:lw_downwelling-lw_upwelling", lw_down - lw_up

    if metric_key == "NetRadiation":
        if sw_down is None or sw_up is None or lw_down is None or lw_up is None:
            return "formula:(sw_downwelling-sw_upwelling)+(lw_downwelling-lw_upwelling)", None
        return "formula:(sw_downwelling-sw_upwelling)+(lw_downwelling-lw_upwelling)", (sw_down - sw_up) + (lw_down - lw_up)

    return None, None


def build_daily_object_key(environment: str, station_id: str, day_utc: date) -> str:
    return (
        f"{environment}/station-name={station_id}/year={day_utc:%Y}/month={day_utc:%m}/day={day_utc:%d}/"
        f"telemetry_{day_utc:%Y-%m-%d}.csv"
    )


def build_daily_object_url(environment: str, station_id: str, day_utc: date) -> str:
    key = build_daily_object_key(environment, station_id, day_utc)
    encoded_key = "/".join(quote(part, safe="") for part in key.split("/"))
    return f"{S3_BUCKET_BASE_URL}/{encoded_key}"


def normalize_requested_window(
    start_utc: datetime | None,
    end_utc: datetime | None,
) -> tuple[datetime, datetime, list[date], list[str]]:
    now_utc = datetime.now(timezone.utc)
    resolved_start = start_utc
    resolved_end = end_utc
    warnings: list[str] = []

    if resolved_start and resolved_end and resolved_end < resolved_start:
        resolved_start, resolved_end = resolved_end, resolved_start
        warnings.append("Requested range end was earlier than start, so the dashboard swapped them.")

    if resolved_start is None and resolved_end is None:
        resolved_start = now_utc.replace(hour=0, minute=0, second=0, microsecond=0)
        resolved_end = now_utc
    elif resolved_start is None:
        resolved_start = resolved_end.replace(hour=0, minute=0, second=0, microsecond=0)
    elif resolved_end is None:
        resolved_end = now_utc

    requested_days = [
        resolved_start.date() + timedelta(days=offset)
        for offset in range((resolved_end.date() - resolved_start.date()).days + 1)
    ]

    if len(requested_days) > MAX_RANGE_FETCH_DAYS:
        requested_days = requested_days[-MAX_RANGE_FETCH_DAYS:]
        resolved_start = datetime.combine(requested_days[0], datetime.min.time(), tzinfo=timezone.utc)
        warnings.append(
            f"Requested window exceeded the {MAX_RANGE_FETCH_DAYS}-day fetch cap, so the dashboard loaded the most recent "
            f"{MAX_RANGE_FETCH_DAYS} days instead."
        )

    return resolved_start, resolved_end, requested_days, warnings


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


def load_snapshot_rows(
    environment: str,
    station_ids: list[str],
    start_utc: datetime | None = None,
    end_utc: datetime | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str], datetime, datetime, list[date]]:
    all_rows: list[dict[str, Any]] = []
    source_files: list[dict[str, Any]] = []
    resolved_start_utc, resolved_end_utc, requested_days, warnings = normalize_requested_window(start_utc, end_utc)

    for station_id in station_ids:
        for requested_day in requested_days:
            object_url = build_daily_object_url(environment, station_id, requested_day)
            source_name = build_daily_object_key(environment, station_id, requested_day)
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
                source_info["station_id"] = station_id
                source_info["requested_day_utc"] = requested_day.isoformat()
                source_files.append(source_info)
                all_rows.extend(rows)
            except HTTPError as error:
                if error.code == 404:
                    source_files.append(
                        {
                            "name": source_name,
                            "missing": True,
                            "missing_reason": "not-found",
                            "source_kind": "live-s3",
                            "source_url": object_url,
                            "row_count": 0,
                            "modified_at_utc": None,
                            "etag": None,
                            "station_id": station_id,
                            "requested_day_utc": requested_day.isoformat(),
                        }
                    )
                    continue
                warnings.append(
                    f"Live fetch failed for {station_label(station_id)} on {requested_day.isoformat()}: {error}."
                )
                source_files.append(
                    {
                        "name": source_name,
                        "missing": True,
                        "missing_reason": "error",
                        "source_kind": "live-s3",
                        "source_url": object_url,
                        "row_count": 0,
                        "modified_at_utc": None,
                        "etag": None,
                        "station_id": station_id,
                        "requested_day_utc": requested_day.isoformat(),
                        "error": str(error),
                    }
                )
            except (URLError, TimeoutError, OSError) as error:
                warnings.append(
                    f"Live fetch failed for {station_label(station_id)} on {requested_day.isoformat()}: {error}."
                )
                source_files.append(
                    {
                        "name": source_name,
                        "missing": True,
                        "missing_reason": "error",
                        "source_kind": "live-s3",
                        "source_url": object_url,
                        "row_count": 0,
                        "modified_at_utc": None,
                        "etag": None,
                        "station_id": station_id,
                        "requested_day_utc": requested_day.isoformat(),
                        "error": str(error),
                    }
                )

    all_rows.sort(key=lambda item: (item["thing_name"] or "", item["event_timestamp_utc"] or ""))
    return all_rows, source_files, warnings, resolved_start_utc, resolved_end_utc, requested_days


def latest_non_null(rows: list[dict[str, Any]], metric_key: str) -> float | None:
    for row in reversed(rows):
        value = row["derived"].get(metric_key)
        if value is not None:
            return value
    return None


def latest_source_timestamp(rows: list[dict[str, Any]], station_id: str, source_file: str) -> datetime | None:
    latest: datetime | None = None
    for row in rows:
        if row.get("thing_name") != station_id or row.get("source_file") != source_file:
            continue
        for field in ("ingest_timestamp_utc", "event_timestamp_utc"):
            timestamp = parse_iso_timestamp(row.get(field))
            if timestamp and (latest is None or timestamp > latest):
                latest = timestamp
    return latest


def build_payload(
    environment: str,
    station: str,
    start_utc: datetime | None = None,
    end_utc: datetime | None = None,
    *,
    range_name: str | None = None,
    requested_resolution: str | None = None,
) -> dict[str, Any]:
    requested_station_ids = sorted(STATION_LABELS) if station == "all" else [station]
    all_rows, source_files, warnings, resolved_start_utc, resolved_end_utc, requested_days = load_snapshot_rows(
        environment,
        requested_station_ids,
        start_utc,
        end_utc,
    )
    available_station_ids = sorted(STATION_LABELS)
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
        and (
            not resolved_start_utc
            or (
                (row_timestamp := parse_iso_timestamp(row.get("event_timestamp_utc"))) is not None
                and row_timestamp >= resolved_start_utc
            )
        )
        and (
            not resolved_end_utc
            or (
                (row_timestamp := parse_iso_timestamp(row.get("event_timestamp_utc"))) is not None
                and row_timestamp <= resolved_end_utc
            )
        )
    ]

    raw_rows: list[dict[str, Any]] = []
    for row in filtered_rows:
        derived: dict[str, float | None] = {}
        source_map: dict[str, str | None] = {}
        for metric in METRIC_DEFINITIONS:
            source_key, source_value = source_value_for_metric(metric, row["numeric"])
            if source_value is None:
                source_key, source_value = computed_metric_value(metric["key"], row["numeric"])
            derived[metric["key"]] = rounded_metric_value(source_value)
            source_map[metric["key"]] = source_key

        raw_rows.append(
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

    raw_rows.sort(key=lambda item: item["event_timestamp_utc"])
    latest = {metric["key"]: latest_non_null(raw_rows, metric["key"]) for metric in METRIC_DEFINITIONS}
    latest_event_timestamp = raw_rows[-1]["event_timestamp_utc"] if raw_rows else None
    latest_ingest_timestamp = next(
        (row["ingest_timestamp_utc"] for row in reversed(raw_rows) if row["ingest_timestamp_utc"]),
        None,
    )

    if not raw_rows:
        warnings.append("No rows matched the current station and date-range selection.")

    minimum_resolution = minimum_resolution_for_request(range_name, resolved_start_utc, resolved_end_utc)
    applied_resolution = coarsest_resolution(requested_resolution, minimum_resolution)
    if requested_resolution not in CHART_AVERAGE_ORDER:
        requested_resolution = "raw"
    resolution_auto_coarsened = applied_resolution != requested_resolution
    if resolution_auto_coarsened:
        warnings.append(
            f"The selected range requires at least {applied_resolution} resolution, so the dashboard automatically "
            f"upgraded the request from {requested_resolution}."
        )

    response_rows = aggregate_rows_for_resolution(raw_rows, applied_resolution)

    selected_station_ids = requested_station_ids
    missing_days_by_station: dict[str, list[str]] = {}
    for source in source_files:
        station_id = source.get("station_id")
        requested_day = source.get("requested_day_utc")
        if (
            station_id in selected_station_ids
            and source.get("missing_reason") == "not-found"
            and requested_day
        ):
            missing_days_by_station.setdefault(station_id, []).append(requested_day)

    for station_id, missing_days in missing_days_by_station.items():
        missing_days.sort()
        if len(missing_days) == 1:
            warnings.append(f"No daily telemetry file was found for {station_label(station_id)} on {missing_days[0]}.")
            continue
        warnings.append(
            f"{station_label(station_id)} is missing {len(missing_days)} daily telemetry file(s) in the selected window, "
            f"from {missing_days[0]} through {missing_days[-1]}."
        )

    current_utc_day = datetime.now(timezone.utc).date().isoformat()
    for source in source_files:
        station_id = source.get("station_id")
        if (
            source.get("source_kind") != "live-s3"
            or not station_id
            or station_id not in selected_station_ids
            or source.get("missing")
            or source.get("requested_day_utc") != current_utc_day
        ):
            continue

        source_modified_at = parse_iso_timestamp(source.get("modified_at_utc"))
        latest_row_timestamp = latest_source_timestamp(all_rows, station_id, source.get("name", ""))
        if not source_modified_at or not latest_row_timestamp:
            continue

        lag_seconds = max(int((source_modified_at - latest_row_timestamp).total_seconds()), 0)
        source["latest_row_timestamp_utc"] = iso_timestamp(latest_row_timestamp)
        source["data_lag_seconds"] = lag_seconds
        if lag_seconds > STALE_SOURCE_THRESHOLD_SECONDS:
            warnings.append(
                f"{station_label(station_id)} latest row is {format_duration(lag_seconds)} older than the current "
                "daily S3 telemetry object Last-Modified time. The dashboard is pulling the current UTC partition, "
                "but the object contents appear stale."
            )

    selected_station_label = "All stations" if station == "all" else station_label(station)
    live_source_count = sum(1 for source in source_files if source.get("source_kind") == "live-s3" and not source.get("missing"))
    error_source_count = sum(1 for source in source_files if source.get("missing_reason") == "error")
    if live_source_count and error_source_count == 0:
        source_mode = "live-s3"
    elif live_source_count:
        source_mode = "partial-live"
    else:
        source_mode = "unavailable"

    assumptions = [
        "The module treats the CSVs as already-engineered measurements and does not apply additional transform logic.",
        "Rows with `-9999` are treated as missing values and omitted from cards, charts, and wind products.",
        "Fields in `debug_json` are still merged into the row when present, but the interface only renders the active public metric set.",
        "The API loads station telemetry from UTC-partitioned daily S3 CSV objects and does not use a local CSV fallback.",
        "Longer ranges are protected by server-enforced minimum chart resolutions before rows are sent to the browser.",
        "Albedo is only reported when shortwave downwelling exceeds 20 W/m2 so low-light and nighttime ratios do not pollute the chart.",
    ]

    requested_window_duration_seconds = 0
    if resolved_start_utc and resolved_end_utc:
        requested_window_duration_seconds = max(int((resolved_end_utc - resolved_start_utc).total_seconds()), 0)

    return {
        "metadata": {
            "generated_at_utc": iso_now(),
            "environment": environment,
            "station": station,
            "station_label": selected_station_label,
            "source_mode": source_mode,
            "row_count": len(response_rows),
            "raw_row_count": len(raw_rows),
            "returned_row_count": len(response_rows),
            "latest_event_timestamp_utc": latest_event_timestamp,
            "latest_ingest_timestamp_utc": latest_ingest_timestamp,
            "requested_start_timestamp_utc": iso_timestamp(resolved_start_utc),
            "requested_end_timestamp_utc": iso_timestamp(resolved_end_utc),
            "requested_day_count": len(requested_days),
            "requested_window_duration_seconds": requested_window_duration_seconds,
            "poll_interval_seconds": DEFAULT_POLL_INTERVAL_SECONDS,
            "range_preset": range_name or "custom",
            "requested_resolution": requested_resolution,
            "minimum_resolution": minimum_resolution,
            "applied_resolution": applied_resolution,
            "resolution_auto_coarsened": resolution_auto_coarsened,
            "source_files": source_files,
            "available_stations": available_stations,
            "warnings": warnings,
        },
        "profile": {
            "profile_id": "rmbl-live-weather-module",
            "display_name": "RMBL Live Weather Module",
            "description": "Direct parse of station UTC-partitioned S3 telemetry CSVs for the RMBL Data Hub weather module.",
            "assumptions": assumptions,
        },
        "metrics": METRIC_DEFINITIONS,
        "latest": latest,
        "rows": response_rows,
    }


def generate_windrose_png(directions: list[float], speeds: list[float]) -> bytes:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from windrose import WindroseAxes

    figure = plt.figure(figsize=(5.8, 5.2), dpi=150)
    axes = WindroseAxes.from_ax(fig=figure)
    axes.bar(directions, speeds, nsector=16, bins=6, normed=True, opening=0.88, edgecolor="white", linewidth=0.6)
    axes.set_legend(title="mph", loc="lower left", bbox_to_anchor=(1.02, 0))
    axes.set_title("Wind Rose")
    figure.patch.set_alpha(0)
    axes.patch.set_alpha(0)
    output = io.BytesIO()
    figure.savefig(output, format="png", bbox_inches="tight")
    plt.close(figure)
    return output.getvalue()


def client_ip_from_handler(handler: SimpleHTTPRequestHandler) -> str:
    forwarded_for = handler.headers.get("X-Forwarded-For")
    if forwarded_for:
        return forwarded_for.split(",")[0].strip()
    real_ip = handler.headers.get("X-Real-IP")
    if real_ip:
        return real_ip.strip()
    return getattr(handler, "client_address", ("unknown",))[0] or "unknown"


def check_rate_limit(bucket: str, limit: int) -> int | None:
    now = time.time()
    window_start = now - RATE_LIMIT_WINDOW_SECONDS
    with RATE_LIMIT_LOCK:
        for key, timestamps in list(RATE_LIMIT_STORE.items()):
            fresh = [stamp for stamp in timestamps if stamp >= window_start]
            if fresh:
                RATE_LIMIT_STORE[key] = fresh
            else:
                RATE_LIMIT_STORE.pop(key, None)

        timestamps = RATE_LIMIT_STORE.get(bucket, [])
        timestamps = [stamp for stamp in timestamps if stamp >= window_start]
        if len(timestamps) >= limit:
            retry_after = max(int(math.ceil(timestamps[0] + RATE_LIMIT_WINDOW_SECONDS - now)), 1)
            RATE_LIMIT_STORE[bucket] = timestamps
            return retry_after

        timestamps.append(now)
        RATE_LIMIT_STORE[bucket] = timestamps
    return None


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/telemetry":
            self.handle_telemetry(parsed.query)
            return
        if parsed.path == "/api/windrose":
            self.handle_windrose(parsed.query)
            return
        if parsed.path == "/api/health":
            self.respond_json({"status": "ok", "generated_at_utc": iso_now()})
            return
        if parsed.path == "/":
            self.path = "/index.html"
        super().do_GET()

    def enforce_rate_limit(self, limit: int, bucket_name: str) -> bool:
        ip = client_ip_from_handler(self)
        retry_after = check_rate_limit(f"{bucket_name}:{ip}", limit)
        if retry_after is None:
            return False

        self.respond_json(
            {
                "error": "Rate limit exceeded. Please wait a moment before requesting another large telemetry view.",
            },
            status_code=429,
            extra_headers={"Retry-After": str(retry_after)},
        )
        return True

    def handle_telemetry(self, query: str) -> None:
        if self.enforce_rate_limit(TELEMETRY_RATE_LIMIT, "telemetry"):
            return

        params = parse_qs(query)
        environment = params.get("environment", [DEFAULT_ENVIRONMENT])[0] or DEFAULT_ENVIRONMENT
        station = params.get("station", [DEFAULT_STATION])[0] or DEFAULT_STATION
        range_name = params.get("range", ["24h"])[0] or "24h"
        requested_resolution = params.get("resolution", [params.get("chartAverage", ["raw"])[0]])[0] or "raw"
        start_utc = parse_iso_timestamp(params.get("start", [""])[0] or None)
        end_utc = parse_iso_timestamp(params.get("end", [""])[0] or None)
        payload = build_payload(
            environment,
            station,
            start_utc=start_utc,
            end_utc=end_utc,
            range_name=range_name,
            requested_resolution=requested_resolution,
        )
        self.respond_json(payload)

    def handle_windrose(self, query: str) -> None:
        if self.enforce_rate_limit(WINDROSE_RATE_LIMIT, "windrose"):
            return

        params = parse_qs(query)
        environment = params.get("environment", [DEFAULT_ENVIRONMENT])[0] or DEFAULT_ENVIRONMENT
        station = params.get("station", [DEFAULT_STATION])[0] or DEFAULT_STATION
        range_name = params.get("range", ["24h"])[0] or "24h"
        requested_resolution = params.get("resolution", [params.get("chartAverage", ["raw"])[0]])[0] or "raw"
        start_utc = parse_iso_timestamp(params.get("start", [""])[0] or None)
        end_utc = parse_iso_timestamp(params.get("end", [""])[0] or None)
        payload = build_payload(
            environment,
            station,
            start_utc=start_utc,
            end_utc=end_utc,
            range_name=range_name,
            requested_resolution=requested_resolution,
        )
        chart_rows = payload.get("rows", [])

        directions: list[float] = []
        speeds: list[float] = []
        for row in chart_rows:
            direction = row.get("derived", {}).get("WindDirection")
            speed = row.get("derived", {}).get("WindSpeed")
            if direction is None or speed is None:
                continue
            direction_value = float(direction)
            speed_value = float(speed)
            if not (math.isfinite(direction_value) and math.isfinite(speed_value)) or speed_value < 0:
                continue
            directions.append(direction_value % 360)
            speeds.append(speed_value)

        if not directions:
            self.respond_json(
                {"error": "No valid wind rows were available to generate a wind rose for the selected filters."},
                status_code=422,
            )
            return

        try:
            image_bytes = generate_windrose_png(directions, speeds)
        except ImportError as error:
            self.respond_json(
                {"error": f"Wind rose dependencies are not installed on the server: {error}"},
                status_code=500,
            )
            return
        except Exception as error:
            self.respond_json({"error": f"Wind rose generation failed: {error}"}, status_code=500)
            return

        self.respond_png(image_bytes)

    def respond_json(
        self,
        payload: dict[str, Any],
        status_code: int = 200,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        encoded = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        for header_name, header_value in (extra_headers or {}).items():
            self.send_header(header_name, header_value)
        self.end_headers()
        self.wfile.write(encoded)

    def respond_png(self, payload: bytes, status_code: int = 200) -> None:
        self.send_response(status_code)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)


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
