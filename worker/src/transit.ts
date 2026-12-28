// Malaysian trains and buses, from the official timetables that app/transit.py writes to public/transit. What fits the question
// becomes a source to cite: the worked-out way by rail, the direct trains between two towns, or the buses to a stop.
import type { Env, Filters, Hit } from "./core/types";
import { scope } from "./places";

const HUB = "KL Sentral";
const CHANGE_MIN = 4; // what a change costs beside the wait, so that a slower ride without one can win
const MOST_BUSES = 6;
const MOST_TRAINS = 14;

type Span = [from: number, to: number, every: number];
type Ride = [service: string, number: string, days: string, stops: number[], times: [arrive: number, leave: number][]];
interface Line { name: string; stops: number[]; minutes: number[]; weekday: Span[]; weekend: Span[]; komuter?: boolean }
export interface Railways {
  stations: string[];
  walks: [number, number, number][];
  lines: Line[];
  trains: Ride[];
  until: { rail: string; ktmb: string };
}
type Day = [first: number, last: number, trips: number] | null;
type Run = [stops: number[], minutes: number[], weekday: Day, weekend: Day];
export interface Buses { operator: string; until: string; stops: string[]; routes: [no: string, name: string, runs: Run[]][] }

// ---- What is asked ----

const word = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "iu");
const TRAIN = word("trains?|tren|keretapi|kereta api|komuter|commuter|ETS|KTMB?|LRT|MRT|monorails?|monorel|public transport|pengangkutan awam");
const BUS = word("bus|buses|bas|BRT|public transport|pengangkutan awam");
const WAY = word("how (?:do|can|to|should)[^?.]{0,20} (?:get|go|travel|reach)|get(?:ting)? (?:from|to|there)|(?:travel|go|going) (?:from|to)|from [^?.]+ to|dari(?:pada)? [^?.]+ ke|(?:macam ?mana|bagaimana|cara)[^?.]{0,30} (?:pergi|ke|naik|sampai)|nak (?:pergi|ke)");

const BUS_CITIES = ["Penang", "Kuala Lumpur", "Kota Bharu", "Kuala Terengganu", "Malacca", "Johor Bahru", "Kuching"];

/** The city whose buses are asked for. A question about two towns is about long-distance buses, which no feed has. */
function busCity(question: string, filters: Filters): string | null {
  const near = /\b(Kangar|Alor Setar)\b/i.exec(question)?.[1];
  const towns = [...new Set(scope(question, filters).places.map((p) => (p.destination === "Putrajaya" ? "Kuala Lumpur" : p.destination ?? "")))].filter(Boolean);
  if (near && !towns.length) return near.toLowerCase() === "kangar" ? "Kangar" : "Alor Setar";
  const city = towns.length ? (towns.length === 1 && !near ? towns[0]! : "") : filters.destination ?? "";
  return BUS_CITIES.includes(city) ? city : null;
}

export function wanted(question: string, filters: Filters): { rail: boolean; bus: string | null } {
  const { places } = scope(question, filters);
  const abroad = (places.length || filters.country || filters.destination)
    && !(places.length ? places : [filters]).some((p) => p.country === "Malaysia" || RAIL_TOWNS.has(p.destination ?? ""));
  const [train, bus, way] = [TRAIN, BUS, WAY].map((pattern) => pattern.test(question));
  const city = bus || (way && !train) ? busCity(question, filters) : null;
  return { rail: !abroad && (train! || (way! && !(bus && !train))), bus: city === "Kuala Lumpur" && !bus ? null : city };
}

// ---- Stations ----

