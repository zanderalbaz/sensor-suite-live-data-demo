#!/usr/bin/env python3
from __future__ import annotations

import csv
import io
import json
import os
import subprocess
import sys
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import server


STATION_001 = "rut241-station-001"
STATION_002 = "rut241-station-002"
FIXTURE_HEADERS = {
    "Last-Modified": "Tue, 01 Dec 2026 00:05:00 GMT",
    "ETag": '"fixture-etag"',
}
DEFAULT_ROW_VALUES = {
    "sw_downwelling": 100.0,
    "sw_upwelling": 25.0,
    "lw_downwelling": 300.0,
    "lw_upwelling": 350.0,
    "temperature": 5.0,
    "humidity": 50.0,
    "pressure": 80.0,
    "snow_depth": 120.0,
    "inclinometer_x": 1.5,
    "inclinometer_y": -0.5,
    "wind_speed": 5.5,
    "wind_direction": 270.0,
}
CSV_FIELDS = [
    "event_timestamp_utc",
    "ingest_timestamp_utc",
    "rtc_timestamp_utc",
    "environment",
    "thing_name",
    *DEFAULT_ROW_VALUES,
]


def make_csv(station_id: str, rows: list[dict[str, object]], environment: str = "prod") -> str:
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=CSV_FIELDS, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        timestamp = str(row["event_timestamp_utc"])
        values = dict(DEFAULT_ROW_VALUES)
        for field in DEFAULT_ROW_VALUES:
            if field in row:
                values[field] = row[field]
        record = {
            "event_timestamp_utc": timestamp,
            "ingest_timestamp_utc": row.get("ingest_timestamp_utc", timestamp),
            "rtc_timestamp_utc": row.get("rtc_timestamp_utc", ""),
            "environment": row.get("environment", environment),
            "thing_name": row.get("thing_name", station_id),
        }
        for field in DEFAULT_ROW_VALUES:
            value = values.get(field)
            record[field] = "" if value is None else value
        writer.writerow(record)
    return output.getvalue()


def fixture_url(station_id: str, day: str, environment: str = "prod") -> str:
    return server.build_daily_object_url(environment, station_id, date.fromisoformat(day))


def basic_fixture(
    station_id: str,
    day: str,
    rows: list[dict[str, object]],
    environment: str = "prod",
) -> dict[str, tuple[str, dict[str, str]]]:
    return {
        fixture_url(station_id, day, environment): (
            make_csv(station_id, rows, environment),
            FIXTURE_HEADERS,
        )
    }


def telemetry_params(
    station_id: str | None = STATION_001,
    start: str = "2026-12-01T00:00:00Z",
    end: str = "2026-12-01T23:59:59Z",
    **extra: str,
) -> dict[str, str]:
    params = {"start": start, "end": end}
    if "range" not in extra and not (
        start == "2026-12-01T00:00:00Z" and end == "2026-12-01T23:59:59Z"
    ):
        params["range"] = "custom"
    if station_id is not None:
        params["station"] = station_id
    params.update(extra)
    return params


class _MissingObject:
    pass


MISSING_OBJECT = _MissingObject()


class StubFetcher:
    def __init__(self, responses: dict[str, object]) -> None:
        self.responses = responses
        self.calls: list[str] = []

    def __call__(self, url: str) -> tuple[str, dict[str, str]]:
        self.calls.append(url)
        result = self.responses.get(url, MISSING_OBJECT)
        if result is MISSING_OBJECT:
            raise HTTPError(url, 404, "Not Found", hdrs=None, fp=None)
        if isinstance(result, BaseException):
            raise result
        return result  # type: ignore[return-value]


class FlaskAppTestCase(unittest.TestCase):
    def setUp(self) -> None:
        server.app.config.update(TESTING=True)
        with server.RATE_LIMIT_LOCK:
            server.RATE_LIMIT_STORE.clear()
        self.client = server.app.test_client()

    def tearDown(self) -> None:
        with server.RATE_LIMIT_LOCK:
            server.RATE_LIMIT_STORE.clear()

    def assert_no_store_headers(self, response) -> None:
        self.assertEqual(response.headers.get("Cache-Control"), "no-store")
        self.assertEqual(response.headers.get("Pragma"), "no-cache")
        self.assertEqual(response.headers.get("Expires"), "0")

    def assert_station_telemetry(self, station_id: str, expected_label: str, wind_speed: float) -> None:
        csv_text = make_csv(
            station_id,
            [{"event_timestamp_utc": "2026-12-01T12:00:00Z", "wind_speed": wind_speed}],
        )
        fetcher = StubFetcher({fixture_url(station_id, "2026-12-01"): (csv_text, FIXTURE_HEADERS)})
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=telemetry_params(station_id))
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["metadata"]["station"], station_id)
        self.assertEqual(payload["metadata"]["station_label"], expected_label)
        self.assertEqual(payload["metadata"]["source_mode"], "live-s3")
        self.assertEqual(payload["metadata"]["row_count"], 1)
        self.assertEqual(payload["rows"][0]["thing_name"], station_id)
        self.assertEqual(payload["rows"][0]["station_label"], expected_label)
        self.assertEqual(payload["latest"]["WindSpeed"], wind_speed)
        self.assertEqual(fetcher.calls, [fixture_url(station_id, "2026-12-01")])
        self.assert_no_store_headers(response)


