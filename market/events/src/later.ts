// What 活动 would do with services pol's kernel and the city's host do not
// have yet (packages/ui/README.md「现在还没有的」). Each api method that needs
// one says so, plainly, when it is called; the view keeps its entry. The
// person reads app-kit's NOT_YET; the message says what is missing.

import { notYet as kitNotYet } from "@pol/app-kit";

const MISSING = {
  ai: "keepsakes are not drawn yet: the city's host has no service that draws pictures",
  badges: "Open Badges credentials are not signed yet: the kernel does not sign them",
  calendars: "Luma is not carried: the city's host has no Luma service; events are taken in from Social Layer only",
  cities: "cities do not talk to one another yet: an event cannot be pushed to another city",
} as const;

export type Missing = keyof typeof MISSING;

export function notYet(what: Missing): never {
  throw kitNotYet(MISSING[what]);
}
