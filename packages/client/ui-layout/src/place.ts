import { cityInPath, didOfRef, type FoundPlace, findCity, type KeptCity, readPlaces } from "@pol/contract/places";

export const PLACES_KEY = "pol.places";

export interface ShownCity {
  readonly did: string;
  readonly host: string;
  readonly name?: string;
  readonly about?: string;
  readonly handle?: string;
  readonly prefix: string;
}

export interface WhereOptions {
  readonly directory: string;
  readonly dev: boolean;
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
  readonly placesKey?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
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
  } catch {}
}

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
  const rawPrefix = `/${path.split("/")[1] ?? ""}`;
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
    const immediatePrefix = before.handle !== undefined && before.handle !== "" ? `/${before.handle}` : rawPrefix;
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
          prefix: handle !== undefined && handle !== "" ? `/${handle}` : immediatePrefix,
        });
      }
    });
    return {
      did,
      host: prevHost,
      ...(before.name === undefined ? {} : { name: before.name }),
      ...(before.about === undefined ? {} : { about: before.about }),
      ...(before.handle === undefined ? {} : { handle: before.handle }),
      prefix: immediatePrefix,
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), options.timeoutMs ?? 4000);
  });
  const found = await Promise.race([lookup(), waited]).finally(() => clearTimeout(timer));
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
    prefix: handle !== undefined && handle !== "" ? `/${handle}` : rawPrefix,
  };
}

export function pathIn(prefix: string, pathname: string): string {
  if (prefix === "" || !pathname.startsWith(prefix)) return pathname;
  const rest = pathname.slice(prefix.length);
  return rest === "" ? "/" : rest;
}

export function pathOut(prefix: string, path: string): string {
  if (prefix === "" || !path.startsWith("/") || path.startsWith(`${prefix}/`) || path === prefix) return path;
  return `${prefix}${path}`;
}
