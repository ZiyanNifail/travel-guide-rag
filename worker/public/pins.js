// Finds the places of the guides in an answer and numbers them in the order they appear.

const GROUPS = 5; // colours in site.css
/** "Day 1: Little India" starts a new colour even when it is not a heading. */
const DAY = /^\s*(?:day|hari)\s*\d+/i;
/** What kind of place it is, at the end of a name. */
const KIND = /(?:\s+(?:vegetarian|seafood|food city|food court|restaurant|cafe|café|hotel|hostel|guesthouse|guest house))+$/i;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const textOf = (node) => node.value ?? (node.inline ?? []).map(textOf).join("");

/** `places` are [name, longitude, latitude]. `skip` holds the names that mean a whole destination. */
export function finder(places, skip = []) {
  const known = new Map(); // by the name in small letters: listings and answers differ in "Chill Night" and "Chill night"
  const leave = new Set(skip.map((name) => name.toLowerCase()));
  const learn = (form, spot) => {
    const key = form.toLowerCase();
    // A short or uncapitalised name, such as "Zoo" or "the beach", could be any word of a sentence.
    if (form.length > 3 && /^[\p{Lu}\d]/u.test(form) && /\p{L}/u.test(form) && !leave.has(key) && !known.has(key)) known.set(key, spot);
  };
  const spots = places.map(([name, lon, lat]) => ({ name, lon, lat }));
  for (const spot of spots) learn(spot.name, spot);
  for (const spot of spots) {
    // "Tai Tong (大东酒楼)" and "Chill Night Restaurant" are often written without the last part.
    const bare = spot.name.replace(/\s*\(.*\)\s*/, "");
    learn(bare, spot);
    const short = bare.replace(KIND, "");
    if (short.includes(" ")) learn(short, spot);
  }
  if (!known.size) return null;
  const names = [...known.keys()].sort((a, b) => b.length - a.length).map(escape);
  return { known, pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`, "giu") };
}

/** The answer with a { type: "pin" } in front of the first mention of each place, and the list of pins.
 *  `day` is the number of the itinerary's day, or false for a place that belongs to none. */
export function place(blocks, found) {
  const pins = [];
  if (!found) return { blocks, pins };
  const seen = new Set();
  let [group, used, day] = [0, false, false]; // a heading without places does not use up a colour
  const next = (isDay) => {
    if (used) [group, used] = [group + 1, false];
    day = isDay;
  };
  const mark = (nodes) => nodes.flatMap((node) => {
    if (node.type === "link" || node.type === "code") return [node];
    if (node.inline) return [{ ...node, inline: mark(node.inline) }];
    if (node.type !== "text") return [node];
    const out = [];
    let last = 0;
    for (const { 0: form, index } of node.value.matchAll(found.pattern)) {
      const spot = found.known.get(form.toLowerCase());
      if (!/^[\p{Lu}\d]/u.test(form) || seen.has(spot.name)) continue;
      seen.add(spot.name);
      used = true;
      const pin = { n: pins.length + 1, group: group % GROUPS, day: day && group, ...spot };
      pins.push(pin);
      if (index > last) out.push({ type: "text", value: node.value.slice(last, index) });
      out.push({ type: "pin", ...pin });
      last = index;
    }
    out.push({ type: "text", value: node.value.slice(last) });
    return out;
  });
  const walk = (block) => {
    const words = (block.inline ?? []).map(textOf).join("");
    if (block.type === "heading" || DAY.test(words)) next(DAY.test(words));
    if (block.type === "heading") return block; // it names an area, and the places in it follow
    if (block.type === "list") return { ...block, items: block.items.map((item) => item.map(walk)) };
    if (block.type === "quote") return { ...block, blocks: block.blocks.map(walk) };
    if (block.type === "table") return { ...block, rows: block.rows.map((row) => row.map(mark)) };
    return block.inline ? { ...block, inline: mark(block.inline) } : block;
  };
  return { blocks: blocks.map(walk), pins };
}

/** The way from pin to pin on each day that has more than one: { group, points: [[longitude, latitude]] }. */
export function routes(pins) {
  const days = Map.groupBy(pins.filter((p) => p.day !== false), (p) => p.day);
  return [...days.values()].filter((day) => day.length > 1).map((day) => ({ group: day[0].group, points: day.map(({ lon, lat }) => [lon, lat]) }));
}