/** Well-known places and the station to use for them. A town's station can be some way off, which the answer has to say. */
const ALIASES: [names: string, station: string, note?: string][] = [
  ["Kuala Lumpur|KL|Brickfields|Little India|NU Sentral", HUB], ["Johor Bahru|JB", "JB Sentral"], ["Tampin|Pulau Sebang", "Pulau Sebang/Tampin"], ["Hatyai|Haadyai", "Hat Yai"],
  ["Penang|Pulau Pinang|George Town|Georgetown", "Butterworth", "Butterworth is on the mainland. The ferry to George Town leaves from beside the station."],
  ["Singapore|Singapura|Woodlands", "Woodlands CIQ", "Woodlands is at Singapore's border checkpoint."],
  ["Kota Bharu|Kota Bahru|Kelantan", "Wakaf Bharu", "Wakaf Bharu is the station nearest Kota Bharu."],
  ["Taman Negara", "Jerantut", "Jerantut is the station nearest Taman Negara. The park is still about 70 km away by road."],
  ["Malacca|Melaka", "Pulau Sebang/Tampin", "Pulau Sebang/Tampin is the station nearest Malacca city, about 40 km away by road."],
  ["KLCC|KLCC Park|Suria KLCC|Aquaria|Petronas Towers|Petronas Tower|Petronas Twin Towers|Twin Towers", "KLCC"],
  ["Pavilion|Pavilion KL|Jalan Alor|Lot 10|Sungei Wang", "Bukit Bintang"], ["Chinatown|Petaling Street|Jalan Petaling|Central Market", "Pasar Seni"],
  ["Merdeka Square|Dataran Merdeka", "Masjid Jamek"], ["Merdeka 118", "Merdeka"], ["Berjaya Times Square|Times Square", "Imbi"], ["TRX|The Exchange", "Tun Razak Exchange"],
  ["TBS|Terminal Bersepadu Selatan", "Bandar Tasik Selatan"], ["Sunway Pyramid", "Sunway Lagoon"], ["Midvalley|Mid Valley Megamall", "Mid Valley"],
  ["National Museum", "Muzium Negara"], ["1 Utama|1Utama|One Utama", "Bandar Utama"], ["Putrajaya", "Putrajaya Sentral"], ["TTDI", "Taman Tun Dr Ismail"],
  ["Port Klang", "Pelabuhan Klang"], ["KL Tower|Menara KL", "Bukit Nanas"], ["National Stadium|Bukit Jalil Stadium", "Bukit Jalil"],
];
const RAIL_TOWNS = new Set(["Kuala Lumpur", "Penang", "Johor Bahru", "Singapore", "Kota Bharu", "Taman Negara", "Malacca", "Ipoh", "Hat Yai", "Putrajaya"]);

interface Stop { station: number; words: string; from: boolean; to: boolean; note?: string }
/** What each name stands for. A station with an everyday word for a name, such as "Rasa" or "Putra", needs a hint beside it. */
type Finder = Map<string, { station: number; note?: string; hint: boolean }>;

const split = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const LONGEST = 5; // words in a name
const FROM = /^(?:from|dari|daripada|between|antara|leaving)$/;
const TO = /^(?:to|ke|reach|towards|visit)$/;
const FILLER = /^(?:the|stesen|station|lrt|mrt|ktm|komuter|monorail)$/;
const BEFORE = /^(?:stesen|station|lrt|mrt|ktm|komuter|monorail|at|di|near|via|and|dan)$/;
const AFTER = /^(?:to|ke|station|lrt|mrt|ktm)$/;

export function finder({ stations }: Railways): Finder {
  const find: Finder = new Map(stations.map((name, station) => {
    const words = split(name);
    return [words.join(" "), { station, hint: words.length === 1 && !RAIL_TOWNS.has(name) }];
  }));
  for (const [names, target, note] of ALIASES) {
    const station = stations.indexOf(target);
    for (const name of station < 0 ? [] : names.split("|")) find.set(split(name).join(" "), { station, hint: false, ...(note ? { note } : {}) });
  }
  return find;
}

