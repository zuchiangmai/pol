// DIDs: what Zu reads from a DID document (specs/did.md), the history of a
// did:zu DID's Zu signing keys from its directory's audit log
// (specs/did-zu.md, specs/record.md "Keys and the DID Document"), and a
// resolver that fetches both. Uses only fetch, so it runs in the browser and on the host.

import { fromMultikey } from "./ed25519.ts";
import { isAcceptedDid, isDid, isHandle, normalizeHandle } from "./path.ts";
import { checkLog } from "./plc.ts";
import { ZU_FRAGMENT } from "./zukey.ts";

// ------------------------------------------------------------ documents

/** What Zu takes from a DID document. */
export interface Identity {
  did: string;
  /** Zu signing keys, as multikey strings. */
  keys: string[];
  /** Claimed handles, the first being the primary one. Claimed is not confirmed (specs/map.md). */
  handles: string[];
  /**
   * The services the document names, by name: a city's host is the one named `pol` of type `city` (zumind 0117),
   * which `cityHost` reads.
   */
  services: Record<string, DidService>;
}

/** A service a DID document names: its type and where it is. */
export interface DidService {
  type: string;
  endpoint: string;
}

/** Where a city's host is, as the city's DID document says (zumind 0117, 0157): its `pol` service of type `city`. */
export function cityHost(identity: Pick<Identity, "services">): string | undefined {
  const pol = identity.services.pol;
  return pol?.type === "city" ? pol.endpoint : undefined;
}

/** The fragment of a verificationMethod id, relative ("#zu") or qualified ("did:…#zu"), for this DID only. */
function fragmentOf(id: string, did: string): string | undefined {
  if (id.startsWith("#")) return id.slice(1);
  if (id.startsWith(`${did}#`)) return id.slice(did.length + 1);
  return undefined;
}

function isEd25519Multikey(text: unknown): text is string {
  if (typeof text !== "string") return false;
  try {
    fromMultikey(text);
    return true;
  } catch {
    return false;
  }
}

/** A zu:// URI with only a handle, as a DID claims it in alsoKnownAs; the handle, or undefined. */
export function claimedHandle(uri: unknown): string | undefined {
  if (typeof uri !== "string" || !uri.startsWith("zu://")) return undefined;
  const host = uri.slice("zu://".length);
  return isHandle(host) ? normalizeHandle(host) : undefined;
}

/** Reads a resolved DID document. Throws when it is not the document of `did`. */
export function readDidDocument(doc: unknown, did: string): Identity {
  if (typeof doc !== "object" || doc === null) throw new Error("a DID document is a JSON object");
  const d = doc as Record<string, unknown>;
  if (d.id !== did) throw new Error(`the document is of ${JSON.stringify(d.id)}, not ${did}`);
  const keys: string[] = [];
  for (const vm of Array.isArray(d.verificationMethod) ? d.verificationMethod : []) {
    if (typeof vm !== "object" || vm === null) continue;
    const m = vm as Record<string, unknown>;
    if (typeof m.id !== "string" || m.type !== "Multikey" || m.controller !== did) continue;
    const fragment = fragmentOf(m.id, did);
    if (fragment === undefined || !ZU_FRAGMENT.test(fragment)) continue;
    if (isEd25519Multikey(m.publicKeyMultibase) && !keys.includes(m.publicKeyMultibase)) keys.push(m.publicKeyMultibase);
  }
  const handles: string[] = [];
  for (const uri of Array.isArray(d.alsoKnownAs) ? d.alsoKnownAs : []) {
    const h = claimedHandle(uri);
    if (h && !handles.includes(h)) handles.push(h);
  }
  const services: Record<string, DidService> = {};
  for (const entry of Array.isArray(d.service) ? d.service : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.id === "string" ? fragmentOf(e.id, did) : undefined;
    if (name === undefined || typeof e.type !== "string" || typeof e.serviceEndpoint !== "string") continue;
    services[name] ??= { type: e.type, endpoint: e.serviceEndpoint };
  }
  return { did, keys, handles, services };
}

// ------------------------------------------------- did:zu key history

/** One entry of `GET <directory>/<did>/log/audit`. */
export interface AuditEntry {
  did: string;
  operation: Record<string, unknown>;
  cid: string;
  nullified: boolean;
  /** When the directory recorded the operation, as an ISO 8601 time. */
  createdAt: string;
}

export interface KeyHistory {
  identity: Identity;
  /** False once a tombstone has deactivated the DID. */
  active: boolean;
  /** For each Zu signing key no longer in the document: when the directory recorded the operation that last removed it, in ms. */
  removedAt: Map<string, number>;
}

