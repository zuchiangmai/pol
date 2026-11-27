// DIDs: what Zu reads from a DID document (specs/did.md), the history of a
// did:zu DID's Zu signing keys from its directory's audit log
// (specs/did-zu.md, specs/record.md "Keys and the DID Document"), and a
// resolver that fetches both and keeps what it read (did-store.ts). Uses only
// fetch, so it runs in the browser and on the host.

import { type DidStore, keptOf, type Resolution, readKept } from "./did-store.ts";
import { isValueMap } from "./drisl.ts";
import { fromMultikey } from "./ed25519.ts";
import { isAcceptedDid, isDid, isHandle, normalizeHandle } from "./path.ts";
import { checkLog, operationCid } from "./plc.ts";
import { ZU_FRAGMENT } from "./zukey.ts";

export * from "./did-store.ts";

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

/** The defaults of a resolver's times (ResolverOptions), for the configs that set them. */
export const RESOLVER_DEFAULTS = {
  ttlMs: 5 * 60_000,
  maxStaleMs: 24 * 60 * 60_000,
  maxStaleAuthMs: 60 * 60_000,
  timeoutMs: 5_000,
  retryMs: 15_000,
  refreshMs: 10_000,
} as const;

export interface ResolverOptions {
  fetch?: typeof fetch;
  /** The did:zu directory. Default https://plc.zuzalu.ink. */
  directory?: string;
  /** How long a resolution is used without asking again. Default 5 minutes. */
  ttlMs?: number;
  /**
   * How old a resolution may be and still be used when where it came from cannot be reached (no network, a timeout, an
   * answer of 5xx or 429, or one that does not check), to check a record's key. Older ones are not used. Default 24 hours.
   */
  maxStaleMs?: number;
  /**
   * The same, to check that a key is current (isCurrentKey: signed requests, logins), where a key removed meanwhile
   * would let its holder act now. Default 1 hour.
   */
  maxStaleAuthMs?: number;
  /** How long one request may take, its answer read. Default 5 seconds. */
  timeoutMs?: number;
  /**
   * After the directory (or a did:web host) could not be reached, how long it is not asked again: what is kept from it
   * is used, and a DID with nothing usable kept fails at once. Default 15 seconds.
   */
  retryMs?: number;
  /** A key not found is looked up afresh once the cached answer is this old. Default 10 seconds. */
  refreshMs?: number;
  /** Accept did:web:localhost over plain HTTP, for tests and development. */
  dev?: boolean;
  /** Check the signatures and links of a did:zu audit log instead of trusting the directory. Default true. */
  checkLogs?: boolean;
  now?: () => number;
  /** Where resolutions are kept between runs. Without one, they are held in memory only. */
  store?: DidStore;
  /** How many resolutions are held in memory; the store keeps the others. Default 10,000. */
  held?: number;
}

/**
 * Resolves DIDs (specs/did.md), one resolver for each device or host, shared by everything there that checks keys.
 *
 * - A resolution younger than `ttlMs` is used as it is: a key removed from a DID document stops counting within
 *   `ttlMs` of the removal, for as long as the directory answers.
 * - An older one is checked first. For did:zu the directory's `/log/last` says whether the log has a new valid
 *   operation; only then is the whole audit log fetched and checked again (checkLog).
 * - When the directory cannot be reached, a resolution younger than `maxStaleMs` (records) or `maxStaleAuthMs` (a key
 *   that must be current) is used (stale-if-error); an older one is not, and the DID fails as unavailable. A key not in the resolution is never taken as absent on such an
 *   answer: that fails as unavailable too, so a record signed with a new key is checked again later, not refused.
 * - Requests for the same DID at the same time are one request.
 */