/** The stations a question names, the longest name first, so that "Jalan Ipoh" is not Ipoh. */
function stops(question: string, find: Finder): Stop[] {
  const words = split(question);
  const found: Stop[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let length = Math.min(LONGEST, words.length - i); length > 0; length--) {
      const name = words.slice(i, i + length).join(" ");
      const place = find.get(name);
      if (!place) continue;
      let before = i - 1;
      while (before > 0 && FILLER.test(words[before]!)) before--;
      const [from, to] = [FROM.test(words[before] ?? ""), TO.test(words[before] ?? "")];
      if (place.hint && !from && !to && !BEFORE.test(words[i - 1] ?? "") && !AFTER.test(words[i + length] ?? "")) continue;
      if (!found.some((s) => s.station === place.station)) found.push({ station: place.station, words: name, from, to, ...(place.note ? { note: place.note } : {}) });
      i += length - 1;
      break;
    }
  }
  return found;
}

/** Where the trip starts and ends. A question that names only the end starts in the middle of Kuala Lumpur. */
export function ends(question: string, data: Railways, find: Finder): [Stop, Stop] | null {
  const named = stops(question, find);
  const hub = data.stations.indexOf(HUB);
  const to = named.find((s) => s.to);
  // "KLCC to Batu Caves" starts at KLCC, but "to KLCC and Batu Caves" names two ends and no start.
  const from = named.find((s) => s.from && s !== to)
    ?? (named.length > 1 ? named.find((s) => s !== to && (!to || named.indexOf(s) < named.indexOf(to))) : undefined);
  const end = to ?? named.find((s) => s !== from);
  if (!end) return null;
  if (from) return [from, end];
  // "From KLIA to KL": the airport trains are in no feed, so there is nothing to say about the start.
  if (end.station === hub || /\b(?:from|dari|daripada)\s+(?!here|sini)/i.test(question)) return null;
  return [{ station: hub, words: HUB, from: true, to: false }, end];
}

// ---- Ways by rail ----

interface Leg { line: Line; from: number; to: number; ride: number; stops: number }
type Step = { leg: Leg } | { walk: [number, number, number] };

/** The two KTM lines through Kuala Lumpur, as lines with a train every so often, beside the LRT and MRT. */
export function withKomuter(data: Railways): Line[] {
  const hub = data.stations.indexOf(HUB);
  const lines: { name: string; longest: Ride; calls: number[] }[] = [];
  for (const ride of data.trains) {
    const [name, , days, stops, times] = ride;
    if (!/Komuter (?:Seremban|Port Klang)/.test(name) || days === "weekend") continue;
    const sameWay = ({ longest: [, , , others] }: { longest: Ride }) => {
      const shared = stops.filter((s) => others.includes(s));
      return shared.length > 1 && others.indexOf(shared[0]!) < others.indexOf(shared.at(-1)!);
    };
    let line = lines.find((l) => l.name === name && sameWay(l));
    if (!line) lines.push(line = { name, longest: ride, calls: [] });
    if (stops.length > line.longest[3].length) line.longest = ride;
    const at = stops.indexOf(hub);
    if (at >= 0) line.calls.push(times[at]![1]);
  }
  return [...data.lines, ...lines.filter(({ calls }) => calls.length > 1).map(({ name, longest: [, , , stops, times], calls }): Line => {
    const [first, last] = [Math.min(...calls), Math.max(...calls)];
    const span: Span = [first, last, Math.round((last - first) / (calls.length - 1))];
    return { name, stops, minutes: times.map(([arrive]) => arrive - times[0]![1]), weekday: [span], weekend: [span], komuter: true };
  })];
}

const wait = ({ weekday }: Line) => (weekday.find(([from, to]) => from <= 780 && to >= 780) ?? weekday[0] ?? [0, 0, 20])[2] / 2;

