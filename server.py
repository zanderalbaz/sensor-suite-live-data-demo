#!/usr/bin/env python3
from __future__ import annotations

import argparse
import csv
import io
import json
import logging
import math
import os
import re
import threading
import time
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from datetime import date, datetime, timedelta, timezone, tzinfo
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import Flask, Response, request, send_from_directory

BASE_DIR = Path(__file__).resolve().parent
S3_BUCKET_BASE_URL = (
    "https://rmbl-sensor-suite-weather-telemetry-495040696980-us-west-2.s3.us-west-2.amazonaws.com"
)
LOGGER = logging.getLogger("rmbl.sensor_suite")

STATION_LABELS = {
    "rut241-station-001": "Research Meadow",
    "rut241-station-002": "billy barr",
}

DEFAULT_TIMEZONE_NAME = "America/Denver"


def env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


def env_positive_float(name: str, default: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
    except ValueError:
        return default
    if not math.isfinite(value) or value <= 0:
        return default
    return value


def env_flag(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() not in {"0", "false", "no", "off"}


DEFAULT_ENVIRONMENT = os.getenv("RMBL_ENVIRONMENT", "prod")
DEFAULT_STATION = os.getenv("RMBL_STATION", "rut241-station-001")
DEFAULT_HOST = os.getenv("RMBL_HOST", "127.0.0.1")
DEFAULT_PORT = env_int("RMBL_PORT", env_int("PORT", 8000))
STALE_SOURCE_THRESHOLD_SECONDS = env_int("RMBL_STALE_SOURCE_THRESHOLD_SECONDS", 30 * 60)
MAX_RANGE_FETCH_DAYS = min(max(env_int("RMBL_MAX_RANGE_FETCH_DAYS", 91), 1), 91)
RATE_LIMIT_WINDOW_SECONDS = max(env_int("RMBL_RATE_LIMIT_WINDOW_SECONDS", 60), 1)
TELEMETRY_RATE_LIMIT = max(env_int("RMBL_TELEMETRY_RATE_LIMIT", 60), 1)
APP_RATE_LIMIT_ENABLED = env_flag("RMBL_APP_RATE_LIMIT_ENABLED", True)
WINDROSE_RATE_LIMIT = max(env_int("RMBL_WINDROSE_RATE_LIMIT", 30), 1)
REQUEST_DEADLINE_SECONDS = env_positive_float("RMBL_REQUEST_DEADLINE_SECONDS", 25.0)
UPSTREAM_OBJECT_TIMEOUT_SECONDS = env_positive_float("RMBL_UPSTREAM_OBJECT_TIMEOUT_SECONDS", 6.0)
# Provisional cap for a daily CSV object; representative production daily files are
# expected to be well below this and the value can be tuned after deployment.
MAX_DAILY_OBJECT_BYTES = max(env_int("RMBL_MAX_DAILY_OBJECT_BYTES", 5 * 1024 * 1024), 1)
UPSTREAM_MAX_CONCURRENCY = max(env_int("RMBL_UPSTREAM_MAX_CONCURRENCY", 4), 1)
PRESET_BOUNDARY_TOLERANCE_SECONDS = 60
MAX_CUSTOM_CALENDAR_DAYS = 30
SUPPORTED_RANGE_PRESETS = ("6h", "24h", "72h", "7d", "30d", "90d", "custom")
RANGE_DURATIONS_SECONDS = {
    "6h": 6 * 60 * 60,
    "24h": 24 * 60 * 60,
    "72h": 72 * 60 * 60,
    "7d": 7 * 24 * 60 * 60,
    "30d": 30 * 24 * 60 * 60,
    "90d": 90 * 24 * 60 * 60,
}
ALLOWED_QUERY_PARAMETERS = {
    "environment",
    "station",
    "range",
    "resolution",
    "chartAverage",
    "start",
    "end",
    "timezone",
    "tz",
    "utcOffset",
    "_",
}
TIMEZONE_QUERY_PARAMETERS = ("timezone", "tz", "utcOffset")
FIXED_UTC_OFFSET_PATTERN = re.compile(r"^([+-])(\d{2}):(\d{2})$")
MALFORMED_PERCENT_ESCAPE_PATTERN = re.compile(r"%(?![0-9A-Fa-f]{2})")
FETCH_CHUNK_BYTES = 64 * 1024


class RequestValidationError(ValueError):
    """A public API request failed validation before any upstream retrieval."""


class UpstreamError(Exception):
    """Base class for controlled upstream retrieval failures."""


class UpstreamTimeoutError(UpstreamError):
    """An upstream object or the total request deadline timed out."""


class UpstreamDeadlineExceeded(UpstreamTimeoutError):
    """The total request deadline was exceeded."""


class UpstreamResponseTooLargeError(UpstreamError):
    """A daily CSV object exceeded the configured maximum byte size."""


class UpstreamPayloadError(UpstreamError):
    """An upstream object could not be decoded as UTF-8 text."""


_FETCH_THREAD_CONTEXT = threading.local()
_UPSTREAM_EXECUTOR_LOCK = threading.Lock()
_UPSTREAM_EXECUTOR: ThreadPoolExecutor | None = None
_UPSTREAM_EXECUTOR_WORKERS: int | None = None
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
    "90d": "3h",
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


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_now() -> str:
    return utc_now().replace(microsecond=0).isoformat().replace("+00:00", "Z")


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


def parse_query_parameters(query_string: str) -> dict[str, str]:
    if MALFORMED_PERCENT_ESCAPE_PATTERN.search(query_string) or "\ufffd" in query_string:
        raise RequestValidationError("The query string could not be parsed.")
    try:
        parsed = parse_qs(query_string, keep_blank_values=True)
    except ValueError as error:
        raise RequestValidationError("The query string could not be parsed.") from error

    single_values: dict[str, str] = {}
    for key, values in parsed.items():
        if "\ufffd" in key:
            raise RequestValidationError("The query string could not be parsed.")
        if key not in ALLOWED_QUERY_PARAMETERS:
            raise RequestValidationError("Unsupported query parameter.")
        if len(values) != 1:
            raise RequestValidationError("Query parameters must be provided at most once.")
        value = values[0]
        if value == "":
            raise RequestValidationError("Query parameters must not be empty.")
        if "\ufffd" in value or any(ord(character) < 32 or ord(character) == 127 for character in value):
            raise RequestValidationError("The query string could not be parsed.")
        single_values[key] = value
    return single_values


def parse_timezone_parameter(value: str | None) -> tuple[str, tzinfo]:
    if value is None:
        return DEFAULT_TIMEZONE_NAME, ZoneInfo(DEFAULT_TIMEZONE_NAME)

    if (
        value == ""
        or value != value.strip()
        or len(value) > 100
        or any(ord(character) < 32 or ord(character) == 127 for character in value)
    ):
        raise RequestValidationError("The timezone parameter is invalid.")

    offset_match = FIXED_UTC_OFFSET_PATTERN.fullmatch(value)
    if offset_match:
        sign, hour_text, minute_text = offset_match.groups()
        hours = int(hour_text)
        minutes = int(minute_text)
        if minutes >= 60 or minutes % 15 != 0:
            raise RequestValidationError("Fixed UTC offsets must use 15-minute increments between -12:00 and +14:00.")
        total_minutes = hours * 60 + minutes
        if sign == "-":
            total_minutes = -total_minutes
        if total_minutes < -(12 * 60) or total_minutes > 14 * 60:
            raise RequestValidationError("Fixed UTC offsets must be between -12:00 and +14:00.")
        sign_out = "-" if total_minutes < 0 else "+"
        absolute_minutes = abs(total_minutes)
        canonical = f"{sign_out}{absolute_minutes // 60:02d}:{absolute_minutes % 60:02d}"
        return canonical, timezone(timedelta(minutes=total_minutes))

    if value.startswith("/") or ".." in value or "\\" in value:
        raise RequestValidationError("The timezone parameter is invalid.")
    try:
        zone = ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError, OSError) as error:
        raise RequestValidationError("The timezone parameter is invalid.") from error
    if zone is None:
        raise RequestValidationError("The timezone parameter is invalid.")
    return value, zone


def parse_api_timestamp(value: str | None, parameter_name: str) -> datetime | None:
    if value is None:
        return None
    if not isinstance(value, str) or value == "" or value != value.strip():
        raise RequestValidationError(
            f"The '{parameter_name}' timestamp must be a valid ISO 8601 timestamp with a timezone."
        )
    candidate = value
    if candidate[-1:] in ("Z", "z"):
        candidate = candidate[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError as error:
        raise RequestValidationError(
            f"The '{parameter_name}' timestamp must be a valid ISO 8601 timestamp with a timezone."
        ) from error
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise RequestValidationError(
            f"The '{parameter_name}' timestamp must include a timezone offset or Z."
        )
    return parsed.astimezone(timezone.utc)


def validate_resolved_window_limits(start_utc: datetime, end_utc: datetime) -> None:
    if end_utc < start_utc:
        raise RequestValidationError("The end timestamp must not be earlier than the start timestamp.")
    if (end_utc - start_utc).total_seconds() > MAX_RANGE_FETCH_DAYS * 24 * 60 * 60:
        raise RequestValidationError("The requested time range exceeds the maximum supported duration.")
    utc_day_count = (end_utc.date() - start_utc.date()).days + 1
    if utc_day_count > MAX_RANGE_FETCH_DAYS:
        raise RequestValidationError(
            f"The requested time range spans too many UTC days; the maximum allowed is {MAX_RANGE_FETCH_DAYS}."
        )


def validate_custom_local_calendar_days(start_utc: datetime, end_utc: datetime, zone: tzinfo) -> int:
    if end_utc < start_utc:
        raise RequestValidationError("The end timestamp must not be earlier than the start timestamp.")
    local_start_date = start_utc.astimezone(zone).date()
    local_end_date = end_utc.astimezone(zone).date()
    calendar_days = (local_end_date - local_start_date).days + 1
    if calendar_days > MAX_CUSTOM_CALENDAR_DAYS:
        raise RequestValidationError(
            f"Custom ranges are limited to {MAX_CUSTOM_CALENDAR_DAYS} local calendar days, inclusive."
        )
    return calendar_days


def resolve_window_bounds_for_request(
    range_name: str,
    zone: tzinfo,
    supplied_start: datetime | None,
    supplied_end: datetime | None,
    now_utc: datetime,
) -> tuple[datetime, datetime]:
    tolerance_seconds = float(PRESET_BOUNDARY_TOLERANCE_SECONDS)

    if range_name == "90d":
        duration = timedelta(seconds=RANGE_DURATIONS_SECONDS["90d"])
        expected_start = now_utc - duration
        expected_end = now_utc
        if supplied_start is None and supplied_end is None:
            return expected_start, expected_end
        if supplied_start is None or supplied_end is None:
            raise RequestValidationError(
                "Provide both start and end for a preset range, or omit both so the server can resolve the preset window."
            )
        if supplied_end < supplied_start:
            raise RequestValidationError("The end timestamp must not be earlier than the start timestamp.")
        start_skew = abs((supplied_start - expected_start).total_seconds())
        end_skew = abs((supplied_end - expected_end).total_seconds())
        if start_skew > tolerance_seconds or end_skew > tolerance_seconds:
            raise RequestValidationError(
                "The supplied start and end do not match the rolling 90-day window. Omit start and end to let the server resolve it."
            )
        return supplied_start, supplied_end

    if range_name in RANGE_DURATIONS_SECONDS:
        duration = timedelta(seconds=RANGE_DURATIONS_SECONDS[range_name])
        expected_end = now_utc
        expected_start = now_utc - duration
        if supplied_start is None and supplied_end is None:
            return expected_start, expected_end
        if supplied_start is None or supplied_end is None:
            raise RequestValidationError(
                "Provide both start and end for a preset range, or omit both so the server can resolve the preset window."
            )
        if supplied_end < supplied_start:
            raise RequestValidationError("The end timestamp must not be earlier than the start timestamp.")
        duration_skew = abs(((supplied_end - supplied_start) - duration).total_seconds())
        if duration_skew > tolerance_seconds:
            raise RequestValidationError(
                "The supplied start and end do not match the requested preset duration. Omit start and end to let the server resolve it."
            )
        if supplied_start > now_utc + timedelta(seconds=tolerance_seconds) or (
            supplied_end > now_utc + timedelta(seconds=tolerance_seconds)
        ):
            raise RequestValidationError("The requested window must not extend into the future.")
        return supplied_start, supplied_end

    raise RequestValidationError("Unsupported range preset.")


def parse_telemetry_query(query_string: str) -> dict[str, Any]:
    params = parse_query_parameters(query_string)

    station = params.get("station", DEFAULT_STATION)
    if station not in STATION_LABELS:
        raise RequestValidationError("Unsupported station ID. Choose one of the configured stations.")

    environment = params.get("environment", DEFAULT_ENVIRONMENT)
    if environment != DEFAULT_ENVIRONMENT:
        raise RequestValidationError("Unsupported environment. Only the configured public demo environment is served.")

    range_name = params.get("range", "24h")
    if range_name not in SUPPORTED_RANGE_PRESETS:
        raise RequestValidationError(
            "Unsupported range preset. Choose one of: " + ", ".join(SUPPORTED_RANGE_PRESETS) + "."
        )

    for resolution_parameter in ("resolution", "chartAverage"):
        if resolution_parameter in params and params[resolution_parameter] not in CHART_AVERAGE_ORDER:
            raise RequestValidationError(
                "Unsupported resolution. Choose one of: " + ", ".join(CHART_AVERAGE_ORDER) + "."
            )
    if "resolution" in params:
        requested_resolution = params["resolution"]
    elif "chartAverage" in params:
        requested_resolution = params["chartAverage"]
    else:
        requested_resolution = "raw"

    timezone_parameters_present = [name for name in TIMEZONE_QUERY_PARAMETERS if name in params]
    if len(timezone_parameters_present) > 1:
        raise RequestValidationError("Specify at most one of timezone, tz, or utcOffset.")
    timezone_parameter_name = timezone_parameters_present[0] if timezone_parameters_present else None
    timezone_name, zone = parse_timezone_parameter(
        params[timezone_parameter_name] if timezone_parameter_name else None
    )

    supplied_start = parse_api_timestamp(params.get("start"), "start")
    supplied_end = parse_api_timestamp(params.get("end"), "end")

    if range_name == "custom":
        if supplied_start is None or supplied_end is None:
            raise RequestValidationError("Custom ranges require both start and end timestamps.")
        if supplied_end < supplied_start:
            raise RequestValidationError("The end timestamp must not be earlier than the start timestamp.")
        validate_custom_local_calendar_days(supplied_start, supplied_end, zone)
        resolved_start = supplied_start
        resolved_end = supplied_end
    else:
        resolved_start, resolved_end = resolve_window_bounds_for_request(
            range_name,
            zone,
            supplied_start,
            supplied_end,
            utc_now(),
        )

    validate_resolved_window_limits(resolved_start, resolved_end)
    return {
        "environment": environment,
        "station": station,
        "range": range_name,
        "requested_resolution": requested_resolution,
        "start_utc": resolved_start,
        "end_utc": resolved_end,
        "timezone": timezone_name,
    }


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
    candidates = ["raw"]
    normalized_range = (range_name or "").strip()
    if normalized_range in RANGE_MINIMUM_RESOLUTION:
        candidates.append(RANGE_MINIMUM_RESOLUTION[normalized_range])

    if start_utc and end_utc:
        duration_seconds = max((end_utc - start_utc).total_seconds(), 0.0)
        candidates.append(duration_to_minimum_resolution(duration_seconds))

    return max(candidates, key=lambda resolution: CHART_AVERAGE_ORDER.index(resolution))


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
    now_utc = utc_now()
    resolved_start = start_utc
    resolved_end = end_utc

    if resolved_start is not None and (resolved_start.tzinfo is None or resolved_start.utcoffset() is None):
        raise RequestValidationError("The start timestamp must include a timezone offset or Z.")
    if resolved_end is not None and (resolved_end.tzinfo is None or resolved_end.utcoffset() is None):
        raise RequestValidationError("The end timestamp must include a timezone offset or Z.")

    if resolved_start is None and resolved_end is None:
        resolved_start = now_utc.replace(hour=0, minute=0, second=0, microsecond=0)
        resolved_end = now_utc
    elif resolved_start is None:
        resolved_start = resolved_end.replace(hour=0, minute=0, second=0, microsecond=0)
    elif resolved_end is None:
        resolved_end = now_utc

    resolved_start = resolved_start.astimezone(timezone.utc)
    resolved_end = resolved_end.astimezone(timezone.utc)
    validate_resolved_window_limits(resolved_start, resolved_end)

    requested_days = [
        resolved_start.date() + timedelta(days=offset)
        for offset in range((resolved_end.date() - resolved_start.date()).days + 1)
    ]
    return resolved_start, resolved_end, requested_days, []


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


def current_fetch_deadline() -> float | None:
    deadline = getattr(_FETCH_THREAD_CONTEXT, "deadline_monotonic", None)
    return float(deadline) if deadline is not None else None


def check_fetch_deadline() -> None:
    deadline = current_fetch_deadline()
    if deadline is not None and time.monotonic() >= deadline:
        raise UpstreamDeadlineExceeded("The upstream telemetry request timed out.")


def current_fetch_timeout() -> float:
    deadline = current_fetch_deadline()
    if deadline is None:
        return UPSTREAM_OBJECT_TIMEOUT_SECONDS
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise UpstreamDeadlineExceeded("The upstream telemetry request timed out.")
    return max(min(UPSTREAM_OBJECT_TIMEOUT_SECONDS, remaining), 0.001)


def text_exceeds_daily_object_limit(csv_text: str) -> bool:
    if len(csv_text) > MAX_DAILY_OBJECT_BYTES:
        return True
    return len(csv_text.encode("utf-8")) > MAX_DAILY_OBJECT_BYTES


def get_upstream_executor() -> ThreadPoolExecutor:
    global _UPSTREAM_EXECUTOR, _UPSTREAM_EXECUTOR_WORKERS
    workers = max(int(UPSTREAM_MAX_CONCURRENCY), 1)
    with _UPSTREAM_EXECUTOR_LOCK:
        if _UPSTREAM_EXECUTOR is None or _UPSTREAM_EXECUTOR_WORKERS != workers:
            if _UPSTREAM_EXECUTOR is not None:
                try:
                    _UPSTREAM_EXECUTOR.shutdown(wait=False, cancel_futures=True)
                except TypeError:
                    _UPSTREAM_EXECUTOR.shutdown(wait=False)
            _UPSTREAM_EXECUTOR = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="rmbl-upstream")
            _UPSTREAM_EXECUTOR_WORKERS = workers
        return _UPSTREAM_EXECUTOR


def fetch_live_csv_text(url: str) -> tuple[str, dict[str, str]]:
    timeout = current_fetch_timeout()
    request = Request(
        url,
        headers={
            "Cache-Control": "no-cache",
            "Pragma": "no-cache",
            "User-Agent": "rmbl-station-snapshot-console/1.0",
        },
    )
    with urlopen(request, timeout=timeout) as response:
        headers_object = getattr(response, "headers", None)
        headers = (
            {key: value for key, value in headers_object.items()}
            if headers_object is not None and hasattr(headers_object, "items")
            else {}
        )
        content_length_value = headers_object.get("Content-Length") if hasattr(headers_object, "get") else None
        if content_length_value is not None:
            try:
                declared_length = int(content_length_value)
            except (TypeError, ValueError):
                declared_length = None
            if declared_length is not None and declared_length > MAX_DAILY_OBJECT_BYTES:
                raise UpstreamResponseTooLargeError("The daily telemetry file exceeded the server size limit.")

        chunks: list[bytes] = []
        total_bytes = 0
        while True:
            check_fetch_deadline()
            try:
                chunk = response.read(FETCH_CHUNK_BYTES)
            except TypeError:
                chunk = response.read()
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > MAX_DAILY_OBJECT_BYTES:
                raise UpstreamResponseTooLargeError("The daily telemetry file exceeded the server size limit.")
            chunks.append(chunk)
        check_fetch_deadline()
    try:
        body = b"".join(chunks).decode("utf-8")
    except UnicodeDecodeError as error:
        raise UpstreamPayloadError("The daily telemetry file could not be decoded as UTF-8.") from error
    return body, headers


def _run_fetch_task(url: str, task_deadline: float) -> tuple[str, Any, Any]:
    _FETCH_THREAD_CONTEXT.deadline_monotonic = task_deadline
    try:
        if time.monotonic() >= task_deadline:
            raise UpstreamTimeoutError("The upstream telemetry request timed out.")
        csv_text, headers = fetch_live_csv_text(url)
        if not isinstance(csv_text, str):
            raise UpstreamPayloadError("The daily telemetry file could not be decoded as UTF-8.")
        if text_exceeds_daily_object_limit(csv_text):
            raise UpstreamResponseTooLargeError("The daily telemetry file exceeded the server size limit.")
        return ("ok", csv_text, headers)
    except Exception as error:
        return ("error", error)
    finally:
        if hasattr(_FETCH_THREAD_CONTEXT, "deadline_monotonic"):
            delattr(_FETCH_THREAD_CONTEXT, "deadline_monotonic")


def safe_daily_source_label(day_utc: date) -> str:
    return f"{day_utc.isoformat()} UTC"


def is_timeout_failure(error: BaseException) -> bool:
    if isinstance(error, (TimeoutError, UpstreamTimeoutError)):
        return True
    if isinstance(error, URLError) and isinstance(error.reason, TimeoutError):
        return True
    return False


def public_error_message(error: BaseException) -> str:
    if isinstance(error, UpstreamResponseTooLargeError):
        return "The daily telemetry file exceeded the server size limit."
    if is_timeout_failure(error):
        return "The upstream telemetry request timed out."
    return "The upstream telemetry service was unavailable."


def public_warning_reason(error: BaseException) -> str:
    if isinstance(error, UpstreamResponseTooLargeError):
        return "the daily file exceeded the server size limit"
    if is_timeout_failure(error):
        return "the upstream request timed out"
    return "the upstream telemetry service was unavailable"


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
        "row_count": len(rows),
        "modified_at_utc": modified_at_utc,
    }