class StaticAndHealthTests(FlaskAppTestCase):
    def test_static_routes_load(self) -> None:
        static_files = {
            "/": "index.html",
            "/index.html": "index.html",
            "/app.js": "app.js",
            "/styles.css": "styles.css",
            "/image.png": "image.png",
        }
        for route, filename in static_files.items():
            with self.subTest(route=route):
                response = self.client.get(route)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.data, (server.BASE_DIR / filename).read_bytes())
                self.assert_no_store_headers(response)
                content_type = response.headers.get("Content-Type", "").lower()
                if filename == "index.html":
                    self.assertTrue(content_type.startswith("text/html"))
                elif filename == "app.js":
                    self.assertIn("javascript", content_type)
                elif filename == "styles.css":
                    self.assertTrue(content_type.startswith("text/css"))
                elif filename == "image.png":
                    self.assertEqual(content_type, "image/png")
                response.close()

    def test_root_serves_dashboard(self) -> None:
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, (server.BASE_DIR / "index.html").read_bytes())
        self.assertIn("<html", response.get_data(as_text=True).lower())
        self.assertTrue(response.headers.get("Content-Type", "").lower().startswith("text/html"))
        self.assert_no_store_headers(response)
        response.close()

    def test_health_endpoint_response_and_headers(self) -> None:
        with patch.object(server, "fetch_live_csv_text", side_effect=AssertionError("health must not fetch S3")):
            response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(set(payload), {"status", "generated_at_utc"})
        self.assertEqual(payload["status"], "ok")
        self.assertIsInstance(payload["generated_at_utc"], str)
        self.assertTrue(payload["generated_at_utc"].endswith("Z"))
        datetime.fromisoformat(payload["generated_at_utc"].replace("Z", "+00:00"))
        content_type = response.headers.get("Content-Type", "").lower()
        self.assertIn("application/json", content_type)
        self.assertIn("charset=utf-8", content_type)
        self.assert_no_store_headers(response)


class TelemetryTests(FlaskAppTestCase):
    def test_telemetry_research_meadow_station(self) -> None:
        self.assert_station_telemetry(STATION_001, "Research Meadow", 5.5)

    def test_telemetry_billy_barr_station(self) -> None:
        self.assert_station_telemetry(STATION_002, "billy barr", 8.25)

    def test_utc_midnight_crossing(self) -> None:
        fixtures = {
            **basic_fixture(
                STATION_001,
                "2026-12-01",
                [
                    {"event_timestamp_utc": "2026-12-01T23:40:00Z", "wind_speed": 1.0},
                    {"event_timestamp_utc": "2026-12-01T23:55:00Z", "wind_speed": 2.0},
                ],
            ),
            **basic_fixture(
                STATION_001,
                "2026-12-02",
                [
                    {"event_timestamp_utc": "2026-12-02T00:05:00Z", "wind_speed": 3.0},
                    {"event_timestamp_utc": "2026-12-02T00:20:00Z", "wind_speed": 4.0},
                ],
            ),
        }
        fetcher = StubFetcher(fixtures)
        params = telemetry_params(STATION_001, "2026-12-01T23:50:00Z", "2026-12-02T00:10:00Z")
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(
            fetcher.calls,
            [fixture_url(STATION_001, "2026-12-01"), fixture_url(STATION_001, "2026-12-02")],
        )
        self.assertEqual(payload["metadata"]["requested_day_count"], 2)
        self.assertEqual(payload["metadata"]["requested_start_timestamp_utc"], "2026-12-01T23:50:00Z")
        self.assertEqual(payload["metadata"]["requested_end_timestamp_utc"], "2026-12-02T00:10:00Z")
        self.assertEqual(
            [row["event_timestamp_utc"] for row in payload["rows"]],
            ["2026-12-01T23:55:00Z", "2026-12-02T00:05:00Z"],
        )
        self.assertEqual([row["derived"]["WindSpeed"] for row in payload["rows"]], [2.0, 3.0])
        self.assert_no_store_headers(response)

    def test_missing_measurements_sentinel_9999(self) -> None:
        fixtures = basic_fixture(
            STATION_001,
            "2026-12-01",
            [
                {
                    "event_timestamp_utc": "2026-12-01T12:00:00Z",
                    "wind_speed": -9999,
                    "temperature": -9999,
                    "wind_direction": 270.0,
                    "humidity": 55.0,
                }
            ],
        )
        fetcher = StubFetcher(fixtures)
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=telemetry_params())
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        row = payload["rows"][0]
        self.assertIsNone(row["derived"]["WindSpeed"])
        self.assertIsNone(row["derived"]["Temperature"])
        self.assertEqual(row["derived"]["WindDirection"], 270.0)
        self.assertEqual(row["derived"]["Humidity"], 55.0)
        self.assertIsNone(payload["latest"]["WindSpeed"])
        self.assertIsNone(payload["latest"]["Temperature"])
        self.assertNotIn("wind_speed", row["raw"])
        self.assertNotIn("temperature", row["raw"])
        self.assertEqual(row["raw"]["humidity"], 55.0)
        self.assertEqual(payload["metadata"]["row_count"], 1)

    def test_circular_averaging_across_north(self) -> None:
        fixtures = basic_fixture(
            STATION_001,
            "2026-12-01",
            [
                {
                    "event_timestamp_utc": "2026-12-01T00:01:00Z",
                    "wind_direction": 350.0,
                    "wind_speed": 6.0,
                },
                {
                    "event_timestamp_utc": "2026-12-01T00:04:00Z",
                    "wind_direction": 10.0,
                    "wind_speed": 8.0,
                },
            ],
        )
        fetcher = StubFetcher(fixtures)
        params = telemetry_params(
            STATION_001,
            "2026-12-01T00:00:00Z",
            "2026-12-01T00:10:00Z",
            resolution="5m",
        )
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["metadata"]["requested_resolution"], "5m")
        self.assertEqual(payload["metadata"]["applied_resolution"], "5m")
        self.assertFalse(payload["metadata"]["resolution_auto_coarsened"])
        self.assertEqual(len(payload["rows"]), 1)
        row = payload["rows"][0]
        direction = row["derived"]["WindDirection"]
        self.assertIsInstance(direction, (int, float))
        self.assertLess(abs((direction + 180.0) % 360.0 - 180.0), 1e-4)
        self.assertEqual(row["derived"]["WindSpeed"], 7.0)

    def test_missing_daily_csv_objects(self) -> None:
        present_fixtures = basic_fixture(
            STATION_001,
            "2026-12-01",
            [{"event_timestamp_utc": "2026-12-01T12:00:00Z"}],
        )
        fetcher = StubFetcher(present_fixtures)
        params = telemetry_params(STATION_001, "2026-12-01T00:00:00Z", "2026-12-02T23:59:59Z")
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["metadata"]["source_mode"], "live-s3")
        self.assertEqual(len(payload["rows"]), 1)
        source_by_day = {
            entry["requested_day_utc"]: entry for entry in payload["metadata"]["source_files"]
        }
        self.assertFalse(source_by_day["2026-12-01"]["missing"])
        self.assertTrue(source_by_day["2026-12-02"]["missing"])
        self.assertEqual(source_by_day["2026-12-02"]["missing_reason"], "not-found")
        self.assertIn(
            "No daily telemetry file was found for Research Meadow on 2026-12-02.",
            payload["metadata"]["warnings"],
        )

        missing_fetcher = StubFetcher({})
        with patch.object(server, "fetch_live_csv_text", new=missing_fetcher):
            missing_response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(missing_response.status_code, 200)
        missing_payload = missing_response.get_json()
        self.assertEqual(missing_payload["metadata"]["source_mode"], "unavailable")
        self.assertEqual(missing_payload["rows"], [])
        self.assertTrue(all(entry["missing"] for entry in missing_payload["metadata"]["source_files"]))
        self.assertIn(
            "Research Meadow is missing 2 daily telemetry file(s) in the selected window, "
            "from 2026-12-01 through 2026-12-02.",
            missing_payload["metadata"]["warnings"],
        )

    def test_generic_upstream_retrieval_failure(self) -> None:
        day_one_url = fixture_url(STATION_001, "2026-12-01")
        day_two_url = fixture_url(STATION_001, "2026-12-02")
        fetcher = StubFetcher(
            {
                day_one_url: URLError("simulated upstream failure"),
                day_two_url: HTTPError(day_two_url, 503, "Service Unavailable", hdrs=None, fp=None),
            }
        )
        params = telemetry_params(STATION_001, "2026-12-01T00:00:00Z", "2026-12-02T23:59:59Z")
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["metadata"]["source_mode"], "unavailable")
        self.assertEqual(payload["rows"], [])
        self.assertEqual(len(payload["metadata"]["source_files"]), 2)
        for entry in payload["metadata"]["source_files"]:
            self.assertTrue(entry["missing"])
            self.assertEqual(entry["missing_reason"], "error")
            self.assertIn("error", entry)
            self.assertIsInstance(entry["error"], str)
        warnings = payload["metadata"]["warnings"]
        self.assertTrue(any("Live fetch failed for Research Meadow on 2026-12-01" in warning for warning in warnings))
        self.assertTrue(any("Live fetch failed for Research Meadow on 2026-12-02" in warning for warning in warnings))
        self.assert_no_store_headers(response)