/** The quickest way at midday with at most four rides. Each round adds one ride to the best ways found so far. */
export function route(data: Railways, lines: Line[], start: number, end: number): { steps: Step[]; minutes: number } | null {
  type Way = { cost: number; steps: Step[] };
  const best = new Map<number, Way>([[start, { cost: 0, steps: [] }]]);
  const walk = (ways: Map<number, Way>) => {
    for (const [a, b, minutes] of data.walks) {
      for (const [from, to] of [[a, b], [b, a]] as const) {
        const way = ways.get(from);
        if (!way || (way.steps.at(-1) && "walk" in way.steps.at(-1)!)) continue;
        if (way.cost + minutes < (best.get(to)?.cost ?? Infinity)) {
          const next = { cost: way.cost + minutes, steps: [...way.steps, { walk: [from, to, minutes] as [number, number, number] }] };
          best.set(to, next);
          ways.set(to, next);
        }
      }
    }
  };
  let last = new Map(best);
  walk(last);
  for (let round = 0; round < 4 && last.size; round++) {
    const reached = new Map<number, Way>();
    for (const line of lines) {
      let on: { way: Way; at: number; cost: number } | null = null;
      line.stops.forEach((stop, i) => {
        if (on) {
          const cost = on.cost + line.minutes[i]! - line.minutes[on.at]!;
          if (cost < (best.get(stop)?.cost ?? Infinity)) {
            const leg = { line, from: line.stops[on.at]!, to: stop, ride: line.minutes[i]! - line.minutes[on.at]!, stops: i - on.at };
            const way = { cost, steps: [...on.way.steps, { leg }] };
            best.set(stop, way);
            reached.set(stop, way);
          }
        }
        const way = last.get(stop);
        const cost = way && way.cost + wait(line) + (way.steps.some((s) => "leg" in s) ? CHANGE_MIN : 0);
        if (way && (!on || cost! < on.cost + line.minutes[i]! - line.minutes[on.at]!)) on = { way, at: i, cost: cost! };
      });
    }
    walk(reached);
    last = reached;
  }
  const way = best.get(end);
  return way?.steps.some((s) => "leg" in s) ? { steps: way.steps, minutes: Math.round(way.cost) } : null;
}

const clock = (minutes: number) => {
  const at = Math.round(minutes) % 1440;
  return `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
};
const long = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`);
const often = (spans: Span[]) => {
  const gaps = spans.map(([, , every]) => every);
  const [low, high] = [Math.min(...gaps), Math.max(...gaps)];
  return low === high ? `every ${low} min` : `every ${low} to ${high} min`;
};
const MONTHS = "January February March April May June July August September October November December".split(" ");
const dayOf = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const today = (now: number) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10); // in Malaysia

function describeWay({ stations, until }: Railways, { steps, minutes }: { steps: Step[]; minutes: number }, now: number): string[] {
  const lines = steps.map((step, i) => {
    if ("walk" in step) return `${i + 1}. Walk from ${stations[step.walk[0]]} to ${stations[step.walk[1]]}, about ${step.walk[2]} min.`;
    const { line, from, to, ride, stops } = step.leg;
    const runs = [line.weekday, line.weekend].map((spans) => spans.length && often(spans));
    const comes = line.komuter ? `about ${often(line.weekday)}` : runs[0] === runs[1] ? `${runs[0]}, all week` : [runs[0] && `${runs[0]} on weekdays`, runs[1] && `${runs[1]} at weekends`].filter(Boolean).join(", ");
    const [first, last] = [line.weekday[0]![0], line.weekday.at(-1)![1]];
    // The feed times each line from its first station only, although some trains start halfway.
    const hours = line.komuter ? "" : ` The first one leaves ${stations[line.stops[0]!]}, the start of the line, at about ${clock(first)} and the last at about ${clock(last)}.`;
    return `${i + 1}. ${line.name} from ${stations[from]} towards ${stations[line.stops.at(-1)!]}, ${stops} ${stops === 1 ? "stop" : "stops"}, about ${ride} min, get off at ${stations[to]}. They come ${comes}.${hours}`;
  });
  const legs = steps.flatMap((step) => ("leg" in step ? [step.leg.line] : []));
  const used: [string, string][] = [];
  if (legs.some((line) => line.komuter)) used.push(["KTMB", until.ktmb]);
  if (legs.some((line) => !line.komuter)) used.push(["Rapid KL", until.rail]);
  const over = used.filter(([, end]) => today(now) > end).map(([name, end]) => `The ${name} timetable used here ended on ${dayOf(end)}, so check the times before leaving.`);
  return [`Whole trip about ${long(minutes)}, waits included.`, ...lines, ...over];
}

