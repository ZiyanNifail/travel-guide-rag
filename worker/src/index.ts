import { handle } from "./core/ask";
import { relevant, rpc, vectorText } from "./core/db";
import { embedTexts } from "./core/embed";
import { AppError } from "./core/http";
import type { AppSpec, Env, Hit, Stats } from "./core/types";
import { live, liveNote } from "./live";
import { countryOf, scope } from "./places";
import { transit, transitNote } from "./transit";

const TABLE = "wikivoyage_sea";
/** Divides evenly between two, three or four places. With the text around each passage this is about 2,500 tokens. */
const PASSAGES = 12;
/** Lowest cosine similarity worth showing. Related bge-m3 pairs score about 0.5 to 0.85, unrelated ones 0.25 to 0.35. */
const RELEVANCE_FLOOR = 0.4;

export const spec: AppSpec = {
  persona: `You are Jalan-Jalan, a friendly travel concierge for Malaysia and Southeast Asia.
Give practical answers: what to do, where it is, how to get there and what it costs.
Keep prices, currencies, phone numbers and opening hours exactly as the sources state them, and mention that they may be out of date.
When the question compares places, cover each of them.
For safety, visas or health, also tell travellers to check official government advice.`,
  filters: ["country", "destination", "section"],
  daily: { name: "jalan-jalan", visitor: 15, site: 80 },
  async retrieve(env, question, filters) {
    const home = filters.destination && countryOf(filters.destination);
    if (home && filters.country && home !== filters.country) {
      throw new AppError(400, "bad_request", `${filters.destination} is in ${home}, not ${filters.country}. Change one of the two filters.`);
    }
    const { places } = scope(question, filters);
    const addLive = live(question, filters);
    const timetables = transit(env, question, filters);
    const [vector] = await embedTexts(env, [question]);
    const hits = await rpc<Hit[]>(env, `${TABLE}_search`, {
      query_embedding: vectorText(vector!), match_count: PASSAGES, filter: filters, places: places.length ? places : [{}],
    });
    const found = relevant(hits, RELEVANCE_FLOOR);
    const missed = scope(question, filters).outside.join(", ");
    if (missed && !found.length) {
      const limit = filters.destination ?? filters.country;
      throw new AppError(400, "bad_request", `The filter is set to ${limit}, so nothing about ${missed} was searched. Change the filter to ask about ${missed}.`);
    }
    return [...await timetables, ...await addLive(found)];
  },
  /** When the visitor's filter leaves out a place they ask about, the answer has to say so. Live sources need a word too. */
  note(question, filters) {
    const missed = scope(question, filters).outside.join(", ");
    const limit = filters.destination ?? filters.country;
    const limited = missed && `The visitor's filter limited this search to ${limit}, so nothing about ${missed} was searched. Say that in your first sentence, then answer for ${limit}.`;
    return [limited, liveNote(question, filters), transitNote(question, filters)].filter(Boolean).join("\n\n");
  },
  card: ({ metadata: m }) => ({ destination: m.destination, country: m.country, heading: m.heading }),
  context: ({ content, metadata }) => (metadata.context as string | undefined) ?? content,
  facets: (env) => rpc<Record<string, string[]>>(env, `${TABLE}_facets`, {}),
  stats: (env) => rpc<Stats>(env, `${TABLE}_stats`, {}),
};

export default {
  fetch: (request, env, ctx) => handle(spec, request, env, ctx),
} satisfies ExportedHandler<Env>;
