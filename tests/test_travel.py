"""Tests for the Wikivoyage source. The article is shortened from a real API reply (December 2026), with a few
lines added for rare cases."""
import json
import re

import httpx
import pytest

from app import ingest
from app.embeddings import HashEmbedder
from app.pipeline import run_ingest
from app.sources import (CHILD_CHARS, MIN_INTERVAL, PLACES, PLACES_FILE, Article, articles, chunk_article,
                         fetch_documents, new_client, split_sections)
from app.store import MemoryStore

GEORGE_TOWN = """George Town is the capital city of the Malaysian state of Penang.


== Get in ==


=== By road ===



==== From the north ====


===== Penang Bridge =====
The toll for a car is RM7, paid only towards the island. Motorcycles pay < RM2 and cars > 1.5 t pay more.


===== Second Penang Bridge =====
At 24 km it is the longest bridge in Southeast Asia.


=== By bus ===
Buses from Kuala Lumpur take about 5 hours.


== Get around ==


=== By bus ===
Rapid Penang fares start from RM1.40.


== Eat ==
Individual listings can be found in George Town's district articles
Penang is widely considered to be the food capital of Malaysia.


=== Budget ===
1 EE Beng Vegetarian Food, On Lebuh Dickens. It's a small self-serve buffet style vegetarian restaurant. (updated Mar 2023)
2 Sri Wangi Selera Ibunda, 98 Jalan Mutri, ☏ +60 12-558 3735. from 4PM. Serving Sri Lankan and western food. Also home to the Penang Hash House Harriers chapter. In the later-earlier hours it becomes a bar and place where the regulars and travellers hang out. RM15-25. (updated Mar 2023)
3 Red Garden Cafe, 20, Lebuh Leith (not far from the backpacker area around Lebuh Chulia), ☏ +60 6 769-9585. early morning till late. Local food: satay, roasted and BBQ'd chicken, duck and pork variations with noodles or rice (Chinese stall in the right corner). (updated Mar 2023)
99 Seafood Restaurant, Rat-U-Thit Rd. An open-air restaurant.
 3 Nagas Hotel. Nice colonial hotel with 7 rooms.
4 bicycle stations have been set up on sidewalks.


== Sleep ==


=== Budget ===
4 Old Penang Guesthouse, 53 Love Lane. Dorm RM18.


== Go next ==
Langkawi is a short flight away.
"""


def page(title, extract, pageid=12615):
    return {"pageid": pageid, "ns": 0, "title": title, "lastrevid": 5435473, "extract": extract,
            "fullurl": f"https://en.wikivoyage.org/wiki/{title.replace(' ', '_')}"}


def wiki(*replies):
    """A client that plays back API replies in order, and the list of requests it received."""
    calls = []

    def handler(request):
        calls.append(request)
        reply = replies[min(len(calls), len(replies)) - 1]
        return reply if isinstance(reply, httpx.Response) else httpx.Response(200, json={"query": {"pages": [reply]}})
    return httpx.Client(transport=httpx.MockTransport(handler)), calls


GT = Article("George Town (Malaysia)", "Penang", "Malaysia")


def george_town(extract=GEORGE_TOWN):
    client, _ = wiki(page(GT.title, extract))
    return next(fetch_documents([GT], client, sleep=lambda s: None))


# --- fetching --------------------------------------------------------------------------------
def test_requests_identify_the_tool_and_nobody_by_name(monkeypatch):
    monkeypatch.delenv("WIKI_USER_AGENT", raising=False)
    assert new_client().headers["user-agent"] == "rag-ingest/1.0 (monthly index of travel guides)"
    monkeypatch.setenv("WIKI_USER_AGENT", "my-guides/1.0 (https://example.org)")
    assert new_client().headers["user-agent"] == "my-guides/1.0 (https://example.org)"


def test_requests_are_serial_and_spaced():
    waits = []
    client, calls = wiki(page("Penang", "Penang is a state.", 1), page("Ipoh", "Ipoh is a city.", 2))
    docs = list(fetch_documents([Article("Penang", "Penang", "Malaysia"), Article("Ipoh", "Ipoh", "Malaysia")],
                                client, sleep=waits.append))
    assert [d.title for d in docs] == ["Penang", "Ipoh"]
    assert waits == [MIN_INTERVAL]
    assert calls[0].url.params["maxlag"] == "5" and calls[0].url.params["redirects"] == "1"