class ContractAndWindroseTests(FlaskAppTestCase):
    EXPECTED_METRIC_KEYS = {
        "SW_Downwelling",
        "SW_Upwelling",
        "Albedo",
        "NetShortwaveRadiation",
        "LW_Downwelling",
        "LW_Upwelling",
        "NetLongwaveRadiation",
        "NetRadiation",
        "Temperature",
        "Humidity",
        "Pressure",
        "SnowDepth",
        "InclineX",
        "InclineY",
        "WindSpeed",
        "WindDirection",
    }

    def contract_fixture(self) -> StubFetcher:
        fixtures = basic_fixture(
            STATION_001,
            "2026-12-01",
            [
                {
                    "event_timestamp_utc": "2026-12-01T12:00:00Z",
                    "wind_speed": 7.25,
                    "wind_direction": 270.0,
                }
            ],
        )
        return StubFetcher(fixtures)

    def test_frontend_json_contract_top_level_sections(self) -> None:
        fetcher = self.contract_fixture()
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=telemetry_params())
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(set(payload), {"metadata", "profile", "metrics", "latest", "rows"})

        metadata = payload["metadata"]
        expected_metadata_keys = {
            "generated_at_utc",
            "environment",
            "station",
            "station_label",
            "source_mode",
            "row_count",
            "raw_row_count",
            "returned_row_count",
            "latest_event_timestamp_utc",
            "latest_ingest_timestamp_utc",
            "requested_start_timestamp_utc",
            "requested_end_timestamp_utc",
            "requested_day_count",
            "requested_window_duration_seconds",
            "range_preset",
            "requested_resolution",
            "minimum_resolution",
            "applied_resolution",
            "resolution_auto_coarsened",
            "source_files",
            "available_stations",
            "warnings",
        }
        self.assertTrue(expected_metadata_keys.issubset(metadata))
        self.assertNotIn("poll_interval_seconds", metadata)
        self.assertTrue(metadata["generated_at_utc"].endswith("Z"))
        self.assertEqual(metadata["environment"], "prod")
        self.assertEqual(metadata["station"], STATION_001)
        self.assertIsInstance(metadata["station_label"], str)
        self.assertIn(metadata["source_mode"], {"live-s3", "partial-live", "unavailable"})
        for key in (
            "row_count",
            "raw_row_count",
            "returned_row_count",
            "requested_day_count",
            "requested_window_duration_seconds",
        ):
            self.assertIsInstance(metadata[key], int)
            self.assertNotIsInstance(metadata[key], bool)
        self.assertIsInstance(metadata["latest_event_timestamp_utc"], str)
        self.assertIsInstance(metadata["latest_ingest_timestamp_utc"], str)
        self.assertEqual(metadata["requested_start_timestamp_utc"], "2026-12-01T00:00:00Z")
        self.assertEqual(metadata["requested_end_timestamp_utc"], "2026-12-01T23:59:59Z")
        for key in ("range_preset", "requested_resolution", "minimum_resolution", "applied_resolution"):
            self.assertIsInstance(metadata[key], str)
        self.assertIsInstance(metadata["resolution_auto_coarsened"], bool)
        for key in ("source_files", "available_stations", "warnings"):
            self.assertIsInstance(metadata[key], list)
        self.assertTrue(all(isinstance(warning, str) for warning in metadata["warnings"]))
        self.assertEqual(len(metadata["source_files"]), 1)
        source = metadata["source_files"][0]
        for key in (
            "name",
            "missing",
            "source_kind",
            "row_count",
            "modified_at_utc",
            "station_id",
            "requested_day_utc",
        ):
            self.assertIn(key, source)
        self.assertNotIn("source_url", source)
        self.assertNotIn("etag", source)
        self.assertIsInstance(source["missing"], bool)
        self.assertIsInstance(source["row_count"], int)
        self.assertTrue(
            any(
                station["id"] == STATION_001 and station["label"] == "Research Meadow"
                for station in metadata["available_stations"]
            )
        )

        profile = payload["profile"]
        self.assertEqual(set(profile), {"profile_id", "display_name", "description", "assumptions"})
        self.assertIsInstance(profile["profile_id"], str)
        self.assertIsInstance(profile["display_name"], str)
        self.assertIsInstance(profile["description"], str)
        self.assertIsInstance(profile["assumptions"], list)
        self.assertTrue(all(isinstance(item, str) for item in profile["assumptions"]))

        metrics = payload["metrics"]
        self.assertEqual({metric["key"] for metric in metrics}, self.EXPECTED_METRIC_KEYS)
        for metric in metrics:
            self.assertEqual(set(metric), {"key", "label", "unit", "category", "source_fields", "notes"})
            for key in ("key", "label", "unit", "category", "notes"):
                self.assertIsInstance(metric[key], str)
            self.assertIsInstance(metric["source_fields"], list)

        latest = payload["latest"]
        self.assertEqual(set(latest), self.EXPECTED_METRIC_KEYS)
        for value in latest.values():
            self.assertTrue(value is None or isinstance(value, (int, float)))
            self.assertNotIsInstance(value, bool)
        self.assertEqual(latest["WindSpeed"], 7.25)

    def test_frontend_json_contract_row_fields_and_types(self) -> None:
        fetcher = self.contract_fixture()
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=telemetry_params())
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        rows = payload["rows"]
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(
            set(row),
            {
                "event_timestamp_utc",
                "ingest_timestamp_utc",
                "rtc_timestamp_utc",
                "environment",
                "thing_name",
                "station_label",
                "source_file",
                "derived",
                "raw",
                "sources",
            },
        )
        self.assertEqual(row["event_timestamp_utc"], "2026-12-01T12:00:00Z")
        self.assertIsInstance(row["ingest_timestamp_utc"], str)
        self.assertEqual(row["environment"], "prod")
        self.assertEqual(row["thing_name"], STATION_001)
        self.assertEqual(row["station_label"], "Research Meadow")
        self.assertIsInstance(row["source_file"], str)
        self.assertEqual(set(row["derived"]), self.EXPECTED_METRIC_KEYS)
        for value in row["derived"].values():
            self.assertTrue(value is None or isinstance(value, (int, float)))
            self.assertNotIsInstance(value, bool)
        self.assertIsInstance(row["raw"], dict)
        self.assertEqual(set(row["sources"]), self.EXPECTED_METRIC_KEYS)
        for source_key in row["sources"].values():
            self.assertTrue(source_key is None or isinstance(source_key, str))
        self.assertEqual(row["raw"]["wind_speed"], 7.25)
        self.assertEqual(row["derived"]["WindSpeed"], 7.25)
        self.assertEqual(row["sources"]["WindSpeed"], "wind_speed")
        content_type = response.headers.get("Content-Type", "").lower()
        self.assertIn("application/json", content_type)
        self.assertIn("charset=utf-8", content_type)
        self.assert_no_store_headers(response)
        json.dumps(payload)

    def test_wind_speed_preserved_in_mph(self) -> None:
        fetcher = self.contract_fixture()
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=telemetry_params())
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        wind_metric = next(metric for metric in payload["metrics"] if metric["key"] == "WindSpeed")
        self.assertEqual(wind_metric["unit"], "mph")
        self.assertEqual(payload["rows"][0]["raw"]["wind_speed"], 7.25)
        self.assertEqual(payload["rows"][0]["derived"]["WindSpeed"], 7.25)
        self.assertEqual(payload["latest"]["WindSpeed"], 7.25)

    def test_windrose_png_response_and_content_type(self) -> None:
        fixtures = basic_fixture(
            STATION_001,
            "2026-12-01",
            [
                {
                    "event_timestamp_utc": "2026-12-01T12:00:00Z",
                    "wind_direction": 270.0,
                    "wind_speed": 5.5,
                }
            ],
        )
        fetcher = StubFetcher(fixtures)
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "generate_windrose_png", wraps=server.generate_windrose_png
        ) as generator:
            response = self.client.get("/api/windrose", query_string=telemetry_params())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers.get("Content-Type"), "image/png")
        self.assertTrue(response.data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertGreater(len(response.data), 100)
        self.assert_no_store_headers(response)
        generator.assert_called_once_with([270.0], [5.5])

    def test_windrose_empty_data_response(self) -> None:
        fixtures = basic_fixture(
            STATION_001,
            "2026-12-01",
            [
                {
                    "event_timestamp_utc": "2026-12-01T12:00:00Z",
                    "wind_direction": -9999,
                    "wind_speed": -9999,
                }
            ],
        )
        fetcher = StubFetcher(fixtures)
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "generate_windrose_png", side_effect=AssertionError("wind rose must not render without data")
        ):
            response = self.client.get("/api/windrose", query_string=telemetry_params())
        self.assertEqual(response.status_code, 422)
        self.assertEqual(
            response.get_json(),
            {"error": "No valid wind rows were available to generate a wind rose for the selected filters."},
        )
        content_type = response.headers.get("Content-Type", "").lower()
        self.assertIn("application/json", content_type)
        self.assert_no_store_headers(response)


