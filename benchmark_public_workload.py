#!/usr/bin/env python3
"""Local, repeatable benchmark for the public telemetry workload.

Synthetic daily CSV fixtures are generated in memory; production S3 is never
contacted. Each workload runs in a fresh Python process so peak process memory
is isolated. Default assumptions: one station, 1-minute observations (1440 rows
per UTC day), 12 numeric telemetry fields plus a small debug_json object, and
100 ms simulated upstream latency per daily object.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import re
import subprocess
import sys
import threading
import time
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

import server

STATION_ID = "rut241-station-001"
FIXED_NOW = datetime(2024, 12, 31, 23, 59, 59, tzinfo=timezone.utc)
DAY_URL_PATTERN = re.compile(r"telemetry_(\d{4}-\d{2}-\d{2})\.csv$")
CSV_HEADER = (
    "event_timestamp_utc,ingest_timestamp_utc,rtc_timestamp_utc,environment,thing_name,"
    "sw_downwelling,sw_upwelling,lw_downwelling,lw_upwelling,temperature,humidity,pressure,"
    "snow_depth,inclinometer_x,inclinometer_y,wind_speed,wind_direction,debug_json\n"
)
WORKLOADS = {
    "24h": {"station": STATION_ID, "range": "24h", "timezone": "America/Denver", "resolution": "raw"},
    "7d": {"station": STATION_ID, "range": "7d", "timezone": "America/Denver", "resolution": "raw"},
    "30d": {"station": STATION_ID, "range": "30d", "timezone": "America/Denver", "resolution": "raw"},
    "90d": {"station": STATION_ID, "range": "90d", "timezone": "America/Denver", "resolution": "raw"},
}
MIN_AVAILABLE_HOST_MEMORY_MB = float(os.getenv("RMBL_BENCHMARK_MIN_AVAILABLE_MEMORY_MB", "512"))


def synthetic_daily_csv(day: date, interval_minutes: int) -> tuple[str, int]:
    rows = (24 * 60) // interval_minutes
    base = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)
    lines = [CSV_HEADER]
    for index in range(rows):
        observed = base + timedelta(minutes=index * interval_minutes)
        timestamp = observed.strftime("%Y-%m-%dT%H:%M:%SZ")
        ingest = (observed + timedelta(seconds=20)).strftime("%Y-%m-%dT%H:%M:%SZ")
        angle = (index * interval_minutes / 1440.0) * 2.0 * math.pi
        sw_down = max(0.0, round(650.0 * max(0.0, -math.cos(angle)), 2))
        values = (
            sw_down,
            round(sw_down * 0.22, 2),
            round(310.0 + 20.0 * math.sin(angle), 2),
            round(350.0 + 15.0 * math.cos(angle), 2),
            round(4.5 + 5.0 * math.sin(angle), 2),
            round(52.0 + 8.0 * math.cos(angle), 2),
            round(79.5 + 0.4 * math.sin(angle), 2),
            round(118.0 - (index % 24) * 0.02, 2),
            1.5,
            -0.5,
            round(4.0 + (index % 9) * 0.35, 2),
            round((index * 17) % 360, 1),
        )
        epoch = int(observed.timestamp())
        debug = f'{{""RTC_TIME_EPOCH"":{epoch},""panel_voltage"":{12.2 + (index % 5) * 0.02:.2f}}}'
        lines.append(
            f"{timestamp},{ingest},,prod,{STATION_ID},"
            + ",".join(str(value) for value in values)
            + f',"{debug}"\n'
        )
    return "".join(lines), rows


class SyntheticFetcher:
    def __init__(self, interval_minutes: int, latency_ms: float) -> None:
        self.interval_minutes = interval_minutes
        self.latency_seconds = latency_ms / 1000.0
        self.lock = threading.Lock()
        self.calls: list[str] = []
        self.total_bytes = 0
        self.total_observations = 0
        self.active = 0
        self.max_active = 0

    def __call__(self, url: str) -> tuple[str, dict[str, str]]:
        match = DAY_URL_PATTERN.search(url)
        if not match:
            raise AssertionError("Unexpected synthetic URL")
        day = date.fromisoformat(match.group(1))
        with self.lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            if self.latency_seconds:
                time.sleep(self.latency_seconds)
            csv_text, row_count = synthetic_daily_csv(day, self.interval_minutes)
            with self.lock:
                self.calls.append(day.isoformat())
                self.total_bytes += len(csv_text.encode("utf-8"))
                self.total_observations += row_count
            return csv_text, {"Last-Modified": "Tue, 31 Dec 2024 23:59:59 GMT"}
        finally:
            with self.lock:
                self.active -= 1


def memory_mb(value: float) -> float:
    return round(value / (1024 * 1024), 1)


def current_rss_mb() -> float | None:
    try:
        import psutil

        return memory_mb(float(psutil.Process().memory_info().rss))
    except Exception:
        try:
            import resource

            divisor = 1024 * 1024 if sys.platform == "darwin" else 1024
            return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / divisor, 1)
        except Exception:
            return None


def peak_memory_mb() -> float | None:
    try:
        import psutil

        info = psutil.Process().memory_info()
        peak = getattr(info, "peak_wset", None) or getattr(info, "peak_rss", None)
        if peak:
            return memory_mb(float(peak))
    except Exception:
        pass
    try:
        import resource

        divisor = 1024 * 1024 if sys.platform == "darwin" else 1024
        return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / divisor, 1)
    except Exception:
        return None


def available_host_memory_mb() -> float | None:
    try:
        import psutil

        return memory_mb(float(psutil.virtual_memory().available))
    except Exception:
        pass
    try:
        with open("/proc/meminfo", encoding="utf-8") as meminfo:
            for line in meminfo:
                if line.startswith("MemAvailable:"):
                    return round(float(line.split()[1]) / 1024.0, 1)
    except Exception:
        return None
    return None


def ensure_host_memory_available() -> None:
    available = available_host_memory_mb()
    if available is not None and available < MIN_AVAILABLE_HOST_MEMORY_MB:
        raise RuntimeError(
            f"Available host memory {available} MiB is below the {MIN_AVAILABLE_HOST_MEMORY_MB:.0f} MiB safety threshold."
        )


def run_worker(workload: str, interval_minutes: int, latency_ms: float) -> dict[str, object]:
    ensure_host_memory_available()
    server.LOGGER.setLevel(logging.CRITICAL)
    with server.RATE_LIMIT_LOCK:
        server.RATE_LIMIT_STORE.clear()
    fetcher = SyntheticFetcher(interval_minutes, latency_ms)
    client = server.app.test_client()
    query = {**WORKLOADS[workload], "_": "local-benchmark"}
    baseline_rss = current_rss_mb()
    available_before = available_host_memory_mb()
    started = time.perf_counter()
    with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
        server, "utc_now", return_value=FIXED_NOW
    ):
        response = client.get("/api/telemetry", query_string=query)
    elapsed = time.perf_counter() - started
    available_after = available_host_memory_mb()
    response_bytes = response.get_data()
    payload = json.loads(response_bytes)
    metadata = payload["metadata"]
    deadline = float(server.REQUEST_DEADLINE_SECONDS)
    completed_before_deadline = elapsed < deadline and not any(
        "request time limit" in warning for warning in metadata["warnings"]
    )
    return {
        "workload": workload,
        "latency_ms": latency_ms,
        "interval_minutes": interval_minutes,
        "status_code": response.status_code,
        "source_mode": metadata["source_mode"],
        "applied_resolution": metadata["applied_resolution"],
        "daily_objects_retrieved": len(fetcher.calls),
        "daily_objects_requested": metadata["requested_day_count"],
        "fetched_observations": fetcher.total_observations,
        "raw_observations": metadata["raw_row_count"],
        "returned_observations": metadata["returned_row_count"],
        "input_bytes": fetcher.total_bytes,
        "input_mib": round(fetcher.total_bytes / (1024 * 1024), 2),
        "execution_seconds": round(elapsed, 3),
        "request_deadline_seconds": deadline,
        "completed_before_deadline": completed_before_deadline,
        "baseline_rss_mb": baseline_rss,
        "peak_process_memory_mb": peak_memory_mb(),
        "available_host_memory_before_mb": available_before,
        "available_host_memory_after_mb": available_after,
        "max_simultaneous_retrievals": fetcher.max_active,
        "configured_max_concurrency": server.UPSTREAM_MAX_CONCURRENCY,
        "serialized_response_bytes": len(response_bytes),
        "serialized_response_mib": round(len(response_bytes) / (1024 * 1024), 2),
        "warnings": metadata["warnings"],
    }


def run_all(interval_minutes: int, latencies_ms: list[float]) -> list[dict[str, object]]:
    results: list[dict[str, object]] = []
    script = os.path.abspath(__file__)
    for latency_ms in latencies_ms:
        for workload in WORKLOADS:
            available = available_host_memory_mb()
            if available is not None and available < MIN_AVAILABLE_HOST_MEMORY_MB:
                print(
                    f"Stopping benchmark before {workload}: available host memory {available} MiB "
                    f"is below the {MIN_AVAILABLE_HOST_MEMORY_MB:.0f} MiB safety threshold.",
                    file=sys.stderr,
                )
                return results
            command = [
                sys.executable,
                script,
                "--worker",
                workload,
                "--interval-minutes",
                str(interval_minutes),
                "--latency-ms",
                str(latency_ms),
            ]
            try:
                completed = subprocess.run(command, capture_output=True, text=True, check=True)
            except subprocess.CalledProcessError as error:
                if "Available host memory" in error.stderr:
                    print(error.stderr.strip(), file=sys.stderr)
                    print(f"Stopping benchmark before {workload}.", file=sys.stderr)
                    return results
                raise
            results.append(json.loads(completed.stdout.strip().splitlines()[-1]))
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", choices=sorted(WORKLOADS))
    parser.add_argument("--interval-minutes", type=int, default=1)
    parser.add_argument("--latency-ms", type=float, default=0.0)
    parser.add_argument("--latencies", default="100")
    args = parser.parse_args()
    if args.worker:
        print(json.dumps(run_worker(args.worker, args.interval_minutes, args.latency_ms)))
        return
    latencies = [float(value) for value in args.latencies.split(",") if value.strip()]
    results = run_all(args.interval_minutes, latencies)
    columns = (
        "workload",
        "latency_ms",
        "daily_objects_retrieved",
        "raw_observations",
        "returned_observations",
        "applied_resolution",
        "input_mib",
        "execution_seconds",
        "completed_before_deadline",
        "peak_process_memory_mb",
        "max_simultaneous_retrievals",
        "serialized_response_bytes",
    )
    print("\t".join(columns))
    for result in results:
        print("\t".join(str(result[column]) for column in columns))
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
