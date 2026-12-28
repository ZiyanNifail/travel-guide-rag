"""Malaysian train and bus timetables, for the route search: python -m app.transit

Reads the GTFS timetables that KTMB, Prasarana and BAS.MY publish on data.gov.my (https://developer.data.gov.my/realtime-api/gtfs-static,
CC BY 4.0), keeps only what a traveller asks about, and writes it to worker/public/transit: one file for all the railways and one
for the buses of each city. The Worker reads the files that a question needs. A feed that cannot be read keeps its last file.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import logging
import math
import re
import time
import zipfile
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx

from .http import request_with_retry

log = logging.getLogger("app.transit")
OUT = Path(__file__).resolve().parent.parent / "worker" / "public" / "transit"
API = "https://api.data.gov.my/gtfs-static/"
MIN_INTERVAL = 16  # data.gov.my allows 4 requests a minute
RAIL = "prasarana/?category=rapid-rail-kl"
KTMB = "ktmb/"
# The Ipoh and Seremban feeds list stops but no trips, so they cannot answer anything.
BUSES = {
    "Penang": ("Rapid Penang", ["prasarana/?category=rapid-bus-penang"]),
    "Kuala Lumpur": ("Rapid KL", ["prasarana/?category=rapid-bus-kl", "prasarana/?category=rapid-bus-mrtfeeder"]),
    "Kangar": ("BAS.MY", ["mybas-kangar/"]),
    "Alor Setar": ("BAS.MY", ["mybas-alor-setar/"]),
    "Kota Bharu": ("BAS.MY", ["mybas-kota-bharu/"]),
    "Kuala Terengganu": ("BAS.MY", ["mybas-kuala-terengganu/"]),
    "Malacca": ("BAS.MY", ["mybas-melaka/"]),
    "Johor Bahru": ("BAS.MY", ["mybas-johor/"]),
    "Kuching": ("BAS.MY", ["mybas-kuching/"]),
}
SAME_STATION = 0.6  # km between two platforms with one name
WALK = 0.45  # km between two stations that people walk between, such as KL Sentral and Muzium Negara
LONGEST_STOP = 120  # minutes. One "train" stands nine hours at Gemas: that is carriages being moved, not a trip
INTERCITY = {"ETS", "ERT", "SH", "ST"}  # the rest of KTMB's trains are commuter trains, which run all day

_SPONSOR = re.compile(r"\s+-\s+.*$")
_CODE = re.compile(r"^(?:\(M\d\)|[A-Z]{1,4}\d+[A-Z]?)\s+(?=\S)")
_CAPITALS = {"KL", "KLCC", "PWTC", "UPM", "USJ", "SS", "CIQ", "JB", "UKM", "LRT", "MRT", "KTM", "BRT", "KLIA", "KLIA2", "UITM", "IOI",
             "BK5", "MITC", "AEON", "KSL", "MBKT", "UM", "PPUM", "TTDI", "SK", "SMK", "II", "III", "TUDM", "BM", "TRX", "UOB"}
_SHORT = {"BDR": "Bandar", "KG": "Kampung", "JLN": "Jalan", "PEL": "Pelabuhan", "SEL": "Selatan", "SG": "Sungai", "BKT": "Bukit",
          "TG": "Tanjung", "BLK": "Balik", "P": "Pulau", "STN": "Stesen", "TMN": "Taman"}
_NAMES = {"Pel Klang Sel": "Pelabuhan Klang", "Pelabuhan Klang Selatan": "Pelabuhan Klang", "Perhentian Midvalley": "Mid Valley",
          "Bandar Tasek Selatan": "Bandar Tasik Selatan", "Batu Kentomenn": "Batu Kentonmen", "Kentomen": "Kentonmen", "Krai": "Kuala Krai",
          "Sunu-Monash": "SunU-Monash", "USJ7": "USJ 7"}


@dataclass
class Feed:
    """One timetable: a table of rows for each file in the zip."""
    tables: dict[str, list[dict[str, str]]]

    def rows(self, name: str) -> list[dict[str, str]]:
        return self.tables.get(name, [])


def read_feed(content: bytes) -> Feed:
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        return Feed({name.removesuffix(".txt"): list(csv.DictReader(io.StringIO(archive.read(name).decode("utf-8-sig"))))
                     for name in archive.namelist() if name.endswith(".txt") and "/" not in name and name != "shapes.txt"})  # KTMB's zip also holds "__MACOSX/"


def nice(name: str) -> str:
    """ "BDR TASEK SELATAN" as people write it. A name in ordinary letters stays as it is."""
    name = " ".join(_CODE.sub("", " ".join(name.split())).split())
    if name.upper() == name:
        words = [_SHORT.get(w.strip("."), w) if i < len(name.split()) else w for i, w in enumerate(name.split())]
        name = " ".join(w if w in _CAPITALS or w != w.upper() else re.sub(r"[A-Z]+(?:'[A-Z]+)?", lambda m: m[0] if m[0] in _CAPITALS else m[0].capitalize(), w)
                        for w in words)
    return _NAMES.get(name, name)


def minutes(clock: str) -> int:
    """Minutes after midnight. Trips that run past midnight count on: 25:10 is 1510."""
    h, m, *_ = clock.strip().split(":")
    return int(h) * 60 + int(m)


def _day(text: str) -> date:
    return datetime.strptime(text, "%Y%m%d").replace(tzinfo=UTC).date()


def valid_until(feed: Feed) -> date:
    return max(_day(c["end_date"]) for c in feed.rows("calendar"))


def services(feed: Feed, today: date) -> dict[str, set[str]]:
    """The services that run on a typical Wednesday and Saturday: the next ones, or the last ones of a timetable that is over."""
    calendar = [c for c in feed.rows("calendar") if "HOLIDAY" not in c["service_id"].upper()]
    ends = max(_day(c["end_date"]) for c in calendar)
    found = {}
    for label, weekday, column in (("weekday", 2, "wednesday"), ("weekend", 5, "saturday")):
        start = min(today, ends - timedelta(days=6))
        days = [start + timedelta(days=n) for n in range(21) if (start + timedelta(days=n)).weekday() == weekday]
        options = [{c["service_id"] for c in calendar if c[column] == "1" and _day(c["start_date"]) <= day <= _day(c["end_date"])} for day in days]
        found[label] = next((ids for ids in options if ids), set())
    return found


def _stop_times(feed: Feed, trips: Iterable[str]) -> dict[str, list[tuple[str, int, int]]]:
    """(stop, arrival, departure) in order, for each of the trips."""
    wanted, found = set(trips), defaultdict(list)
    for row in feed.rows("stop_times"):
        if row["trip_id"] in wanted:
            arrive = row["arrival_time"] or row["departure_time"]
            if arrive:
                found[row["trip_id"]].append((int(row["stop_sequence"]), row["stop_id"], minutes(arrive), minutes(row["departure_time"] or arrive)))
    return {trip: [stop[1:] for stop in sorted(stops)] for trip, stops in found.items()}


def _km(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * math.cos(math.radians(a[0])))


class Stations:
    """Every railway station once, although each line lists its own platforms."""

    def __init__(self) -> None:
        self.names: list[str] = []
        self.spots: list[tuple[float, float]] = []

    def add(self, name: str, lat: str, lon: str) -> int:
        name, spot = nice(_SPONSOR.sub("", name)), (round(float(lat), 5), round(float(lon), 5))
        for i, known in enumerate(self.names):
            if known.lower() == name.lower() and _km(self.spots[i], spot) < SAME_STATION:
                return i
        self.names.append(name)
        self.spots.append(spot)
        return len(self.names) - 1

    def walks(self) -> list[list[int]]:
        """[station, station, minutes] for stations a short walk apart, at 4 km/h with a little for the stairs."""
        return [[i, j, round(km / 4 * 60 + 3)] for i, a in enumerate(self.spots) for j, b in enumerate(self.spots[:i]) if (km := _km(a, b)) < WALK]


def _spans(rows: list[dict[str, str]]) -> list[list[int]]:
    """[from, to, minutes between trains], one after the other, with equal neighbours joined."""
    spans: list[list[int]] = []
    for row in sorted(rows, key=lambda r: minutes(r["start_time"])):
        start, end, every = minutes(row["start_time"]), minutes(row["end_time"]), round(int(row["headway_secs"]) / 60)
        if spans and spans[-1][2] == every and spans[-1][1] >= start - 1:
            spans[-1][1] = max(end, spans[-1][1])
        else:
            spans.append([start, end, every])
    return spans


def city_lines(feed: Feed, stations: Stations, today: date) -> list[dict]:
    """LRT, MRT, monorail and BRT lines of Kuala Lumpur: their stations, the ride time to each and how often trains come."""
    stops = {s["stop_id"]: s for s in feed.rows("stops")}
    active = services(feed, today)
    often = defaultdict(list)
    for row in feed.rows("frequencies"):
        often[row["trip_id"]].append(row)
    lines = []
    for route in feed.rows("routes"):
        trips = [t for t in feed.rows("trips") if t["route_id"] == route["route_id"]]
        times = _stop_times(feed, (t["trip_id"] for t in trips))
        for direction in ("0", "1"):
            going = [t for t in trips if t["direction_id"] == direction and t["trip_id"] in times]
            by_day = {label: next((t["trip_id"] for t in going if t["service_id"] in ids), None) for label, ids in active.items()}
            if not going or not by_day["weekday"]:
                continue
            ride = times[by_day["weekday"]]
            kind = "monorail" if route["category"] == "MRL" else route["category"]
            name = "KL Monorail" if kind == "monorail" else f"{kind} {route['route_long_name']}"
            lines.append({"name": name, "stops": [stations.add(stops[s]["stop_name"], stops[s]["stop_lat"], stops[s]["stop_lon"]) for s, _, _ in ride],
                          "minutes": [arrive - ride[0][2] for _, arrive, _ in ride],
                          **{label: _spans(often[trip]) if trip else [] for label, trip in by_day.items()}})
    return lines


def ktmb_trains(feed: Feed, stations: Stations, today: date) -> list[list]:
    """[service, train number, days, stations, [arrival, departure] of each] for every train in KTMB's timetable."""
    stops = {s["stop_id"]: stations.add(s["stop_name"], s["stop_lat"], s["stop_lon"]) for s in feed.rows("stops")}
    routes = {r["route_id"]: r["route_short_name"] if r["route_id"] in INTERCITY else f"KTM {r['route_short_name']}" if "Shuttle" in r["route_short_name"]
              else f"KTM Komuter {r['route_short_name']}" for r in feed.rows("routes")}
    active = services(feed, today)
    times = _stop_times(feed, (t["trip_id"] for t in feed.rows("trips")))
    trains = []
    for trip in feed.rows("trips"):
        days = [label for label, ids in active.items() if trip["service_id"] in ids]
        ride = times.get(trip["trip_id"], [])
        stands = max((leave - arrive for _, arrive, leave in ride[1:-1]), default=0)
        if days and len(ride) > 1 and stands <= LONGEST_STOP:
            trains.append([routes[trip["route_id"]], trip["trip_id"], "daily" if len(days) == 2 else days[0],
                           [stops[s] for s, _, _ in ride], [[arrive, leave] for _, arrive, leave in ride]])
    return sorted(trains, key=lambda t: (t[0], t[4][0][1]))