def test_rate_limit_and_database_lag_are_waited_out():
    waits = []
    # Wikimedia answers a lagged request with HTTP 200 and an error in the body.
    lag = httpx.Response(200, headers={"Retry-After": "5"}, json={"error": {"code": "maxlag", "info": "Waiting for a database server"}})
    client, calls = wiki(httpx.Response(429, headers={"Retry-After": "46"}), lag, page("Ipoh", "Ipoh is a city."))
    docs = list(fetch_documents([Article("Ipoh", "Ipoh", "Malaysia")], client, sleep=waits.append))
    assert len(docs) == 1 and len(calls) == 3 and waits == [46.0, 5.0]


@pytest.mark.parametrize("reply, message", [
    ({"title": "Atlantis", "missing": True}, "Atlantis"),
    ({"title": "Atlantis", "pageid": 5, "extract": ""}, "Atlantis"),
    (httpx.Response(200, json={"error": {"code": "badvalue", "info": "Unrecognized value"}}), "badvalue"),
    (httpx.Response(403), "403"),
])
def test_an_article_that_cannot_be_read_stops_the_run(reply, message):
    client, _ = wiki(reply)
    with pytest.raises(Exception, match=message):
        list(fetch_documents([Article("Atlantis", "Atlantis", "Nowhere")], client, sleep=lambda s: None))


# --- which articles --------------------------------------------------------------------------
def test_districts_belong_to_their_parent_destination():
    found = {a.title: a for a in articles()}
    assert found["Kuala Lumpur/Golden Triangle"] == Article("Kuala Lumpur/Golden Triangle", "Kuala Lumpur", "Malaysia")
    assert found["George Town (Malaysia)"] == GT
    assert {a.destination for a in articles()} == set(PLACES)


def test_named_destinations_include_their_districts():
    assert [a.title for a in articles(["Penang"])][:2] == ["Penang", "George Town (Malaysia)"]
    assert articles(["Melbourne"], "Australia") == [Article("Melbourne", "Melbourne", "Australia")]
    with pytest.raises(SystemExit, match="Melbourne"):
        articles(["Melbourne"])


# --- sections --------------------------------------------------------------------------------
def test_headings_of_every_level_become_sections():
    names = [" > ".join(path) for path, _, _ in split_sections(GEORGE_TOWN)]
    assert names == ["Overview", "Get in > By road > From the north > Penang Bridge",
                     "Get in > By road > From the north > Second Penang Bridge", "Get in > By bus",
                     "Get around > By bus", "Eat", "Eat > Budget", "Sleep > Budget", "Go next"]
    assert not any("===" in body for _, _, body in split_sections(GEORGE_TOWN))


def test_anchors_follow_mediawiki():
    # A repeated heading gets a number, counted without regard to case.
    text = "== Eat ==\n=== Budget ===\nx\n== Sleep ==\n=== budget ===\ny\n=== Arts & Culture ===\nz\n=== Mid-range (RM100) ===\nq"
    assert [anchor for _, anchor, _ in split_sections(text)] == ["Budget", "budget_2", "Arts_&_Culture", "Mid-range_(RM100)"]


def test_links_open_the_section_with_a_percent_encoded_anchor():
    urls = {c.metadata["heading"]: c.metadata["url"] for c in chunk_article(george_town("Lead.\n== Eat ==\n=== Phở & chè ===\nSoup.\n=== 100% halal ===\nRice."))}
    base = "https://en.wikivoyage.org/wiki/George_Town_(Malaysia)"
    assert urls == {"Overview": base, "Eat > Phở & chè": f"{base}#Ph%E1%BB%9F_&_ch%C3%A8", "Eat > 100% halal": f"{base}#100%25_halal"}


# --- text ------------------------------------------------------------------------------------
def bodies(chunks):
    return "\n".join(c.text.split("\n", 1)[1] for c in chunks)


def test_text_between_comparison_signs_survives():
    assert "Motorcycles pay < RM2 and cars > 1.5 t pay more." in bodies(chunk_article(george_town()))


