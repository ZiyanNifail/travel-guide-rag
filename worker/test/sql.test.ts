import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { database, insertChunk, unit } from "./helpers";

const T = "wikivoyage_sea";
let db: PGlite;

/** A vector whose cosine similarity to unit(0) is `score`. */
const like = (score: number) => unit(0).map((_, i) => (i === 0 ? score : i === 1 ? Math.sqrt(1 - score * score) : 0));

interface Row { place: string; country?: string; heading?: string; part?: string; n?: number; score: number; text?: string }
async function add(target: PGlite, { place, country = "Malaysia", heading = "Eat", part = "0", n = 0, score, text = "text" }: Row) {
  const doc = `wv:${place}`;
  const partId = `${doc}#${heading}:${part}`;
  await insertChunk(target, T, `${partId}:0${n}`, doc, `${place} | ${heading}\n${text}`, {
    title: place, url: "https://x.org", destination: place, country, section: heading.split(" > ")[0], heading, part: partId,
  }, like(score));
}
const search = async (args: { count?: number; filter?: object; places?: object[] } = {}, target = db) =>
  (await target.query<any>(`select * from ${T}_search($1, $2, $3, $4)`, [
    JSON.stringify(unit(0)), args.count ?? 12, JSON.stringify(args.filter ?? {}), JSON.stringify(args.places ?? [{}]),
  ])).rows;
const places = (rows: any[]) => rows.map((r) => r.metadata.destination);

beforeAll(async () => {
  db = await database();
  // Malacca matches better throughout, as it did when the comparison lost Kuala Lumpur.
  for (let i = 0; i < 10; i++) {
    await add(db, { place: "Malacca", part: `${i}`, score: 0.9 - i * 0.01 });
    await add(db, { place: "Kuala Lumpur", part: `${i}`, score: 0.6 - i * 0.01, heading: i < 5 ? "Eat > Budget" : "See" });
  }
  await add(db, { place: "Tioman", score: 0.5 });
  await add(db, { place: "Phuket", country: "Thailand", score: 0.7 });
  await add(db, { place: "Bangkok", country: "Thailand", score: 0.65 });
});

