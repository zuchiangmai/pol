// The one set of made-up data the city's screens are drawn with: each
// screen's HTML is kept in this folder. Times are UTC; the tests that draw
// these run with TZ=UTC and the source words (zh-Hans).

import type { SyncStatus } from "@pol/device";
import type { FoundCity } from "../../src/cities.ts";

/** The city the page shows. */
export const HERE = { did: "did:zu:herehereherehereherehere", name: "测试城", about: "在清迈的一座城，欢迎来访" } as const;

/** The other cities this device keeps: one the person lives in, with something new; one they only visited. */
export const OTHERS = [
  { did: "did:zu:chiangmaichiangmaichiang", name: "清迈", standing: "resident", fresh: true, member: true },
  { did: "did:zu:dalidalidalidalidalidalida", name: "大理", standing: "visitor", fresh: false, member: false },
] as const;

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
  refused: [],
  cut: [],
};
/** No way to the city. */
export const DOWN: SyncStatus = { ...UP, link: "down", live: false };
/** The sets read for the first time. */
export const FIRST: SyncStatus = { ...UP, syncing: true, syncedAt: undefined, first: { done: 3, of: 7 } };
/** Two records on their way. */
export const SENDING: SyncStatus = { ...UP, pending: 2 };