def test_listings_keep_name_address_price_and_hours_together():
    listing = [c.text for c in chunk_article(george_town()) if "Sri Wangi" in c.text]
    assert len(listing) == 1
    for detail in ("Sri Wangi Selera Ibunda, 98 Jalan Mutri", "+60 12-558 3735", "from 4PM", "RM15-25", "updated Mar 2023"):
        assert detail in listing[0]


def test_a_long_listing_stays_whole_and_its_price_never_starts_the_next_passage():
    long = ("Wagons Car Rental, Kuching International Airport, ☏ +60 13 858 1234. " + "They deliver to your hotel for free. " * 14
            + "From RM90/day. (updated Mar 2023)")
    chunks = chunk_article(george_town(f"== Get around ==\n{long}\nTiva Car Rental, Jalan Satok. RM80/day. (updated Mar 2023)"))
    assert [c.text.split("\n", 1)[1].split(",")[0] for c in chunks] == ["Wagons Car Rental", "Tiva Car Rental"]
    assert "RM90" in chunks[0].text and "RM90" not in chunks[1].text


ZOO = ("Johor Zoo (Zoo Johor), Jalan Gertak Merah, ☏ +60 7-223 0404. " + "The zoo has camels and a small lake with boats. " * 20
       + "RM2 adults, RM1 children. (updated Apr 2018)")


@pytest.mark.parametrize("line", [
    f"1 {ZOO}",                                                                   # has a phone number
    "1 Johor Zoo, Jalan Gertak Merah. " + "It has camels and a small lake. " * 40 + "RM2 adults.",  # only a map marker
    " Johor Zoo, Jalan Gertak Merah. " + "It has camels and a small lake. " * 40 + "RM2 adults.",   # no marker: a space
])
def test_every_piece_of_a_split_listing_starts_with_its_name(line):
    chunks = chunk_article(george_town(f"== See ==\n{line}\nSinaran Agro Farm, Lorong Manggis. A farm. (updated Dec 2019)"))
    passages = [c.text.split("\n", 1)[1] for c in chunks]
    assert passages[0].startswith("Johor Zoo") and "(continued)" not in passages[0]
    assert len(passages) > 2 and max(map(len, passages)) <= CHILD_CHARS
    farm = next(i for i, p in enumerate(passages) if "Sinaran" in p)
    assert all(p.startswith(("Johor Zoo (continued): ", "Sinaran")) for p in passages[1:farm + 1])
    assert len({c.metadata["part"] for c in chunks}) > 1


def test_a_split_paragraph_gets_no_name():
    text = "The river, once a trade route, is quiet now. " + "Boats still pass in the morning. " * 40
    assert "(continued)" not in bodies(chunk_article(george_town(f"== See ==\n{text}")))


def test_a_run_of_markers_is_dropped_even_after_a_gap():
    text = bodies(chunk_article(george_town("== Get in ==\n1 Alpha.\n2 Beta.\n5 Terminal Bersepadu Selatan.\n6 Hentian Duta.\n"
                                            "38 Oxley Road. A bungalow.\n31 °C by day.\n999 Shopping Mall.\n"
                                            "9  City Hall.\n10 Post Office.\n 22 Australia.\n 23 Canada.\n 3 Nagas Hotel.")))
    assert text.split("\n") == ["Alpha.", "Beta.", "Terminal Bersepadu Selatan.", "Hentian Duta.",
                                "38 Oxley Road. A bungalow.", "31 °C by day.", "999 Shopping Mall.",
                                "City Hall.", "Post Office.", "Australia.", "Canada.", "3 Nagas Hotel."]


def test_a_long_paragraph_is_split_so_that_a_card_shows_what_matched():
    chunks = chunk_article(george_town("== Eat ==\n" + " ".join(f"Sentence number {i} is about food." for i in range(60))))
    assert len(chunks) > 4 and max(len(c.text.split("\n", 1)[1]) for c in chunks) <= CHILD_CHARS


def test_map_marker_numbers_and_pointers_to_other_articles_are_dropped():
    text = bodies(chunk_article(george_town()))
    for listing in ("EE Beng Vegetarian Food", "Sri Wangi", "Red Garden Cafe", "Old Penang Guesthouse"):
        assert f"\n{listing}" in f"\n{text}"
    # Numbers that belong to the text: out of sequence, or in front of an ordinary word.
    for kept in ("99 Seafood Restaurant", "3 Nagas Hotel", "4 bicycle stations"):
        assert f"\n{kept}" in text
    assert "Individual listings" not in text


