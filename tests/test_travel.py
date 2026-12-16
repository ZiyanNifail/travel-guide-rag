import httpx
from fastapi.testclient import TestClient

from app import engine as engine_mod
from app.embeddings import HashEmbedder
from app.engine import TravelEngine
from app.llm import EchoLLM
from app.pipeline import run_ingest
from app.sources import chunk_article, fetch_documents, split_sections
from app.store import MemoryStore

ARTICLES = {
    "Penang": ("Penang is a state in Malaysia famous for food.\n\n"
               "== Understand ==\nGeorge Town is a UNESCO World Heritage Site with shophouses and street art.\n\n"
               "== Eat ==\n=== Budget ===\nChar kway teow at Lorong Selamat costs around RM10 a plate. "
               "Hawker centres such as Gurney Drive serve assam laksa and cendol in the evening. "
               "Expect RM5 to RM15 per dish.\n\n"
               "== Go next ==\nLangkawi is a short flight away."),
    "Kuala Lumpur": ("Kuala Lumpur is the capital of Malaysia.\n\n"
                     "== Get in ==\n=== By plane ===\nKLIA Ekspres trains run from KLIA to KL Sentral in 28 minutes "
                     "and cost RM55 one way. Buses are cheaper but take about an hour.\n\n"
                     "== See ==\nThe Petronas Twin Towers skybridge needs a timed ticket."),
}


def mock_wiki(request: httpx.Request) -> httpx.Response:
    title = request.url.params["titles"]
    if title not in ARTICLES:
        return httpx.Response(200, json={"query": {"pages": [{"title": title, "missing": True}]}})
    page = {"pageid": len(title), "title": title, "extract": ARTICLES[title], "lastrevid": 123,
            "fullurl": f"https://en.wikivoyage.org/wiki/{title.replace(' ', '_')}"}
    return httpx.Response(200, json={"query": {"pages": [page]}})


def _docs(names=("Penang", "Kuala Lumpur", "Atlantis")):
    client = httpx.Client(transport=httpx.MockTransport(mock_wiki))
    return list(fetch_documents({n: "Malaysia" for n in names}, client=client))


def test_fetch_skips_missing_pages():
    docs = _docs()
    assert [d.title for d in docs] == ["Penang", "Kuala Lumpur"]
    assert docs[0].metadata == {"destination": "Penang", "country": "Malaysia", "revision": "123"}


def test_split_sections_builds_paths():
    names = [n for n, _ in split_sections(ARTICLES["Penang"])]
    assert names == ["Overview", "Understand", "Eat > Budget", "Go next"]


def test_chunk_article_small_to_big():
    chunks = chunk_article(_docs(("Penang",))[0])
    sections = {c.metadata["section"] for c in chunks}
    assert "Go next" not in sections and "Eat > Budget" in sections
    budget = [c for c in chunks if c.metadata["section"] == "Eat > Budget"]
    assert len(budget) >= 1 and all(len(c.text) <= 500 for c in chunks)
    assert budget[0].metadata["parent_text"].startswith("Penang | Eat > Budget\nChar kway teow")
    assert budget[0].text.startswith("Penang | Eat > Budget\n")


def _engine():
    store = MemoryStore()
    run_ingest(_docs(), chunk_article, HashEmbedder(256), store)
    return TravelEngine(HashEmbedder(256), store, EchoLLM(), top_k=3)


def test_retrieve_returns_parent_sections_once():
    hits = _engine().retrieve("cheap char kway teow and laksa in Penang")
    ids = [h.chunk.id for h in hits]
    assert len(ids) == len(set(ids))
    assert all(h.chunk.metadata["destination"] == "Penang" for h in hits)
    assert "parent_text" not in hits[0].chunk.metadata
    assert any("Gurney Drive" in h.chunk.text for h in hits)


def test_aliases_route_to_destination():
    eng = _engine()
    assert eng.detect_destinations("How do I get from KLIA to KL?") == ["Kuala Lumpur"]
    assert set(eng.detect_destinations("KL or George Town for a weekend?")) == {"Kuala Lumpur", "Penang"}
    hits = eng.retrieve("train from the airport to KL")
    assert hits and all(h.chunk.metadata["destination"] == "Kuala Lumpur" for h in hits)


def test_api(monkeypatch):
    eng = _engine()
    monkeypatch.setattr(engine_mod, "get_engine", lambda: eng)
    from app import main
    monkeypatch.setattr(main, "get_engine", lambda: eng)
    api = TestClient(main.app)
    page = api.get("/").text
    assert "Jalan-Jalan" in page and "CC BY-SA 4.0" in page
    assert api.get("/api/options/destination").json() == ["Kuala Lumpur", "Penang"]
    body = api.post("/api/ask", json={"question": "KLIA Ekspres price", "filters": {"country": "Malaysia"}}).json()
    assert body["sources"][0]["destination"] == "Kuala Lumpur" and "[1]" in body["answer"]
    assert body["sources"][0]["url"].startswith("https://en.wikivoyage.org/wiki/")
