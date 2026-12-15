import math
from unittest.mock import patch
import matplotlib
matplotlib.use("Agg")
from windrose import WindroseAxes
import server

assert server.station_label("rut241-station-001") == "Research Meadow"
assert server.station_label("rut241-station-002") == "billy barr"
axes = WindroseAxes.from_ax()
with patch.object(WindroseAxes, "from_ax", return_value=axes):
    server.generate_windrose_png([315,315,45],[2,4,5])
# Matplotlib polar angles start east and increase counterclockwise.
bars = {}
for bar in axes.patches:
    if bar.get_height():
        angle = round(math.degrees(bar.get_x()+bar.get_width()/2)) % 360
        bars[angle] = bars.get(angle,0) + bar.get_height()
assert set(bars) == {135,45}
assert math.isclose(bars[135], 200/3) and math.isclose(bars[45],100/3)
assert axes.get_xticklabels()[3].get_text() == "N-W"

assert axes.get_legend().get_title().get_text() == "mph"
wind = next(m for m in server.METRIC_DEFINITIONS if m["key"] == "WindSpeed")
assert wind["unit"] == "mph"
csv = "environment,thing_name,event_timestamp_utc,wind_speed,wind_direction\nprod,rut241-station-001,2026-12-01T12:00:00Z,12.5,315\n"
start = server.parse_iso_timestamp("2026-12-01T00:00:00Z")
end = server.parse_iso_timestamp("2026-12-31T00:00:00Z")
with patch.object(server, "fetch_live_csv_text", return_value=(csv, {})) as fetch:
    payload = server.build_payload("prod", "rut241-station-001", start, end, range_name="30d")
    assert fetch.call_count == 31
    assert payload["rows"][0]["derived"]["WindSpeed"] == 12.5
