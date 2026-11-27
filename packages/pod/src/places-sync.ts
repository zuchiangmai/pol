// First-city anchor (`homeCity`) and kept-cities (`places`) roaming sync via the
// person's self-sealed `me/box` ("places" slot).
//
// Pure local-first: no default cloud `#pod` hosting service is required. When a
// person creates an identity in their first city C1, `anchor = C1` and their list
// of joined/kept cities are sealed into `me/box` ("places") and relayed through C1.
// Signing in on any second device pulls `{ by: did }` from `anchor`, restoring all
// joined cities and the anchor immediately.

import type { CityStanding, KeptCity } from "@pol/contract/places";
import {
  laterPlaceChoice,
  mergePodPlaceChoices,
  POD_ANCHOR_PREFIX,
  type PodPlaceChoice,
  type PodPlacesState,
  type PodWebStorage,
  readPodAnchor,
  writePodAnchor,
} from "@pol/contract/pod";
import { isDid, isValueMap, type Value, type ValueMap } from "@pol/zu";

export const PLACES_SLOT = "places";
export const POD_ANCHOR_NONE = "none";

/** Reads the persisted sync anchor for `did`: `"did:..."`, `""` when explicitly unanchored, or `undefined` when unset. */
export function readSavedPodAnchor(did: string | undefined, storage?: Pick<PodWebStorage, "getItem">): string | undefined {
  if (!did) return undefined;
  try {
    const raw = storage?.getItem(`${POD_ANCHOR_PREFIX}${did}`)?.trim();
    if (raw === POD_ANCHOR_NONE) return "";
    return raw && isDid(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Persists `anchor` (`"did:..."` or `""` for unanchored) for `did` in `localStorage`. */
export function writeSavedPodAnchor(did: string | undefined, anchor: string | undefined, storage?: Pick<PodWebStorage, "setItem">): void {
  if (!did || anchor === undefined) return;
  if (anchor === "") {
    try {
      storage?.setItem(`${POD_ANCHOR_PREFIX}${did}`, POD_ANCHOR_NONE);
    } catch {}
    return;
  }
  if (isDid(anchor)) writePodAnchor(did, anchor, storage);
}

const STANDINGS: ReadonlySet<string> = new Set(["coordinator", "curator", "resident", "waiting", "visitor"]);

function isStanding(s: unknown): s is CityStanding {
  return typeof s === "string" && STANDINGS.has(s);
}

function parseChoice(v: Value | undefined): PodPlaceChoice | undefined {
  if (!isValueMap(v) || typeof v.on !== "boolean") return undefined;
  const at = typeof v.at === "bigint" ? Number(v.at) : v.at;
  const sinceRaw = typeof v.since === "bigint" ? Number(v.since) : v.since;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return undefined;
  const since = typeof sinceRaw === "number" && Number.isFinite(sinceRaw) && sinceRaw >= 0 ? sinceRaw : at;
  return {
    at,
    on: v.on,
    since,
    ...(isStanding(v.standing) ? { standing: v.standing } : {}),
    ...(typeof v.quiet === "boolean" ? { quiet: v.quiet } : {}),
    ...(typeof v.host === "string" && v.host !== "" ? { host: v.host } : {}),
    ...(typeof v.handle === "string" && v.handle !== "" ? { handle: v.handle } : {}),
    ...(typeof v.name === "string" && v.name !== "" ? { name: v.name } : {}),
    ...(typeof v.about === "string" && v.about !== "" ? { about: v.about } : {}),
  };
}

/** Parses one decrypted `me/box` ("places") version into `{ anchor, cities }`. */
export function parsePlacesVersion(version: ValueMap): PodPlacesState {
  const anchor = typeof version.anchor === "string" && (version.anchor === "" || isDid(version.anchor)) ? version.anchor : undefined;
  const cities: Record<string, PodPlaceChoice> = {};
  if (isValueMap(version.cities)) {
    for (const [did, raw] of Object.entries(version.cities)) {
      if (!isDid(did)) continue;
      const parsed = parseChoice(raw);
      if (parsed) cities[did] = parsed;
    }
  }
  return {
    ...(anchor === undefined ? {} : { anchor }),
    cities,
  };
}

/** Merges multiple `me/box` ("places") versions (newest first), keeping the earliest established valid anchor unless explicitly updated. */
export function foldPlacesVersions(versions: readonly ValueMap[]): PodPlacesState {
  let cities: Record<string, PodPlaceChoice> = {};
  let anchor: string | undefined;
  // Walk oldest-to-newest so newer explicit anchor updates win while missing anchors preserve the established one.
  for (let i = versions.length - 1; i >= 0; i--) {
    const v = versions[i];
    if (!v) continue;
    const parsed = parsePlacesVersion(v);
    if (parsed.anchor !== undefined) anchor = parsed.anchor;
    cities = mergePodPlaceChoices(cities, parsed.cities);
  }
  return {
    ...(anchor === undefined ? {} : { anchor }),
    cities,
  };
}

export function serializePlacesState(state: PodPlacesState): ValueMap {
  const citiesMap: ValueMap = {};
  for (const did of Object.keys(state.cities).sort()) {
    const c = state.cities[did];
    if (!c) continue;
    citiesMap[did] = {
      at: c.at,
      on: c.on,
      since: c.since,
      ...(c.standing === undefined ? {} : { standing: c.standing }),
      ...(c.quiet === undefined ? {} : { quiet: c.quiet }),
      ...(c.host === undefined ? {} : { host: c.host }),
      ...(c.handle === undefined ? {} : { handle: c.handle }),
      ...(c.name === undefined ? {} : { name: c.name }),
      ...(c.about === undefined ? {} : { about: c.about }),
    };
  }
  return {
    v: 1,
    ...(state.anchor === undefined ? {} : { anchor: state.anchor }),
    cities: citiesMap,
  };
}

export function stablePlacesJson(state: PodPlacesState): string {
  const entries = Object.entries(state.cities)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([did, c]) => [
      did,
      {
        at: c.at,
        on: c.on,
        since: c.since,
        standing: c.standing ?? null,
        quiet: c.quiet ?? null,
        host: c.host ?? null,
        handle: c.handle ?? null,
        name: c.name ?? null,
        about: c.about ?? null,
      },
    ]);
  return JSON.stringify({ anchor: state.anchor ?? null, cities: entries });
}

/** Converts an active `PodPlaceChoice` into a `KeptCity` suitable for `PlacesService.add`. */
export function keptCityFromChoice(did: string, choice: PodPlaceChoice): KeptCity {
  return {
    did,
    since: choice.since,
    ...(choice.standing === undefined ? {} : { standing: choice.standing }),
    ...(choice.quiet === undefined ? {} : { quiet: choice.quiet }),
    ...(choice.host === undefined ? {} : { host: choice.host }),
    ...(choice.handle === undefined ? {} : { handle: choice.handle }),
    ...(choice.name === undefined ? {} : { name: choice.name }),
    ...(choice.about === undefined ? {} : { about: choice.about }),
  };
}

export { laterPlaceChoice, mergePodPlaceChoices, readPodAnchor, writePodAnchor };
