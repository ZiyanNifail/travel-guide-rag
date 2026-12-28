import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import index from "../public/places/index.json";
import places from "../src/places.json";
import worker from "../src/index";
import { currencies, days, forget, inRinggit, live, liveNote, wantsForecast } from "../src/live";
import { ask, ctx, events, fakeAi, fakeEnv, hit, modelStream, route } from "./helpers";

const NOW = Date.parse("2026-12-28T06:00:00Z"); // a Monday, 2 pm in Malaysia

/** Ten days in the service's shape: hourly for two days, then every six hours. It rains 2 mm at 08:00 UTC, 4 pm in Malaysia. */
function met() {
  const step = (hour: number, length: number) => {
    const at = new Date(NOW + hour * 3_600_000);
    const wet = length === 1 ? at.getUTCHours() === 8 : at.getUTCHours() === 6;
    const period = { summary: { symbol_code: wet ? "rainshowersandthunder_day" : "fair_day" }, details: { precipitation_amount: wet ? 2 : 0 } };
    return { time: at.toISOString(), data: { instant: { details: { air_temperature: 26 + (at.getUTCHours() === 6 ? 5.4 : 0), cloud_area_fraction: 20 } }, [`next_${length}_hours`]: period } };
  };
  return { properties: { timeseries: [
    ...Array.from({ length: 48 }, (_, i) => step(i, 1)), ...Array.from({ length: 28 }, (_, i) => step(48 + i * 6, 6)),
  ] } };
}
const RATES = [["THB", 8], ["VND", 6250], ["USD", 0.25], ["KHR", 1000], ["SGD", 0.3125]].map(([quote, rate]) => ({ date: "2026-12-28", base: "MYR", quote, rate }));
const services = (over = {}) => route({ "api.met.no": () => Response.json(met()), "api.frankfurter.dev": () => Response.json(RATES), ...over });
const guide = (context: string, country = "Thailand") => hit("a", { metadata: { title: "Bangkok", country, destination: "Bangkok", context } });

