"""Travel RAG engine: destination-aware, small-to-big retrieval.

Small "child" chunks (a few sentences, often one listing) are embedded so a question like
"cheap nasi lemak near Bukit Bintang" matches precisely. The model then reads the larger
"parent" section the child came from, so it sees the surrounding context: neighbourhood, prices,
opening hours. Questions that name a destination ("KL", "Melaka", "Saigon") are filtered to it.
"""
from __future__ import annotations

import re
import time
from functools import lru_cache

from .config import get_settings
from .embeddings import build_embedder
from .llm import build_llm
from .rag import RagEngine
from .store import Chunk, Hit, build_store

ALIASES = {
    "kl": "Kuala Lumpur", "melaka": "Malacca", "george town": "Penang", "georgetown": "Penang",
    "pulau pinang": "Penang", "jb": "Johor Bahru", "kk": "Kota Kinabalu", "pulau tioman": "Tioman",
    "pulau langkawi": "Langkawi", "saigon": "Ho Chi Minh City", "hcmc": "Ho Chi Minh City",
    "jogja": "Yogyakarta", "jogjakarta": "Yogyakarta", "angkor": "Siem Reap",
}


class TravelEngine(RagEngine):
    card_fields = ("title", "url", "destination", "country", "section")
    persona = (
        "You are Jalan-Jalan, a friendly travel concierge for Malaysia and Southeast Asia. Give practical, "
        "itinerary-ready answers: what to do, where, how to get there and what it costs. Keep prices, "
        "currencies, phone numbers and opening hours exactly as the sources state them, and say they may "
        "be out of date. Reply in the language the traveller writes in (for example Malay or English). "
        "For safety, visas or health, point travellers to official government advice as well."
    )
    child_pool = 4                # child chunks fetched per parent slot
    _dest_cache: tuple[float, list[str]] = (0.0, [])

    def known_destinations(self) -> list[str]:
        ts, dests = self._dest_cache
        if time.time() - ts > 600 or not dests:
            dests = self.store.distinct("destination")
            self._dest_cache = (time.time(), dests)
        return dests

    def detect_destinations(self, question: str) -> list[str]:
        q = question.lower()
        known = self.known_destinations()
        found = [d for d in known if re.search(rf"\b{re.escape(d.lower())}\b", q)]
        for alias, dest in ALIASES.items():
            if dest in known and dest not in found and re.search(rf"\b{re.escape(alias)}\b", q):
                found.append(dest)
        return found

    def _children(self, question: str, vector, filters: dict) -> list[Hit]:
        filters = dict(filters)
        dests = [filters.pop("destination")] if filters.get("destination") else []
        if not dests and not filters.get("country"):
            dests = self.detect_destinations(question)
        k = self.top_k * self.child_pool
        if not dests:
            return self.store.search(vector, k, filters)
        hits = []
        for dest in dests[:4]:  # "KL or Penang for a weekend?" compares both
            hits.extend(self.store.search(vector, max(k // len(dests), self.top_k), {**filters, "destination": dest}))
        return sorted(hits, key=lambda h: h.score, reverse=True)

    def retrieve(self, question: str, filters: dict | None = None) -> list[Hit]:
        children = self._children(question, self.embedder.embed_query(question), filters or {})
        parents: dict[str, Hit] = {}
        for hit in children:  # best-scoring child wins; the model reads its whole parent section
            meta = hit.chunk.metadata
            pid = meta.get("parent_id", hit.chunk.id)
            if pid not in parents:
                parent_meta = {k: v for k, v in meta.items() if k != "parent_text"}
                parents[pid] = Hit(Chunk(pid, meta.get("parent_text", hit.chunk.text), parent_meta), hit.score)
            if len(parents) == self.top_k:
                break
        return list(parents.values())


@lru_cache
def get_engine() -> TravelEngine:
    s = get_settings()
    return TravelEngine(build_embedder(s), build_store(s, ("destination", "country", "section")), build_llm(s),
                        s.top_k)