/** Where to change for the shortest time on trains, when no train goes the whole way. */
function change(data: Railways, from: number, to: number): number | null {
  const quickest = (a: number, b: number) => Math.min(...direct(data, a, b).map(({ leave, arrive }) => arrive - leave));
  const reached = new Set(data.trains.flatMap(([, , , stops]) => (stops.includes(from) ? stops.slice(stops.indexOf(from) + 1) : [])));
  let best: [number | null, number] = [null, Infinity];
  for (const via of reached) {
    const total = quickest(via, to);
    if (total < Infinity && total + quickest(from, via) < best[1]) best = [via, total + quickest(from, via)];
  }
  return best[0];
}

/** Every train that calls at both stations in that order, as [service, number, leaves, arrives, days]. */
export function direct({ trains }: Railways, from: number, to: number): { service: string; number: string; leave: number; arrive: number; days: string; ends: [number, number]; passes: number[] }[] {
  return trains.flatMap(([service, number, days, stops, times]) => {
    const [a, b] = [stops.indexOf(from), stops.lastIndexOf(to)];
    return a >= 0 && b > a ? [{ service, number, days, leave: times[a]![1] % 1440, arrive: times[b]![0] - times[a]![1] + times[a]![1] % 1440, ends: [stops[0]!, stops.at(-1)!] as [number, number], passes: stops.slice(a + 1, b) }] : [];
  }).sort((x, y) => x.leave - y.leave);
}

const NO_TIMES = "The open data has no newer timetable yet";
const SERVICES: Record<string, string> = { ETS: "ETS", ERT: "Ekspres Rakyat Timuran night train", SH: "Shuttle Timuran", ST: "Shuttle Tebrau" };

function describeTrains(data: Railways, from: number, to: number, now: number): string[] {
  const { stations, until } = data;
  const date = today(now);
  const weekend = [0, 6].includes(new Date(date).getUTCDay());
  const all = direct(data, from, to).filter(({ days }) => days === "daily" || days === (weekend ? "weekend" : "weekday"));
  if (!all.length) return [];
  const rides = all.map(({ leave, arrive }) => arrive - leave);
  const [quick, slow] = [Math.min(...rides), Math.max(...rides)];
  const kinds = [...new Set(all.map(({ service }) => SERVICES[service] ?? service))].join(" and ");
  const count = `${all.length} direct ${all.length === 1 ? "train" : "trains"} a day from ${stations[from]} to ${stations[to]} (${kinds}), taking ${quick === slow ? long(quick) : `${long(quick)} to ${long(slow)}`}`;
  if (date > until.ktmb) {
    const hub = stations.indexOf(HUB);
    const through = all.some(({ service, passes }) => service === "ETS" && passes.includes(hub));
    return [
      `KTMB's last published timetable, which ended on ${dayOf(until.ktmb)}, had ${count}.`,
      ...(through ? ["KTMB announced that its through ETS trains between JB Sentral and Butterworth or Padang Besar end on 1 January 2027: from then on, change at KL Sentral, with a ticket for each part."] : []),
      `${NO_TIMES}, so no departure times are given here. Check them when booking at ktmb.com.my or in the KITS app.`,
    ];
  }
  const shown = all.slice(0, MOST_TRAINS).map(({ service, number, leave, arrive }) => `${clock(leave)} (arrives ${clock(arrive)}${arrive >= 1440 ? " next day" : ""}, ${SERVICES[service] ? `${service} ${number}` : "Komuter"})`);
  return [`${count}, by KTMB's timetable to ${dayOf(until.ktmb)}.`, `Departures: ${shown.join(", ")}${all.length > shown.length ? `, and ${all.length - shown.length} more, the last at ${clock(all.at(-1)!.leave)}` : ""}.`];
}

