// Live facts that the guides cannot have: the weather forecast and exchange rates. Each becomes one more source to cite.
// Both services are free and need no key. When one does not answer in time, the answer goes on without it.
import index from "../public/places/index.json";
import type { Filters, Hit } from "./core/types";
import { scope } from "./places";

const TIMEOUT_MS = 3_000;
const MOST_FORECASTS = 4;

const has = (text: string, words: string, flags = "iu") => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, flags).test(text);

/** Replies are kept until they expire, so that a busy minute asks each service once. */
const kept = new Map<string, { until: number; value: unknown }>();
export const forget = () => kept.clear();

async function load<T, R>(url: string, digest: (body: T) => R, minutes: number): Promise<R | null> {
  const old = kept.get(url);
  if (old && old.until > Date.now()) return old.value as R;
  try {
    const resp = await fetch(url, {
      headers: { "user-agent": "jalan-jalan/1.0 (+https://jalan-jalan.nifail-rag.workers.dev)", accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": minutes * 60, "300-599": 0 } },
    } as RequestInit);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const value = digest(await resp.json() as T);
    const expires = Date.parse(resp.headers.get("expires") ?? "");
    kept.set(url, { until: Math.max(Date.now() + minutes * 60_000, expires || 0), value });
    return value;
  } catch (error) {
    console.error("live source failed", new URL(url).hostname, String(error));
    return null;
  }
}

// ---- Weather ----

const WEATHER = "weather|forecasts?|rain|rains|raining|rainy|sunny|umbrella|raincoat|temperatures?|storms?|typhoons?|humid|pack|packing|cuaca|ramalan|hujan|suhu|payung|ribut|taufan|mendung";
const SOON = "today|tonight|tomorrow|this week|this weekend|next few days|coming days|right now|hari ini|malam ini|esok|lusa|minggu ini|hujung minggu|beberapa hari";
const CLIMATE = "seasons?|monsoons?|months?|best time|year|musim|monsun|tengkujuh|bulan|tahun|masa terbaik";
const MONTHS = ["january|januari|jan", "february|februari|feb", "march|mac", "april|apr", "(?:in|on|early|mid|late|\\d+) may|mei", "june|jun", "july|julai|jul", "august|ogos|aug", "september|sept|sep", "october|oktober|oct|okt", "november|nov", "december|disember|dec|dis"];
const DAY = 86_400_000;

/** Whether the next days' forecast helps. A question about a season, or a month the forecast does not reach, is for the guides. */
export function wantsForecast(question: string, now = Date.now()): boolean {
  if (has(question, SOON)) return true;
  if (!has(question, WEATHER) || has(question, CLIMATE)) return false;
  const named = MONTHS.flatMap((words, month) => (has(question, words) ? [month] : []));
  const reached = [now, now + 8 * DAY].map((time) => new Date(time).getUTCMonth());
  return !named.length || named.some((month) => reached.includes(month));
}

type Town = (typeof index)[number];

/** Where visitors stay, when the middle of the guide's map is at sea or up a mountain, which has other weather. */
const STAY: Record<string, [number, number]> = {
  Penang: [100.33, 5.41], Langkawi: [99.85, 6.32], "Taman Negara": [102.4, 4.38], Bali: [115.22, -8.65],
};

/** The destinations a question is about: those it names, else the filter's. A country is shown by a few spread over it. */
function towns(question: string, filters: Filters): Town[] {
  const { places } = scope(question, filters);
  const wanted: Filters[] = places.length ? places : filters.destination || filters.country ? [filters] : [];
  const each = Math.max(1, Math.floor(MOST_FORECASTS / (wanted.length || 1)));
  return wanted.flatMap(({ destination, country }) => {
    const inside = index.filter((town) => (destination ? town.name === destination : town.country === country));
    return inside.length <= each ? inside : Array.from({ length: each }, (_, i) => inside[Math.floor((i * inside.length) / each)]!);
  });
}

interface Step {
  time: string;
  data: {
    instant: { details: { air_temperature?: number; cloud_area_fraction?: number } };
    next_1_hours?: Period;
    next_6_hours?: Period;
  };
}
interface Period { summary: { symbol_code: string }; details: { precipitation_amount?: number } }
interface Forecast { properties: { timeseries: Step[] } }

/** Hours ahead of UTC. None of these countries changes its clocks. Indonesia's zones meet just west of Bali. */
const offset = ({ country, centre: [lon] }: Town): number =>
  ["Malaysia", "Singapore", "Brunei", "Philippines"].includes(country) || (country === "Indonesia" && lon! > 114.4) ? 8 : 7;

interface Day { low: number; high: number; rain: number; hours: number; cloud: number[]; parts: Record<string, number>; thunder: boolean }

/** Adds the forecast's steps up to days of local time. Steps are one hour long at first, then six. */
export function days({ properties: { timeseries } }: Forecast, hoursAhead: number): [string, Day][] {
  const found = new Map<string, Day>();
  for (const { time, data } of timeseries) {
    const start = Date.parse(time) + hoursAhead * 3_600_000;
    const length = data.next_1_hours ? 1 : 6;
    const period = data.next_1_hours ?? data.next_6_hours;
    const { air_temperature: heat, cloud_area_fraction: cloud } = data.instant.details;
    const at = (ms: number) => {
      const date = new Date(ms).toISOString().slice(0, 10);
      if (!found.has(date)) found.set(date, { low: Infinity, high: -Infinity, rain: 0, hours: 0, cloud: [], parts: {}, thunder: false });
      return found.get(date)!;
    };
    if (heat !== undefined) {
      const day = at(start);
      day.low = Math.min(day.low, heat);
      day.high = Math.max(day.high, heat);
    }
    if (!period) continue;
    const middle = start + length * 1_800_000;
    const day = at(middle);
    const hour = new Date(middle).getUTCHours();
    const part = hour < 7 ? "before dawn" : hour < 13 ? "in the morning" : hour < 19 ? "in the afternoon" : "in the evening";
    const rain = period.details.precipitation_amount ?? 0;
    day.hours += length;
    day.rain += rain;
    day.parts[part] = (day.parts[part] ?? 0) + rain;
    day.thunder ||= period.summary.symbol_code.includes("thunder");
    if (cloud !== undefined && hour >= 7 && hour < 19) day.cloud.push(cloud);
  }
  // The last day is often cut short, which would hide its rain. The first is what is left of today.
  return [...found].filter(([, day], i) => day.high > -Infinity && (i === 0 || day.hours >= 18));
}

const written = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const dated = (date: string) => written.format(new Date(date)).replace(",", "");
const full = (date: string) => `${dated(date)} ${date.slice(0, 4)}`;

/** 10 and 20 mm a day are where climate scientists begin to count heavy and very heavy rain (the ETCCDI indices). */
function describe({ low, high, rain, cloud, parts, thunder }: Day): string {
  const cover = cloud.length ? cloud.reduce((sum, c) => sum + c, 0) / cloud.length : null;
  const sky = cover === null ? [] : [cover < 30 ? "sunny" : cover < 70 ? "partly cloudy" : "cloudy"];
  const [part, most] = Object.entries(parts).sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  const wet = rain < 1 ? "dry or nearly dry"
    : `${rain < 10 ? "some rain" : rain < 20 ? "heavy rain" : "very heavy rain"} (${Math.round(rain)} mm${most > rain / 2 ? `, mostly ${part}` : ""})`;
  const [from, to] = [Math.round(low), Math.round(high)];
  return [from === to ? `${to} °C` : `${from} to ${to} °C`, ...sky, wet, ...(thunder ? ["thunder possible"] : [])].join(", ");
}

async function forecast(town: Town): Promise<Hit | null> {
  const [lon, lat] = (STAY[town.name] ?? town.centre).map((degrees) => degrees.toFixed(2));
  const ahead = offset(town);
  const found = await load<Forecast, [string, Day][]>(
    `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`, (body) => days(body, ahead), 30);
  const today = new Date(Date.now() + ahead * 3_600_000).toISOString().slice(0, 10);
  const coming = (found ?? []).filter(([date]) => date >= today);
  const lines = coming.map(([date, day]) => `${date === today ? `Rest of today, ${dated(date)}` : dated(date)}: ${describe(day)}.`);
  if (!lines.length) return null;
  const title = `Weather forecast for ${town.name}`;
  return {
    id: `weather:${town.file}`, score: 1,
    content: `${title} | From MET Norway, local dates. Today there is ${full(today)}. This forecast ends on ${full(coming.at(-1)![0])}.\n${lines.join("\n")}`,
    metadata: { title, url: `https://www.yr.no/en/forecast/daily-table/${lat},${lon}`, destination: town.name, country: town.country, heading: "Forecast by MET Norway" },
  };
}

// ---- Exchange rates ----

interface Currency { name: string; words: string; signs?: string }
const CURRENCIES: Record<string, Currency> = {
  THB: { name: "baht", words: "THB|baht", signs: "฿" },
  VND: { name: "dong", words: "VND|dong|đồng|đ", signs: "₫" },
  KHR: { name: "riel", words: "KHR|riels?", signs: "៛" },
  LAK: { name: "kip", words: "LAK|kip", signs: "₭" },
  IDR: { name: "rupiah", words: "IDR|rupiah|Rp", signs: "Rp\\.?" },
  PHP: { name: "pesos", words: "PHP|pesos?|piso", signs: "₱" },
  SGD: { name: "Singapore dollars", words: "SGD|Singapore dollars?|dolar Singapura", signs: "S\\$" },
  BND: { name: "Brunei dollars", words: "BND|Brunei dollars?|dolar Brunei", signs: "B\\$" },
  USD: { name: "US dollars", words: "USD|US dollars?|American dollars?|dolar Amerika", signs: "US\\$" },
  EUR: { name: "euros", words: "EUR|euros?", signs: "€" },
  GBP: { name: "British pounds", words: "GBP|British pounds?|pounds? sterling", signs: "£" },
  AUD: { name: "Australian dollars", words: "AUD|Australian dollars?", signs: "A\\$|AU\\$" },
};
/** What the guides quote prices in. Cambodia uses US dollars beside its own money. */
const SPENT: Record<string, string[]> = {
  Thailand: ["THB"], Vietnam: ["VND"], Cambodia: ["USD", "KHR"], Laos: ["LAK"], Indonesia: ["IDR"], Philippines: ["PHP"], Singapore: ["SGD"], Brunei: ["BND"],
};
const RATES = "exchange rates?|currency|currencies|convert|money changers?|kadar (?:per)?tukaran|mata wang|tukar (?:duit|wang)|pengurup wang";
const MONEY = "RM ?[\\d,.]*|MYR|ringgit|prices?|costs?|how much|budgets?|cheap|cheapest|cheaper|expensive|afford|affordable|fares?|tickets?|fees?|spend|pay|harga|kos|bajet|murah|mahal|tambang|tiket|bayaran|berapa (?:harga|kos|tambang|tiket|bayaran|duit|ringgit|RM)";

/** The currencies to show against the ringgit: any that the question names, and those of the places it asks prices for. */
export function currencies(question: string, filters: Filters): string[] {
  const { places } = scope(question, filters);
  const wanted: Filters[] = places.length ? places : [filters];
  const here = new Set(wanted.flatMap(({ destination, country }) =>
    SPENT[country ?? index.find((town) => town.name === destination)?.country ?? ""] ?? []));
  // "dong" is money and "Dong Xuan" is a market in Hanoi, so these words count only as they are written here.
  const named = Object.entries(CURRENCIES).filter(([, { words, signs }]) =>
    has(question, words.replace("|đồng|đ", ""), "u") || (signs && new RegExp(signs, "u").test(question))).map(([code]) => code);
  if (!named.length && !here.has("SGD") && !here.has("BND") && /\$|(?<!\p{L})dollars?(?!\p{L})/iu.test(question)) named.push("USD");
  const asksRate = has(question, RATES);
  if (!named.length && !asksRate && !has(question, MONEY)) return [];
  const all = [...new Set([...named, ...here])];
  return all.length || !asksRate ? all : [...new Set(Object.values(SPENT).flat())];
}

interface Table { date: string; rates: Record<string, number> }
const loadRates = () => load<{ date: string; quote: string; rate: number }[], Table>(
  `https://api.frankfurter.dev/v2/rates?base=MYR&quotes=${Object.keys(CURRENCIES).join()}`,
  (rows) => ({ date: rows.map((r) => r.date).sort()[0] ?? "", rates: Object.fromEntries(rows.filter((r) => r.rate > 0).map((r) => [r.quote, r.rate])) }), 60);

// Making a formatter is slow, so each is made once.
const [whole, cents, tiny] = [0, 2, 4].map((places) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: Math.min(places, 2), maximumFractionDigits: places }));
const amount = (value: number): string =>
  (value >= 100 || Number.isInteger(value) ? whole! : value < 0.1 ? tiny! : cents!).format(value);