def missing_source_entry(
    spec: dict[str, Any],
    missing_reason: str,
    public_error: str | None = None,
) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "name": spec["label"],
        "missing": True,
        "missing_reason": missing_reason,
        "source_kind": "live-s3",
        "row_count": 0,
        "modified_at_utc": None,
        "station_id": spec["station_id"],
        "requested_day_utc": spec["day"].isoformat(),
    }
    if public_error is not None:
        entry["error"] = public_error
    return entry


def process_fetch_outcome(
    spec: dict[str, Any],
    outcome: tuple[str, Any, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any], str | None]:
    if outcome[0] == "ok":
        csv_text = outcome[1]
        headers = outcome[2] if isinstance(outcome[2], dict) else {}
        try:
            rows, source_info = parse_snapshot_text(
                csv_text,
                spec["label"],
                source_kind="live-s3",
                modified_at_utc=parse_header_timestamp(headers.get("Last-Modified")),
            )
        except Exception as error:
            LOGGER.warning(
                "Telemetry parse failed for %s on %s: %s",
                spec["station_id"],
                spec["day"].isoformat(),
                error,
            )
            payload_error = UpstreamPayloadError("The daily telemetry file could not be parsed.")
            return (
                [],
                missing_source_entry(spec, "error", public_error_message(payload_error)),
                f"Live fetch failed for {station_label(spec['station_id'])} on {spec['day'].isoformat()}: "
                "the daily file could not be parsed.",
            )
        source_info["station_id"] = spec["station_id"]
        source_info["requested_day_utc"] = spec["day"].isoformat()
        return rows, source_info, None

    error = outcome[1]
    if isinstance(error, HTTPError) and error.code == 404:
        return [], missing_source_entry(spec, "not-found"), None

    LOGGER.warning(
        "Live telemetry fetch failed for %s on %s: %s",
        spec["station_id"],
        spec["day"].isoformat(),
        error,
    )
    warning = (
        f"Live fetch failed for {station_label(spec['station_id'])} on {spec['day'].isoformat()}: "
        f"{public_warning_reason(error)}."
    )
    return [], missing_source_entry(spec, "error", public_error_message(error)), warning