class RateLimitAndMethodTests(FlaskAppTestCase):
    def test_telemetry_rate_limit_enforcement_and_retry_after(self) -> None:
        csv_text = make_csv(STATION_001, [])
        fetcher = StubFetcher({fixture_url(STATION_001, "2026-12-01"): (csv_text, FIXTURE_HEADERS)})
        params = telemetry_params()
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "TELEMETRY_RATE_LIMIT", 2
        ):
            responses = [self.client.get("/api/telemetry", query_string=params) for _ in range(3)]
        first, second, third = responses
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(third.status_code, 429)
        self.assertEqual(
            third.get_json(),
            {"error": "Rate limit exceeded. Please wait a moment before requesting another large telemetry view."},
        )
        retry_after = third.headers.get("Retry-After")
        self.assertIsNotNone(retry_after)
        self.assertGreaterEqual(int(retry_after), 1)
        self.assertLessEqual(int(retry_after), server.RATE_LIMIT_WINDOW_SECONDS)
        self.assert_no_store_headers(third)
        self.assertEqual(len(fetcher.calls), 2)
        self.assertIn("telemetry:127.0.0.1", server.RATE_LIMIT_STORE)

    def test_app_rate_limit_can_be_disabled_for_proxied_deployments(self) -> None:
        csv_text = make_csv(STATION_001, [])
        fetcher = StubFetcher({fixture_url(STATION_001, "2026-12-01"): (csv_text, FIXTURE_HEADERS)})
        params = telemetry_params()
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "TELEMETRY_RATE_LIMIT", 1
        ), patch.object(server, "APP_RATE_LIMIT_ENABLED", False):
            responses = [self.client.get("/api/telemetry", query_string=params) for _ in range(3)]
        self.assertEqual([response.status_code for response in responses], [200, 200, 200])
        self.assertEqual(len(fetcher.calls), 3)
        self.assertEqual(server.RATE_LIMIT_STORE, {})

    def test_windrose_rate_limit_enforcement_and_retry_after(self) -> None:
        csv_text = make_csv(
            STATION_001,
            [
                {
                    "event_timestamp_utc": "2026-12-01T12:00:00Z",
                    "wind_speed": -9999,
                    "wind_direction": -9999,
                }
            ],
        )
        fetcher = StubFetcher({fixture_url(STATION_001, "2026-12-01"): (csv_text, FIXTURE_HEADERS)})
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "WINDROSE_RATE_LIMIT", 1
        ):
            first = self.client.get("/api/windrose", query_string=telemetry_params())
            second = self.client.get("/api/windrose", query_string=telemetry_params())
        self.assertEqual(first.status_code, 422)
        self.assertEqual(second.status_code, 429)
        self.assertEqual(
            second.get_json(),
            {"error": "Rate limit exceeded. Please wait a moment before requesting another large telemetry view."},
        )
        retry_after = second.headers.get("Retry-After")
        self.assertIsNotNone(retry_after)
        self.assertGreaterEqual(int(retry_after), 1)
        self.assertLessEqual(int(retry_after), server.RATE_LIMIT_WINDOW_SECONDS)
        self.assert_no_store_headers(second)
        self.assertEqual(len(fetcher.calls), 1)
        self.assertIn("windrose:127.0.0.1", server.RATE_LIMIT_STORE)

    def test_unsupported_write_methods_rejected(self) -> None:
        paths = [
            "/",
            "/index.html",
            "/app.js",
            "/styles.css",
            "/image.png",
            "/api/telemetry",
            "/api/windrose",
            "/api/health",
        ]
        with patch.object(
            server, "fetch_live_csv_text", side_effect=AssertionError("write methods must not fetch S3")
        ), patch.object(
            server, "generate_windrose_png", side_effect=AssertionError("write methods must not render")
        ):
            for path in paths:
                for method in ("post", "put", "delete", "patch"):
                    with self.subTest(method=method, path=path):
                        response = getattr(self.client, method)(path)
                        self.assertEqual(response.status_code, 405)
                        self.assertIn("GET", response.headers.get("Allow", ""))
                        self.assert_no_store_headers(response)


