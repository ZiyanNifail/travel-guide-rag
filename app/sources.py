"""Wikivoyage guides through the MediaWiki Action API (https://en.wikivoyage.org/w/api.php).

The text is licensed CC BY-SA 4.0: every source links to its article, and the page credits the contributors
and says that answers adapted from it are shared under the same licence.
"""
from __future__ import annotations

import json
import os
import re
import textwrap
import time
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

import httpx

from .chunking import clean
from .http import request_with_retry
from .pipeline import Document
from .store import Chunk

API = "https://en.wikivoyage.org/w/api.php"
# Wikimedia allows 10 requests a minute to clients whose User-Agent has no contact details.
MIN_INTERVAL = 6.5
# The Worker reads the same file to recognise places in a question.
PLACES_FILE = Path(__file__).parent.parent / "worker" / "src" / "places.json"
PLACES: dict[str, dict] = json.loads(PLACES_FILE.read_text(encoding="utf-8"))["destinations"]

SKIP_SECTIONS = {"go next", "external links", "see also", "references"}
CHILD_CHARS = 400  # a passage: what is embedded, matched and shown on a source card
PART_CHARS = 800   # neighbouring passages that the model reads together with the one that matched; also the
                   # longest listing kept whole, so that its price stays with its name

_HEADING = re.compile(r"^(={2,6})[ \t]*(.+?)[ \t]*\1[ \t]*$", re.M)
_MARKER = re.compile(r"^( *)(\d{1,3}) +(?=(\S))", re.M)
_POINTER = re.compile(r"^Individual listings can be found in .+ articles?\.?$", re.M)
_BULLET = "\ue000"  # private-use character that marks the start of a listing until it is split into passages
_UNNUMBERED = re.compile(r"^ +(?=\S)", re.M)  # a listing without a map position starts with a space
_NAME = re.compile(r"(\S.{1,59}?)(?=,|:| \(|(?<=\w{3})\.\s)")
_LISTING = re.compile(r"☏|\(updated \w{3} \d{4}\)")
_SENTENCE = re.compile(r"(?<=[.!?])\s+")
_ANCHOR_SAFE = "&'()*+,;=:@!$/?-._~"  # what a URL fragment may hold as it is (RFC 3986)


@dataclass(frozen=True)
class Article:
    title: str
    destination: str
    country: str


def main_article(name: str) -> str:
    """The title of a destination's own article, where it is not the name: "Krabi" is only a list of articles."""
    return PLACES.get(name, {}).get("article", name)


def articles(names: Iterable[str] | None = None, country: str = "") -> list[Article]:
    """What to index: each destination's own article, then its districts. Everything unless `names` is given."""
    found = []
    for name in PLACES if names is None else names:
        if name not in PLACES and not country:
            raise SystemExit(f"{name} is not in {PLACES_FILE.name}. Give its country with --country.")
        place = PLACES.get(name, {"country": country, "articles": []})
        found += [Article(title, name, place["country"]) for title in (main_article(name), *place["articles"])]
    return found


def new_client() -> httpx.Client:
    agent = os.getenv("WIKI_USER_AGENT") or "rag-ingest/1.0 (monthly index of travel guides)"
    return httpx.Client(headers={"User-Agent": agent}, timeout=60)


def fetch_article(title: str, client: httpx.Client, sleep: Callable[[float], None] = time.sleep) -> dict:
    params = {"action": "query", "format": "json", "formatversion": 2, "redirects": 1, "maxlag": 5,
              "prop": "extracts|info", "explaintext": 1, "exsectionformat": "wiki", "inprop": "url", "titles": title}
    for _ in range(6):
        resp = request_with_retry(client, "GET", API, params=params, sleep=sleep)
        resp.raise_for_status()
        reply = resp.json()
        error = reply.get("error")
        if not error or error["code"] != "maxlag":
            break
        sleep(float(resp.headers.get("retry-after", 5)))  # sent as HTTP 200, so the shared retry misses it
    if error:
        raise RuntimeError(f"Wikivoyage refused {title!r}: {error['code']}")
    page = reply["query"]["pages"][0]
    if not page.get("extract"):
        raise RuntimeError(f"Wikivoyage has no article {title!r}. Correct it in {PLACES_FILE.name}.")
    return page


def fetch_documents(todo: Iterable[Article], client: httpx.Client | None = None,
                    sleep: Callable[[float], None] = time.sleep) -> Iterator[Document]:
    client = client or new_client()
    for i, article in enumerate(todo):
        if i:
            sleep(MIN_INTERVAL)
        page = fetch_article(article.title, client, sleep)
        yield Document(id=f"wv:{page['pageid']}", title=page["title"], url=page["fullurl"], text=page["extract"],
                       metadata={"country": article.country, "destination": article.destination})


