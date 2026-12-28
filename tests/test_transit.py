import io
import zipfile
from datetime import date

import httpx
import pytest

from app import transit

TODAY = date(2026, 12, 28)  # a Monday
CALENDAR = """service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
WEEK,1,1,1,1,1,0,0,20260101,20261231
SAT,0,0,0,0,0,1,1,20260101,20261231
PUBLICHOLIDAY,1,1,1,1,1,1,1,20260101,20261231
"""


def feed(**files):
    """A zip in the shape data.gov.my serves, with the byte order mark and the macOS leftovers that some have."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name, text in {"calendar": CALENDAR, **files}.items():
            z.writestr(f"{name}.txt", "\ufeff" + text)
        z.writestr("__MACOSX/._stops.txt", b"\x00\x05\x16\xff")
    return out.getvalue()


RAIL = feed(
    stops="stop_id,stop_name,stop_lat,stop_lon\nA1,KL SENTRAL - REDONE,3.134,101.686\nA2,PASAR SENI,3.142,101.695\n"
          "B1,MUZIUM NEGARA,3.1374,101.6873\nB2,PASAR SENI,3.1423,101.6953\n",
    routes="route_id,route_short_name,route_long_name,category\nKJ,KJL,Kelana Jaya Line,LRT\nMR,MRL,KL Monorail Line,MRL\n",
    trips="route_id,service_id,trip_id,direction_id\nKJ,WEEK,k,0\nKJ,SAT,ks,0\nMR,WEEK,m,1\n",
    stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence\nk,06:03:00,06:03:00,A2,2\nk,06:00:00,06:00:00,A1,1\n"
               "ks,06:00:00,06:00:00,A1,1\nks,06:03:00,06:03:00,A2,2\nm,06:00:00,06:00:00,B1,1\nm,06:02:00,06:02:00,B2,2\n",
    frequencies="trip_id,start_time,end_time,headway_secs\nk,06:00:00,09:00:00,180\nk,09:00:00,17:00:00,300\nk,17:00:00,24:00:00,300\n"
                "ks,06:00:00,23:00:00,420\nm,06:00:00,23:00:00,600\n")
KTMB = feed(
    stops="stop_id,stop_name,stop_lat,stop_lon\n1,KL SENTRAL,3.1345,101.6862\n2,BDR TASEK SELATAN,3.076,101.711\n",
    routes="route_id,route_short_name\nETS,ETS\nSB,Seremban Line\nSS,Shuttle Selatan\n",
    trips="route_id,service_id,trip_id\nETS,WEEK,e1\nETS,SAT,e1s\nSB,WEEK,c1\nSS,WEEK,s1\nSS,WEEK,moved\n",
    stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
               "e1,23:55:00,23:55:00,1,1\ne1,24:10:00,24:10:00,2,2\ne1s,08:00:00,08:00:00,1,1\ne1s,08:10:00,08:10:00,2,2\n"
               "c1,07:00:00,07:00:00,2,1\nc1,07:12:00,07:12:00,1,2\ns1,09:00:00,09:00:00,1,1\ns1,09:10:00,09:10:00,2,2\n"
               "moved,01:00:00,01:00:00,1,1\nmoved,02:00:00,11:00:00,2,2\nmoved,12:00:00,12:00:00,1,3\n")
BUS = feed(
    stops="stop_id,stop_name,stop_lat,stop_lon\n1,KL94 KLCC (UTARA),3,101\n2,(M1) Terminal  Komtar\t,3,101\n3,JLN BKT BINTANG,3,101\n",
    routes="route_id,route_short_name,route_long_name\n10,,T117\n20,J44,A ~ B\n30,99,Never runs\n",
    trips="route_id,service_id,trip_id\n10,WEEK,a\n20,WEEK,b1\n20,WEEK,b2\n20,SAT,b3\n20,PUBLICHOLIDAY,b4\n",
    stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence\na,06:00:00,06:00:00,1,1\na,06:05:00,06:05:00,2,2\na,06:20:00,06:20:00,1,3\n"
               + "".join(f"{t},{h}:00:00,{h}:00:00,1,1\n{t},{h}:30:00,{h}:30:00,3,2\n" for t, h in (("b1", "07"), ("b2", "19"), ("b3", "09"), ("b4", "03"))),
    frequencies="trip_id,start_time,end_time,headway_secs\na,06:00:00,07:00:00,1200\n")


def test_railways_share_stations_and_keep_ride_times_and_headways():
    data = transit.railways(transit.read_feed(RAIL), transit.read_feed(KTMB), TODAY)
    assert data["stations"] == ["KL Sentral", "Pasar Seni", "Muzium Negara", "Bandar Tasik Selatan"]
    assert data["walks"] == [[2, 0, 9]]
    assert data["lines"][0] == {"name": "LRT Kelana Jaya Line", "stops": [0, 1], "minutes": [0, 3], "weekday": [[360, 540, 3], [540, 1440, 5]], "weekend": [[360, 1380, 7]]}
    assert data["lines"][1]["name"] == "KL Monorail" and data["lines"][1]["weekend"] == []
    assert data["until"] == {"rail": "2026-12-31", "ktmb": "2026-12-31"}


def test_ktmb_trains_know_their_days_and_run_past_midnight():
    trains = transit.railways(transit.read_feed(RAIL), transit.read_feed(KTMB), TODAY)["trains"]
    assert ["ETS", "e1", "weekday", [0, 3], [[1435, 1435], [1450, 1450]]] in trains
    assert ["ETS", "e1s", "weekend", [0, 3], [[480, 480], [490, 490]]] in trains
    # A set of carriages that stands for hours is not a train to take.
    assert [t[:2] for t in trains if t[0] != "ETS"] == [["KTM Komuter Seremban Line", "c1"], ["KTM Shuttle Selatan", "s1"]]


def test_buses_have_clean_names_and_first_last_and_number_of_trips():
    data = transit.bus_routes([transit.read_feed(BUS)], "Rapid KL", TODAY)
    assert data["stops"] == ["KLCC (Utara)", "Terminal Komtar", "Jalan Bukit Bintang"]
    assert data["routes"] == [["T117", "", [[[0, 1, 0], [0, 5, 20], [360, 400, 3], None]]],
                              ["J44", "A - B", [[[0, 2], [0, 30], [420, 1140, 2], [540, 540, 1]]]]]


def test_a_timetable_that_is_over_uses_its_last_week():
    assert transit.services(transit.read_feed(KTMB), date(2027, 3, 1)) == {"weekday": {"WEEK"}, "weekend": {"SAT"}}


@pytest.mark.parametrize("raw, name", [
    ("BDR TASEK SELATAN", "Bandar Tasik Selatan"), ("DATO' KERAMAT", "Dato' Keramat"), ("PWTC", "PWTC"), ("KG. BARU", "Kampung Baru"),
    ("KL94 KLCC (UTARA)", "KLCC (Utara)"), ("SS 15", "SS 15"), ("Tropical Spice Garden", "Tropical Spice Garden"), ("16 SIERRA", "16 Sierra"),
])
def test_names_read_as_people_write_them(raw, name):
    assert transit.nice(raw) == name


def test_a_feed_that_cannot_be_read_leaves_its_file_and_is_named(tmp_path, monkeypatch):
    waits = []

    def serve(request):
        url = str(request.url)
        body = KTMB if "ktmb" in url else RAIL if "rapid-rail" in url else BUS
        return httpx.Response(404) if "mybas-kuching" in url else httpx.Response(200, content=b"not a zip" if "mybas-johor" in url else body)

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        files, failed = transit.build(transit.fetcher(client, waits.append), TODAY)
    assert failed == ["bus-johor-bahru", "bus-kuching"]
    assert sorted(files) == sorted({"rail", *map(transit.file_name, transit.BUSES)} - set(failed))
    assert set(waits) == {transit.MIN_INTERVAL} and len(waits) == 11


def test_main_writes_what_it_could_read_and_fails_if_something_is_missing(tmp_path, monkeypatch):
    monkeypatch.setattr(transit, "build", lambda fetch, today: ({"bus-penang": {"routes": [1], "until": "2027-02-07"}}, ["rail"]))
    with pytest.raises(SystemExit, match="Not updated: rail"):
        transit.main(["--out", str(tmp_path)])
    assert (tmp_path / "bus-penang.json").read_text() == '{"routes":[1],"until":"2027-02-07"}\n'
