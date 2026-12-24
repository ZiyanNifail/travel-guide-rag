import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "../public/markdown.js";
import { finder, place, routes } from "../public/pins.js";
import { destinations } from "../src/places.json";

const PLACES = [["Tai Tong (大东酒楼)", 100.33, 5.41], ["Chill night restaurant", 100.34, 5.42], ["Red Garden Cafe", 100.35, 5.43], ["Red Garden", 1, 1],
  ["Penang", 100.3, 5.4], ["zoo", 2, 2], ["Zoo", 2, 2], ["C&O Mansion", 100.36, 5.44]];
const pins = (answer: string) => place(parse(answer), finder(PLACES, ["Penang", "Malaysia"])).pins.map((p: any) => [p.n, p.name, p.group, p.day]);

describe("pins", () => {
  it("numbers places in the order they are first named", () => {
    expect(pins("Go to **C&O Mansion**, then Tai Tong. Tai Tong opens early.")).toEqual([[1, "C&O Mansion", 0, false], [2, "Tai Tong (大东酒楼)", 0, false]]);
  });

  it("puts the pin in front of the name and keeps the text", () => {
    const { blocks } = place(parse("Eat at Tai Tong [1]."), finder(PLACES)) as any;
    expect(blocks[0].inline.map((n: any) => n.type)).toEqual(["text", "pin", "text", "cite", "text"]);
    expect(blocks[0].inline.filter((n: any) => n.type === "text").map((n: any) => n.value).join("")).toBe("Eat at Tai Tong .");
  });

  it("knows a listing without its kind of place, and prefers the longest name", () => {
    expect(pins("Chill Night, then Red Garden Cafe, then Red Garden").map((p) => p[1])).toEqual(["Chill night restaurant", "Red Garden Cafe", "Red Garden"]);
  });

  it("ignores destinations, short names, parts of words and headings", () => {
    expect(pins("## Tai Tong\nPenang has a Zoo, a zoo and Tai Tongs.")).toEqual([]);
  });

  it("gives each day a colour and a way from pin to pin", () => {
    const answer = "**Day 1:** Tai Tong and C&O Mansion\n\n## Rest\nNothing here.\n\n## Day 2\n- Red Garden Cafe";
    expect(pins(answer)).toEqual([[1, "Tai Tong (大东酒楼)", 0, 0], [2, "C&O Mansion", 0, 0], [3, "Red Garden Cafe", 1, 1]]);
    expect(routes(place(parse(answer), finder(PLACES)).pins)).toEqual([{ group: 0, points: [[100.33, 5.41], [100.36, 5.44]] }]);
  });

  it("copes without places", () => {
    expect(place(parse("Tai Tong"), finder([])).pins).toEqual([]);
  });
});

describe("the files of places", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../public/places/${name}`, import.meta.url), "utf8"));
  const index = read("index.json");

  it("cover every destination in places.json", () => {
    expect(index.map((d: any) => [d.name, d.country])).toEqual(Object.entries(destinations).map(([name, { country }]) => [name, country]));
    expect(readdirSync(new URL("../public/places", import.meta.url)).sort()).toEqual(["index.json", ...index.map((d: any) => `${d.file}.json`)].sort());
  });

  it("hold positions as longitude, latitude", () => {
    const { centre: [lon, lat] } = index.find((d: any) => d.name === "Penang");
    expect([Math.round(lon), Math.round(lat)]).toEqual([100, 5]);
    for (const { file } of index) for (const [name, east, north] of read(`${file}.json`)) {
      expect([typeof name, east > 90 && east < 130, north > -12 && north < 25], `${file}: ${name}`).toEqual(["string", true, true]);
    }
  });
});