/** The Zu signing keys an operation gives the DID: verificationMethods named "zu" or "zu-…", holding an Ed25519 did:key. */
function opKeys(op: Record<string, unknown>): string[] {
  if (op.type !== "plc_operation") return []; // tombstones clear everything; legacy "create" has no Zu key
  const vms = op.verificationMethods;
  if (typeof vms !== "object" || vms === null) return [];
  const keys: string[] = [];
  for (const [name, value] of Object.entries(vms as Record<string, unknown>)) {
    if (!ZU_FRAGMENT.test(name) || typeof value !== "string" || !value.startsWith("did:key:")) continue;
    const mk = value.slice("did:key:".length);
    if (isEd25519Multikey(mk) && !keys.includes(mk)) keys.push(mk);
  }
  return keys;
}

/** The services an operation gives the DID, by name (specs/did-zu.md: `services`, each with a `type` and an `endpoint`). */
function opServices(op: Record<string, unknown>): Record<string, DidService> {
  const out: Record<string, DidService> = {};
  if (op.type !== "plc_operation" || typeof op.services !== "object" || op.services === null) return out;
  for (const [name, value] of Object.entries(op.services as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    const { type, endpoint } = value as Record<string, unknown>;
    if (typeof type === "string" && typeof endpoint === "string") out[name] = { type, endpoint };
  }
  return out;
}

function opHandles(op: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const uri of Array.isArray(op.alsoKnownAs) ? op.alsoKnownAs : []) {
    const h = claimedHandle(uri);
    if (h && !out.includes(h)) out.push(h);
  }
  return out;
}

/**
 * Walks the operations the directory counts as valid (not nullified), in the
 * order it recorded them, and notes when each Zu signing key left the document.
 *
 * Which operations are valid, and when they were recorded, is the directory's
 * word; checkLog in plc.ts checks the signatures and links of the log first.
 */
export function keyHistory(did: string, log: readonly AuditEntry[]): KeyHistory {
  const valid = log.filter((e) => e.did === did && !e.nullified);
  let keys: string[] = [];
  let handles: string[] = [];
  let services: Record<string, DidService> = {};
  let active = valid.length > 0;
  const removedAt = new Map<string, number>();
  for (const entry of valid) {
    const at = Date.parse(entry.createdAt);
    if (Number.isNaN(at)) throw new Error(`audit entry ${entry.cid} has no readable createdAt`);
    const next = opKeys(entry.operation);
    for (const k of keys) if (!next.includes(k)) removedAt.set(k, at);
    for (const k of next) removedAt.delete(k);
    keys = next;
    handles = entry.operation.type === "plc_tombstone" ? [] : opHandles(entry.operation);
    services = opServices(entry.operation);
    active = entry.operation.type !== "plc_tombstone";
  }
  return { identity: { did, keys, handles, services }, active, removedAt };
}

/**
 * specs/record.md: `pub` counts if it is a Zu signing key now, or — for did:zu —
 * was one earlier and the record's `at` is not later than the removal.
 */
export function wasKeyAt(history: Pick<KeyHistory, "identity" | "removedAt">, pub: string, at: number | bigint): boolean {
  if (history.identity.keys.includes(pub)) return true;
  const removed = history.removedAt.get(pub);
  return removed !== undefined && BigInt(at) <= BigInt(removed);
}

// ------------------------------------------------------------ resolving

export type ResolveFailure =
  | "syntax" // not DID syntax
  | "method" // a method Zu does not accept
  | "not-found" // the method's source says there is no such DID
  | "unavailable"; // could not be resolved now: network, server, malformed answer

export class ResolveError extends Error {
  override name = "ResolveError";
  readonly failure: ResolveFailure;
  constructor(failure: ResolveFailure, message: string) {
    super(message);
    this.failure = failure;
  }
}

export interface ResolverOptions {
  fetch?: typeof fetch;
  /** The did:zu directory. Default https://plc.zuzalu.ink. */
  directory?: string;
  /** How long a resolution is reused. Default 5 minutes. */
  ttlMs?: number;
  /** A key not found is looked up afresh once the cached answer is this old. Default 10 seconds. */
  refreshMs?: number;
  /** Accept did:web:localhost over plain HTTP, for tests and development. */
  dev?: boolean;
  /** Check the signatures and links of a did:zu audit log instead of trusting the directory. Default true. */
  checkLogs?: boolean;
  now?: () => number;
}

interface Cached {
  history: KeyHistory;
  fetchedAt: number;
}

export class DidResolver {
  private readonly fetch: typeof fetch;
  private readonly directory: string;
  private readonly ttl: number;
  private readonly refresh: number;
  private readonly dev: boolean;
  private readonly checkLogs: boolean;
  private readonly now: () => number;
  private readonly cache = new Map<string, Cached>();

