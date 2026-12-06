import type { FoundCity } from "./model.ts";

export type { FoundCity };

export interface KnownCity {
  readonly origin: string;
  readonly did: string;
  readonly name: string;
}

const KEPT = "pol.cities";

type Storage = Pick<globalThis.Storage, "getItem">;

const isKnown = (x: unknown): x is KnownCity =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as KnownCity).origin === "string" &&
  typeof (x as KnownCity).did === "string" &&
  typeof (x as KnownCity).name === "string";

export function knownCities(storage: Storage | undefined): KnownCity[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEPT) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isKnown) : [];
  } catch {
    return [];
  }
}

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

export async function cityAtSite(origin: string, fetcher: typeof fetch = fetch): Promise<KnownCity | undefined> {
  const res = await fetcher(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  const body = res?.ok ? ((await res.json().catch(() => undefined)) as { did?: unknown; name?: unknown } | undefined) : undefined;
  if (typeof body?.did !== "string" || !body.did.startsWith("did:")) return undefined;
  const name = typeof body.name === "string" && body.name !== "" ? body.name : new URL(origin).host;
  return { origin, did: body.did, name };
}

const textOf = (x: unknown): string | undefined => (typeof x === "string" && x !== "" ? x : undefined);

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

export function cameFrom(search: string): string | undefined {
  const from = new URLSearchParams(search).get("from");
  return from ? originOf(from) : undefined;
}
