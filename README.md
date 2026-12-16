# Jalan-Jalan: a travel concierge for Malaysia and Southeast Asia

Ask travel questions in English or Malay and get practical, cited answers grounded in Wikivoyage's destination guides: where to eat, how to get around, what it costs. Built as a template for travel agencies, hotels and tourism boards that want a concierge chatbot which sticks to real guide content instead of inventing places.

> "How do I get from KLIA to Kuala Lumpur city centre, and how much does it cost?" → the train and bus options with the fares the guide lists, linked to the Kuala Lumpur article.

![stack](https://img.shields.io/badge/FastAPI-Claude-ea580c) ![stack](https://img.shields.io/badge/Qdrant-Cloud-dc244c) ![license](https://img.shields.io/badge/license-MIT-blue)

## What it shows

| Technique | Where |
|---|---|
| **Small-to-big (parent-child) retrieval**: short child chunks are embedded for precise matching, and the model reads the whole parent section they came from | `app/sources.py` → `chunk_article`, `app/engine.py` → `TravelEngine.retrieve` |
| **Structure-aware chunking** that follows the guide's own headings (`Eat > Budget`, `Get in > By plane`) and drops sections like *Go next* | `app/sources.py` → `split_sections` |
| **Query-aware destination routing** with local aliases (KL, Melaka, George Town, JB, Saigon, Jogja), so "KL or Penang?" retrieves from both guides | `app/engine.py` |
| **Bilingual answers**: replies in the language of the question | `app/engine.py` → persona |
| **Grounded, streamed answers** with numbered citations and a prompt-injection guard | `app/rag.py`, `POST /api/ask/stream` |
| **Licence compliance built in**: CC BY-SA attribution and source links in every answer and in the UI footer | `app/main.py` |

## Architecture

```mermaid
flowchart LR
    subgraph Ingestion [GitHub Actions, monthly]
        A[Wikivoyage API] --> B[Heading-aware splitter]
        B --> P[Parent sections ~2,400 chars]
        P --> K[Child chunks ~450 chars]
        K --> C[Embeddings API<br/>Voyage / OpenAI / Gemini]
        C --> D[(Qdrant Cloud<br/>child vectors + parent text)]
    end
    subgraph Serving [Render web service]
        U[Browser UI] --> F[FastAPI]
        F -->|detect destination, embed query| D
        D -->|best child per parent| X[Swap child for parent section]
        X -->|sources + question| G[Claude]
        G -->|cited answer, streamed| U
    end
```

## Tech stack

Python 3.12 · FastAPI · Anthropic Claude (`claude-sonnet-5-5`, configurable) · Voyage AI embeddings (or OpenAI / Gemini) · Qdrant Cloud · Docker · Render · GitHub Actions · pytest

## Data source and licence

- **Wikivoyage** via the MediaWiki Action API (`https://en.wikivoyage.org/w/api.php`, plain-text extracts), no key needed. 24 destinations across Malaysia, Singapore, Thailand, Indonesia, Vietnam, Cambodia, Laos and the Philippines are indexed by default; add any article title.
- Wikivoyage text is licensed **[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)**. The app credits Wikivoyage contributors, links every answer to the articles it used, and states that adapted answers are shared under the same licence. Keep that attribution if you build on this.
- The ingester sends one request at a time with a descriptive `User-Agent`. Set `WIKI_USER_AGENT` to include your own contact URL or email, as [Wikimedia's API etiquette](https://www.mediawiki.org/wiki/API:Etiquette) asks.

## Deploy it (all cloud, free tiers)

1. **Vector database**: create a free cluster on [Qdrant Cloud](https://cloud.qdrant.io) and copy its URL and API key. (One cluster can also host the PaperPilot collection.)
2. **Keys**: get an [Anthropic API key](https://console.anthropic.com) and a [Voyage AI](https://www.voyageai.com) key (or use OpenAI / Gemini embeddings, see `.env.example`).
3. **Index the guides**: in your GitHub repo add secrets `EMBED_API_KEY`, `QDRANT_URL` and `QDRANT_API_KEY`, then run **Actions → Ingest Wikivoyage guides → Run workflow**.
4. **Serve**: on [Render](https://render.com) choose *New → Blueprint*, pick this repo (it reads `render.yaml`), and fill in `ANTHROPIC_API_KEY`, `EMBED_API_KEY`, `QDRANT_URL` and `QDRANT_API_KEY`.
5. Open the Render URL and plan a trip.

The same Docker image also runs on Railway, Fly.io, Google Cloud Run or Azure Container Apps.

## Run locally (optional)

```bash
cp .env.example .env          # fill in keys
pip install -r requirements.txt
python -m app.ingest --destinations "Kuala Lumpur,Penang,Malacca"
uvicorn app.main:app --reload # http://localhost:8000
```

No keys yet? `EMBED_PROVIDER=hash LLM_PROVIDER=echo VECTOR_STORE=memory` runs the whole pipeline offline.

## API

| Method | Path | Body | Returns |
|---|---|---|---|
| `POST` | `/api/ask` | `{"question": "...", "filters": {"country": "Malaysia", "destination": "Penang"}}` | `{"answer", "sources": [...]}` |
| `POST` | `/api/ask/stream` | same | SSE events: `sources`, `token`, `done` |
| `GET` | `/api/options/country` · `/destination` | | filter values |
| `GET` | `/api/stats` | | number of indexed chunks |
| `GET` | `/docs` | | interactive OpenAPI docs |

## Example questions

- Plan a 3-day food trip in Penang on a budget.
- How do I get from KLIA to Kuala Lumpur city centre, and how much does it cost?
- KL or Malacca for a weekend with kids?
- Apa yang menarik untuk dilawati di Kuching?

## Configuration

All settings are environment variables; see [`.env.example`](.env.example). Key ones: `CLAUDE_MODEL`, `CLAUDE_EFFORT`, `EMBED_BASE_URL`, `EMBED_MODEL`, `EMBED_DIM`, `VECTOR_STORE`, `QDRANT_URL`, `WIKI_USER_AGENT`, `TOP_K` (parent sections per answer), `RATE_LIMIT_PER_MINUTE`.

## Tests

```bash
pip install -r requirements-dev.txt
pytest -q                     # offline: mocked Wikivoyage API, in-memory stores
```

## Project layout

```
app/
  sources.py     Wikivoyage client + heading-aware parent/child chunker
  engine.py      destination routing + small-to-big retrieval
  rag.py         prompt, citations, streaming
  store.py       Qdrant / pgvector / in-memory adapters
  embeddings.py  OpenAI-compatible embeddings client
  llm.py         Claude client (Anthropic SDK)
  web.py, main.py, static/index.html
tests/
```

## Limitations

Wikivoyage is written by volunteers, so prices, hours and listings can be out of date. Always check official sources for visas, safety and health advice.

## License

MIT for the code. Wikivoyage content is CC BY-SA 4.0, © Wikivoyage contributors.