export class DidResolver {
  private readonly fetch: typeof fetch;
  private readonly directory: string;
  private readonly ttl: number;
  private readonly maxStale: number;
  private readonly maxStaleAuth: number;
  private readonly timeout: number;
  private readonly retry: number;
  private readonly refresh: number;
  private readonly dev: boolean;
  private readonly checkLogs: boolean;
  private readonly now: () => number;
  private readonly store: DidStore | undefined;
  private readonly heldMax: number;
  // What this resolver holds and is doing. One object, so that a call made on an object derived from this one reads
  // and writes the same state.
  private readonly m = {
    /** Resolutions in memory, the one used last at the end. */
    held: new Map<string, Resolution>(),
    /** Reads from the store under way, by DID. */
    recalling: new Map<string, Promise<Resolution | undefined>>(),
    /** Reads from the network under way, by DID: a second asker waits for the same one. */
    reading: new Map<string, Promise<Resolution>>(),
    /** Until when each source (the directory, a did:web host) is not asked, after it could not be reached. */
    down: new Map<string, number>(),
    /** The directory answers `/log/last`; false once it has said it does not. */
    probes: true,
  };

  constructor(options: ResolverOptions = {}) {
    // Called as a plain function, never as this resolver's method: a browser's own fetch passed in as it is
    // throws "Illegal invocation" when it is called with any other `this` than the window.
    const given = options.fetch;
    this.fetch = given ? (input, init) => given(input, init) : globalThis.fetch.bind(globalThis);
    this.directory = (options.directory ?? "https://plc.zuzalu.ink").replace(/\/$/, "");
    this.ttl = options.ttlMs ?? RESOLVER_DEFAULTS.ttlMs;
    this.maxStale = options.maxStaleMs ?? RESOLVER_DEFAULTS.maxStaleMs;
    this.maxStaleAuth = options.maxStaleAuthMs ?? RESOLVER_DEFAULTS.maxStaleAuthMs;
    this.timeout = options.timeoutMs ?? RESOLVER_DEFAULTS.timeoutMs;
    this.retry = options.retryMs ?? RESOLVER_DEFAULTS.retryMs;
    this.refresh = options.refreshMs ?? RESOLVER_DEFAULTS.refreshMs;
    this.dev = options.dev ?? false;
    this.checkLogs = options.checkLogs ?? true;
    this.now = options.now ?? Date.now;
    this.store = options.store;
    this.heldMax = Math.max(1, options.held ?? 10_000);
  }

  /**
   * What the DID document of `did` says. With `check`, a resolution held is checked with its source now, whatever
   * its age, as when a city's host stops answering and may have moved; one that cannot be checked is used as above.
   */
  async identity(did: string, options: { readonly check?: boolean } = {}): Promise<Identity> {
    return (await this.resolution(did, options.check ? "check" : "held")).resolution.history.identity;
  }

  /** Whether `pub` is a Zu signing key of `did` for a record signed at `at`. */
  async isKeyOf(did: string, pub: string, at: number | bigint): Promise<boolean> {
    const got = await this.resolution(did, "held");
    if (wasKeyAt(got.resolution.history, pub, at)) return true;
    // A key just added on a new device is not in an answer cached before it.
    if (got.read || this.now() - got.resolution.fetchedAt < this.refresh) return false;
    return wasKeyAt((await this.resolution(did, "fresh")).resolution.history, pub, at);
  }

  /**
   * Whether `pub` is a Zu signing key in the current DID document of `did` (specs/auth.md: removed keys do not
   * authenticate). A DID the directory has no document for has no keys: false, so a statement it signs does not pass
   * (401), where a directory that cannot be reached still throws.
   */
  async isCurrentKey(did: string, pub: string): Promise<boolean> {
    let got: { resolution: Resolution; read: boolean };
    try {
      got = await this.resolution(did, "held", this.maxStaleAuth);
    } catch (err) {
      if (err instanceof ResolveError && err.failure === "not-found") return false;
      throw err;
    }
    if (got.resolution.history.identity.keys.includes(pub)) return true;
    if (got.read || this.now() - got.resolution.fetchedAt < this.refresh) return false;
    return (await this.resolution(did, "fresh")).resolution.history.identity.keys.includes(pub);
  }

