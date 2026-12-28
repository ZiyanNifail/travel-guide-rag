import { afterEach, describe, expect, it, vi } from "vitest";
import places from "../src/places.json";
import worker, { spec } from "../src/index";
import { mentions, scope } from "../src/places";
import { details } from "../public/site.js";
import { ask, ctx, events, fakeAi, fakeEnv, hit, modelStream, route } from "./helpers";

const searched = (question: string, filters = {}) => scope(question, filters).places.map((p) => Object.values(p)[0]);

afterEach(() => vi.restoreAllMocks());

describe("places named in a question", () => {
  it.each([
    ["KL or Malacca for a weekend with kids?", ["Kuala Lumpur", "Malacca"]],
    ["Melaka or George Town?", ["Malacca", "Penang"]],
    ["georgetown food", ["Penang"]],
    ["Berapa tambang bas dari Pulau Pinang ke Singapura?", ["Penang", "Singapore"]],
    ["jb to Saigon", ["Johor Bahru", "Ho Chi Minh City"]],
    ["Apa yang menarik untuk dilawati di Kuching?", ["Kuching"]],
    ["Hà Nội hay Hội An?", ["Hanoi", "Hoi An"]],
    ["KK's best beaches", ["Kota Kinabalu"]],
    ["KL-Singapore bus", ["Kuala Lumpur", "Singapore"]],
    ["Is Ubud quieter than Patong?", ["Bali", "Phuket"]],
    ["Penang, Pulau Pinang, George Town", ["Penang"]],
    ["Perhentian or Tioman?", ["Perhentian Islands", "Tioman"]],
    ["Is Perhentian Island good in December?", ["Perhentian Islands"]],
    ["Bagaimana ke Perhentian dari Kuala Lumpur?", ["Perhentian Islands", "Kuala Lumpur"]],
    ["Compare Penang, Ipoh, Malacca, KL and Langkawi", ["Penang", "Ipoh", "Malacca", "Kuala Lumpur"]],
    ["Krabi or Koh Samui in March?", ["Krabi", "Ko Samui"]],
    ["Hatyai food", ["Hat Yai"]],
    ["Đà Nẵng to Huế by train", ["Da Nang", "Hue"]],
    ["Trekking from Hanoi to Sapa", ["Hanoi", "Sa Pa"]],
    ["Sapa in January, how cold is it?", ["Sa Pa"]],
    ["best time to visit sapa", ["Sa Pa"]],
    ["hotel di genting", ["Genting Highlands"]],
    ["makan apa di bandung", ["Bandung"]],
    ["hanoi to hue train", ["Hanoi", "Hue"]],
    ["Halong Bay cruise", ["Ha Long Bay"]],
    ["Gili Trawangan or Komodo?", ["Lombok", "Labuan Bajo"]],
    ["Medan and Danau Toba", ["Medan", "Lake Toba"]],
    ["Apa yang best di Bandung?", ["Bandung"]],
    ["Brunei for a weekend", ["Brunei"]],
  ])("%s", (question, expected) => expect(searched(question)).toEqual(expected));

  it("searches a whole country, in English or Malay, unless one of its places is named too", () => {
    expect(scope("Pantai terbaik di Kemboja atau Filipina?", {}).places).toEqual([{ country: "Cambodia" }, { country: "Philippines" }]);
    expect(scope("Thailand or Bali?", {}).places).toEqual([{ country: "Thailand" }, { destination: "Bali" }]);
    expect(scope("Which part of Malaysia is best, Penang or KL?", {}).places).toEqual([{ destination: "Penang" }, { destination: "Kuala Lumpur" }]);
  });

  it.each([
    "Sapa boleh bantu saya?",        // "who", not Sa Pa
    "Medan Selera terbaik?",         // "food court", not Medan
    "Mana nak cari air bandung?",    // a drink
    "ikut sapa pergi?",
    "Is the situation genting?",
    "What hue is the sea?",
    "Is it ok kk thanks",            // chat for "okay", not Kota Kinabalu
    "Stesen Sg Buloh",               // short for "sungai", not Singapore
    "Di mana perhentian bas?",       // "bus stop", not the Perhentian Islands
    "Perhentian bas terdekat?",
    "Di mana Perhentian Teksi?",
    "Tempat Perhentian yang selesa?",
    "Berapa tiket pergi kembali?",   // "return ticket", not Bali
    "Can I balik kampung by klia transit?",
    "Best Thai food?",
    "Ho Chi Minh's mausoleum",       // it is in Hanoi
  ])("finds no place in: %s", (question) => expect(searched(question)).toEqual([]));

  it("reads the longest name first", () => {
    expect(searched("Tiket Taman Negara Bako berapa?")).toEqual(["Kuching"]);
    expect(searched("Taman Negara atau Cameron Highlands?")).toEqual(["Taman Negara", "Cameron Highlands"]);
  });

  it("has names made of plain letters, each meaning one place", () => {
    const names = [...Object.entries(places.destinations).flatMap(([name, d]) => [name, ...d.aliases]), ...Object.entries(places.countries).flat(2)];
    for (const name of names) expect(name).toMatch(/^[A-Za-z]+( [A-Za-z]+)*$/);
    for (const [name, { aliases }] of Object.entries(places.destinations)) {
      for (const known of [name, ...aliases]) expect(mentions(known).map((m) => m.place.name)).toEqual([name]);
    }
  });
});