# --- chunks ----------------------------------------------------------------------------------
def test_chunks_carry_what_cards_and_filters_need():
    chunk = next(c for c in chunk_article(george_town()) if "EE Beng" in c.text)
    assert chunk.text.startswith("George Town (Malaysia) | Eat > Budget\nEE Beng")
    assert chunk.metadata == {
        "title": "George Town (Malaysia)", "url": "https://en.wikivoyage.org/wiki/George_Town_(Malaysia)#Budget",
        "country": "Malaysia", "destination": "Penang", "section": "Eat", "heading": "Eat > Budget",
        "part": "wv:12615#Budget:0"}
    assert "Go next" not in {c.metadata["section"] for c in chunk_article(george_town())}


def test_chunks_are_small_unique_and_lose_nothing():
    text = "Lead.\n== See ==\n" + "\n".join(f"Temple {i} is {'very ' * (i % 90)}old. It opens at {i}." for i in range(120))
    chunks = chunk_article(george_town(text))
    assert len({c.id for c in chunks}) == len(chunks)
    assert max(len(c.text.split("\n", 1)[1]) for c in chunks) <= CHILD_CHARS
    joined = re.sub(r"\s+", " ", bodies(chunks))
    assert all(f"Temple {i} is" in joined and f"It opens at {i}." in joined for i in range(120))
    # Sorting by id puts the passages of one part back in reading order.
    part = [c.id for c in chunks if c.metadata["part"] == "wv:12615#See:0"]
    assert part == sorted(part) and len(part) > 1


def test_editing_one_section_leaves_the_others_unchanged():
    before = {c.id: c.content_hash for c in chunk_article(george_town())}
    edited = GEORGE_TOWN.replace("5 hours", "4 hours")
    client, _ = wiki({**page(GT.title, edited), "lastrevid": 9999999})
    after = {c.id: c.content_hash for c in chunk_article(next(fetch_documents([GT], client, sleep=lambda s: None)))}
    assert [k for k in after if before.get(k) != after[k]] == ["wv:12615#By_bus:0:00"]


# --- the command -----------------------------------------------------------------------------
@pytest.fixture
def run(monkeypatch):
    """Runs the command against a store in memory and a one-article wiki."""
    store = MemoryStore()
    seen = {}

    class Store:
        def __init__(self, url, table):
            seen["table"] = table

        def __enter__(self):
            return store

        def __exit__(self, *exc):
            pass

    def fake_run(docs, chunker, embedder, target, *, prune):
        seen["prune"] = prune
        return run_ingest(docs, chunker, embedder, target, prune=prune)

    def fetch(todo):
        seen["titles"] = [a.title for a in todo]
        client, _ = wiki(page("Penang", "Penang is a state."))
        return fetch_documents(todo[:1], client, sleep=lambda s: None)

    monkeypatch.setattr(ingest, "get_settings", lambda: type("S", (), {"database_url": "x"}))
    monkeypatch.setattr(ingest, "build_embedder", lambda s: HashEmbedder(64))
    monkeypatch.setattr(ingest, "PgStore", Store)
    monkeypatch.setattr(ingest, "run_ingest", fake_run)
    monkeypatch.setattr(ingest, "fetch_documents", fetch)

    def main(*argv):
        ingest.main(list(argv))
        return seen
    return main


def test_only_a_full_run_removes_documents(run):
    full = run()
    assert (full["table"], full["prune"], len(full["titles"])) == ("wikivoyage_sea", True, len(articles()))
    assert run("--destinations", "Penang, Ipoh")["prune"] is False
    with pytest.raises(SystemExit):
        run("--destinations", " , ")


# --- places.json, shared with the Worker -----------------------------------------------------
def test_places_file_is_consistent():
    titles = [a.title for a in articles()]
    assert len(titles) == len(set(titles))
    data = json.loads(PLACES_FILE.read_text(encoding="utf-8"))
    assert {p["country"] for p in PLACES.values()} == {*data["countries"], "Singapore"}