const NUMBER = "\\d{1,3}(?:[.,]\\d{3})+|\\d+(?:\\.\\d{1,2})?";
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, ribu: 1e3, million: 1e6, juta: 1e6 };

const FULL = new RegExp("^\\d{1,3}([.,]\\d{3})+$");
const number = (digits: string, scale = "") =>
  Number(FULL.test(digits) ? digits.replace(/[.,]/g, "") : digits) * (SCALE[scale.toLowerCase()] ?? 1);

const PRICE = `(${NUMBER})\\s?(k|thousand|ribu|million|juta)?(?![A-Za-z\\d])`;
const LETTER = /\p{L}/u;
const lookup = (code: string, plainDollar: boolean) => {
  const { words, signs } = CURRENCIES[code]!;
  const mark = [signs, words, ...(plainDollar ? ["\\$"] : [])].filter(Boolean).join("|");
  const pair = `${PRICE}(?:\\s?(?:-|–|to|hingga)\\s?(?:${mark})?\\s?${PRICE})?`;
  return { mark: new RegExp(mark, "gi"), after: new RegExp(`^\\s?${pair}`, "i"), before: new RegExp(`(?<![A-Za-z\\d.,])${pair}\\s?$`, "i") };
};
const lookups = new Map<string, ReturnType<typeof lookup>>();