describe("the visitor's filter", () => {
  it("wins over places in the question, and the ones left out are reported", () => {
    expect(scope("What should I eat in Penang?", { country: "Thailand" })).toEqual({ places: [], outside: ["Penang"] });
    expect(scope("KL or Bangkok?", { country: "Malaysia" })).toEqual({ places: [{ destination: "Kuala Lumpur" }], outside: ["Bangkok"] });
    expect(scope("KL or Melaka?", { destination: "Kuala Lumpur" })).toEqual({ places: [{ destination: "Kuala Lumpur" }], outside: ["Melaka"] });
    expect(scope("Beaches in Thailand?", { country: "Malaysia" })).toEqual({ places: [], outside: ["Thailand"] });
  });

  it("does not conflict with the country it lies in", () => {
    expect(scope("Best of Malaysia?", { destination: "Penang" }).outside).toEqual([]);
    expect(scope("Best of Malaysia?", { country: "Malaysia" }).outside).toEqual([]);
    expect(scope("Best of Penang?", { section: "Eat" })).toEqual({ places: [{ destination: "Penang" }], outside: [] });
  });
});

/** Asks the Worker, with `rows` as the search result. Returns the reply, what SQL received and what the model read. */
async function run(question: string, filters = {}, rows: object[] = [row()]) {
  const db = route({ "db.test": (req) => Response.json(req.url.endsWith("_stats") ? { chunks: 5, documents: 1, updated_at: null } : rows) });
  vi.stubGlobal("fetch", db);
  const AI = fakeAi(() => modelStream("Yes [1]."));
  const resp = await worker.fetch(ask({ question, filters }) as any, fakeEnv({ AI }), ctx());
  const body = resp.ok ? await events(resp) : await resp.json() as any;
  const [system, user] = AI.calls[0]?.input.messages.map((m: any) => m.content) ?? [];
  return { status: resp.status, body, args: await db.calls[0]?.json() as any, system, user };
}
const row = (over = {}) => hit("a", {
  content: "George Town (Malaysia) | Eat > Budget\nHameediyah, RM10.",
  metadata: {
    title: "George Town (Malaysia)", url: "https://en.wikivoyage.org/wiki/George_Town_(Malaysia)#Budget", country: "Malaysia",
    destination: "Penang", section: "Eat", heading: "Eat > Budget", part: "wv:1#Budget:0",
    context: "George Town (Malaysia) | Eat > Budget\nKapitan, 24 hours.\nHameediyah, RM10.",
  }, ...over,
});

describe("answering", () => {
  it("asks for all named places in one search", async () => {
    const { args, system } = await run("KL or Malacca for a weekend with kids?");
    expect(args).toMatchObject({ filter: {}, places: [{ destination: "Kuala Lumpur" }, { destination: "Malacca" }] });
    expect(system).not.toContain("limited this search");
  });

  it("searches everything when no place is named", async () => {
    expect((await run("Where are the best beaches?")).args.places).toEqual([{}]);
  });

  it("shows the matched passage on the card and gives the model the part around it", async () => {
    const { body, user } = await run("Cheap food in Penang?");
    expect(body[0].sources[0]).toMatchObject({ title: "George Town (Malaysia)", snippet: "Hameediyah, RM10.", destination: "Penang", country: "Malaysia", heading: "Eat > Budget" });
    expect(body[0].sources[0].url).toMatch(/#Budget$/);
    expect(user).toContain("Kapitan, 24 hours.\nHameediyah, RM10.");
  });

  it("tells the model when the filter leaves out a place in the question", async () => {
    const { args, system } = await run("What should I eat in Penang?", { country: "Thailand" });
    expect(args).toMatchObject({ filter: { country: "Thailand" }, places: [{}] });
    expect(system).toContain("limited this search to Thailand, so nothing about Penang was searched");
    expect((await run("What should I eat in Penang?")).system).not.toContain("limited this search"); // nothing carries over
  });

  it("explains the conflict when the filter leaves nothing to answer from", async () => {
    const { status, body } = await run("Is Penang Hill worth it?", { country: "Thailand" }, []);
    expect([status, body.error.code]).toEqual([400, "bad_request"]);
    expect(body.error.message).toContain("Thailand");
    expect(body.error.message).toContain("Penang");
  });

  it("rejects a destination that is not in the chosen country", async () => {
    const { status, body } = await run("What should I eat?", { country: "Thailand", destination: "Penang" });
    expect([status, body.error.message]).toEqual([400, "Penang is in Malaysia, not Thailand. Change one of the two filters."]);
  });

  it("shows no sources for a question unrelated to the guides", async () => {
    const { body } = await run("How do I fix a carburetor?", {}, [row({ score: 0.3 })]);
    expect(body).toEqual([{ type: "sources", sources: [] }, { type: "done", stop_reason: "no_match" }]);
  });
});

describe("the line under a source", () => {
  const line = (over = {}) => details({ title: "George Town (Malaysia)", heading: "Eat > Budget", destination: "Penang", country: "Malaysia", ...over }, {} as any).filter(Boolean).join(", ");
  it("names the section and place, without repeating the title", () => {
    expect(line({ title: "Kuta", destination: "Bali", country: "Indonesia" })).toBe("Eat: Budget, Bali, Indonesia");
    expect(line()).toBe("Eat: Budget, Penang");
    expect(line({ title: "Kuala Lumpur/Golden Triangle", destination: "Kuala Lumpur" })).toBe("Eat: Budget, Malaysia");
    expect(line({ title: "Singapore/Chinatown", destination: "Singapore", country: "Singapore", heading: "Sleep" })).toBe("Sleep");
  });
});

it("spec lists the filters the page offers", () => expect(spec.filters).toEqual(["country", "destination", "section"]));
