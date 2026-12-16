"""Ingestion CLI: `python -m app.ingest --destinations "Kuala Lumpur,Penang"`."""
from __future__ import annotations

import argparse
import logging

from .config import get_settings
from .embeddings import build_embedder
from .pipeline import run_ingest
from .sources import DEFAULT_DESTINATIONS, chunk_article, fetch_documents
from .store import build_store


def main() -> None:
    p = argparse.ArgumentParser(description="Index Wikivoyage destination guides.")
    p.add_argument("--destinations", help="comma-separated Wikivoyage article titles (default: 24 in SE Asia)")
    p.add_argument("--country", default="", help="country label for --destinations")
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.destinations:
        dests = {d.strip(): DEFAULT_DESTINATIONS.get(d.strip(), args.country)
                 for d in args.destinations.split(",") if d.strip()}
    else:
        dests = DEFAULT_DESTINATIONS
    s = get_settings()
    stats = run_ingest(fetch_documents(dests), chunk_article, build_embedder(s),
                       build_store(s, ("destination", "country", "section")))
    logging.info("done: %s", stats)


if __name__ == "__main__":
    main()
