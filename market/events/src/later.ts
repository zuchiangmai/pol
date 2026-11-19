// What 活动 would do with services pol's kernel and the city's host do not
// have yet (packages/ui/README.md「现在还没有的」). Each api method that needs
// one says so, plainly, when it is called; the view keeps its entry.

const MISSING = {
  tickets: "tickets are not signed yet: the kernel does not sign door tickets",
  files: "files are not carried yet: pictures cannot be uploaded or fetched",
  ai: "the city's AI is not carried yet: keepsakes cannot be drawn",
  badges: "Open Badges credentials are not signed yet: the kernel does not sign them",
  links: "link cards are not carried yet: the city's host does not fetch them",
  geo: "maps are not carried yet: the city's host does not locate places",
  calendars: "external calendars are not carried yet: events cannot be taken in from Sola or Luma",
  cities: "cities do not talk to one another yet: an event cannot be pushed to another city",
} as const;

export type Missing = keyof typeof MISSING;

export function notYet(what: Missing): never {
  throw new Error(MISSING[what]);
}