  async history(did: string): Promise<KeyHistory> {
    return (await this.resolution(did, "held")).resolution.history;
  }

  /**
   * The resolution to answer from, and whether it was read from the network for this call. "held" uses one younger
   * than ttlMs as it is; "check" checks it with its source whatever its age; "fresh" reads the source whatever is held
   * (a key not found), and takes no stale answer in its place. A stale answer is used when no older than `maxStale`.
   */
  private async resolution(
    did: string,
    mode: "held" | "check" | "fresh",
    maxStale: number = this.maxStale,
  ): Promise<{ resolution: Resolution; read: boolean }> {
    if (!isDid(did)) throw new ResolveError("syntax", `not a DID: ${did}`);
    if (!isAcceptedDid(did, this.dev ? { dev: true } : {})) throw new ResolveError("method", `not a DID Zu accepts: ${did}`);
    const held = await this.recall(did);
    const now = this.now();
    const fresh = mode === "fresh";
    if (held && mode === "held" && now - held.fetchedAt >= 0 && now - held.fetchedAt < this.ttl) return { resolution: held, read: false };
    const usable = held !== undefined && !fresh && Math.abs(now - held.fetchedAt) < maxStale;
    const source = this.sourceOf(did);
    if ((this.m.down.get(source) ?? 0) > now) {
      if (usable) return { resolution: held, read: false };
      throw new ResolveError("unavailable", `${did}: ${source} could not be reached a moment ago`);
    }
    try {
      return { resolution: await this.read(did, fresh ? undefined : held), read: true };
    } catch (err) {
      if (usable && err instanceof ResolveError && err.failure === "unavailable") return { resolution: held, read: false };
      throw err;
    }
  }

  /** What is held of `did`: in memory, else in the store. */
  private async recall(did: string): Promise<Resolution | undefined> {
    const hit = this.m.held.get(did);
    if (hit) {
      this.m.held.delete(did);
      this.m.held.set(did, hit);
      return hit;
    }
    const store = this.store;
    if (!store) return undefined;
    let recalling = this.m.recalling.get(did);
    if (!recalling) {
      const directory = this.directoryOf(did);
      recalling = Promise.resolve()
        .then(() => store.get(did))
        .then(
          (kept) => readKept(kept, did, directory),
          () => undefined,
        )
        .finally(() => this.m.recalling.delete(did));
      this.m.recalling.set(did, recalling);
    }
    const kept = await recalling;
    // A read from the network may have ended while the store was read: it is the newer one.
    const now = this.m.held.get(did);
    if (now) return now;
    if (kept) this.hold(did, kept);
    return kept;
  }

  private read(did: string, held: Resolution | undefined): Promise<Resolution> {
    const going = this.m.reading.get(did);
    if (going) return going;
    const reading = this.resolve(did, held)
      .then(
        (resolution) => {
          this.hold(did, resolution);
          this.keep(resolution, did);
          return resolution;
        },
        (err: unknown) => {
          if (err instanceof ResolveError && err.failure === "not-found") this.forget(did);
          throw err;
        },
      )
      .finally(() => this.m.reading.delete(did));
    this.m.reading.set(did, reading);
    return reading;
  }

  private hold(did: string, resolution: Resolution): void {
    this.m.held.delete(did);
    this.m.held.set(did, resolution);
    if (this.m.held.size > this.heldMax) {
      const oldest = this.m.held.keys().next().value;
      if (oldest !== undefined) this.m.held.delete(oldest);
    }
  }

  private keep(resolution: Resolution, did: string): void {
    const store = this.store;
    if (!store) return;
    void Promise.resolve()
      .then(() => store.put(keptOf(resolution, this.directoryOf(did))))
      .catch(() => undefined);
  }

  private forget(did: string): void {
    this.m.held.delete(did);
    const store = this.store;
    if (store)
      void Promise.resolve()
        .then(() => store.delete(did))
        .catch(() => undefined);
  }