describe("search function", () => {
  it("returns the closest passage first, scored by cosine similarity", async () => {
    const [first] = await search({ count: 3 });
    expect(first).toMatchObject({ id: "wv:Malacca#Eat:0:00", content: "Malacca | Eat\ntext" });
    expect(first.score).toBeCloseTo(0.9, 2);
  });

  it("gives every place a fair share, however much better one of them matches", async () => {
    expect(places(await search({ count: 12 }))).not.toContain("Tioman");
    const rows = await search({ count: 6, places: [{ destination: "Kuala Lumpur" }, { destination: "Malacca" }] });
    expect(places(rows)).toEqual(["Malacca", "Kuala Lumpur", "Malacca", "Kuala Lumpur", "Malacca", "Kuala Lumpur"]);
  });

  it("lets the other places use the turns of a place with few passages", async () => {
    const rows = await search({ count: 6, places: [{ destination: "Tioman" }, { destination: "Malacca" }] });
    expect(places(rows).sort()).toEqual(["Malacca", "Malacca", "Malacca", "Malacca", "Malacca", "Tioman"]);
  });

  it("searches all destinations of a country, next to a single destination", async () => {
    const rows = await search({ count: 4, places: [{ country: "Thailand" }, { destination: "Malacca" }] });
    expect(places(rows)).toEqual(["Malacca", "Phuket", "Malacca", "Bangkok"]);
  });

  it("uses at most four places", async () => {
    const five = ["Tioman", "Phuket", "Bangkok", "Kuala Lumpur", "Malacca"].map((destination) => ({ destination }));
    expect(new Set(places(await search({ places: five })))).toEqual(new Set(["Tioman", "Phuket", "Bangkok", "Kuala Lumpur"]));
  });

  it("applies the visitor's filter to every place", async () => {
    expect(await search({ filter: { country: "Thailand" }, places: [{ destination: "Malacca" }] })).toEqual([]);
    expect(places(await search({ filter: { country: "Thailand" } }))).toEqual(["Phuket", "Bangkok"]);
    expect(places(await search({ filter: { destination: "Tioman" }, places: [{ destination: "Malacca" }] }))).toEqual(["Tioman"]);
  });

  it("finds subsections when a section is chosen", async () => {
    const rows = await search({ filter: { destination: "Kuala Lumpur", section: "Eat" } });
    expect(rows.map((r) => r.metadata.heading)).toEqual(Array(5).fill("Eat > Budget"));
  });

  it("finds combined sections, such as See and do, under each of their topics", async () => {
    const own = await database();
    await add(own, { place: "Singapore", heading: "See and do > Beaches", score: 0.8 });
    await add(own, { place: "Kuala Lumpur", heading: "Eat and drink", score: 0.7 });
    await add(own, { place: "Penang", heading: "See", score: 0.6 });
    for (const [section, found] of [["See", ["Singapore", "Penang"]], ["Do", ["Singapore"]], ["Eat", ["Kuala Lumpur"]], ["Drink", ["Kuala Lumpur"]], ["Buy", []]] as const) {
      expect(places(await search({ filter: { section } }, own))).toEqual(found);
    }
    expect(places(await search({ filter: { section: "See" }, places: [{ destination: "Penang" }] }, own))).toEqual(["Penang"]);
    expect((await own.query<any>(`select ${T}_facets() f`)).rows[0].f.section).toEqual(["See", "Do", "Eat", "Drink"]);
  });

  it("returns a part of a section once, showing the passage that matched and the whole part as context", async () => {
    const own = await database();
    const text = ["Kapitan, 93 Lebuh Chulia. 24 hours.", "Hameediyah, RM10.\nSri Wangi, RM15.", "Red Garden Cafe."];
    for (const [n, score] of [0.5, 0.8, 0.6].entries()) await add(own, { place: "Penang", n, score, text: text[n] });
    await add(own, { place: "Penang", part: "1", score: 0.7, text: "Another part." });
    const rows = await search({}, own);
    expect(rows.map((r) => r.content)).toEqual([`Penang | Eat\n${text[1]}`, "Penang | Eat\nAnother part."]);
    expect(rows[0].metadata.context).toBe(`Penang | Eat\n${text.join("\n")}`);
  });

  it("caps the number of rows", async () => {
    expect((await search({ count: 10_000 })).length).toBe(23);
    expect(await search({ count: 0 })).toHaveLength(1);
  });
});

describe("facets and stats", () => {
  it("summarise the table, with sections in reading order", async () => {
    expect((await db.query<any>(`select ${T}_facets() f`)).rows[0].f).toEqual({
      country: ["Malaysia", "Thailand"],
      destination: ["Bangkok", "Kuala Lumpur", "Malacca", "Phuket", "Tioman"],
      section: ["See", "Eat"],
    });
    expect((await db.query<any>(`select ${T}_stats() s`)).rows[0].s).toMatchObject({ chunks: 23, documents: 5 });
  });

  it("work on an empty table", async () => {
    const empty = await database();
    expect((await empty.query<any>(`select ${T}_facets() f`)).rows[0].f).toEqual({ country: [], destination: [], section: [] });
    expect((await empty.query<any>(`select ${T}_stats() s`)).rows[0].s).toEqual({ chunks: 0, documents: 0, updated_at: null });
    expect(await search({}, empty)).toEqual([]);
  });
});

describe("the public key", () => {
  const as = async (role: string, sql: string) => {
    await db.exec(`set role ${role}`);
    try { return await db.query<any>(sql); } finally { await db.exec("reset role"); }
  };

  it("can run the read functions and nothing else", async () => {
    expect((await as("anon", `select ${T}_stats() s`)).rows[0].s.chunks).toBe(23);
    expect((await as("anon", `select * from ${T}_search('${JSON.stringify(unit(0))}')`)).rows).toHaveLength(12);
    await expect(as("anon", `select * from rag.${T}`)).rejects.toThrow(/permission denied/);
    await expect(as("anon", `delete from rag.${T}`)).rejects.toThrow(/permission denied/);
  });

  it("is separate from the ingestion role, which can write", async () => {
    await as("rag_ingest", `update rag.${T} set content = 'changed' where id like 'wv:Tioman%'`);
    expect((await db.query<any>(`select content from rag.${T} where doc_id = 'wv:Tioman'`)).rows[0].content).toBe("changed");
  });
});