const RAIL_LINK = "https://myrapid.com.my/";
const KTMB_LINK = "https://www.ktmb.com.my/";
const source = (id: string, title: string, url: string, lines: string[], more: Record<string, unknown>): Hit => ({
  id: `transit:${id}`, score: 1, content: `${title} | Official timetable\n${lines.join("\n")}`, metadata: { title, url, country: "Malaysia", ...more },
});

const ready = new WeakMap<Railways, { find: Finder; lines: Line[] }>();
function prepared(data: Railways) {
  const made = ready.get(data) ?? { find: finder(data), lines: withKomuter(data) };
  ready.set(data, made);
  return made;
}

export function railHit(question: string, data: Railways, now = Date.now()): Hit | null {
  const { find, lines } = prepared(data);
  const trip = ends(question, data, find);
  if (!trip || trip[0].station === trip[1].station) return null;
  const [from, to] = [trip[0].station, trip[1].station];
  const { stations } = data;
  const inCity = (station: number) => lines.some((line) => line.stops.includes(station));
  const text: string[] = [];
  let ktmb = false;
  if (inCity(from) && inCity(to)) {
    const way = route(data, lines, from, to);
    if (way) text.push(...describeWay(data, way, now));
  } else {
    const straight = describeTrains(data, from, to, now);
    const hub = stations.indexOf(HUB);
    ktmb = true;
    if (straight.length) text.push(...straight);
    else if (inCity(from) && from !== hub) {
      const [way, rest] = [route(data, lines, from, hub), describeTrains(data, hub, to, now)];
      if (way && rest.length) text.push("First to KL Sentral:", ...describeWay(data, way, now), "Then by KTMB:", ...rest);
    } else if (inCity(to) && to !== hub) {
      const [way, rest] = [route(data, lines, hub, to), describeTrains(data, from, hub, now)];
      if (way && rest.length) text.push("First by KTMB:", ...rest, "Then from KL Sentral:", ...describeWay(data, way, now));
    }
    const via = text.length ? null : change(data, from, to);
    if (via !== null) {
      text.push(`No train goes all the way. Change at ${stations[via]}, and check that the times fit: some of these trains run once or twice a day.`,
        ...describeTrains(data, from, via, now).filter((line) => !line.startsWith(NO_TIMES)), ...describeTrains(data, via, to, now));
    }
  }
  if (!text.length) return null;
  text.push(...trip.flatMap(({ note }) => note ?? []), "The timetable has no fares.");
  const title = `Trains from ${stations[from]} to ${stations[to]}`;
  return source("rail", title, ktmb ? KTMB_LINK : RAIL_LINK, text, { heading: ktmb ? "KTMB timetable, data.gov.my" : "Rapid KL and KTMB timetables, data.gov.my", ...(ktmb ? {} : { destination: "Kuala Lumpur" }) });
}

// ---- Buses ----

/** English names, and other spellings, of what the bus stops call something else. */
const STOP_WORDS: [city: string, asked: RegExp, stop: string][] = [
  ["Penang", /penang hill|bukit bendera/gi, "stesen bukit bendera"], ["Penang", /(?:the )?(?:penang |international )*airport/gi, "lapangan terbang"],
  ["Penang", /ferry(?: terminal| jetty)?|\b(?:jetty|jeti)\b/gi, "weld quay"], ["Penang", /kek lok si(?: temple)?/gi, "kek lok si"],
  ["Penang", /(?:penang )?national park/gi, "taman negara"], ["Kuching", /bako(?: national park)?/gi, "jeti bako"],
];
const GENERIC = new Set("a an the to from in at of by on for is are do does i we you can how what which when where get go take there here near and or with my me best cheap bus buses bas bus? number no route stop stops station time times first last ke dari di yang mana macam bagaimana naik pergi ada nak saya untuk nombor pukul berapa jalan taman kampung stesen terminal hospital hotel masjid sekolah hentian perhentian pasar bandar lorong lebuh pulau malaysia airport beach pantai penang george town kuala lumpur kuching johor bahru malacca melaka kota bharu terengganu kelantan sarawak day trip travel public transport tomorrow today esok hari ini kl jb".split(" "));

