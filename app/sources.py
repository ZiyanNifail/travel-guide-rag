"""Wikivoyage source via the MediaWiki Action API (https://en.wikivoyage.org/w/api.php).

Wikivoyage text is available under the Creative Commons Attribution-ShareAlike 4.0 licence
(CC BY-SA 4.0). Every answer links to the articles it used and credits Wikivoyage contributors,
and the UI states that adapted text is shared under the same licence. Wikimedia asks API clients
to send a descriptive User-Agent with contact details and to make requests one at a time.
"""
from __future__ import annotations

import logging
import os
import re
import time
from collections.abc import Iterable, Iterator
from urllib.parse import quote

import httpx

from .chunking import clean, split_text
from .pipeline import Document
from .store import Chunk

log = logging.getLogger(__name__)
API = "https://en.wikivoyage.org/w/api.php"
REQUEST_INTERVAL = 1.0
# destination -> country. Titles are Wikivoyage article names; redirects are followed.
DEFAULT_DESTINATIONS = {
    "Kuala Lumpur": "Malaysia", "Penang": "Malaysia", "Malacca": "Malaysia", "Langkawi": "Malaysia",
    "Ipoh": "Malaysia", "Cameron Highlands": "Malaysia", "Johor Bahru": "Malaysia", "Tioman": "Malaysia",
    "Perhentian Islands": "Malaysia", "Taman Negara": "Malaysia", "Kota Kinabalu": "Malaysia",
    "Kuching": "Malaysia", "Singapore": "Singapore", "Bangkok": "Thailand", "Chiang Mai": "Thailand",
    "Phuket": "Thailand", "Bali": "Indonesia", "Yogyakarta": "Indonesia", "Hanoi": "Vietnam",
    "Hoi An": "Vietnam", "Ho Chi Minh City": "Vietnam", "Siem Reap": "Cambodia", "Luang Prabang": "Laos",
    "Manila": "Philippines",
}
SKIP_SECTIONS = {"go next", "external links", "see also", "references"}
_HEADING = re.compile(r"^(={2,4})\s*(.+?)\s*\1\s*$", re.M)
PARENT_CHARS = 2400   # what the model reads
CHILD_CHARS = 450     # what gets embedded and matched


def user_agent() -> str:
    return os.getenv("WIKI_USER_AGENT", "jalan-jalan-rag/1.0 (portfolio demo; set WIKI_USER_AGENT to add contact)")


def fetch_article(title: str, client: httpx.Client) -> dict | None:
    params = {"action": "query", "format": "json", "formatversion": 2, "redirects": 1,
              "prop": "extracts|info", "explaintext": 1, "exsectionformat": "wiki", "inprop": "url",
              "titles": title}
    resp = client.get(API, params=params, timeout=60)
    resp.raise_for_status()
    pages = resp.json().get("query", {}).get("pages", [])
    if not pages or pages[0].get("missing") or not pages[0].get("extract"):
        log.warning("no Wikivoyage article for %r", title)
        return None
    return pages[0]


def article_to_document(page: dict, country: str) -> Document:
    title = page["title"]
    url = page.get("fullurl") or f"https://en.wikivoyage.org/wiki/{quote(title.replace(' ', '_'))}"
    return Document(id=f"wv:{page.get('pageid', title)}", title=title, url=url, text=page["extract"],
                    metadata={"destination": title, "country": country,
                              "revision": str(page.get("lastrevid", ""))})


def fetch_documents(destinations: dict[str, str] | Iterable[str], client: httpx.Client | None = None,
                    interval: float = REQUEST_INTERVAL) -> Iterator[Document]:
    items = destinations.items() if isinstance(destinations, dict) else ((d, "") for d in destinations)
    own = client is None
    client = client or httpx.Client(headers={"User-Agent": user_agent()}, follow_redirects=True)
    try:
        for i, (title, country) in enumerate(items):
            if i and own:
                time.sleep(interval)  # one request at a time, gently
            page = fetch_article(title, client)
            if page:
                yield article_to_document(page, country)
    finally:
        if own:
            client.close()


def split_sections(text: str) -> list[tuple[str, str]]:
    """Return (section path, body) pairs from a plain-text extract with == wiki == headings."""
    sections, path = [], ["Overview"]
    last = 0
    level_names: dict[int, str] = {}
    for m in _HEADING.finditer(text):
        sections.append((" > ".join(path), text[last:m.start()]))
        level = len(m.group(1))
        level_names = {k: v for k, v in level_names.items() if k < level}
        level_names[level] = m.group(2)
        path = [level_names[k] for k in sorted(level_names)]
        last = m.end()
    sections.append((" > ".join(path), text[last:]))
    return [(name, clean(body)) for name, body in sections if clean(body)]


def chunk_article(doc: Document) -> list[Chunk]:
    """Small-to-big: embed small child chunks, but store the parent section text they belong to."""
    chunks = []
    for name, body in split_sections(doc.text):
        if name.split(" > ")[0].lower() in SKIP_SECTIONS:
            continue
        for p_i, parent in enumerate(split_text(body, max_chars=PARENT_CHARS, overlap=200)):
            parent_id = f"{doc.id}:{name}:{p_i}"
            header = f"{doc.title} | {name}"
            meta = {**doc.metadata, "title": f"{doc.title}: {name}", "url": doc.url, "section": name,
                    "parent_id": parent_id, "parent_text": f"{header}\n{parent}"}
            for c_i, child in enumerate(split_text(parent, max_chars=CHILD_CHARS, overlap=60)):
                chunks.append(Chunk(f"{parent_id}:{c_i}", f"{header}\n{child}", meta))
    return chunks