  constructor(options: ResolverOptions = {}) {
    // Called as a plain function, never as this resolver's method: a browser's own fetch passed in as it is
    // throws "Illegal invocation" when it is called with any other `this` than the window.
    const given = options.fetch;
    this.fetch = given ? (input, init) => given(input, init) : globalThis.fetch.bind(globalThis);
    this.directory = (options.directory ?? "https://plc.zuzalu.ink").replace(/\/$/, "");
    this.ttl = options.ttlMs ?? 5 * 60_000;
    this.refresh = options.refreshMs ?? 10_000;
    this.dev = options.dev ?? false;
    this.checkLogs = options.checkLogs ?? true;
    this.now = options.now ?? Date.now;
  }

  async identity(did: string): Promise<Identity> {
    return (await this.history(did)).identity;
  }

  /** Whether `pub` is a Zu signing key of `did` for a record signed at `at`. */
  async isKeyOf(did: string, pub: string, at: number | bigint): Promise<boolean> {
    let cached = await this.cached(did, false);
    if (wasKeyAt(cached.history, pub, at)) return true;
    // A key just added on a new device is not in an answer cached before it.
    if (this.now() - cached.fetchedAt >= this.refresh) {
      cached = await this.cached(did, true);
      return wasKeyAt(cached.history, pub, at);
    }
    return false;
  }

  /**
   * Whether `pub` is a Zu signing key in the current DID document of `did` (specs/auth.md: removed keys do not
   * authenticate). A DID the directory has no document for has no keys: false, so a statement it signs does not pass
   * (401), where a directory that cannot be reached still throws.
   */
  async isCurrentKey(did: string, pub: string): Promise<boolean> {
    let cached: Cached;
    try {
      cached = await this.cached(did, false);
    } catch (err) {
      if (err instanceof ResolveError && err.failure === "not-found") return false;
      throw err;
    }
    if (cached.history.identity.keys.includes(pub)) return true;
    if (this.now() - cached.fetchedAt >= this.refresh) {
      cached = await this.cached(did, true);
      return cached.history.identity.keys.includes(pub);
    }
    return false;
  }

  async history(did: string): Promise<KeyHistory> {
    return (await this.cached(did, false)).history;
  }

  private async cached(did: string, fresh: boolean): Promise<Cached> {
    const hit = this.cache.get(did);
    if (hit && !fresh && this.now() - hit.fetchedAt < this.ttl) return hit;
    const entry = { history: await this.resolve(did), fetchedAt: this.now() };
    this.cache.set(did, entry);
    return entry;
  }

  private async resolve(did: string): Promise<KeyHistory> {
    if (!isDid(did)) throw new ResolveError("syntax", `not a DID: ${did}`);
    if (!isAcceptedDid(did, this.dev ? { dev: true } : {})) throw new ResolveError("method", `not a DID Zu accepts: ${did}`);
    if (did.startsWith("did:zu:")) {
      const log = await this.json(`${this.directory}/${did}/log/audit`, did);
      if (!Array.isArray(log)) throw new ResolveError("unavailable", "the audit log is not a list");
      if (this.checkLogs) {
        const check = checkLog(did, log as AuditEntry[]);
        if (!check.ok) throw new ResolveError("unavailable", `the directory's log of ${did} does not check: ${check.why}`);
      }
      return keyHistory(did, log as AuditEntry[]);
    }
    const host = decodeURIComponent(did.slice("did:web:".length));
    const scheme = this.dev && host.startsWith("localhost") ? "http" : "https";
    const doc = await this.json(`${scheme}://${host}/.well-known/did.json`, did);
    let identity: Identity;
    try {
      identity = readDidDocument(doc, did);
    } catch (err) {
      throw new ResolveError("unavailable", (err as Error).message);
    }
    // did:web keeps no history: only the keys in the current document count.
    return { identity, active: true, removedAt: new Map() };
  }

  private async json(url: string, did: string): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetch(url, { headers: { accept: "application/json" }, redirect: "error" });
    } catch (err) {
      throw new ResolveError("unavailable", `fetching ${url}: ${(err as Error).message}`);
    }
    if (res.status === 404 || res.status === 410) throw new ResolveError("not-found", `${did}: ${res.status} from ${url}`);
    if (!res.ok) throw new ResolveError("unavailable", `${did}: ${res.status} from ${url}`);
    try {
      return await res.json();
    } catch {
      throw new ResolveError("unavailable", `${did}: ${url} did not answer JSON`);
    }
  }
}
