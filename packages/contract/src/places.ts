// The cities a page keeps and where each one is (zumind 0157): the shared types
// and pure directory/path helpers used by the places service and the page layout.

import { cityHost, confirmHandle, DidResolver, isDid, isHandle, normalizeHandle, resolveHandle } from "@pol/zu";

/** How the person stands in a city, as the page last worked it out; the order of the city list follows it. */
export type CityStanding = "coordinator" | "curator" | "resident" | "waiting" | "visitor";

/** A city this device keeps, as it was found last. */
export interface KeptCity {
  readonly did: string;
  /** Its host, from its DID document (the `pol` service of type `city`). */
  readonly host?: string;
  /** Its handle, confirmed both ways; the name in the page's addresses. */
  readonly handle?: string;
  /** Its name and what it says it is, from its host's pol-city. */
  readonly name?: string;
  readonly about?: string;
  readonly standing?: CityStanding;
  /** When the person last looked at it, ms. */
  readonly seen?: number;
  /** When the directory was last asked where it is and answered, ms. */
  readonly found?: number;
  /** The latest `at` of a record someone else wrote to it that reached this device, ms. */
  readonly heard?: number;
  /** No dot for this city. */
  readonly quiet?: boolean;
  /**
   * When the city was closed (zumind 0184), from its card on this device or its host's pol-city; absent while it is
   * open. A closed city is listed last, lights no dot and is not kept in line in the background; what this device
   * holds of it stays.
   */
  readonly closed?: number;
  /** When this device first kept it, ms. */
  readonly since: number;
}

/** What the directory and the city's host say of a city. */
export interface FoundPlace {
  readonly did: string;
  readonly host: string;
  readonly handle?: string;
  readonly name?: string;
  readonly about?: string;
  /** When the city was closed, as its host's pol-city says (zumind 0184); absent while it is open, or the host could not be asked. */
  readonly closed?: number;
  /** The host answered pol-city with this DID; false when it could not be asked. */
  readonly checked: boolean;
}

export interface FindOptions {
  readonly directory: string;
  readonly dev?: boolean;
  readonly fetch?: typeof fetch;
  /** A resolver to share (with its cache); one is made otherwise. */
  readonly resolver?: DidResolver;
  readonly timeoutMs?: number;
}

/** A city's site is https, or http on this computer in development. */
function hostOf(endpoint: string, dev: boolean): string | undefined {
  try {
    const url = new URL(endpoint);
    if (url.protocol === "https:" || (dev && url.protocol === "http:")) return url.origin;
  } catch {
    // not an address
  }
  return undefined;
}

/**
 * Where a city is: its host from its DID document in the directory, its handle when the handle's domain names the
 * DID too, and its name from its host's pol-city when the host says the same DID. Undefined when the directory does
 * not answer, the DID names no city's host, or the host runs another city.
 */
export async function findCity(did: string, options: FindOptions): Promise<FoundPlace | undefined> {
  const f = options.fetch ?? fetch;
  const dev = options.dev ?? false;
  const resolver = options.resolver ?? new DidResolver({ directory: options.directory, dev, fetch: f, refreshMs: 0 });
  // Checked with the directory now, as a city that moved is looked for; what was read before when it cannot say.
  const identity = await resolver.identity(did, { check: true }).catch(() => undefined);
  const endpoint = identity && cityHost(identity);
  const host = endpoint === undefined ? undefined : hostOf(endpoint, dev);
  if (!identity || !host) return undefined;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 4000);
  const said = await f(`${host}/.well-known/pol-city`, { signal })
    .then((r) => (r.ok ? (r.json() as Promise<{ did?: unknown; name?: unknown; about?: unknown; closed?: unknown }>) : undefined))
    .catch(() => undefined);
  if (said !== undefined && said.did !== did) return undefined;
  let handle: string | undefined;
  for (const claimed of identity.handles) {
    if (await confirmHandle(claimed, did, identity.handles, { dev, fetch: f }).catch(() => false)) {
      handle = claimed;
      break;
    }
  }
  const text = (x: unknown): string | undefined => (typeof x === "string" && x.trim() !== "" ? x.trim() : undefined);
  const name = text(said?.name);
  const about = text(said?.about);
  const closed = typeof said?.closed === "number" && Number.isFinite(said.closed) && said.closed > 0 ? said.closed : undefined;
  return {
    did,
    host,
    ...(handle === undefined ? {} : { handle }),
    ...(name === undefined ? {} : { name }),
    ...(about === undefined ? {} : { about }),
    ...(closed === undefined ? {} : { closed }),
    checked: said !== undefined,
  };
}

/** The city the first part of a page address names: a DID (`/did:zu:…/plaza`) or a handle (`/zuchiangmai.com/plaza`). */
export function cityInPath(path: string): { readonly ref: string; readonly rest: string } | undefined {
  const match = /^\/([^/?#]+)(\/.*)?$/.exec(path);
  if (!match) return undefined;
  let ref: string;
  try {
    ref = decodeURIComponent(match[1] ?? "");
  } catch {
    return undefined;
  }
  // An app's short name has no dot or colon (market.ts SHORT_NAME), nor does any page of the shell.
  if (!(ref.startsWith("did:") ? isDid(ref) : ref.includes(".") && isHandle(ref))) return undefined;
  return { ref: ref.startsWith("did:") ? ref : normalizeHandle(ref), rest: match[2] ?? "/" };
}

/** The DID a city reference names: the DID itself, or the DID the handle's domain names. */
export async function didOfRef(ref: string, options: Pick<FindOptions, "dev" | "fetch">): Promise<string | undefined> {
  if (ref.startsWith("did:")) return isDid(ref) ? ref : undefined;
  return resolveHandle(ref, { dev: options.dev ?? false, ...(options.fetch ? { fetch: options.fetch } : {}) }).catch(() => undefined);
}

/** The first part of the addresses of a city's pages: its handle when it has one confirmed, else its DID. */
export function refOf(city: Pick<KeptCity, "did" | "handle">): string {
  return city.handle ?? city.did;
}

type PlaceStorage = Pick<globalThis.Storage, "getItem" | "setItem">;

const isKept = (x: unknown): x is KeptCity =>
  typeof x === "object" && x !== null && typeof (x as KeptCity).did === "string" && isDid((x as KeptCity).did);

/** The cities kept in this site's storage, as kept. An empty key keeps nothing across visits. */
export function readPlaces(storage: PlaceStorage | undefined, key: string): KeptCity[] {
  if (key === "") return [];
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isKept).map((c) => ({ ...c, since: typeof c.since === "number" ? c.since : 0 })) : [];
  } catch {
    return [];
  }
}

/** The row id of a city's group: short, and the same for the same DID. */
export function groupId(did: string): string {
  return `place-${(did.split(":").pop() ?? did).slice(-12)}`;
}
