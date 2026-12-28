import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { type Buses, type Railways, busHit, direct, forgetTransit, railHit, route as way, transit, transitNote, wanted, withKomuter } from "../src/transit";
import { ask, ctx, events, fakeAi, fakeEnv, hit, modelStream, route } from "./helpers";

const file = (name: string) => readFileSync(new URL(`../public/transit/${name}.json`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-28T06:00:00Z"); // a Monday, 2 pm in Malaysia
const BEFORE = Date.parse("2026-12-21T06:00:00Z");

const RAIL: Railways = {
  stations: ["KL Sentral", "Pasar Seni", "KLCC", "Bukit Bintang", "Muzium Negara", "Batu Caves", "Ipoh", "Butterworth", "JB Sentral", "Rasa", "Gemas", "Wakaf Bharu", "Woodlands CIQ"],
  walks: [[4, 0, 8]],
  lines: [
    { name: "LRT Kelana Jaya Line", stops: [0, 1, 2], minutes: [0, 3, 13], weekday: [[360, 540, 3], [540, 1395, 7]], weekend: [[360, 1395, 7]] },
    { name: "LRT Kelana Jaya Line", stops: [2, 1, 0], minutes: [0, 10, 13], weekday: [[360, 540, 3], [540, 1395, 7]], weekend: [[360, 1395, 7]] },
    { name: "MRT Kajang Line", stops: [4, 1, 3], minutes: [0, 3, 10], weekday: [[360, 1440, 10]], weekend: [[360, 1375, 10]] },
  ],
  trains: [
    ["ETS", "9001", "daily", [8, 0, 6, 7], [[420, 420], [700, 705], [840, 842], [940, 940]]],
    ["ETS", "9003", "weekday", [0, 6], [[1380, 1380], [1500, 1500]]],
    ["ETS", "9005", "weekend", [0, 6], [[500, 500], [620, 620]]],
    ["ETS", "9007", "daily", [0, 10], [[500, 500], [640, 640]]],
    ["ERT", "27", "daily", [10, 11], [[1500, 1510], [2240, 2240]]],
    ["KTM Komuter Seremban Line", "1", "weekday", [0, 5], [[400, 400], [430, 430]]],
    ["KTM Komuter Seremban Line", "2", "weekday", [0, 5], [[460, 460], [490, 490]]],
    ["KTM Komuter Seremban Line", "3", "weekday", [5, 0], [[500, 500], [530, 530]]],
    ["KTM Komuter Seremban Line", "4", "weekday", [5, 0], [[540, 540], [570, 570]]],
  ],
  until: { rail: "2026-12-31", ktmb: "2026-12-25" },
};
const PENANG: Buses = {
  operator: "Rapid Penang", until: "2027-02-07",
  stops: ["Terminal A Weld Quay", "Terminal Komtar", "Stesen Bukit Bendera", "Balai Polis Batu Feringghi", "Lapangan Terbang Antarabangsa Pulau Pinang", "Taman Negara"],
  routes: [
    ["204", "Jeti - Bukit Bendera", [[[0, 1, 2], [0, 10, 50], [330, 1410, 28], [330, 1410, 28]], [[2, 1, 0], [0, 40, 55], [360, 1380, 20], null]]],
    ["101", "", [[[0, 1, 3, 5], [0, 8, 60, 75], [330, 1410, 91], [330, 1410, 61]]]],
    ["401", "", [[[0, 4], [0, 60], [360, 1380, 18], [360, 1380, 18]]]],
  ],
};
const rail = (question: string, now = NOW, data = RAIL) => railHit(question, data, now)?.content ?? null;
const bus = (question: string, city = "Penang", data = PENANG) => busHit(question, city, data, NOW)?.content ?? null;

describe("which timetables help", () => {
  it.each([
    ["How do I get from KLCC to Batu Caves?", { rail: true, bus: null }], ["Macam mana nak pergi ke Batu Caves?", { rail: true, bus: null }],
    ["Tren ke Ipoh pukul berapa?", { rail: true, bus: null }], ["Which bus goes to Penang Hill?", { rail: false, bus: "Penang" }],
    ["Bas ke Batu Ferringhi, Penang", { rail: false, bus: "Penang" }], ["Bus from Alor Setar airport", { rail: false, bus: "Alor Setar" }],
    ["JB to Singapore by train", { rail: true, bus: null }],
  ])("%s", (question, expected) => expect(wanted(question, {})).toEqual(expected));
  it.each([
    "Best food in Penang?", "Train from Bangkok to Chiang Mai", "Rasa makanan apa sedap di Ipoh?", "Bus from Kuala Lumpur to Malacca", "How do I get from Hanoi to Sapa?",
    "Is 3 days enough for Kuala Lumpur?", "Bus from Hanoi to Hue", "Business hotels in Kuala Lumpur", "Training camps in Phuket",
  ])("none: %s", (question) => {
    expect(wanted(question, {})).toEqual({ rail: false, bus: null });
    expect(transitNote(question, {})).toBe("");
  });
  it("takes the city from the visitor's filter", () => expect(wanted("Which bus goes to the airport?", { destination: "Penang" })).toEqual({ rail: false, bus: "Penang" }));
});

describe("ways by LRT, MRT and Komuter", () => {
  it("lists each line, where to get off and how often it comes", () => {
    expect(rail("How do I get from KLCC to Bukit Bintang?")).toBe(`Trains from KLCC to Bukit Bintang | Official timetable
Whole trip about 30 min, waits included.
1. LRT Kelana Jaya Line from KLCC towards KL Sentral, 1 stop, about 10 min, get off at Pasar Seni. They come every 3 to 7 min on weekdays, every 7 min at weekends. The first one leaves KLCC, the start of the line, at about 06:00 and the last at about 23:15.
2. MRT Kajang Line from Pasar Seni towards Bukit Bintang, 1 stop, about 7 min, get off at Bukit Bintang. They come every 10 min, all week. The first one leaves Muzium Negara, the start of the line, at about 06:00 and the last at about 00:00.
The timetable has no fares.`);
  });
  it("starts at KL Sentral when only the end is named, and walks between stations next to each other", () => {
    expect(rail("How do I get to Muzium Negara by LRT?")).toBeNull(); // no ride needed
    expect(rail("Macam mana nak pergi ke Batu Caves?")).toMatch(/^Trains from KL Sentral to Batu Caves/);
  });
  it("makes one line of each way the Komuter runs, and says when its timetable is over", () => {
    expect(withKomuter(RAIL).filter((line) => line.komuter).map((line) => [line.stops, line.weekday[0]![2]])).toEqual([[[0, 5], 60], [[5, 0], 40]]);
    expect(rail("KLCC to Batu Caves by train")).toContain("The KTMB timetable used here ended on 25 December 2026, so check the times before leaving.");
    expect(rail("KLCC to Batu Caves by train", BEFORE)).not.toContain("ended");
  });
  it.each([
    ["from Petronas Towers to Chinatown", "KLCC", "Pasar Seni"], ["dari Pasar Seni ke KLCC", "Pasar Seni", "KLCC"], ["to KLCC from Pasar Seni station", "Pasar Seni", "KLCC"],
    ["How do I travel to KLCC and Bukit Bintang?", "KL Sentral", "KLCC"], ["between KLCC and Pasar Seni", "KLCC", "Pasar Seni"],
  ])("%s", (question, from, to) => expect(rail(question)).toMatch(new RegExp(`^Trains from ${from} to ${to} `)));
  it("says nothing about a start it does not know, or an everyday word that is also a station", () => {
    expect(rail("How do I get from KLIA to KL Sentral?")).toBeNull();
    expect(rail("From the airport to KLCC by train")).toBeNull();
    expect(rail("Rasa apa yang sedap, naik tren?")).toBeNull();
    expect(rail("Things to do in Kuala Lumpur by MRT")).toBeNull();
  });
});

describe("trains between towns", () => {
  it("lists today's departures while the timetable is valid", () => {
    expect(rail("Train from Kuala Lumpur to Ipoh", BEFORE)).toBe(`Trains from KL Sentral to Ipoh | Official timetable
2 direct trains a day from KL Sentral to Ipoh (ETS), taking 2 h to 2 h 15 min, by KTMB's timetable to 25 December 2026.
Departures: 11:45 (arrives 14:00, ETS 9001), 23:00 (arrives 01:00 next day, ETS 9003).
The timetable has no fares.`);
  });
  it("gives no departure times after the timetable's last day", () => {
    const text = rail("Train from Kuala Lumpur to Ipoh")!;
    expect(text).toContain("which ended on 25 December 2026, had 2 direct trains a day from KL Sentral to Ipoh (ETS), taking 2 h to 2 h 15 min.");
    expect(text).toContain("no departure times are given here. Check them when booking at ktmb.com.my");
    expect(text).not.toMatch(/\d\d:\d\d/);
  });
  it("tells that trains no longer go through Kuala Lumpur, only when that matters", () => {
    expect(rail("Train from JB to Penang")).toContain("from then on, change at KL Sentral");
    expect(rail("Train from Kuala Lumpur to Penang")).not.toContain("change at KL Sentral");
    expect(rail("Train from Kuala Lumpur to Penang")).toContain("Butterworth is on the mainland.");
  });
  it("finds where to change, or joins a city trip to KTMB's", () => {
    expect(rail("Is there a train to Kota Bharu?")).toContain("No train goes all the way. Change at Gemas");
    expect(rail("Train from KLCC to Ipoh")).toMatch(/First to KL Sentral:\n.*\n1\. LRT Kelana Jaya Line[^]*Then by KTMB:/);
  });
  it("has nothing when no train goes there", () => expect(rail("Train from Kuala Lumpur to Singapore")).toBeNull());
  it("puts a train that starts after midnight in its place of the day", () => expect(direct(RAIL, 10, 11)[0]).toMatchObject({ leave: 70, arrive: 800 }));
});

describe("buses", () => {
  it("finds the buses to a stop, with times where the visitor gets on", () => {
    expect(bus("Which bus goes from Komtar to Penang Hill?")).toBe(`Rapid Penang buses in Penang | Official timetable
Bus 204: get on at Terminal Komtar, get off at Stesen Bukit Bendera, about 40 min. It leaves Terminal Komtar daily 05:40 to 23:40, about every 40 min.
Timetable to 7 February 2027. Times are the planned ones: traffic can delay buses.
The timetable has no fares.`);
  });
  it.each([
    ["Bas ke Batu Ferringhi", "Balai Polis Batu Feringghi"], ["bus to the airport", "Lapangan Terbang"], ["bus to Penang National Park", "Taman Negara"],
    ["bus from Penang Hill to the ferry", "Terminal A Weld Quay"],
  ])("%s", (question, stop) => expect(bus(question)).toContain(`get off at ${stop}`));
  it("says so when no bus goes all the way", () => {
    expect(bus("bus from Penang Hill to the airport")).toMatch(/No bus goes all the way without a change[^]*Bus 401: get on at Terminal A Weld Quay/);
  });
  it("describes a bus by its number", () => {
    expect(bus("Where does bus 101 go?")).toContain("Bus 101 from Terminal A Weld Quay to Taman Negara: about 1 h 15 min, weekdays 05:30 to 23:30, about every 12 min; weekends 05:30 to 23:30, about every 18 min.");
  });
  it("says nothing without a stop it knows", () => {
    expect(bus("Is the bus cheap in Penang?")).toBeNull();
    expect(bus("bus to Hogwarts")).toBeNull();
  });
});

describe("the stored timetables", () => {
  const stored = JSON.parse(file("rail")) as Railways;
  it.each([["KLCC", "Batu Caves"], ["Bukit Bintang", "Sunway Lagoon"], ["Kajang", "Gombak"], ["Pelabuhan Klang", "Putrajaya Sentral"], ["Titiwangsa", "Johan Setia"]])("lead from %s to %s", (from, to) => {
    const [a, b] = [stored.stations.indexOf(from), stored.stations.indexOf(to)];
    const found = way(stored, withKomuter(stored), a, b)!;
    const hops = found.steps.map((step) => ("walk" in step ? [step.walk[0], step.walk[1]] : [step.leg.from, step.leg.to]));
    expect([hops[0]![0], hops.at(-1)![1]]).toEqual([a, b]);
    hops.slice(1).forEach(([start], i) => expect(start).toBe(hops[i]![1]));
    expect(found.minutes).toBeLessThan(200);
  });
  it.each([
    ["penang", "Penang", "Bus from Komtar to Penang Hill", "Bus 204"], ["penang", "Penang", "Bas ke Batu Ferringhi", "Bus 101"],
    ["kuching", "Kuching", "bus to Bako National Park", "Jeti Bako"], ["johor-bahru", "Johor Bahru", "bus to Legoland", "Legoland"],
    ["kuala-lumpur", "Kuala Lumpur", "RapidKL bus to Batu Caves", "Batu Caves"], ["malacca", "Malacca", "Bus from Melaka Sentral to Ayer Keroh", "Ayer Keroh"],
  ])("%s: %s", (name, city, question, expected) => expect(bus(question, city, JSON.parse(file(`bus-${name}`)))).toContain(expected));
});

describe("in an answer", () => {
  const assets = (served: (path: string) => Response) => ({ ASSETS: { fetch: vi.fn(async (url: string) => served(new URL(url).pathname)) } });
  const env = (served: (path: string) => Response, model = () => modelStream("Take the LRT [1].")) => {
    const ai = fakeAi(model);
    return { ai, env: { ...fakeEnv({ AI: ai }), ...assets(served) } as any };
  };
  const stored = (path: string) => new Response(file(path.replace(/^\/transit\/|\.json$/g, "")));
  beforeEach(() => forgetTransit());

  it("comes first among the sources, with a note for the model", async () => {
    vi.stubGlobal("fetch", route({ "db.test": () => Response.json([hit("a", { metadata: { title: "Kuala Lumpur", url: "https://en.wikivoyage.org/wiki/Kuala_Lumpur", country: "Malaysia", destination: "Kuala Lumpur" } })]) }));
    const { ai, env: e } = env(stored);
    const resp = await worker.fetch!(ask({ question: "How do I get from KLCC to Batu Caves by train?" }) as any, e, ctx());
    const sources = (await events(resp)).find((event) => event.sources ?? event.type === "sources");
    expect(JSON.stringify(sources)).toMatch(/Trains from KLCC to Batu Caves/);
    expect(JSON.stringify(ai.calls[0]!.input)).toContain("come from official timetables");
  });
  it("reads a file once, and goes on without one that cannot be read", async () => {
    const { env: e } = env(stored);
    await transit(e, "KLCC to Batu Caves by train", {});
    await transit(e, "KLCC to Pasar Seni by train", {});
    expect(e.ASSETS.fetch).toHaveBeenCalledTimes(1);
    forgetTransit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await transit(env(() => new Response("", { status: 404 })).env, "KLCC to Batu Caves by train", {})).toEqual([]);
    expect(error).toHaveBeenCalledOnce();
  });
  it("reads nothing for other questions", async () => {
    const { env: e } = env(stored);
    expect(await transit(e, "Best laksa in Penang?", {})).toEqual([]);
    expect(e.ASSETS.fetch).not.toHaveBeenCalled();
  });
});