class SecurityAndQueryParameterTests(FlaskAppTestCase):
    def test_private_files_and_unknown_routes_inaccessible(self) -> None:
        private_paths = [
            "/server.py",
            "/check_rose.py",
            "/check-dashboard.cjs",
            "/check_flask.py",
            "/README.md",
            "/REVIEW.md",
            "/PROJECT_CONTEXT.md",
            "/CHANGELOG.md",
            "/DeepSeek-public-demo.md",
            "/Dockerfile",
            "/compose.yaml",
            "/requirements.txt",
            "/.gitignore",
            "/.dockerignore",
            "/.git/config",
            "/.git/HEAD",
            "/static/index.html",
            "/static/app.js",
            "/api/unknown",
            "/unknown",
            "/docs",
            "/..%2FREADME.md",
        ]
        private_markers = ("def build_payload", "matplotlib==", "# RMBL Live Weather", "Flask==")
        for path in private_paths:
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertIn(response.status_code, (400, 404))
                body = response.get_data(as_text=True)
                for marker in private_markers:
                    self.assertNotIn(marker, body)

    def test_chart_average_alias_and_resolution_precedence(self) -> None:
        fixtures = basic_fixture(
            STATION_001,
            "2026-12-01",
            [{"event_timestamp_utc": "2026-12-01T12:00:00Z"}],
        )
        fetcher = StubFetcher(fixtures)
        params = telemetry_params(STATION_001, "2026-12-01T00:00:00Z", "2026-12-01T23:59:59Z")
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            alias_response = self.client.get(
                "/api/telemetry", query_string={**params, "chartAverage": "5m"}
            )
            explicit_response = self.client.get(
                "/api/telemetry", query_string={**params, "chartAverage": "5m", "resolution": "15m"}
            )
        self.assertEqual(alias_response.status_code, 200)
        alias_metadata = alias_response.get_json()["metadata"]
        self.assertEqual(alias_metadata["requested_resolution"], "5m")
        self.assertEqual(alias_metadata["applied_resolution"], "5m")
        self.assertFalse(alias_metadata["resolution_auto_coarsened"])
        self.assertEqual(explicit_response.status_code, 200)
        explicit_metadata = explicit_response.get_json()["metadata"]
        self.assertEqual(explicit_metadata["requested_resolution"], "15m")
        self.assertEqual(explicit_metadata["applied_resolution"], "15m")
        self.assertFalse(explicit_metadata["resolution_auto_coarsened"])
        self.assertEqual(len(fetcher.calls), 2)

    def test_obsolete_year_to_date_range_and_station_all_rejection(self) -> None:
        with patch.object(
            server,
            "fetch_live_csv_text",
            side_effect=AssertionError("rejected range and station values must not fetch"),
        ) as rejected_fetch:
            for params in (
                {"station": STATION_001, "range": "all"},
                {
                    "station": STATION_001,
                    "range": "all",
                    "start": "2026-01-01T00:00:00Z",
                    "end": "2026-01-08T00:00:00Z",
                },
                {"station": "all", "range": "90d"},
            ):
                with self.subTest(params=params):
                    response = self.client.get("/api/telemetry", query_string=params)
                    self.assertEqual(response.status_code, 400)
                    self.assertIn("error", response.get_json())
        self.assertEqual(rejected_fetch.call_count, 0)

    def test_default_query_parameters_preserved(self) -> None:
        default_station = server.DEFAULT_STATION
        default_environment = server.DEFAULT_ENVIRONMENT
        fixtures = basic_fixture(
            default_station,
            "2026-12-01",
            [{"event_timestamp_utc": "2026-12-01T12:00:00Z"}],
            environment=default_environment,
        )
        fetcher = StubFetcher(fixtures)
        params = {"start": "2026-12-01T00:00:00Z", "end": "2026-12-01T23:59:59Z"}
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        metadata = response.get_json()["metadata"]
        self.assertEqual(metadata["station"], default_station)
        self.assertEqual(metadata["station_label"], server.station_label(default_station))
        self.assertEqual(metadata["environment"], default_environment)
        self.assertEqual(metadata["range_preset"], "24h")
        self.assertEqual(metadata["requested_resolution"], "raw")
        self.assertEqual(fetcher.calls, [fixture_url(default_station, "2026-12-01", default_environment)])

    def test_untrusted_forwarding_headers_ignored(self) -> None:
        csv_text = make_csv(STATION_001, [])
        fetcher = StubFetcher({fixture_url(STATION_001, "2026-12-01"): (csv_text, FIXTURE_HEADERS)})
        params = telemetry_params()
        headers_first = {"X-Forwarded-For": "203.0.113.10", "X-Real-IP": "198.51.100.9"}
        headers_second = {"X-Forwarded-For": "203.0.113.99", "X-Real-IP": "198.51.100.77"}
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "TELEMETRY_RATE_LIMIT", 1
        ):
            first = self.client.get(
                "/api/telemetry",
                query_string=params,
                headers=headers_first,
                environ_overrides={"REMOTE_ADDR": "192.0.2.50"},
            )
            second = self.client.get(
                "/api/telemetry",
                query_string=params,
                headers=headers_second,
                environ_overrides={"REMOTE_ADDR": "192.0.2.50"},
            )
            third = self.client.get(
                "/api/telemetry",
                query_string=params,
                headers=headers_first,
                environ_overrides={"REMOTE_ADDR": "192.0.2.51"},
            )
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 429)
        self.assertEqual(third.status_code, 200)
        self.assertEqual(len(fetcher.calls), 2)
        self.assertIn("telemetry:192.0.2.50", server.RATE_LIMIT_STORE)
        self.assertIn("telemetry:192.0.2.51", server.RATE_LIMIT_STORE)
        for key in server.RATE_LIMIT_STORE:
            for forwarded_ip in ("203.0.113.10", "203.0.113.99", "198.51.100.9", "198.51.100.77"):
                self.assertNotIn(forwarded_ip, key)
        self.assertIsNotNone(second.headers.get("Retry-After"))
        self.assert_no_store_headers(second)


