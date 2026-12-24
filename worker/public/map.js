// The street map behind the page, drawn by MapLibre from OpenFreeMap's tiles in the page's own colours.
// Everything here may fail, for want of WebGL or a connection. Then the page stays plain sea, and still answers.

const LIGHT = { sea: "#9fd6df", land: "#fbf3df", green: "#dfe9c4", edge: "#5bb3c1", small: "#e6d9b8", mid: "#f0c978", big: "#ebaa55", house: "#f3e8cd", border: "#c9a86a", ink: "#4b4636", halo: "#fbf3df" };
const DARK = { sea: "#12333c", land: "#262b2d", green: "#2a3a2e", edge: "#2f6b78", small: "#3a4144", mid: "#5b5138", big: "#86622f", house: "#2f3538", border: "#7d6a45", ink: "#d8d2c0", halo: "#1b2022" };

const width = (...stops) => ["interpolate", ["exponential", 1.4], ["zoom"], ...stops];
function style(c) {
  const layer = (id, type, from, rest) => ({ id, type, source: "world", "source-layer": from, ...rest });
  const road = (id, classes, color, ...stops) => layer(id, "line", "transportation", {
    filter: ["in", ["get", "class"], ["literal", classes]],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": color, "line-width": width(...stops) },
  });
  const name = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
  const words = { "text-color": c.ink, "text-halo-color": c.halo, "text-halo-width": 1.5 };
  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: { world: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
    layers: [
      { id: "land", type: "background", paint: { "background-color": c.land } },
      layer("wood", "fill", "landcover", { filter: ["in", ["get", "class"], ["literal", ["wood", "grass"]]], paint: { "fill-color": c.green } }),
      layer("park", "fill", "park", { paint: { "fill-color": c.green } }),
      layer("sea", "fill", "water", { paint: { "fill-color": c.sea } }),
      layer("shore", "line", "water", { paint: { "line-color": c.edge, "line-width": width(4, 0.5, 12, 1.5, 16, 4) } }),
      layer("river", "line", "waterway", { minzoom: 10, paint: { "line-color": c.edge, "line-width": width(10, 0.5, 16, 3) } }),
      layer("house", "fill", "building", { minzoom: 14, paint: { "fill-color": c.house } }),
      road("lane", ["minor", "service", "track", "pedestrian"], c.small, 12, 0.4, 14, 2, 16, 7, 18, 16),
      road("path", ["path"], c.small, 14, 0.5, 17, 3),
      road("street", ["secondary", "tertiary"], c.mid, 8, 0.4, 13, 2.5, 16, 10, 18, 22),
      road("road", ["motorway", "trunk", "primary"], c.big, 5, 0.4, 9, 1.5, 13, 3.5, 16, 12, 18, 26),
      road("rail", ["rail", "transit"], c.border, 10, 0.4, 15, 1.5),
      layer("border", "line", "boundary", { filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]], paint: { "line-color": c.border, "line-width": 1.2, "line-dasharray": [3, 2] } }),
      layer("street-name", "symbol", "transportation_name", { minzoom: 14, layout: { "symbol-placement": "line", "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 12 }, paint: words }),
      layer("town", "symbol", "place", { minzoom: 8, filter: ["in", ["get", "class"], ["literal", ["city", "town", "village", "suburb"]]], layout: { "text-field": name, "text-font": ["Noto Sans Bold"], "text-size": 13, "text-max-width": 8 }, paint: words }),
      layer("country", "symbol", "place", { maxzoom: 8, filter: ["==", ["get", "class"], "country"], layout: { "text-field": name, "text-font": ["Noto Sans Bold"], "text-size": 14, "text-max-width": 7 }, paint: { ...words, "text-opacity": 0.65 } }),
    ],
  };
}

/** Starts the map in `box`. `room` tells how much of each side the cards cover. Gives null when it cannot start. */
export async function startMap(box, room) {
  try {
    const { Map, Marker, LngLatBounds } = await import("./vendor/maplibre/maplibre-gl.mjs");
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const map = new Map({
      container: box, style: style(dark.matches ? DARK : LIGHT), center: [106, 9], zoom: 4,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, fadeDuration: 0,
      cooperativeGestures: matchMedia("(max-width: 56rem)").matches, // on a phone one finger scrolls the page
    });
    map.touchZoomRotate.disableRotation();
    map.on("error", ({ error }) => console.warn("map", error?.message));
    dark.addEventListener("change", () => map.setStyle(style(dark.matches ? DARK : LIGHT)));
    let markers = [];
    let lines = [];
    const drawLines = () => {
      const data = { type: "FeatureCollection", features: lines.map(({ color, points }) => ({ type: "Feature", properties: { color }, geometry: { type: "LineString", coordinates: points } })) };
      if (map.getSource("days")) return map.getSource("days").setData(data);
      map.addSource("days", { type: "geojson", data });
      map.addLayer({ id: "days", type: "line", source: "days", layout: { "line-cap": "round" }, paint: { "line-color": ["get", "color"], "line-width": 4, "line-dasharray": [0.1, 2] } });
    };
    map.on("style.load", drawLines);
    /** Where names would cover each other, the first one keeps its place. The others show when pointed at. */
    const tidy = () => {
      const kept = [];
      for (const marker of markers) {
        const element = marker.getElement();
        const name = element.querySelector("span");
        const box = name.getBoundingClientRect();
        const covered = kept.some((k) => box.left < k.right + 2 && k.left < box.right + 2 && box.top < k.bottom && k.top < box.bottom);
        element.classList.toggle("nameless", covered);
        if (!covered) kept.push(box);
      }
    };
    map.on("moveend", tidy);
    return {
      zoom: (by) => map.zoomTo(map.getZoom() + by),
      /** Replaces the markers, each { element, lon, lat }, and the dotted lines, each { color, points }. */
      show(items, ways = []) {
        lines = ways;
        if (map.isStyleLoaded()) drawLines();
        else map.once("idle", drawLines);
        for (const marker of markers) marker.remove();
        markers = items.map(({ element, lon, lat }) => new Marker({ element, anchor: "bottom" }).setLngLat([lon, lat]).addTo(map));
        tidy();
      },
      /** Moves until all points are in the part of the map that no card covers. */
      frame(points, closest = 15) {
        if (!points.length) return;
        const bounds = points.reduce((all, { lon, lat }) => all.extend([lon, lat]), new LngLatBounds());
        map.fitBounds(bounds, { padding: room(), maxZoom: closest, animate: !still.matches, duration: 1200 });
      },
    };
  } catch (error) {
    console.warn("the map could not start", error);
    return null;
  }
}
