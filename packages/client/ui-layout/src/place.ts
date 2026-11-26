// Which city the page shows (zumind 0157), worked out before the device
// starts. The page's own city is the one whose host serves the page; its
// pages have plain addresses (/plaza). Another city's pages carry the city
// first: its handle (/zuchiangmai.com/plaza) or, while it has none, its DID
// (/did:zu:…/plaza). The page knows a city by its DID and finds where it is
// in the did:zu directory (packages/device places.ts findCity); what it found
// last is kept on this device (ctx.places), so a city kept before opens with
// no network at all.

import { cityInPath, didOfRef, type FoundPlace, findCity, type KeptCity, readPlaces } from "@pol/contract/places";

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
  /** Called when a kept city used immediately at boot turns out to have moved its host in the directory. */
  readonly onMoved?: (fresh: ShownCity) => void;
}

function updateKeptPlace(storage: Pick<Storage, "getItem" | "setItem"> | undefined, key: string, did: string, found: FoundPlace): void {
  if (!storage || key === "") return;
  const current = readPlaces(storage, key);
  if (!current.some((c) => c.did === did)) return;
  const next = current.map((c) =>
    c.did === did
      ? {
          ...c,
          host: found.host,
          ...(found.name === undefined ? {} : { name: found.name }),
          ...(found.about === undefined ? {} : { about: found.about }),
          ...(found.handle === undefined ? {} : { handle: found.handle }),
        }
      : c,
  );
  try {
    storage.setItem(key, JSON.stringify(next));
  } catch {
    // storage full or unavailable: PlacesService refreshes in memory once up
  }
}

/**
 * The city the address names, when it is another than the page's own and can be found: immediately from what this
 * device kept last (refreshing from the directory in the background), or from the directory on first visit.
 * Undefined: the page shows its own city (the address names none, names the page's own, or names one that cannot be found).
 */
export async function shownCity(path: string, own: string, options: WhereOptions): Promise<ShownCity | undefined> {
  const named = cityInPath(path);
  if (!named) return undefined;
  const key = options.placesKey ?? PLACES_KEY;
  const kept: KeptCity[] = readPlaces(options.storage, key);
  const did = named.ref.startsWith("did:")
    ? named.ref
    : (kept.find((c) => c.handle === named.ref)?.did ??
      (await didOfRef(named.ref, { dev: options.dev, ...(options.fetch ? { fetch: options.fetch } : {}) })));
  if (did === undefined || did === own) return undefined;
  const prefix = `/${path.split("/")[1] ?? ""}`;
  const before = kept.find((c) => c.did === did);
  const lookup = () =>
    findCity(did, {
      directory: options.directory,
      dev: options.dev,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    }).catch(() => undefined);

  if (before?.host !== undefined && before.host !== "") {
    const prevHost = before.host;
    void lookup().then((found) => {
      if (!found) return;
      updateKeptPlace(options.storage, key, did, found);
      if (found.host !== prevHost) {
        const name = found.name ?? before.name;
        const about = found.about ?? before.about;
        const handle = found.handle ?? before.handle;
        options.onMoved?.({
          did,
          host: found.host,
          ...(name === undefined ? {} : { name }),
          ...(about === undefined ? {} : { about }),
          ...(handle === undefined ? {} : { handle }),
          prefix,
        });
      }
    });
    return {
      did,
      host: prevHost,
      ...(before.name === undefined ? {} : { name: before.name }),
      ...(before.about === undefined ? {} : { about: before.about }),
      ...(before.handle === undefined ? {} : { handle: before.handle }),
      prefix,
    };
  }

  const waited = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), options.timeoutMs ?? 4000));
  const found = await Promise.race([lookup(), waited]);
  if (found) updateKeptPlace(options.storage, key, did, found);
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
    prefix,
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
