// Handles (specs/map.md): resolving a handle to a DID by the domain's DNS TXT
// record or its /.well-known/zu-did, and confirming it in both directions
// against the handles the DID document claims.
//
// DNS is not reachable from a browser; the caller passes a TXT lookup where it
// has one (on the host, node:dns), and the HTTPS method is used everywhere.

import { isDid, isHandle, normalizeHandle } from "./path.ts";

export type TxtLookup = (name: string) => Promise<string[][]>;

export interface HandleOptions {
  fetch?: typeof fetch;
  txt?: TxtLookup;
  /** Plain HTTP for *.localhost and *.test handles, in development. */
  dev?: boolean;
}

/** The DID a DNS TXT record on _zu.<handle> names: exactly one valid `did=` value, or undefined. */
export async function didByDns(handle: string, txt: TxtLookup): Promise<string | undefined> {
  let records: string[][];
  try {
    records = await txt(`_zu.${handle}`);
  } catch {
    return undefined;
  }
  const dids = new Set<string>();
  for (const chunks of records) {
    const value = chunks.join("");
    if (!value.startsWith("did=")) continue;
    const did = value.slice(4);
    if (isDid(did)) dids.add(did);
  }
  // "If multiple valid records with different DIDs are present, confirmation should fail."
  return dids.size === 1 ? [...dids][0] : undefined;
}

/** The DID https://<handle>/.well-known/zu-did answers, or undefined. */
export async function didByHttps(handle: string, options: HandleOptions = {}): Promise<string | undefined> {
  const f = options.fetch ?? fetch;
  const scheme = options.dev && /\.(localhost|test)$/.test(handle) ? "http" : "https";
  try {
    const res = await f(`${scheme}://${handle}/.well-known/zu-did`, { redirect: "follow" });
    if (!res.ok) return undefined;
    const text = (await res.text()).trim();
    return isDid(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

/** Resolves a handle to a DID; DNS is preferred when both methods answer and disagree. */
export async function resolveHandle(handle: string, options: HandleOptions = {}): Promise<string | undefined> {
  if (!isHandle(handle)) return undefined;
  const h = normalizeHandle(handle);
  const [dns, https] = await Promise.all([options.txt ? didByDns(h, options.txt) : Promise.resolve(undefined), didByHttps(h, options)]);
  return dns ?? https;
}

/**
 * Whether `handle` belongs to `did`: the domain names the DID, and the DID's
 * document claims the handle. `claimed` is the handles the DID document claims
 * (Identity.handles from did.ts).
 */
export async function confirmHandle(
  handle: string,
  did: string,
  claimed: readonly string[],
  options: HandleOptions = {},
): Promise<boolean> {
  const h = normalizeHandle(handle);
  if (!claimed.includes(h)) return false;
  return (await resolveHandle(h, options)) === did;
}