def railways(rail: Feed, ktmb: Feed, today: date) -> dict:
    stations = Stations()
    lines, trains = city_lines(rail, stations, today), ktmb_trains(ktmb, stations, today)
    return {"stations": stations.names, "walks": stations.walks(), "lines": lines, "trains": trains,
            "until": {"rail": str(valid_until(rail)), "ktmb": str(valid_until(ktmb))}}


def _departures(feed: Feed, trips: list[str], times: dict[str, list], often: dict[str, list]) -> list[int] | None:
    """[first, last, how many] a day."""
    starts = []
    for trip in trips:
        if often.get(trip):
            for row in often[trip]:
                start, end, every = minutes(row["start_time"]), minutes(row["end_time"]), max(1, int(row["headway_secs"]) // 60)
                starts += range(start, max(end, start + 1), every)
        else:
            starts.append(times[trip][0][2])
    return [min(starts), max(starts), len(starts)] if starts else None


def bus_routes(feeds: list[Feed], operator: str, today: date) -> dict:
    """Every route with its stops in order, for each way it runs."""
    names: dict[str, int] = {}
    routes = []
    for feed in feeds:
        stops = {s["stop_id"]: nice(s["stop_name"]) for s in feed.rows("stops")}
        active, often = services(feed, today), defaultdict(list)
        for row in feed.rows("frequencies"):
            often[row["trip_id"]].append(row)
        by_route = defaultdict(list)
        for trip in feed.rows("trips"):
            if any(trip["service_id"] in ids for ids in active.values()):
                by_route[trip["route_id"]].append(trip)
        times = _stop_times(feed, (t["trip_id"] for trips in by_route.values() for t in trips))
        for route in feed.rows("routes"):
            ways = defaultdict(list)
            for trip in by_route[route["route_id"]]:
                ride = times.get(trip["trip_id"])
                if ride and len(ride) > 1:
                    ways[ride[0][0], ride[-1][0]].append(trip)
            runs = []
            for trips in sorted(ways.values(), key=len, reverse=True)[:4]:
                pattern = Counter(tuple(s for s, _, _ in times[t["trip_id"]]) for t in trips).most_common(1)[0][0]
                ride = next(times[t["trip_id"]] for t in trips if tuple(s for s, _, _ in times[t["trip_id"]]) == pattern)
                day = {label: _departures(feed, [t["trip_id"] for t in trips if t["service_id"] in ids], times, often) for label, ids in active.items()}
                runs.append([[names.setdefault(stops[s], len(names)) for s in pattern], [arrive - ride[0][2] for _, arrive, _ in ride],
                             day["weekday"], day["weekend"]])
            short, long = route["route_short_name"].strip(), nice(route["route_long_name"].replace("~", " - "))
            if runs:
                routes.append([short or long, long if short and long != short else "", runs])
    return {"operator": operator, "until": str(min(valid_until(f) for f in feeds)), "stops": list(names), "routes": routes}


def file_name(city: str) -> str:
    return f"bus-{city.lower().replace(' ', '-')}"


def build(fetch: Callable[[str], Feed], today: date) -> tuple[dict[str, dict], list[str]]:
    """The files to write, and the names of those that could not be made."""
    makers = {"rail": lambda: railways(fetch(RAIL), fetch(KTMB), today)}
    for city, (operator, paths) in BUSES.items():
        makers[file_name(city)] = lambda operator=operator, paths=paths: bus_routes([fetch(p) for p in paths], operator, today)
    files, failed = {}, []
    for name, make in makers.items():
        try:
            files[name] = make()
            if not (files[name].get("routes") or files[name].get("lines")):
                raise ValueError("no routes")
        except (httpx.HTTPError, zipfile.BadZipFile, KeyError, ValueError) as error:
            log.warning("%s left as it was: %r", name, error)
            files.pop(name, None)
            failed.append(name)
    return files, failed


def fetcher(client: httpx.Client, sleep: Callable[[float], None] = time.sleep) -> Callable[[str], Feed]:
    first = True

    def fetch(path: str) -> Feed:
        nonlocal first
        if not first:
            sleep(MIN_INTERVAL)
        first = False
        resp = request_with_retry(client, "GET", API + path, sleep=sleep)
        resp.raise_for_status()
        return read_feed(resp.content)
    return fetch


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Write Malaysian train and bus timetables for the Worker.")
    parser.add_argument("--out", type=Path, default=OUT)
    out = parser.parse_args(argv).out
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    with httpx.Client(timeout=120, follow_redirects=True) as client:
        files, failed = build(fetcher(client), datetime.now(UTC).date())
    out.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        (out / f"{name}.json").write_text(text + "\n", encoding="utf-8")
        log.info("%s: %d routes, %d KB, valid until %s", name, len(data.get("routes") or data["lines"]), len(text) // 1024, data["until"])
    if failed:
        raise SystemExit(f"Not updated: {', '.join(failed)}")


if __name__ == "__main__":
    main()