def load_snapshot_rows(
    environment: str,
    station_ids: list[str],
    start_utc: datetime | None = None,
    end_utc: datetime | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str], datetime, datetime, list[date]]:
    all_rows: list[dict[str, Any]] = []
    resolved_start_utc, resolved_end_utc, requested_days, warnings = normalize_requested_window(start_utc, end_utc)

    task_specs: list[dict[str, Any]] = []
    for station_id in station_ids:
        for requested_day in requested_days:
            task_specs.append(
                {
                    "station_id": station_id,
                    "day": requested_day,
                    "label": safe_daily_source_label(requested_day),
                    "url": build_daily_object_url(environment, station_id, requested_day),
                }
            )
    if not task_specs:
        return [], [], warnings, resolved_start_utc, resolved_end_utc, requested_days

    source_entries: list[dict[str, Any] | None] = [None] * len(task_specs)
    source_warnings: list[str | None] = [None] * len(task_specs)

    def record_outcome(index: int, outcome: tuple[str, Any, Any]) -> None:
        rows, entry, warning = process_fetch_outcome(task_specs[index], outcome)
        if rows:
            all_rows.extend(rows)
        source_entries[index] = entry
        source_warnings[index] = warning

    deadline = time.monotonic() + REQUEST_DEADLINE_SECONDS
    max_slots = max(1, min(int(UPSTREAM_MAX_CONCURRENCY), len(task_specs)))
    executor = get_upstream_executor()
    pending: dict[Future, tuple[int, float]] = {}
    abandoned_slots = 0
    submitted = 0

    def submit_next() -> None:
        nonlocal submitted
        index = submitted
        task_spec = task_specs[index]
        submit_time = time.monotonic()
        task_deadline = min(deadline, submit_time + UPSTREAM_OBJECT_TIMEOUT_SECONDS)
        future = executor.submit(_run_fetch_task, task_spec["url"], task_deadline)
        pending[future] = (index, task_deadline)
        submitted += 1

    while submitted < len(task_specs) and len(pending) + abandoned_slots < max_slots:
        submit_next()

    while pending:
        now = time.monotonic()
        if now >= deadline:
            for future, (index, _) in list(pending.items()):
                future.cancel()
                record_outcome(index, ("error", UpstreamDeadlineExceeded("The request deadline was exceeded.")))
            pending.clear()
            break

        next_task_deadline = min(task_deadline for _, task_deadline in pending.values())
        wait_timeout = max(min(next_task_deadline, deadline) - now, 0.0)
        done, _ = wait(list(pending.keys()), timeout=wait_timeout, return_when=FIRST_COMPLETED)
        now = time.monotonic()

        for future in done:
            index, _ = pending.pop(future)
            try:
                outcome = future.result()
            except Exception as error:
                outcome = ("error", error)
            record_outcome(index, outcome)
            if submitted < len(task_specs) and len(pending) + abandoned_slots < max_slots and now < deadline:
                submit_next()

        for future, (index, task_deadline) in list(pending.items()):
            if now < task_deadline:
                continue
            pending.pop(future)
            if not future.cancel():
                abandoned_slots += 1
            timeout_error = (
                UpstreamDeadlineExceeded("The request deadline was exceeded.")
                if now >= deadline or task_deadline >= deadline
                else UpstreamTimeoutError("The upstream telemetry request timed out.")
            )
            record_outcome(index, ("error", timeout_error))

        while submitted < len(task_specs) and len(pending) + abandoned_slots < max_slots and time.monotonic() < deadline:
            submit_next()

    skipped_deadline = 0
    skipped_timeout = 0
    for index in range(submitted, len(task_specs)):
        if time.monotonic() >= deadline:
            skipped_deadline += 1
            message = "The request time limit was reached before this daily file could be retrieved."
        else:
            skipped_timeout += 1
            message = "Live retrieval stopped after an upstream timeout before this daily file could be retrieved."
        source_entries[index] = missing_source_entry(task_specs[index], "error", message)

    warnings.extend(warning for warning in source_warnings if warning)
    if skipped_deadline:
        warnings.append("Live telemetry retrieval reached the request time limit, so results are partial for this window.")
        LOGGER.warning("Telemetry retrieval reached request deadline; %s daily files were not attempted.", skipped_deadline)
    if skipped_timeout:
        warnings.append("Live telemetry retrieval stopped after upstream timeouts, so results are partial for this window.")
        LOGGER.warning("Telemetry retrieval stopped after upstream timeouts; %s daily files were not attempted.", skipped_timeout)

    source_files = [entry for entry in source_entries if entry is not None]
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

    current_utc_day = utc_now().date().isoformat()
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
                "daily telemetry file's last-modified time. The dashboard is using the current UTC day's file, "
                "but the file contents appear stale."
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
        "The API loads station telemetry from UTC-partitioned daily CSV files and does not use a local CSV fallback.",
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
            "description": "Direct parse of station UTC-partitioned telemetry CSV files for the RMBL Data Hub weather module.",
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


