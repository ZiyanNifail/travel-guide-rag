"""Where the places in the guides are, for the page's map: python -m app.places

Writes worker/public/places/: index.json with every destination, and one file for each with the listings that its
articles give a position for. The page looks up the names in an answer there, so the search index needs no
positions. Run it again when places.json changes, or now and then to pick up edits, and commit the result.
"""
from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Callable, Iterable, Iterator
from pathlib import Path

import httpx

from .http import request_with_retry
from .sources import API, MIN_INTERVAL, PLACES, articles, main_article, new_client

log = logging.getLogger("app.places")
OUT_DIR = Path(__file__).parent.parent / "worker" / "public" / "places"
BATCH = 20  # articles in one request
NEAR = 1.5  # degrees from the destination, about 160 km. Farther off, the position is a slip or the place is not here

_LISTING = re.compile(r"\{\{\s*(?:listing|see|do|buy|eat|drink|sleep|go|marker)\s*(?=\|)", re.I)
_GEO = re.compile(r"\{\{\s*geo\s*\|\s*(-?[\d.]+)\s*\|\s*(-?[\d.]+)", re.I)
_COMMENT = re.compile(r"<!--.*?-->|<ref\b[^>]*/>|<ref\b.*?</ref>", re.S)
_LINK = re.compile(r"\[\[(?:[^\]|]*\|)?([^\]|]*)\]\]")
_OUTSIDE_LINK = re.compile(r"\[https?://\S+\s+([^\]]+)\]")
_REST = re.compile(r"'{2,}|</?[a-z][^>]*>|\{\{[^{}]*\}\}", re.I)


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def _fields(text: str, start: int) -> dict[str, str]:
    """The named values of the template that opens at `start`. A bar inside a link or an inner template is text."""
    depth, parts, last, i = 0, [], start, start
    while i < len(text):
        pair = text[i:i + 2]
        if pair in ("{{", "[["):
            depth, i = depth + 1, i + 2
        elif pair in ("}}", "]]"):
            depth, i = depth - 1, i + 2
            if not depth:
                parts.append(text[last:i - 2])
                break
        else:
            if text[i] == "|" and depth == 1:
                parts.append(text[last:i])
                last = i + 1
            i += 1
    pairs = (part.partition("=") for part in parts[1:])
    return {key.strip().lower(): value.strip() for key, sign, value in pairs if sign}


def _plain(value: str) -> str:
    value = _OUTSIDE_LINK.sub(r"\1", _LINK.sub(r"\1", value))
    return " ".join(_REST.sub("", value).replace("&nbsp;", " ").replace("&amp;", "&").split())


def _position(lat: str, lon: str) -> tuple[float, float] | None:
    try:
        north, east = round(float(lat), 5), round(float(lon), 5)
    except ValueError:
        return None
    return (east, north) if -90 <= north <= 90 and -180 <= east <= 180 and (north or east) else None


def listings(wikitext: str) -> Iterator[tuple[str, float, float]]:
    """(name, longitude, latitude) of every listing and marker that has a position."""
    text = _COMMENT.sub("", wikitext)
    for match in _LISTING.finditer(text):
        fields = _fields(text, match.start())
        name = _plain(fields.get("name", ""))
        position = _position(fields.get("lat", ""), fields.get("long", ""))
        if name and position:
            yield name, *position


def centre(wikitext: str) -> tuple[float, float] | None:
    match = _GEO.search(wikitext)
    return _position(match[1], match[2]) if match else None


def fetch_wikitext(titles: list[str], client: httpx.Client, sleep: Callable[[float], None] = time.sleep) -> dict[str, str]:
    """The source text of articles by the title that was asked for. A long reply comes in several parts."""
    texts: dict[str, str] = {}
    for start in range(0, len(titles), BATCH):
        params = {"action": "query", "format": "json", "formatversion": 2, "redirects": 1, "prop": "revisions",
                  "rvprop": "content", "rvslots": "main", "titles": "|".join(titles[start:start + BATCH])}
        renamed: dict[str, str] = {}
        found: dict[str, str] = {}
        more: dict = {}
        while True:
            resp = request_with_retry(client, "GET", API, params={**params, **more}, sleep=sleep)
            resp.raise_for_status()
            reply = resp.json()
            if "error" in reply:
                raise RuntimeError(f"Wikivoyage refused the request: {reply['error']['code']}")
            query = reply["query"]
            for change in (*query.get("normalized", []), *query.get("redirects", [])):
                renamed[change["from"]] = change["to"]
            found |= {page["title"]: page["revisions"][0]["slots"]["main"]["content"]
                      for page in query["pages"] if page.get("revisions")}
            sleep(MIN_INTERVAL)
            if "continue" not in reply:
                break
            more = reply["continue"]
        for title in titles[start:start + BATCH]:
            name = title
            for _ in range(3):
                name = renamed.get(name, name)
            if name not in found:
                raise RuntimeError(f"Wikivoyage has no article {title!r}.")
            texts[title] = found[name]
    return texts


def build(texts: dict[str, str]) -> tuple[list[dict], dict[str, list]]:
    """The index and the places of each destination, by its slug. The first listing of a name wins."""
    index, files = [], {}
    for name, place in PLACES.items():
        own = main_article(name)
        middle = centre(texts[own])
        if not middle:
            raise RuntimeError(f"The article {own!r} has no position.")
        places: dict[str, list] = {}
        for title in (own, *place["articles"]):
            for label, east, north in listings(texts[title]):
                if abs(east - middle[0]) > NEAR or abs(north - middle[1]) > NEAR:
                    log.warning("%s: %s is far away at %s, %s", name, label, north, east)
                    continue
                places.setdefault(label.lower(), [label, east, north])
        index.append({"name": name, "country": place["country"], "file": slug(name), "centre": middle})
        files[slug(name)] = sorted(places.values())
    return index, files


def write(index: list[dict], files: dict[str, list], out_dir: Path = OUT_DIR) -> None:
    def rows(items: Iterable) -> str:
        return "[\n" + ",\n".join(json.dumps(x, ensure_ascii=False, separators=(",", ":")) for x in items) + "\n]\n"
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "index.json").write_text(rows(index), encoding="utf-8")
    for name, places in files.items():
        (out_dir / f"{name}.json").write_text(rows(places), encoding="utf-8")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    titles = list(dict.fromkeys(article.title for article in articles()))
    with new_client() as client:
        index, files = build(fetch_wikitext(titles, client))
    write(index, files)
    for name, places in files.items():
        log.info("%s: %d places", name, len(places))


if __name__ == "__main__":
    main()