  private directoryOf(did: string): string {
    return did.startsWith("did:zu:") ? this.directory : "";
  }

  private sourceOf(did: string): string {
    return did.startsWith("did:zu:") ? this.directory : did;
  }

  private async resolve(did: string, held: Resolution | undefined): Promise<Resolution> {
    const fetchedAt = this.now();
    const source = this.sourceOf(did);
    if (did.startsWith("did:zu:")) {
      let unserved = false;
      if (held?.last !== undefined && this.m.probes) {
        const last = await this.lastOf(did, source);
        if (last === held.last) return { ...held, fetchedAt };
        unserved = last === undefined;
      }
      const log = await this.json(`${this.directory}/${did}/log/audit`, did, source);
      // The directory keeps the log but not /log/last: it is not asked for that again.
      if (unserved) this.m.probes = false;
      if (!Array.isArray(log)) throw new ResolveError("unavailable", "the audit log is not a list");
      if (this.checkLogs) {
        const check = checkLog(did, log as AuditEntry[]);
        if (!check.ok) throw new ResolveError("unavailable", `the directory's log of ${did} does not check: ${check.why}`);
      }
      const history = keyHistory(did, log as AuditEntry[]);
      const valid = (log as AuditEntry[]).filter((e) => e.did === did && !e.nullified);
      const last = valid[valid.length - 1]?.cid;
      return { history, fetchedAt, ...(typeof last === "string" ? { last } : {}) };
    }
    const host = decodeURIComponent(did.slice("did:web:".length));
    const scheme = this.dev && host.startsWith("localhost") ? "http" : "https";
    const doc = await this.json(`${scheme}://${host}/.well-known/did.json`, did, source);
    let identity: Identity;
    try {
      identity = readDidDocument(doc, did);
    } catch (err) {
      throw new ResolveError("unavailable", (err as Error).message);
    }
    // did:web keeps no history: only the keys in the current document count.
    return { history: { identity, active: true, removedAt: new Map() }, fetchedAt };
  }

  /**
   * The CID of the latest valid operation of `did`, from the directory's `/log/last`; undefined when the directory
   * does not answer that. An answer that is not an operation is a CID no log has, so the log is read.
   */
  private async lastOf(did: string, source: string): Promise<string | undefined> {
    let op: unknown;
    try {
      op = await this.json(`${this.directory}/${did}/log/last`, did, source);
    } catch (err) {
      if (err instanceof ResolveError && err.failure === "not-found") return undefined;
      throw err;
    }
    if (!isValueMap(op)) return "";
    try {
      return operationCid(op);
    } catch {
      return "";
    }
  }

  private async json(url: string, did: string, source: string): Promise<unknown> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), this.timeout);
    // A fetch that does not heed the signal is not waited for either.
    const late = new Promise<never>((_, reject) => {
      stop.signal.addEventListener("abort", () => reject(new Error(`no answer within ${this.timeout} ms`)), { once: true });
    });
    try {
      let res: Response;
      try {
        res = await Promise.race([
          this.fetch(url, { headers: { accept: "application/json" }, redirect: "error", signal: stop.signal }),
          late,
        ]);
      } catch (err) {
        this.m.down.set(source, this.now() + this.retry);
        throw new ResolveError(
          "unavailable",
          `fetching ${url}: ${stop.signal.aborted ? `no answer within ${this.timeout} ms` : (err as Error).message}`,
        );
      }
      if (res.status >= 500 || res.status === 429) this.m.down.set(source, this.now() + this.retry);
      else this.m.down.delete(source);
      if (res.status === 404 || res.status === 410) throw new ResolveError("not-found", `${did}: ${res.status} from ${url}`);
      if (!res.ok) throw new ResolveError("unavailable", `${did}: ${res.status} from ${url}`);
      try {
        return await Promise.race([res.json(), late]);
      } catch {
        throw new ResolveError(
          "unavailable",
          `${did}: ${url} did not answer JSON${stop.signal.aborted ? ` within ${this.timeout} ms` : ""}`,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