class WorkloadBoundsTests(FlaskAppTestCase):
    def test_rejected_requests_perform_zero_fetches(self) -> None:
        rejected_queries = [
            "station=all&range=24h",
            "station=rut241-station-999&range=24h",
            "station=rut241-station-001&environment=dev&range=24h",
            "station=rut241-station-001&range=bogus",
            "station=rut241-station-001&range=24h&resolution=bogus",
            "station=rut241-station-001&range=24h&timezone=Not/AZone",
            "station=rut241-station-001&range=24h&unexpected=1",
            "station=rut241-station-001&range=24h&_=%ZZ",
            "station=rut241-station-001&range=24h&_=%FF",
            "station=rut241-station-001&station=rut241-station-002&range=24h",
            "range=24h&resolution=raw&resolution=5m",
            "range=custom&start=2026-01-01T00:00:00&end=2026-01-02T00:00:00Z",
            "range=custom&start=2026-01-02T00:00:00Z&end=2026-01-01T00:00:00Z",
            "range=custom&start=2026-01-01T00:00:00Z",
            "range=custom&timezone=America/Denver&start=2026-01-01T07:00:00Z&end=2026-02-01T06:59:59Z",
            "range=custom&timezone=America/Denver&start=2024-01-01T07:00:00Z&end=2025-01-01T06:59:59Z",
            "range=6h&start=2026-01-01T00:00:00Z&end=2026-01-08T00:00:00Z",
            "range=24h&start=2026-01-01T00:00:00Z&end=2026-01-08T00:00:00Z",
            "range=all",
            "range=all&start=2026-01-01T00:00:00Z&end=2026-01-08T00:00:00Z",
            "range=90d&start=2025-01-01T00:00:00Z&end=2025-04-01T00:00:00Z",
            "range=90d&start=2026-01-01T00:00:00Z",
            "range=90d&start=2026-01-01T00:00:00Z&end=2026-01-08T00:00:00Z",
        ]
        with patch.object(
            server,
            "fetch_live_csv_text",
            side_effect=AssertionError("rejected requests must not perform upstream fetches"),
        ) as fetch:
            for query in rejected_queries:
                with self.subTest(query=query):
                    response = self.client.get(f"/api/telemetry?{query}")
                    self.assertEqual(response.status_code, 400)
                    self.assertIn("error", response.get_json())
            self.assertEqual(fetch.call_count, 0)

    def test_custom_thirty_local_days_spans_thirty_one_utc_objects(self) -> None:
        fetcher = StubFetcher({})
        params = {
            "station": STATION_001,
            "range": "custom",
            "timezone": "America/Denver",
            "start": "2026-01-01T07:00:00Z",
            "end": "2026-01-31T06:59:59Z",
        }
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        metadata = response.get_json()["metadata"]
        self.assertEqual(metadata["requested_day_count"], 31)
        self.assertEqual(metadata["requested_start_timestamp_utc"], "2026-01-01T07:00:00Z")
        self.assertEqual(metadata["requested_end_timestamp_utc"], "2026-01-31T06:59:59Z")
        self.assertEqual(len(fetcher.calls), 31)
        self.assertEqual(
            {url.rsplit("/", 1)[-1] for url in fetcher.calls},
            {f"telemetry_2026-01-{day:02d}.csv" for day in range(1, 32)},
        )

    def test_thirty_day_preset_spans_thirty_one_utc_files(self) -> None:
        fetcher = StubFetcher({})
        fixed_now = datetime(2026, 1, 31, 12, 0, 0, tzinfo=timezone.utc)
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "utc_now", return_value=fixed_now
        ):
            response = self.client.get(
                "/api/telemetry",
                query_string={
                    "station": STATION_001,
                    "range": "30d",
                    "resolution": "raw",
                },
            )
        self.assertEqual(response.status_code, 200)
        metadata = response.get_json()["metadata"]
        self.assertEqual(metadata["requested_start_timestamp_utc"], "2026-01-01T12:00:00Z")
        self.assertEqual(metadata["requested_end_timestamp_utc"], "2026-01-31T12:00:00Z")
        self.assertEqual(metadata["requested_day_count"], 31)
        self.assertEqual(metadata["minimum_resolution"], "1h")
        self.assertEqual(metadata["applied_resolution"], "1h")
        self.assertEqual(len(fetcher.calls), 31)
        self.assertEqual(
            {url.rsplit("/", 1)[-1] for url in fetcher.calls},
            {f"telemetry_2026-01-{day:02d}.csv" for day in range(1, 32)},
        )

    def test_seven_day_dst_window_uses_local_midnight_bounds(self) -> None:
        fetcher = StubFetcher({})
        params = {
            "station": STATION_001,
            "range": "custom",
            "timezone": "America/Denver",
            "start": "2026-03-07T07:00:00Z",
            "end": "2026-03-14T05:59:59Z",
            "resolution": "raw",
        }
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        metadata = response.get_json()["metadata"]
        self.assertEqual(metadata["requested_start_timestamp_utc"], "2026-03-07T07:00:00Z")
        self.assertEqual(metadata["requested_end_timestamp_utc"], "2026-03-14T05:59:59Z")
        self.assertEqual(metadata["requested_day_count"], 8)
        self.assertEqual(metadata["minimum_resolution"], "15m")
        self.assertEqual(metadata["applied_resolution"], "15m")
        self.assertTrue(metadata["resolution_auto_coarsened"])
        self.assertEqual(len(fetcher.calls), 8)

    def test_custom_thirty_days_crossing_spring_dst(self) -> None:
        fetcher = StubFetcher({})
        params = {
            "station": STATION_001,
            "range": "custom",
            "timezone": "America/Denver",
            "start": "2026-03-07T07:00:00Z",
            "end": "2026-04-06T05:59:59Z",
        }
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        metadata = response.get_json()["metadata"]
        self.assertEqual(metadata["requested_day_count"], 31)
        self.assertEqual(metadata["minimum_resolution"], "1h")
        self.assertEqual(len(fetcher.calls), 31)

    def test_custom_thirty_days_crossing_autumn_dst(self) -> None:
        fetcher = StubFetcher({})
        params = {
            "station": STATION_001,
            "range": "custom",
            "timezone": "America/Denver",
            "start": "2026-10-25T06:00:00Z",
            "end": "2026-11-24T06:59:59Z",
        }
        with patch.object(server, "fetch_live_csv_text", new=fetcher):
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 200)
        metadata = response.get_json()["metadata"]
        self.assertEqual(metadata["requested_day_count"], 31)
        self.assertEqual(metadata["minimum_resolution"], "3h")
        self.assertEqual(len(fetcher.calls), 31)

    def test_custom_thirty_one_local_days_rejected_with_zero_fetches(self) -> None:
        params = {
            "station": STATION_001,
            "range": "custom",
            "timezone": "America/Denver",
            "start": "2026-01-01T07:00:00Z",
            "end": "2026-02-01T06:59:59Z",
        }
        with patch.object(
            server,
            "fetch_live_csv_text",
            side_effect=AssertionError("31-day custom range must be rejected before fetching"),
        ) as fetch:
            response = self.client.get("/api/telemetry", query_string=params)
        self.assertEqual(response.status_code, 400)
        self.assertIn("30 local calendar days", response.get_json()["error"])
        self.assertEqual(fetch.call_count, 0)

    def test_ninety_day_preset_spans_ninety_one_utc_objects(self) -> None:
        fetcher = StubFetcher({})
        fixed_now = datetime(2026, 3, 31, 23, 59, 59, tzinfo=timezone.utc)
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "utc_now", return_value=fixed_now
        ):
            response = self.client.get(
                "/api/telemetry",
                query_string={
                    "station": STATION_001,
                    "range": "90d",
                    "timezone": "America/Denver",
                    "resolution": "raw",
                },
            )
        self.assertEqual(response.status_code, 200)
        metadata = response.get_json()["metadata"]
        self.assertEqual(metadata["range_preset"], "90d")
        self.assertEqual(metadata["requested_start_timestamp_utc"], "2025-12-31T23:59:59Z")
        self.assertEqual(metadata["requested_end_timestamp_utc"], "2026-03-31T23:59:59Z")
        self.assertEqual(metadata["requested_day_count"], 91)
        self.assertEqual(metadata["minimum_resolution"], "3h")
        self.assertEqual(metadata["applied_resolution"], "3h")
        self.assertTrue(metadata["resolution_auto_coarsened"])
        self.assertEqual(len(fetcher.calls), 91)
        expected_days = {
            (date(2025, 12, 31) + timedelta(days=offset)).isoformat()
            for offset in range(91)
        }
        self.assertEqual(
            {url.rsplit("/", 1)[-1] for url in fetcher.calls},
            {f"telemetry_{day}.csv" for day in expected_days},
        )


    def test_ninety_day_preset_rejects_historical_bounds_and_preserves_clock_skew(self) -> None:
        fixed_now = datetime(2026, 3, 31, 23, 59, 59, tzinfo=timezone.utc)
        with patch.object(
            server,
            "fetch_live_csv_text",
            side_effect=AssertionError("historical 90-day bounds must be rejected before fetching"),
        ) as rejected_fetch:
            rejected = self.client.get(
                "/api/telemetry",
                query_string={
                    "station": STATION_001,
                    "range": "90d",
                    "start": "2025-01-01T00:00:00Z",
                    "end": "2025-04-01T00:00:00Z",
                },
            )
        self.assertEqual(rejected.status_code, 400)
        self.assertIn("rolling 90-day window", rejected.get_json()["error"])
        self.assertEqual(rejected_fetch.call_count, 0)

        fetcher = StubFetcher({})
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "utc_now", return_value=fixed_now
        ):
            accepted = self.client.get(
                "/api/telemetry",
                query_string={
                    "station": STATION_001,
                    "range": "90d",
                    "start": "2026-01-01T00:00:44Z",
                    "end": "2026-04-01T00:00:44Z",
                },
            )
        self.assertEqual(accepted.status_code, 200)
        metadata = accepted.get_json()["metadata"]
        self.assertEqual(metadata["requested_start_timestamp_utc"], "2026-01-01T00:00:44Z")
        self.assertEqual(metadata["requested_end_timestamp_utc"], "2026-04-01T00:00:44Z")
        self.assertEqual(len(fetcher.calls), 91)

    def test_shorter_predefined_ranges_preserved(self) -> None:
        fixed_now = datetime(2026, 1, 31, 12, 0, 0, tzinfo=timezone.utc)
        expected = {
            "6h": (1, "raw", False),
            "24h": (2, "raw", False),
            "72h": (4, "5m", True),
            "7d": (8, "15m", True),
            "30d": (31, "1h", True),
        }
        for preset, (expected_days, minimum_resolution, auto_coarsened) in expected.items():
            with self.subTest(preset=preset):
                fetcher = StubFetcher({})
                with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
                    server, "utc_now", return_value=fixed_now
                ):
                    response = self.client.get(
                        "/api/telemetry",
                        query_string={
                            "station": STATION_001,
                            "range": preset,
                            "resolution": "raw",
                        },
                    )
                self.assertEqual(response.status_code, 200)
                metadata = response.get_json()["metadata"]
                self.assertEqual(metadata["range_preset"], preset)
                self.assertEqual(metadata["requested_day_count"], expected_days)
                self.assertEqual(metadata["minimum_resolution"], minimum_resolution)
                self.assertEqual(metadata["applied_resolution"], minimum_resolution)
                self.assertEqual(metadata["resolution_auto_coarsened"], auto_coarsened)
                self.assertEqual(len(fetcher.calls), expected_days)

    def test_range_fetch_ceiling_env_cannot_exceed_ninety_one(self) -> None:
        self.assertEqual(server.MAX_RANGE_FETCH_DAYS, 91)
        env = dict(os.environ)
        env["RMBL_MAX_RANGE_FETCH_DAYS"] = "367"
        completed = subprocess.run(
            [sys.executable, "-c", "import server; print(server.MAX_RANGE_FETCH_DAYS)"],
            capture_output=True,
            text=True,
            check=True,
            env=env,
            cwd=str(server.BASE_DIR),
        )
        self.assertEqual(completed.stdout.strip(), "91")

    def test_custom_366_day_selection_still_rejected(self) -> None:
        with patch.object(
            server,
            "fetch_live_csv_text",
            side_effect=AssertionError("366-day custom range must be rejected before fetching"),
        ) as custom_fetch:
            custom_response = self.client.get(
                "/api/telemetry",
                query_string={
                    "station": STATION_001,
                    "range": "custom",
                    "timezone": "America/Denver",
                    "start": "2024-01-01T07:00:00Z",
                    "end": "2025-01-01T06:59:59Z",
                },
            )
        self.assertEqual(custom_response.status_code, 400)
        self.assertIn("30 local calendar days", custom_response.get_json()["error"])
        self.assertEqual(custom_fetch.call_count, 0)

    def test_oversized_upstream_response_is_capped_and_sanitized(self) -> None:
        large_csv = make_csv(
            STATION_001,
            [
                {
                    "event_timestamp_utc": "2026-12-01T12:00:00Z",
                    "wind_speed": 5.0,
                }
            ],
        )
        fetcher = StubFetcher({fixture_url(STATION_001, "2026-12-01"): (large_csv, FIXTURE_HEADERS)})
        with patch.object(server, "fetch_live_csv_text", new=fetcher), patch.object(
            server, "MAX_DAILY_OBJECT_BYTES", 64
        ):
            response = self.client.get("/api/telemetry", query_string=telemetry_params())
        self.assertEqual(response.status_code, 200)
        body = response.get_data(as_text=True)
        payload = response.get_json()
        metadata = payload["metadata"]
        self.assertEqual(metadata["source_mode"], "unavailable")
        self.assertTrue(any("server size limit" in warning for warning in metadata["warnings"]))
        self.assertEqual(metadata["source_files"][0]["missing_reason"], "error")
        for marker in ("amazonaws", "rmbl-sensor-suite", "Traceback", "HTTPError", "fixture_url"):
            self.assertNotIn(marker, body)

    def test_delayed_upstream_response_stops_at_deadline(self) -> None:
        def slow_fetch(url: str) -> tuple[str, dict[str, str]]:
            time.sleep(0.3)
            return make_csv(STATION_001, []), FIXTURE_HEADERS

        with patch.object(server, "fetch_live_csv_text", new=slow_fetch), patch.object(
            server, "UPSTREAM_OBJECT_TIMEOUT_SECONDS", 0.05
        ), patch.object(server, "REQUEST_DEADLINE_SECONDS", 0.2):
            started = time.monotonic()
            response = self.client.get("/api/telemetry", query_string=telemetry_params())
            elapsed = time.monotonic() - started
        self.assertEqual(response.status_code, 200)
        self.assertLess(elapsed, 1.5)
        payload = response.get_json()
        metadata = payload["metadata"]
        self.assertEqual(metadata["source_mode"], "unavailable")
        self.assertTrue(
            any(
                "timed out" in warning or "time limit" in warning
                for warning in metadata["warnings"]
            )
        )
        body = response.get_data(as_text=True)
        for marker in ("amazonaws", "rmbl-sensor-suite", "Traceback", "slow_fetch"):
            self.assertNotIn(marker, body)


if __name__ == "__main__":
    unittest.main(verbosity=2)
