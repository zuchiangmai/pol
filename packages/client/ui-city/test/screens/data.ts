// The one set of made-up data the city's screens are drawn with: each
// screen's HTML is kept in this folder. Times are UTC; the tests that draw
// these run with TZ=UTC and the source words (zh-Hans).

import type { SyncStatus } from "@pol/device";
import type { Place } from "@pol/places";
import type { FoundCity } from "../../src/model.ts";

/** The city the page shows. */
export const HERE = { did: "did:zu:herehereherehereherehere", name: "测试城" } as const;

/** The cities this device keeps (ctx.places): this one; one the person lives in, with something new; one they only visited. */
export const PLACES: readonly Place[] = [
  { did: HERE.did, name: HERE.name, since: 1, own: true, shown: true, link: "up", pending: 0, fresh: false, standing: "visitor" },
  {
    did: "did:zu:chiangmaichiangmaichiang",
    name: "清迈",
    since: 2,
    own: false,
    shown: false,
    link: undefined,
    pending: 0,
    fresh: true,
    standing: "resident",
  },
  {
    did: "did:zu:dalidalidalidalidalidalida",
    name: "大理",
    since: 3,
    own: false,
    shown: false,
    link: undefined,
    pending: 0,
    fresh: false,
    standing: "visitor",
  },
];

/** When this city closed, in the screens of a closed city (zumind 0184): 20 November 2026. */
export const CLOSED_AT = Date.UTC(2026, 10, 20, 9);

/** A city the person lived in that has closed (zumind 0184): listed last, with the day it closed. */
export const CLOSED_PLACE: Place = {
  did: "did:zu:seasideseasideseasidesea",
  name: "海边村",
  since: 4,
  own: false,
  shown: false,
  link: undefined,
  pending: 0,
  fresh: false,
  standing: "resident",
  closed: Date.UTC(2026, 10, 20),
};

/** The person on this device. */
export const ME = "did:zu:mememememememememememe";

/** What the city index finds for "zu": this city first, then another. */
export const FOUND: readonly FoundCity[] = [
  { did: HERE.did, name: HERE.name, origin: "https://polis.exe.xyz", handle: "polis.exe.xyz" },
  { did: "did:zu:zuzaluzuzaluzuzaluzuzalu", name: "Zuzalu ChiangMai", origin: "https://zuchiangmai.com" },
];

/** Now: 21:40 on the day the device last agreed with the city at 21:24. */
export const NOW = Date.UTC(2026, 10, 18, 21, 40);
export const SYNCED = Date.UTC(2026, 10, 18, 21, 24);

/** The city in reach, everything here. */
export const UP: SyncStatus = {
  link: "up",
  live: true,
  syncing: false,
  syncedAt: SYNCED,
  first: undefined,
  pending: 0,
  held: undefined,
  refused: [],
  cut: [],
};
/** No way to the city. */
export const DOWN: SyncStatus = { ...UP, link: "down", live: false };
/** The sets read for the first time. */
export const FIRST: SyncStatus = { ...UP, syncing: true, syncedAt: undefined, first: { done: 3, of: 7 } };
/** Two records on their way. */
export const SENDING: SyncStatus = { ...UP, pending: 2 };
/** The directory lacks the person's identity: what they wrote waits until it is registered again. */
export const UNREGISTERED: SyncStatus = { ...UP, pending: 2, held: "unregistered" };
