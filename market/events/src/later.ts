import { notYet as kitNotYet } from "@pol/app-kit";

const MISSING = {
  calendars: "Luma is not carried: the city's host has no Luma service; events are taken in from Social Layer only",
  cities: "cities do not talk to one another yet: an event cannot be pushed to another city",
} as const;

type Missing = keyof typeof MISSING;

export function notYet(what: Missing): never {
  throw kitNotYet(MISSING[what]);
}
