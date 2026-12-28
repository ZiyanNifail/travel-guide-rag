"""Ingestion CLI: `python -m app.ingest [--destinations "Kuala Lumpur,Penang"]`."""
from __future__ import annotations

import argparse
import logging

from .config import get_settings
from .embeddings import build_embedder
from .pipeline import run_ingest
from .sources import PLACES, articles, chunk_article, fetch_documents
from .store import PgStore

TABLE = "wikivoyage_sea_next"  # PREVIEW ONLY: put back before merging


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Index Wikivoyage destination guides.")
    parser.add_argument("--destinations", help=f"comma-separated Wikivoyage article titles (default: all {len(PLACES)})")
    parser.add_argument("--country", default="", help="country of destinations that are not in places.json")
    args = parser.parse_args(argv)
    names = None
    if args.destinations:
        names = [name.strip() for name in args.destinations.split(",") if name.strip()]
        if not names:
            parser.error("--destinations is empty")
    todo = articles(names, args.country)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    s = get_settings()
    with PgStore(s.database_url, TABLE) as store:
        # Only a full run may remove articles: a run for a few destinations has not seen the others.
        stats = run_ingest(fetch_documents(todo), chunk_article, build_embedder(s), store, prune=names is None)
    logging.info("done: %s", stats)


if __name__ == "__main__":
    main()
