import type { SyncStatus } from "@pol/device";
import type { Place } from "@pol/places";
import type { FoundCity } from "../../src/model.ts";

export const HERE = { did: "did:zu:herehereherehereherehere", name: "测试城" } as const;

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

export const CLOSED_AT = Date.UTC(2026, 10, 20, 9);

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

export const ME = "did:zu:mememememememememememe";

export const FOUND: readonly FoundCity[] = [
  { did: HERE.did, name: HERE.name, origin: "https://polis.exe.xyz", handle: "polis.exe.xyz" },
  { did: "did:zu:zuzaluzuzaluzuzaluzuzalu", name: "Zuzalu ChiangMai", origin: "https://zuchiangmai.com" },
];

export const NOW = Date.UTC(2026, 10, 18, 21, 40);
export const SYNCED = Date.UTC(2026, 10, 18, 21, 24);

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
export const DOWN: SyncStatus = { ...UP, link: "down", live: false };
export const FIRST: SyncStatus = { ...UP, syncing: true, syncedAt: undefined, first: { done: 3, of: 7 } };
export const SENDING: SyncStatus = { ...UP, pending: 2 };
export const UNREGISTERED: SyncStatus = { ...UP, pending: 2, held: "unregistered" };