/** Writes the ringgit after every price that a text gives in one currency, because the model is poor at sums.
 *  "40-60 baht" becomes "40-60 baht (≈RM 5 to 7.50)", and "VND 50k" is read as 50,000.
 *  It looks around each currency word, not at every number: a free Worker has 10 ms for a whole question. */
export function inRinggit(text: string, code: string, rate: number, plainDollar = false): string {
  const key = code + plainDollar;
  if (!lookups.has(key)) lookups.set(key, lookup(code, plainDollar));
  const { mark, after, before } = lookups.get(key)!;
  let out = "";
  let done = 0;
  for (const { 0: found, index: start } of text.matchAll(mark)) {
    const end = start + found.length;
    const isWord = /[a-z]$/i.test(found);
    if (start < done || LETTER.test(text[start - 1] ?? "") || (isWord && LETTER.test(text[end] ?? ""))) continue;
    // "THB 40" and "$40" lead with the mark, "40 baht" ends with it, and "bus 12, THB 15" must not be read as 12.
    const ahead = after.exec(text.slice(end, end + 45));
    const behind = before.exec(text.slice(Math.max(done, start - 45), start));
    const leads = ahead && (!behind || !isWord || text[end] !== " ") && !(isWord && found.length > 3);
    const price = leads ? ahead : behind;
    if (!price) continue;
    const [, low, lowScale, high, highScale] = price;
    const to = high && number(high, highScale);
    let from = number(low!, lowScale ?? highScale);
    if (to && from < 1000 && from * 1000 <= to) from *= 1000; // "25-30,000 dong"
    const values = [from, ...(to ? [to] : [])].map((n) => amount(n / rate));
    const stop = leads ? end + price[0].length : end;
    out += `${text.slice(done, stop)} (≈RM ${values.join(" to ")})`;
    done = stop;
  }
  return out + text.slice(done);
}