app = Flask(__name__, static_folder=None)


@app.after_request
def add_no_store_headers(response: Response) -> Response:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response


def json_response(
    payload: dict[str, Any],
    status_code: int = 200,
    extra_headers: dict[str, str] | None = None,
) -> Response:
    encoded = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json; charset=utf-8"}
    headers.update(extra_headers or {})
    return Response(encoded, status=status_code, headers=headers)


def png_response(payload: bytes, status_code: int = 200) -> Response:
    return Response(payload, status=status_code, headers={"Content-Type": "image/png"})


def request_query_string() -> str:
    return request.query_string.decode("utf-8", errors="replace")


def rate_limit_response(limit: int, bucket_name: str) -> Response | None:
    if not APP_RATE_LIMIT_ENABLED:
        return None
    ip = request.remote_addr or "unknown"
    retry_after = check_rate_limit(f"{bucket_name}:{ip}", limit)
    if retry_after is None:
        return None
    return json_response(
        {
            "error": "Rate limit exceeded. Please wait a moment before requesting another large telemetry view.",
        },
        status_code=429,
        extra_headers={"Retry-After": str(retry_after)},
    )


def telemetry_payload_from_query(
    query: str,
    parsed_query: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if parsed_query is None:
        parsed_query = parse_telemetry_query(query)
    return build_payload(
        parsed_query["environment"],
        parsed_query["station"],
        start_utc=parsed_query["start_utc"],
        end_utc=parsed_query["end_utc"],
        range_name=parsed_query["range"],
        requested_resolution=parsed_query["requested_resolution"],
    )


@app.get("/")
@app.get("/index.html")
def serve_index() -> Response:
    return send_from_directory(str(BASE_DIR), "index.html")


@app.get("/app.js")
def serve_app_js() -> Response:
    return send_from_directory(str(BASE_DIR), "app.js")


@app.get("/styles.css")
def serve_styles_css() -> Response:
    return send_from_directory(str(BASE_DIR), "styles.css")


@app.get("/image.png")
def serve_image_png() -> Response:
    return send_from_directory(str(BASE_DIR), "image.png")


@app.get("/api/health")
def api_health() -> Response:
    return json_response({"status": "ok", "generated_at_utc": iso_now()})


@app.get("/api/telemetry")
def api_telemetry() -> Response:
    query = request_query_string()
    try:
        parsed_query = parse_telemetry_query(query)
    except RequestValidationError as error:
        return json_response({"error": str(error)}, status_code=400)

    limited = rate_limit_response(TELEMETRY_RATE_LIMIT, "telemetry")
    if limited is not None:
        return limited

    try:
        payload = telemetry_payload_from_query(query, parsed_query)
        return json_response(payload)
    except RequestValidationError as error:
        return json_response({"error": str(error)}, status_code=400)
    except Exception:
        app.logger.exception("Unexpected telemetry API failure")
        return json_response(
            {"error": "The telemetry service encountered an unexpected error."},
            status_code=500,
        )


@app.get("/api/windrose")
def api_windrose() -> Response:
    query = request_query_string()
    try:
        parsed_query = parse_telemetry_query(query)
    except RequestValidationError as error:
        return json_response({"error": str(error)}, status_code=400)

    limited = rate_limit_response(WINDROSE_RATE_LIMIT, "windrose")
    if limited is not None:
        return limited

    try:
        payload = telemetry_payload_from_query(query, parsed_query)
    except RequestValidationError as error:
        return json_response({"error": str(error)}, status_code=400)
    except Exception:
        app.logger.exception("Unexpected wind rose telemetry API failure")
        return json_response(
            {"error": "The wind rose service encountered an unexpected error."},
            status_code=500,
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
        return json_response(
            {"error": "No valid wind rows were available to generate a wind rose for the selected filters."},
            status_code=422,
        )

    try:
        image_bytes = generate_windrose_png(directions, speeds)
    except ImportError:
        app.logger.exception("Wind rose dependencies are unavailable")
        return json_response(
            {"error": "Wind rose generation is unavailable on the server."},
            status_code=500,
        )
    except Exception:
        app.logger.exception("Wind rose generation failed")
        return json_response({"error": "Wind rose generation failed."}, status_code=500)

    return png_response(image_bytes)


def configure_logging() -> None:
    level_name = os.getenv("RMBL_LOG_LEVEL", "INFO").upper()
    level = getattr(logging, level_name, logging.INFO)
    logging.basicConfig(
        level=level,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    LOGGER.setLevel(level)


def run_server(host: str, port: int) -> None:
    configure_logging()
    print(f"Dashboard available at http://{host}:{port}")
    app.run(host=host, port=port, debug=False, use_reloader=False, threaded=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="RMBL sensor suite live dashboard server")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"Bind host (default: {DEFAULT_HOST})")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Bind port (default: {DEFAULT_PORT})")
    args = parser.parse_args()
    run_server(args.host, args.port)


if __name__ == "__main__":
    main()