/** Lower case, with doubled letters made single: the stops say both "Ferringhi" and "Feringghi". */
const plain = (text: string) => text.toLowerCase().replace(/([a-z])\1/g, "$1").replace(/[^a-z0-9\n]+/g, " ");
const plainWords = (text: string) => plain(text).split(/\s+/).filter(Boolean);
const GENERIC_PLAIN = new Set([...GENERIC].flatMap(plainWords));

interface Named { stops: Set<number>; from: boolean; to: boolean; at: number }

/** The stops a question names: the longest runs of its words that are in the name of a stop. */
export function namedStops(question: string, city: string, { stops }: Buses): Named[] {
  const text = STOP_WORDS.reduce((so, [where, asked, stop]) => (where === city ? so.replace(asked, stop) : so), question);
  const words = plainWords(text);
  const all = plain(` ${stops.join(" \n ")} `); // in one go, because Kuala Lumpur alone has 4,000 stops
  const names = all.split("\n");
  const found: Named[] = [];
  for (let at = 0; at < words.length; at++) {
    for (let length = Math.min(4, words.length - at); length > 0; length--) {
      const phrase = words.slice(at, at + length);
      if (GENERIC_PLAIN.has(phrase[0]!) && length === 1 || phrase.every((w) => GENERIC_PLAIN.has(w)) && !["taman negara", "lapangan terbang"].includes(phrase.join(" ")) || phrase.join("").length < 4) continue;
      if (!all.includes(` ${phrase.join(" ")} `)) continue;
      const matches = names.flatMap((name, i) => (name.includes(` ${phrase.join(" ")} `) ? [i] : []));
      if (!matches.length) continue;
      const before = words[at - 1] ?? "";
      found.push({ stops: new Set(matches), from: /^(?:from|dari|daripada)$/.test(before === "the" ? words[at - 2] ?? "" : before), to: /^(?:to|ke)$/.test(before === "the" ? words[at - 2] ?? "" : before), at });
      at += length - 1;
      break;
    }
  }
  return found;
}

const runsText = (weekday: Day, weekend: Day): string => {
  const one = (day: Day, label: string) => day && `${label} ${clock(day[0])} to ${clock(day[1])}${day[2] > 1 ? `, about every ${Math.max(1, Math.round((day[1] - day[0]) / (day[2] - 1)))} min` : ""}`;
  return weekday && weekend && weekday.join() === weekend.join() ? one(weekday, "daily")! : [one(weekday, "weekdays"), one(weekend, "weekends")].filter(Boolean).join("; ");
};