function rateSource(codes: string[], { date, rates }: Table, question: string): Hit {
  const ringgit = [...question.matchAll(/(?<![\p{L}\p{N}])(?:RM|MYR)\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?ringgit/giu)]
    .map((m) => Number((m[1] ?? m[2])!.replaceAll(",", "")));
  const lines = codes.map((code) => {
    const { name } = CURRENCIES[code]!;
    const rate = rates[code]!;
    const round = 10 ** Math.max(0, Math.ceil(Math.log10(rate)));
    return `RM 1 = ${amount(rate)} ${name} (${code}). ${[...ringgit.map((n) => `RM ${amount(n)} = ${amount(n * rate)} ${name}`), `${amount(round)} ${name} = RM ${amount(round / rate)}`].join("; ")}.`;
  });
  const asked = codes.reduce((text, code) => inRinggit(text, code, rates[code]!, code === (["SGD", "BND"].find((own) => codes.includes(own)) ?? "USD")), question);
  if (asked !== question) lines.push(`The question with its prices in ringgit: ${asked}`);
  return {
    id: "rates", score: 1,
    content: `Exchange rates to the ringgit | From Frankfurter\nMiddle rates from central banks on ${date}. Money changers and cards give a little less.\n${lines.join("\n")}`,
    metadata: { title: "Exchange rates to the ringgit", url: "https://frankfurter.dev", heading: `Central bank rates, ${date}` },
  };
}