def _mark_listings(text: str) -> str:
    """Puts a bullet in place of the map marker in front of a listing: "2 Sri Wangi, 98 Jalan Mutri". Markers count
    up, once for each kind of listing, with gaps where the API leaves one out. A number that neither follows an
    earlier marker nor is followed by the next one belongs to the text: "99 Seafood Restaurant". An indented
    number counts only next to another indented one: "3 Nagas Hotel" is a name."""
    markers = [(m[1], int(m[2])) for m in _MARKER.finditer(text)]
    neighbours = zip([("", 0), *markers], [*markers[1:], ("", 0)])
    seen = {0}

    def mark(m: re.Match) -> str:
        indent, n = m[1], int(m[2])
        before, after = next(neighbours)
        follows = before == (indent, n - 1) if indent else n - 1 in seen
        if not follows and after != (indent, n + 1):
            return m[0]
        if not indent:
            seen.add(n)
        return m[0] if m[3].islower() else _BULLET
    return _UNNUMBERED.sub(_BULLET, _MARKER.sub(mark, text))


def split_sections(text: str) -> Iterator[tuple[list[str], str, str]]:
    """(heading path, anchor, body) for each section with text. Anchors are made the way MediaWiki makes them."""
    text = _POINTER.sub("", _mark_listings(text))
    path: dict[int, str] = {}
    used: set[str] = set()
    anchor, start = "", 0
    for m in [*_HEADING.finditer(text), None]:
        body = clean(text[start:m.start() if m else None])
        if body:
            yield [path[level] for level in sorted(path)] or ["Overview"], anchor, body
        if not m:
            return
        level, name = len(m[1]), m[2]
        path = {k: v for k, v in path.items() if k < level} | {level: name}
        anchor, n = re.sub(r"\s+", "_", name), 2
        if anchor.lower() in used:
            while f"{anchor}_{n}".lower() in used:
                n += 1
            anchor = f"{anchor}_{n}"
        used.add(anchor.lower())
        start = m.end()


def _pack(units: Iterable[str], limit: int, joiner: str) -> list[str]:
    packed: list[str] = []
    for unit in units:
        if packed and len(packed[-1]) + len(joiner) + len(unit) <= limit:
            packed[-1] += joiner + unit
        else:
            packed.append(unit)
    return packed


def _sentences(text: str, limit: int) -> Iterator[str]:
    return (part for sentence in _SENTENCE.split(text) for part in textwrap.wrap(sentence, limit))


def split_passages(body: str) -> list[str]:
    """Packs whole lines together: a line is one paragraph, or one listing with its address, hours and price.
    Longer ones are split between sentences, so that a card shows the sentences that matched. Each further piece
    of a listing repeats its name, or a price would seem to belong to the listing after it."""
    lines = []
    for raw in filter(None, body.split("\n")):
        line = raw.removeprefix(_BULLET).strip()
        detailed = _LISTING.search(line)
        if len(line) <= (PART_CHARS if detailed else CHILD_CHARS):
            lines.append(line)
            continue
        name = _NAME.match(line) if detailed or raw != line else None
        again = f"{name[1]} (continued): " if name else ""
        first, *rest = _pack(_sentences(line, CHILD_CHARS), CHILD_CHARS, " ")
        room = CHILD_CHARS - len(again)
        lines += [first, *(again + piece for piece in _pack(_sentences(" ".join(rest), room), room, " "))]
    return _pack(lines, CHILD_CHARS, "\n")


def chunk_article(doc: Document) -> list[Chunk]:
    chunks = []
    for path, anchor, body in split_sections(doc.text):
        if path[0].lower() in SKIP_SECTIONS:
            continue
        heading = " > ".join(path)
        url = f"{doc.url}#{quote(anchor, safe=_ANCHOR_SAFE)}" if anchor else doc.url
        part, index, size = 0, 0, 0
        for passage in split_passages(body):
            if size and size + len(passage) > PART_CHARS:
                part, index, size = part + 1, 0, 0
            part_id = f"{doc.id}#{anchor}:{part}"
            chunks.append(Chunk(f"{part_id}:{index:02d}", f"{doc.title} | {heading}\n{passage}", {
                "title": doc.title, "url": url, **doc.metadata, "section": path[0], "heading": heading, "part": part_id}))
            index, size = index + 1, size + len(passage)
    return chunks
