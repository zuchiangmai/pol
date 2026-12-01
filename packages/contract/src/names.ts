/** How a person is shown when no name is known: the last six characters of their DID. */
export const shortName = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);

const cleanHandle = (handle: string): string => handle.trim().replace(/^@+/, "").toLowerCase();

const didTail = (did: string): string =>
  (did.split(":").pop() ?? did).toLowerCase().replace(/[^a-z0-9]/g, "");

const safeDecode = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/**
 * Canonical URL path segment for a person: `@<handle>` when they have a claimed garden handle,
 * else a deterministic short `u-<tail>` code disambiguated across `peerDids`.
 */
export function personSlug(did: string, handle?: string | null, peerDids?: Iterable<string>): string {
  const h = handle ? cleanHandle(handle) : "";
  if (h !== "") return `@${h}`;
  const own = didTail(did);
  if (own === "") return "u-unknown";
  const peers = peerDids ? [...peerDids].filter((p) => p !== did).map(didTail) : [];
  let len = Math.min(8, own.length);
  while (len < own.length) {
    const suffix = own.slice(-len);
    if (!peers.some((p) => p.endsWith(suffix))) return `u-${suffix}`;
    len += 2;
  }
  return `u-${own}`;
}

/** Options for resolving a person URL segment back to a canonical DID. */
export interface ResolvePersonOptions {
  readonly handleOf?: (did: string) => string | undefined;
  readonly didOfHandle?: (handle: string) => string | undefined;
}

/**
 * Resolves a person URL segment (`@handle`, `u-<tail>`, or legacy `did:...`) against `candidates`.
 */
export function resolvePersonSlug(
  param: string,
  candidates: Iterable<string>,
  options?: ResolvePersonOptions,
): string | undefined {
  const text = safeDecode(param).trim();
  if (text === "") return undefined;
  if (text.startsWith("@")) {
    const h = cleanHandle(text);
    if (h === "") return undefined;
    const direct = options?.didOfHandle?.(h);
    if (direct !== undefined && direct !== "") return direct;
    for (const did of candidates) {
      const candidateHandle = options?.handleOf?.(did);
      if (candidateHandle !== undefined && cleanHandle(candidateHandle) === h) return did;
    }
    return undefined;
  }
  if (text.startsWith("did:")) return text;
  if (text.startsWith("u-")) {
    const suffix = text.slice(2).toLowerCase();
    if (suffix === "") return undefined;
    let best: string | undefined;
    for (const did of candidates) {
      if (didTail(did).endsWith(suffix)) {
        if (best !== undefined && best !== did) return undefined;
        best = did;
      }
    }
    return best;
  }
  return undefined;
}