/** The passage as the model reads it, with ringgit beside each price. The card keeps the guide's own words. */
function priced(hit: Hit, codes: string[], { rates }: Table): Hit {
  const dollar = hit.metadata.country === "Singapore" ? "SGD" : hit.metadata.country === "Brunei" ? "BND" : "USD";
  const text = String(hit.metadata.context ?? hit.content);
  const context = codes.reduce((so, code) => inRinggit(so, code, rates[code]!, code === dollar), text);
  return { ...hit, metadata: { ...hit.metadata, context } };
}

// ---- Both ----

/** Starts loading what the question needs. Call the result with the guide passages to get every source, live ones first. */
export function live(question: string, filters: Filters): (hits: Hit[]) => Promise<Hit[]> {
  const weather = Promise.all(wantsForecast(question) ? towns(question, filters).map(forecast) : []);
  const codes = currencies(question, filters);
  const rates = codes.length ? loadRates() : Promise.resolve(null);
  return async (hits) => {
    const [forecasts, table] = await Promise.all([weather, rates]);
    const known = codes.filter((code) => table?.rates[code]);
    const quoted = [...new Set([...known, "USD", "EUR"])].filter((code) => table?.rates[code]); // guides everywhere quote these too
    return [
      ...forecasts.filter((hit) => hit !== null),
      ...(table && known.length ? [rateSource(known, table, question), ...hits.map((hit) => priced(hit, quoted, table))] : hits),
    ];
  };
}

/** How the model should use them. Said only when they were asked for. */
export function liveNote(question: string, filters: Filters): string {
  const notes: string[] = [];
  if (wantsForecast(question) && towns(question, filters).length) {
    notes.push("Sources titled \"Weather forecast\" are live. Use them for the days they list, name the day, and suit any plan to them. Leave out places that open only on other days, such as a weekend market on a Tuesday. For a later date, say that the forecast does not reach it yet, then give what the guides say about the usual weather. Do not call them out of date. Without such a source, say that the forecast could not be loaded.");
  }
  if (currencies(question, filters).length) {
    notes.push("Every price in foreign money must be followed by its ringgit value in brackets, in any language, such as 40 baht (≈RM 5). The sources already give it beside each price: copy both. Cite the source titled \"Exchange rates\" once. Its rates are from today or the last working day.");
  }
  return notes.join("\n");
}
