// The cities a person can switch to from the city's sheet (status.ts),
// as V0.2's switcher listed them (sibian-os src/system/desktop.tsx
// `switcher`). In pol one site is one city: its host runs that city, and a
// person's identity on a site is kept by the browser for that site. So
// switching city is going to that city's site; there the person signs in as
// they did here (the site asks this one through /login) or comes as a visitor.
//
// This device remembers, for this site, the other cities' sites it has been
// told of: one the person added by its address or found by its name, and the
// one they came from (a switch adds `?from=<site>` to the address it goes to,
// so the city they left is listed there too). Kept in this site's own storage.
//
// A city is also found by its name: the city index beside the did:zu
// directory (the page's CITY_INDEX, given to ui-city; zumind 0153) lists every public city and
// answers a name with the cities it matches. What the person types is sent to
// it; while it cannot be reached, a city is still reached by its address.
//
// What this city says it is (its description) is on the card the city signs
// (pol/city, key "card"); the shell shows it under the city's name.

import { CITY_CARD_KEY, CITY_CARD_TYPE, type RecordClient } from "@pol/device";

/**
 * What a city says it is: the description on the card it signed, as this device holds it; "" when the card says
 * nothing, undefined when this device holds no card of the city's.
 */
export async function readCityAbout(store: Pick<RecordClient, "query">, did: string): Promise<string | undefined> {
  const card = (await store.query({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY })).find((r) => r.header.by === did);
  if (!card) return undefined;
  const about = card.body?.about;
  return typeof about === "string" ? about.trim() : "";
}

/** A city's site, as this device remembers it. */
export interface KnownCity {
  /** Its site, such as https://zuchiangmai.com. */
  readonly origin: string;
  /** Its DID, as its host's pol-city says it. */
  readonly did: string;
  /** Its name, as its host's pol-city says it; the site's host name while it says none. */
  readonly name: string;
}

const KEPT = "pol.cities";
/** At most this many are remembered; the oldest go first. */
const MAX = 20;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

const isKnown = (x: unknown): x is KnownCity =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as KnownCity).origin === "string" &&
  typeof (x as KnownCity).did === "string" &&
  typeof (x as KnownCity).name === "string";

/** The cities this device remembers for this site, newest first. */
export function knownCities(storage: Storage | undefined): KnownCity[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEPT) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isKnown) : [];
  } catch {
    return [];
  }
}

function keep(storage: Storage | undefined, list: readonly KnownCity[]): void {
  try {
    storage?.setItem(KEPT, JSON.stringify(list.slice(0, MAX)));
  } catch {
    // no storage: the list is gone with the page, and the city can be added again
  }
}

/** Remembers a city (moved to the top when it was there already); never this site's own. */
export function rememberCity(storage: Storage | undefined, city: KnownCity, here: string): void {
  if (city.origin === here) return;
  keep(storage, [city, ...knownCities(storage).filter((x) => x.origin !== city.origin)]);
}

/** Forgets a city. */
export function forgetCity(storage: Storage | undefined, origin: string): void {
  keep(
    storage,
    knownCities(storage).filter((x) => x.origin !== origin),
  );
}

/**
 * The site an address a person typed names: `zuchiangmai.com`, `https://zuchiangmai.com/events`, `localhost:8993`.
 * Undefined when it names none. A bare host is https, except on this computer.
 */
export function originOf(address: string): string | undefined {
  const text = address.trim();
  if (text === "" || /\s/.test(text)) return undefined;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(text);
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `${local ? "http" : "https"}://${text}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (!url.hostname.includes(".") && url.hostname !== "localhost") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** What a site's host says of its city (pol-city): undefined when it answers no city in time. */
export async function cityAtSite(origin: string, fetcher: typeof fetch = fetch): Promise<KnownCity | undefined> {
  const res = await fetcher(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  const body = res?.ok ? ((await res.json().catch(() => undefined)) as { did?: unknown; name?: unknown } | undefined) : undefined;
  if (typeof body?.did !== "string" || !body.did.startsWith("did:")) return undefined;
  const name = typeof body.name === "string" && body.name !== "" ? body.name : new URL(origin).host;
  return { origin, did: body.did, name };
}

/** A city the city index found: its DID, name and site, and what else the index says of it. */
export interface FoundCity {
  readonly did: string;
  readonly name: string;
  /** Its site, such as https://polis.exe.xyz. */
  readonly origin: string;
  /** What the city says it is. */
  readonly about?: string;
  /** Its handle, such as polis.exe.xyz. */
  readonly handle?: string;
}

const textOf = (x: unknown): string | undefined => (typeof x === "string" && x !== "" ? x : undefined);

/** One of the index's answers as a found city; undefined when it names no DID or no site of its own. */
function foundOf(x: unknown): FoundCity | undefined {
  if (typeof x !== "object" || x === null) return undefined;
  const { did, name, origin, about, handle } = x as Record<string, unknown>;
  if (typeof did !== "string" || !did.startsWith("did:") || typeof name !== "string" || typeof origin !== "string") return undefined;
  if (originOf(origin) !== origin) return undefined;
  const said = { about: textOf(about), handle: textOf(handle) };
  return {
    did,
    name: name === "" ? new URL(origin).host : name,
    origin,
    ...(said.about === undefined ? {} : { about: said.about }),
    ...(said.handle === undefined ? {} : { handle: said.handle }),
  };
}

/**
 * The cities the city index finds for what a person typed, best first: undefined when it does not answer in time,
 * answers no list, or cannot be reached (offline). An answer that names no DID or no site of its own is dropped.
 */
export async function searchCities(index: string, q: string, fetcher: typeof fetch = fetch): Promise<FoundCity[] | undefined> {
  try {
    const res = await fetcher(`${index}?q=${encodeURIComponent(q)}&limit=20`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return undefined;
    const body: unknown = await res.json();
    const cities = typeof body === "object" && body !== null ? (body as { cities?: unknown }).cities : undefined;
    if (!Array.isArray(cities)) return undefined;
    return cities.flatMap((x) => foundOf(x) ?? []);
  } catch {
    return undefined;
  }
}

/** The address a switch goes to: the city's site, saying which site the person came from. */
export function switchTo(origin: string, from: string): string {
  return `${origin}/?from=${encodeURIComponent(from)}`;
}

/** The site a person came from, when the address says one (`?from=`); undefined otherwise. */
export function cameFrom(search: string): string | undefined {
  const from = new URLSearchParams(search).get("from");
  return from ? originOf(from) : undefined;
}