beforeEach(() => {
  forget();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("when a forecast helps", () => {
  it.each([
    "Will it rain in Langkawi?", "What should I pack for Bali?", "Things to do in Penang this weekend", "Cuaca di Ipoh esok?",
    "Is it rainy in Hanoi in January?", "Hujan tak di Melaka minggu ini?", "Weather in KL on 30 December",
  ])("%s", (question) => expect(wantsForecast(question)).toBe(true));
  it.each([
    "Is it rainy in Langkawi in July?", "When is the rainy season in Bali?", "Best rainforest walk in Taman Negara?", "Is Penang good in January?",
    "Musim hujan di Langkawi bila?", "Tour packages in Phuket", "Rain in Hanoi in May",
  ])("not: %s", (question) => expect(wantsForecast(question)).toBe(false));
});

describe("the forecast", () => {
  it("sums each local day, with the time most rain falls, and leaves out a day cut short", () => {
    const found = days(met() as any, 8);
    expect(found.map(([date]) => date)).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05"]);
    expect(found[1]![1]).toMatchObject({ low: 26, high: 31.4, rain: 2, hours: 24, thunder: true, parts: { "in the afternoon": 2 } });
    expect(found[5]![1]).toMatchObject({ rain: 2, hours: 24 });
  });

  it("is a source that links to the full forecast", async () => {
    vi.stubGlobal("fetch", services());
    const [source] = await live("Will it rain in Melaka?", {})([]);
    expect(source!.metadata).toMatchObject({ title: "Weather forecast for Malacca", destination: "Malacca", country: "Malaysia", url: "https://www.yr.no/en/forecast/daily-table/2.21,102.26" });
    expect(source!.content).toContain("Rest of today, Monday 28 December: 26 to 31 °C, sunny, some rain (2 mm, mostly in the afternoon), thunder possible.");
    expect(source!.content).toContain("\nTuesday 29 December: ");
  });

  it("uses the local date of the place", async () => {
    vi.setSystemTime("2026-12-28T17:30:00Z"); // already Tuesday
    vi.stubGlobal("fetch", services());
    const [source] = await live("Will it rain in Melaka?", {})([]);
    expect(source!.content).toContain("Today there is Tuesday 29 December 2026. This forecast ends on Tuesday 5 January 2027.\nRest of today, Tuesday 29 December");
    expect(source!.content).not.toContain("Monday 28 December");
  });

  it.each([
    ["Rain in KL or Bangkok?", {}, ["Kuala Lumpur", "Bangkok"]],
    ["Rain in Vietnam?", {}, ["Hanoi", "Ho Chi Minh City", "Nha Trang", "Phu Quoc"]],
    ["Rain in Laos?", {}, ["Luang Prabang", "Vientiane", "Vang Vieng"]],
    ["Will it rain?", { destination: "Bali" }, ["Bali"]],
    ["Will it rain?", {}, []],
  ])("covers the places asked about: %s", async (question, filters, expected) => {
    vi.stubGlobal("fetch", services());
    expect((await live(question, filters)([])).map((h) => h.metadata.destination)).toEqual(expected);
  });

  it("asks once until the reply expires", async () => {
    const fetched = services();
    vi.stubGlobal("fetch", fetched);
    await live("Rain in Ipoh?", {})([]);
    await live("Rain in Ipoh?", {})([]);
    expect(fetched.calls.length).toBe(1);
    vi.setSystemTime(NOW + 31 * 60_000);
    await live("Rain in Ipoh?", {})([]);
    expect(fetched.calls.length).toBe(2);
  });

  it("knows where every destination is", () => expect(index.map((t) => t.name).sort()).toEqual(Object.keys(places.destinations).sort()));
});

describe("exchange rates", () => {
  it.each([
    ["Cheap food in Hanoi", {}, ["VND"]],
    ["Berapa harga makanan di Bangkok?", {}, ["THB"]],
    ["Budget for a day?", { country: "Cambodia" }, ["USD", "KHR"]],
    ["How much is $20 in Singapore?", {}, ["SGD"]],
    ["50000 dong to ringgit", {}, ["VND"]],
    ["Dong Xuan market in Hanoi", {}, []],
    ["Hotels under RM200 in Penang", {}, []],
    ["How do I get to Bangkok?", {}, []],
  ])("%s", (question, filters, expected) => expect(currencies(question, filters)).toEqual(expected));

  it("shows every neighbour's money when no place is named", () => expect(currencies("What is the exchange rate today?", {}).length).toBe(9));

  it.each([
    ["Pad thai 40-60 baht", "THB", 8, "Pad thai 40-60 baht (≈RM 5 to 7.50)"],
    ["tuk-tuk ฿100, bus 1,200 baht, THB 2,500.", "THB", 8, "tuk-tuk ฿100 (≈RM 12.50), bus 1,200 baht (≈RM 150), THB 2,500 (≈RM 313)."],
    ["VND50k or 50.000 dong", "VND", 6250, "VND50k (≈RM 8) or 50.000 dong (≈RM 8)"],
    ["150,000–170,000 dong, 2 million VND", "VND", 6250, "150,000–170,000 dong (≈RM 24 to 27.20), 2 million VND (≈RM 320)"],
    ["Rp 50,000-75,000", "IDR", 5000, "Rp 50,000-75,000 (≈RM 10 to 15)"],
    ["40 baht 5 minutes away, 15 THB 2 km on, bus 12, THB 16", "THB", 8, "40 baht (≈RM 5) 5 minutes away, 15 THB (≈RM 1.88) 2 km on, bus 12, THB 16 (≈RM 2)"],
    ["Rooms VND 50,000 - VND 60,000", "VND", 5000, "Rooms VND 50,000 - VND 60,000 (≈RM 10 to 12)"],
    ["Cake 25-30,000 dong", "VND", 5000, "Cake 25-30,000 dong (≈RM 5 to 6)"],
    ["Room 500-1,000 baht", "THB", 8, "Room 500-1,000 baht (≈RM 62.50 to 125)"],
    ["Open 9-17, bus 40, 12 bahtinov", "THB", 8, "Open 9-17, bus 40, 12 bahtinov"],
  ])("writes ringgit beside the prices: %s", (text, code, rate, expected) => expect(inRinggit(text, code, rate)).toBe(expected));

  it("takes a plain dollar sign as the money of the place", async () => {
    expect(inRinggit("US$2, S$20, $3", "USD", 0.25, true)).toBe("US$2 (≈RM 8), S$20, $3 (≈RM 12)");
    vi.stubGlobal("fetch", services());
    const [, laksa] = await live("Cheap food in Singapore?", {})([guide("Laksa $5", "Singapore")]);
    expect(laksa!.metadata.context).toBe("Laksa $5 (≈RM 16)");
  });

  it("converts the amounts in the question", async () => {
    vi.stubGlobal("fetch", services());
    const [source] = await live("Is RM100 a day enough in Bangkok? The hotel is 500 baht.", {})([]);
    expect(source!.content).toContain("RM 1 = 8 baht (THB). RM 100 = 800 baht; 10 baht = RM 1.25.");
    expect(source!.content).toContain("The hotel is 500 baht (≈RM 62.50).");
    expect(source!.metadata.heading).toBe("Central bank rates, 2026-12-28");
  });
});

describe("answering", () => {
  async function run(question: string, over = {}) {
    const fetched = services({ "db.test": () => Response.json([guide("Pad thai 40 baht, tour US$10")]), ...over });
    vi.stubGlobal("fetch", fetched);
    const AI = fakeAi(() => modelStream("Yes [1]."));
    const resp = await worker.fetch(ask({ question }) as any, fakeEnv({ AI }), ctx());
    const [first] = await events(resp);
    const [system, user] = AI.calls[0]!.input.messages.map((m: any) => m.content);
    return { titles: first.sources.map((s: any) => s.title), system, user, hosts: fetched.calls.map((c) => new URL(c.url).hostname) };
  }

  it("puts the live sources first and tells the model how to use them", async () => {
    const { titles, system, user } = await run("How much is food in Bangkok, and will it rain tomorrow?");
    expect(titles).toEqual(["Weather forecast for Bangkok", "Exchange rates to the ringgit", "Bangkok"]);
    expect(user).toContain("Pad thai 40 baht (≈RM 5), tour US$10 (≈RM 40)");
    expect(system).toContain("\"Weather forecast\" are live");
    expect(system).toContain("ringgit value in brackets");
  });

  it("asks no service for any other question", async () => {
    const { titles, system, hosts } = await run("Which temples should I see in Bangkok?");
    expect([titles, hosts]).toEqual([["Bangkok"], ["db.test"]]);
    expect(system).not.toMatch(/live|ringgit/);
    expect(liveNote("Which temples should I see in Bangkok?", {})).toBe("");
  });

  it("answers from the guides when the services fail", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = () => new Response("busy", { status: 503 });
    const { titles } = await run("How much is food in Bangkok, and will it rain?", { "api.met.no": down, "api.frankfurter.dev": () => Response.json({ odd: true }) });
    expect(titles).toEqual(["Bangkok"]);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
