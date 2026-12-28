# Jalan-Jalan: ask travel guides to Malaysia and Southeast Asia

Ask a travel question in English or Malay and get an answer from Wikivoyage's guides, with a link to the exact section each statement came from.

**Live:** https://jalan-jalan.nifail-rag.workers.dev

It covers 65 destinations in Malaysia, Singapore, Brunei, Thailand, Indonesia, Vietnam, Cambodia, Laos and the Philippines. Questions to try:

- Plan a 3-day food trip in Penang on a budget.
- How do I get from KLIA to Kuala Lumpur city centre, and how much does it cost?
- KL or Malacca for a weekend with kids?
- Apa yang menarik untuk dilawati di Kuching?

## How it works

```mermaid
flowchart LR
    subgraph monthly [GitHub Actions, monthly, Python]
        A[Wikivoyage API] --> B[Split by section and listing] --> C[Embed with bge-m3]
    end
    C --> D[(Postgres with pgvector)]
    subgraph worker [Cloudflare Worker, TypeScript]
        U[Page] --> W[Embed the question] --> S[One SQL search] --> M[Hosted language model] --> U
    end
    S <--> D
```

- **Passages are small, and the model reads what is around them.** Text is split into passages of up to 400 characters that never cross a heading. A listing stays whole up to 800 characters, so its price stays with its name. The search matches passages; the model gets the matched passage with its neighbours from the same section.
- **Places are recognised by name**: "KL", "Melaka", "George Town", "Singapura", "Saigon", or a country in English or Malay. "KL or Malacca?" searches both guides with an equal share of passages from each, for up to four places. A country name searches all its destinations. The names are in `worker/src/places.json`.
- **Your filter wins.** If the country filter says Thailand and you ask about Penang, the search stays in Thailand and the model is told to say so.
- **Districts count as their city.** The listings of Kuala Lumpur, Bangkok, Singapore and Manila are in separate district articles. These are indexed under the city, as are those of Jakarta, George Town under Penang, Ubud under Bali and Ao Nang under Krabi.
- **Search runs inside Postgres**, in the function `wikivoyage_sea_search`. The Worker calls it once per question and drops passages that are too far from the question. If nothing is left, the page says so and no answer is written.
- **Answers** come from low-cost hosted models on Cloudflare Workers AI and are streamed. They are told to use only the passages found, to cite each one, and to reply in the language of the question.
- **Places in the answer get a pin on the map.** The page looks for the names of Wikivoyage's listings in the answer. Their positions are in `worker/public/places`, written by `python -m app.places`, so the search index holds none. A place without a position in the guide gets no pin.

## Data source and licence

