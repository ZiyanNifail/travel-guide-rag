// What Jalan-Jalan shows under a source title. Names that the title already has are left out.
export const details = (source) => [
  source.heading?.replaceAll(" > ", ": "),
  ...[source.destination, source.country].filter((name) => name && !source.title.includes(name)),
];
