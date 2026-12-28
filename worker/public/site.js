// What only Jalan-Jalan's page does: the map, with a numbered pin for every place that an answer names.
import { splitLead } from "./markdown.js";
import { startMap } from "./map.js";
import { finder, place, routes } from "./pins.js";

// Names that the title already has are left out.
export const details = (source) => [
  source.heading?.replaceAll(" > ", ": "),
  ...[source.destination, source.country].filter((name) => name && !source.title.includes(name)),
];

let kit;
let map = null; // a promise of the map, or of null
let destinations = []; // everything in places/index.json
let found = null; // recognises the places of the destinations that the sources are about
let about = ""; // those destinations, to load each set once
let pins = [];
let shown = "";
const files = new Map();
const json = (path) => fetch(path).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${path}: ${r.status}`))));

/** The part of the map under the cards, so that no pin ends up there. */
function room() {
  const { $ } = kit;
  const edge = 48;
  const box = $("map").getBoundingClientRect();
  const beside = $("answer").closest("main").getBoundingClientRect();
  const title = document.querySelector("header").getBoundingClientRect();
  const dock = $("ask").getBoundingClientRect();
  const overlay = getComputedStyle($("map")).position === "fixed";
  if (!overlay) return { top: 64, bottom: 56, left: 40, right: 112 };
  return { top: title.bottom + 56, bottom: Math.min(box.bottom - dock.top + 24, box.height / 2), left: edge, right: Math.min(box.right - beside.left + edge, box.width / 2) };
}

export async function setup(tools) {
  kit = tools;
  const { $ } = kit;
  $("answer").addEventListener("click", ({ target }) => {
    const pin = target.closest("[data-pin]");
    if (pin) toMap(pins[pin.dataset.pin - 1]);
  });
  const [closer, further] = $("zoom").children;
  map = startMap($("canvas"), room);
  const ready = await map;
  if (ready) {
    $("zoom").hidden = false;
    closer.onclick = () => ready.zoom(1);
    further.onclick = () => ready.zoom(-1);
  }
  destinations = await json("/places/index.json").catch(() => []);
  if (!pins.length && !about) showDestinations();
}

/** Without an answer: every destination, as a way to set the filter. */
async function showDestinations() {
  const { $, el } = kit;
  const items = destinations.map(({ name, centre: [lon, lat] }) => ({
    lon, lat, element: el("button", { type: "button", className: "town", ariaLabel: `Ask about ${name}`, onclick: () => {
      const pick = $("ask").querySelector("[name=destination]");
      if ([...pick.options].some((o) => o.value === name)) pick.value = name;
      else $("question").value = `What is there to do in ${name}?`;
      $("ask").querySelector("[name=country]").value = "";
      $("question").focus();
      press();
    } }, el("span", {}, name)),
  }));
  const press = () => {
    const value = $("ask").querySelector("[name=destination]").value;
    for (const [i, { element }] of items.entries()) element.classList.toggle("on", destinations[i].name === value);
  };
  $("ask").onchange = press;
  const ready = await map;
  ready?.show(items);
  ready?.frame(items, 6);
}

export function shape(blocks) {
  const placed = place(splitLead(blocks), found);
  pins = placed.pins;
  return placed.blocks;
}

export function asked() {
  [found, about, pins, shown] = [null, "", [], ""];
}

export function reset() {
  asked();
  showDestinations();
}

export function changed(state, { done }) {
  if (state.sources?.length) loadPlaces(state.sources);
  if (done && !state.sources?.length) showDestinations(); // nothing was found, so the last answer's pins go
  else showPins();
}

/** Loads the places of the destinations in the sources, then draws the answer again with its pins. */
async function loadPlaces(sources) {
  const names = [...new Set(sources.map((s) => s.destination).filter(Boolean))];
  const key = names.join();
  if (key === about) return;
  about = key;
  if (!destinations.length) destinations = await json("/places/index.json").catch(() => []);
  const wanted = destinations.filter((d) => names.includes(d.name));
  const lists = await Promise.all(wanted.map((d) => {
    if (!files.has(d.file)) files.set(d.file, json(`/places/${d.file}.json`).catch(() => []));
    return files.get(d.file);
  }));
  if (key !== about) return; // another question has been asked since
  found = finder(lists.flat(), destinations.flatMap((d) => [d.name, d.country]));
  frameTowns(wanted);
  kit.repaint();
}

/** Until the answer names a place, the map shows the destinations it is about. */
async function frameTowns(towns) {
  const ready = await map;
  if (!ready || pins.length || !towns.length) return;
  ready.show(towns.map(({ name, centre: [lon, lat] }) => ({ lon, lat, element: kit.el("span", { className: "town on" }, kit.el("span", {}, name)) })));
  ready.frame(towns.map(({ centre: [lon, lat] }) => ({ lon, lat })), 12);
}

async function showPins() {
  const key = pins.map((p) => `${p.n}${p.name}`).join();
  if (!pins.length || key === shown) return;
  shown = key;
  const now = pins;
  const ready = await map;
  if (now !== pins && key !== shown) return;
  const colors = getComputedStyle(document.body);
  ready?.show(now.map((pin) => ({ ...pin, element: marker(pin) })),
    routes(now).map(({ group, points }) => ({ color: colors.getPropertyValue(`--g${group}`).trim(), points })));
  ready?.frame(now);
}

function marker({ n, group, name }) {
  const { $, el } = kit;
  const element = el("button", { type: "button", className: `marker g${group}`, ariaLabel: `${n}. ${name}: show in the answer`, onclick: () => {
    const mention = $("answer").querySelector(`[data-pin="${n}"]`);
    mention?.focus({ preventScroll: true });
    mention?.scrollIntoView({ block: "center" });
    point(n);
  } }, el("b", {}, String(n)), el("span", {}, name));
  element.dataset.marker = n;
  return element;
}

function point(n) {
  for (const node of kit.$("canvas").querySelectorAll("[data-marker]")) node.classList.toggle("on", Number(node.dataset.marker) === n);
}

async function toMap(pin) {
  if (!pin) return;
  point(pin.n);
  (await map)?.frame([pin], 16);
  if (getComputedStyle(kit.$("map")).position !== "fixed") kit.$("map").scrollIntoView({ block: "start" });
}