- [Wikivoyage](https://en.wikivoyage.org), read through the [MediaWiki Action API](https://en.wikivoyage.org/w/api.php). No key is needed.
- Wikivoyage text is licensed [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The page credits Wikivoyage contributors, links every source to its article and section, and says that answers adapted from it are shared under the same licence. Keep that if you build on this.
- Requests are made one at a time, 6.5 seconds apart, because Wikimedia allows 10 a minute to clients that do not name a contact. They wait when Wikimedia asks them to. [Its etiquette](https://www.mediawiki.org/wiki/API:Etiquette) asks for a contact: set `WIKI_USER_AGENT` to add yours.

The index held 128 articles in 16,558 passages when measured on 28 December 2026 (5.6 million characters of guide text).

The map is drawn by [MapLibre](https://maplibre.org) from the free public tiles of [OpenFreeMap](https://openfreemap.org), with data © OpenStreetMap contributors. It needs no key. Visitors' browsers load the tiles from `tiles.openfreemap.org` directly; without them the page still answers.

Two live sources are added to an answer when the question calls for them (`worker/src/live.ts`). Neither needs a key, and without them the site answers from the guides alone:

- **Weather**: up to nine days for every destination, from [MET Norway's Locationforecast](https://api.met.no/weatherapi/locationforecast/2.0/documentation), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its hourly figures are summed up by local day. [Its terms](https://api.met.no/doc/TermsOfService) ask that a site names itself in the `user-agent` and keeps replies until they expire.
- **Exchange rates**: ringgit against 11 currencies, from central banks through [Frankfurter](https://frankfurter.dev). The Worker does the sums, so that the language model only copies them.

Malaysian train and bus timetables answer "how do I get there" (`worker/src/transit.ts`). They come from the [GTFS files on data.gov.my](https://developer.data.gov.my/realtime-api/gtfs-static), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and need no key:

- **Trains**: every KTMB train, and the LRT, MRT, monorail and BRT lines of Kuala Lumpur. The Worker works out the quickest way with up to four rides, short walks between stations included.
- **Buses**: Rapid Penang, Rapid KL, and BAS.MY in Kangar, Alor Setar, Kota Bharu, Kuala Terengganu, Malacca, Johor Bahru and Kuching. It finds the direct buses to a stop, or describes a bus by its number.

`python -m app.transit` downloads them, which takes about four minutes because data.gov.my allows four requests a minute, and writes `worker/public/transit`. Run it when an operator publishes a new timetable, then commit the files. After a timetable's last day the answers say that it has ended, and leave out KTMB's departure times.

## Set it up yourself

You need a [Supabase](https://supabase.com) project, a [Cloudflare](https://dash.cloudflare.com) account and Node 24.

1. **Database.** Run `db/schema.sql` in the Supabase SQL editor. It creates the table, the read functions the site uses, a daily count of questions, and a role named `rag_ingest` that can write to this table only. Give that role a login and a password of your own:
   `alter role rag_ingest login password '...';`
2. **Index.** Add these repository secrets on GitHub, then run the workflow "Update the index" from the Actions tab. It also runs on the first day of each month at 05:00 UTC. GitHub pauses scheduled workflows in a public repository after 60 days without a commit; the Actions tab then shows a button to turn them on again.
   - `DATABASE_URL`: the session pooler connection string (port 5432), in the form `postgresql://rag_ingest.<project-ref>:<password>@<pooler host>:5432/postgres`. The username is `rag_ingest.<project-ref>`, not just `rag_ingest`; `<project-ref>` is the ID in your Supabase project's address
   - `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`: the token needs the permissions "Workers AI: Read" and, to deploy from GitHub, "Workers Scripts: Edit" and "Account Settings: Read"
   - `CLOUDFLARE_AI_TOKEN`: optional, a second token with only "Workers AI: Read". The workflow then uses it instead, so that a job that installs Python packages cannot deploy
   - Optional, as a repository variable: `WIKI_USER_AGENT`, for example `my-guides/1.0 (https://example.org)`
3. **Site.** Put your project's address in `SUPABASE_URL` in `worker/wrangler.jsonc`, then:

   ```bash
   cd worker
   npm ci
   npx wrangler secret put SUPABASE_KEY   # the publishable key, not the secret one
   npm run deploy
   ```

   After this first time, a merge into `main` that changes `worker/` puts the site live by itself. Pull requests get no public preview, because an old version would stay reachable on its link.

To run it on your own machine, copy `.env.example` to `.env` for ingestion and `worker/.dev.vars.example` to `worker/.dev.vars` for the site:

```bash
pip install -r requirements.txt
python -m app.ingest --destinations "Kuala Lumpur,Penang,Malacca"
cd worker && npm run dev   # uses your Cloudflare account for the models
```

A run with `--destinations` adds or refreshes those destinations only. Any Wikivoyage article title works; one that is not in `places.json` also needs `--country`. A full run makes the index match `places.json`, so other destinations are removed again: add them there to keep them. If an article cannot be read, the run stops with its name and removes nothing.

Python packages are pinned with their hashes. To change or update them, edit `requirements.in`, then run:

```bash
uv pip compile --universal --python-version 3.12 --generate-hashes --upgrade requirements.in -o requirements.txt
uv pip compile --universal --python-version 3.12 --generate-hashes --upgrade requirements-dev.in -o requirements-dev.txt
```

## Limits

Each visitor can ask five questions a minute and 15 a day, and the site answers 80 questions a day in total. The numbers are in `worker/wrangler.jsonc` and `daily` in `worker/src/index.ts`. A day starts at midnight UTC, when the free allowance of Workers AI does. The database counts the questions under a keyed hash of the visitor's address that changes every day, and does not store the address.

## Tests

```bash
pip install -r requirements-dev.txt && pytest -q
cd worker && npm ci && npm run check && npm test
```

Both run offline. The Worker tests apply `db/schema.sql` to an in-memory Postgres and search it. Set `TEST_DATABASE_URL` to an empty Postgres with pgvector to test the Python storage code against a real one, as CI does.

## Limits

- Wikivoyage is written by volunteers, so prices, hours and listings can be out of date. Check official sources for visas, safety and health advice.
- Answers are written by a small language model and can be wrong or leave something out. Read the linked section before relying on one.
- Tables and side boxes in the guides are not indexed, because the API leaves them out of its plain text. That includes warning boxes, a few bus timetables and the embassy lists of Kuala Lumpur and Bangkok.
- Bali and Phuket are split into many articles. Only Ubud, Kuta, Seminyak, Patong and Phuket Town are included besides the main ones.
- The timetables hold no fares, no KLIA Ekspres and no long-distance buses. The files for buses in Ipoh and Seremban list no trips, so those are left out. Delays and closures are not known.
- Places outside `places.json` are still found if a guide mentions them, but they do not get their own share of a comparison.

## Licence

MIT for the code. The fonts in `worker/public/fonts` and MapLibre in `worker/public/vendor` have their own licences, included there. Guide text and the positions in `worker/public/places` are CC BY-SA 4.0, by Wikivoyage contributors.
