import data from "./places.json";
import type { Filters } from "./core/types";

const COUNTRIES: Record<string, string[]> = data.countries;
const DESTINATIONS: Record<string, { country: string; aliases: string[] }> = data.destinations;
const MOST_PLACES = 4;
/** Places only in capitals: "kk" is chat for "okay" and "Sg" is short for "sungai". */
const CAPITALS = new Set(["KK", "SG"]);

/** "Perhentian" is also Malay for a stop, as in "perhentian bas". Alone, it is the islands only with a capital
 *  and with no such words around it. */
const STOP_BEFORE = /(?:tempat|hentian|stesen|pusat|kawasan)\s+$/i;
const STOP_AFTER = /^\s+(?:bas|teksi|van|lori|kereta|keretapi|tren|trem|monorel|lrt|mrt|brt|komuter|feri|bot|awam|terdekat|terakhir|seterusnya|yang|ini|itu)(?!\p{L})/iu;

/** "Sirap bandung" is a drink. */
const DRINK_BEFORE = /(?:sirap|air|ais|teh|susu|soda)\s+$/i;
/** "Medan" is also Malay for a square, as in "medan selera" (food court) and "Medan Tuanku". */
const SQUARE_AFTER = /^\s+(?:selera|mara|tuanku|pasar|ikan|letak|kidd|merdeka|perang|niaga|portugis)(?!\p{L})/iu;
/** "Keadaan genting" is a critical state. */
const CRITICAL_BEFORE = /(?:keadaan|situasi|situation|saat|tahap|kes|is|sangat|very)\s+(?:the\s+)?$/i;
/** "Sapa" is also Malay for "who", as in "sapa boleh bantu?". */
const WHO_AFTER = /^\s*(?:$|\?|(?:ada|akan|baru|belum|biasa|boleh|bos|buat|cakap|dah|di|dia|guna|ingat|jual|kata|kat|kau|kenal|lagi|mahu|mau|nak|nama|ni|pakai|pernah|pergi|punya|rasa|saja|sini|suka|tahu|tau|tinggal|tu|yang)(?!\p{L}))/iu;
const TO_PLACE = /(?:^|\s)(?:in|to|from|and|or|visit|near|around|vs)\s+$/i;

/** Whether a name is used as an everyday word and not as the place, going by its capital and the words around it. */
function isWord(words: string, before: string, after: string): boolean {
  const small = !/^\p{Lu}/u.test(words);
  switch (key(words)) {
    case "bandung": return DRINK_BEFORE.test(before);
    case "medan": return SQUARE_AFTER.test(after);
    case "genting": return small && CRITICAL_BEFORE.test(before);
    case "hue": return small && !TO_PLACE.test(before);
    case "sapa": return !/\s/.test(words) && !TO_PLACE.test(before) && (small || !before.trim()) && (WHO_AFTER.test(after) || !!before.trim());
    default: return false;
  }
}

interface Place {
  name: string;
  country: string;
  isCountry: boolean;
}

const NAMES: [string, Place][] = [
  ...Object.entries(COUNTRIES).flatMap(([name, aliases]) => pair([name, ...aliases], { name, country: name, isCountry: true })),
  ...Object.entries(DESTINATIONS).flatMap(([name, d]) => pair([name, ...d.aliases], { name, country: d.country, isCountry: false })),
];
function pair(names: string[], place: Place): [string, Place][] {
  return names.map((name) => [name, place]);
}
const key = (name: string) => name.toLowerCase().replace(/[\s-]/g, "");
const BY_NAME = new Map(NAMES.map(([name, place]) => [key(name), place]));
// Whole words, longest name first: "Taman Negara Bako" is not Taman Negara. "George Town" also finds "Georgetown".
const ANY_NAME = NAMES.map(([name]) => name).sort((a, b) => b.length - a.length).join("|").replaceAll(" ", "[\\s-]*");
const PATTERN = new RegExp(`(?<![\\p{L}\\p{N}])(?:${ANY_NAME})(?![\\p{L}\\p{N}])`, "giu");

/** The places a question names, in order, each with the words the visitor used. */
export function mentions(question: string): { place: Place; words: string }[] {
  const found = new Map<Place, string>();
  const plain = question.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D"); // "Đà Nẵng" becomes "Da Nang"
  for (const { 0: words, index } of plain.matchAll(PATTERN)) {
    if (key(words) === "perhentian" && (!words.startsWith("P") || STOP_BEFORE.test(plain.slice(0, index)) || STOP_AFTER.test(plain.slice(index + words.length)))) continue;
    if (CAPITALS.has(words.toUpperCase()) && !CAPITALS.has(words)) continue;
    if (isWord(words, plain.slice(0, index), plain.slice(index + words.length))) continue;
    const place = BY_NAME.get(key(words))!;
    if (!found.has(place)) found.set(place, words);
  }
  return [...found].map(([place, words]) => ({ place, words }));
}

export const countryOf = (destination: string): string | undefined => DESTINATIONS[destination]?.country;

/** Where to search. The visitor's filter always wins; `outside` names the places in the question that it leaves out. */
export function scope(question: string, filters: Filters): { places: Filters[]; outside: string[] } {
  const fits = ({ name, country, isCountry }: Place) =>
    (!filters.country || country === filters.country) &&
    (!filters.destination || name === filters.destination || (isCountry && name === countryOf(filters.destination)));
  const named = mentions(question);
  const inside = named.filter(({ place }) => fits(place)).map(({ place }) => place);
  const places = inside
    // "Penang or KL, which is the best of Malaysia?" is about two destinations, not the whole country.
    .filter((p) => !p.isCountry || !inside.some((other) => !other.isCountry && other.country === p.name))
    .slice(0, MOST_PLACES)
    .map((p): Filters => (p.isCountry ? { country: p.name } : { destination: p.name }));
  return { places, outside: named.filter(({ place }) => !fits(place)).map(({ words }) => words) };
}