export function busHit(question: string, city: string, data: Buses, now = Date.now()): Hit | null {
  const { operator, stops, routes, until } = data;
  const lines: string[] = [];
  const numbers = new Set([...question.matchAll(/(?<![\p{L}\p{N}.:])[A-Za-z]{0,3}\d{1,3}[A-Za-z]?(?![\p{L}\p{N}.:])|\bCAT\b/gu)].map((m) => m[0].toUpperCase()));
  const asked = BUS.test(question) ? routes.filter(([no]) => numbers.has(no.toUpperCase())) : [];
  for (const [no, name, runs] of asked.slice(0, 2)) {
    const [longest] = runs;
    const middle = longest![0].filter((_, i, all) => i % Math.max(1, Math.ceil(all.length / 12)) === 0 || i === all.length - 1);
    lines.push(`Bus ${no}${name ? ` (${name})` : ""} calls, among others, at ${middle.map((s) => stops[s]).join(", ")}.`);
    for (const [way, minutes, weekday, weekend] of runs.slice(0, 2)) lines.push(`Bus ${no} from ${stops[way[0]!]} to ${stops[way.at(-1)!]}: about ${long(minutes.at(-1)!)}, ${runsText(weekday, weekend)}.`);
  }
  if (!asked.length) {
    const named = namedStops(question, city, data);
    const to = named.find((n) => n.to) ?? named.find((n) => !n.from);
    const from = named.find((n) => n.from) ?? (to?.to ? undefined : named.find((n) => n !== to && !n.to));
    if (!to) return null;
    const reach = (from?: Named) => routes.flatMap(([no, , runs]) => {
      const fits = runs.flatMap(([way, minutes, weekday, weekend]) => {
        const off = way.findLastIndex((s) => to.stops.has(s));
        const on = from ? way.slice(0, Math.max(off, 0)).findLastIndex((s) => from.stops.has(s)) : 0;
        return off > 0 && on >= 0 && off > on ? [{ no, on: way[on]!, off: way[off]!, ride: minutes[off]! - minutes[on]!, start: minutes[on]!, weekday, weekend, trips: (weekday ?? weekend)?.[2] ?? 0 }] : [];
      });
      // With no start named, the longest way there is most likely the one from the centre.
      const most = Math.max(...fits.map((f) => f.trips));
      return fits.filter((f) => f.trips >= most / 2).sort((a, b) => (from ? b.trips - a.trips : b.ride - a.ride)).slice(0, 1);
    }).sort((a, b) => b.trips - a.trips);
    let options = reach(from);
    if (from && !options.length) {
      options = reach();
      if (options.length) lines.push("No bus goes all the way without a change. These buses stop at the end point:");
    }
    for (const { no, on, off, ride, start, weekday, weekend } of options.slice(0, MOST_BUSES)) {
      const shift = (day: Day): Day => day && [day[0] + start, day[1] + start, day[2]];
      lines.push(`Bus ${no}: get on at ${stops[on]}, get off at ${stops[off]}, about ${long(ride)}. It leaves ${stops[on]} ${runsText(shift(weekday), shift(weekend))}.`);
    }
  }
  if (!lines.length) return null;
  lines.push(today(now) > until ? `This timetable ended on ${dayOf(until)}, so check it with ${operator}.` : `Timetable to ${dayOf(until)}. Times are the planned ones: traffic can delay buses.`, "The timetable has no fares.");
  const title = `${operator} buses in ${city}`;
  return source("bus", title, operator === "BAS.MY" ? "https://data.gov.my/" : RAIL_LINK, lines, { destination: ["Kangar", "Alor Setar"].includes(city) ? undefined : city, heading: `${operator} timetable, data.gov.my` });
}

// ---- Loading ----

const kept = new Map<string, unknown>(); // the files change only with a new version of the site
export const forgetTransit = () => kept.clear();

async function load(env: Env, name: string): Promise<unknown> {
  const old = kept.get(name);
  if (old) return old;
  const resp = await env.ASSETS.fetch(`https://assets.local/transit/${name}.json`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  kept.set(name, data);
  return data;
}

/** The train and bus sources for a question. Without them the answer goes on from the guides. */
export async function transit(env: Env, question: string, filters: Filters): Promise<Hit[]> {
  const { rail, bus } = wanted(question, filters);
  const one = async (name: string, read: (data: any) => Hit | null) => {
    try {
      return read(await load(env, name));
    } catch (error) {
      console.error("timetable failed", name, String(error));
      return null;
    }
  };
  const found = await Promise.all([rail && one("rail", (data) => railHit(question, data)), bus && one(`bus-${bus.toLowerCase().replaceAll(" ", "-")}`, (data) => busHit(question, bus, data))]);
  return found.filter((hit): hit is Hit => !!hit);
}

/** How the model should use them. Said only when they may be there. */
export function transitNote(question: string, filters: Filters): string {
  const { rail, bus } = wanted(question, filters);
  return rail || bus ? "Sources titled \"Trains from\" or \"buses in\", if there are any, come from official timetables. For the way there, trust them over the guides: give the steps in order with the line, the stop to get off at and the time. Copy times exactly. They hold no fares: take a fare only from a guide, and say that it may have changed." : "";
}
