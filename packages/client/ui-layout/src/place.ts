// Which city the page shows (zumind 0157), worked out before the device
// starts. The page's own city is the one whose host serves the page; its
// pages have plain addresses (/plaza). Another city's pages carry the city
// first: its handle (/zuchiangmai.com/plaza) or, while it has none, its DID
// (/did:zu:…/plaza). The page knows a city by its DID and finds where it is
// in the did:zu directory (packages/device places.ts findCity); what it found
// last is kept on this device (ctx.places), so a city kept before opens with
// no network at all.

import { cityInPath, didOfRef, findCity, type KeptCity, readPlaces } from "@pol/contract/places";

/** Where the page keeps its cities, in this site's localStorage (PlacesService's `key`). */
export const PLACES_KEY = "pol.places";

/** Another city the page shows: its DID, its host, what it is called, and the start of its pages' addresses. */
export interface ShownCity {
  readonly did: string;
  readonly host: string;
  readonly name?: string;
  readonly about?: string;
  readonly handle?: string;
  /** The first part of its pages' addresses, as the address wrote it: "/zuchiangmai.com". */
  readonly prefix: string;
}

export interface WhereOptions {
  readonly directory: string;
  readonly dev: boolean;
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
  readonly placesKey?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * The city the address names, when it is another than the page's own and can be found: from the directory, or as
 * this device found it last. Undefined: the page shows its own city (the address names none, names the page's own,
 * or names one that cannot be found).
 */
export async function shownCity(path: string, own: string, options: WhereOptions): Promise<ShownCity | undefined> {
  const named = cityInPath(path);
  if (!named) return undefined;
  const kept: KeptCity[] = readPlaces(options.storage, options.placesKey ?? PLACES_KEY);
  const did = named.ref.startsWith("did:")
    ? named.ref
    : (kept.find((c) => c.handle === named.ref)?.did ??
      (await didOfRef(named.ref, { dev: options.dev, ...(options.fetch ? { fetch: options.fetch } : {}) })));
  if (did === undefined || did === own) return undefined;
  const before = kept.find((c) => c.did === did);
  const waited = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), options.timeoutMs ?? 4000));
  const found = await Promise.race([
    findCity(did, { directory: options.directory, dev: options.dev, ...(options.fetch ? { fetch: options.fetch } : {}) }).catch(
      () => undefined,
    ),
    waited,
  ]);
  const host = found?.host ?? before?.host;
  if (host === undefined) return undefined;
  const name = found?.name ?? before?.name;
  const about = found?.about ?? before?.about;
  const handle = found?.handle ?? before?.handle;
  return {
    did,
    host,
    ...(name === undefined ? {} : { name }),
    ...(about === undefined ? {} : { about }),
    ...(handle === undefined ? {} : { handle }),
    prefix: `/${path.split("/")[1] ?? ""}`,
  };
}

/** A path as the shell's pages read it: without the shown city's prefix. */
export function pathIn(prefix: string, pathname: string): string {
  if (prefix === "" || !pathname.startsWith(prefix)) return pathname;
  const rest = pathname.slice(prefix.length);
  return rest === "" ? "/" : rest;
}

/** A path of the shown city's pages as the address writes it: with its prefix. */
export function pathOut(prefix: string, path: string): string {
  if (prefix === "" || !path.startsWith("/") || path.startsWith(`${prefix}/`) || path === prefix) return path;
  return `${prefix}${path}`;
}
