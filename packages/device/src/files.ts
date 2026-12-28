import { field, fields, type LiveFields, liveConfig, type UnwrappedLive, type Volatile } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppFiles } from "@pol/contract/app";
import type { FileState, KeptFile } from "@pol/contract/files";
import { fillWords, type Words } from "@pol/contract/refusal";
import { blobRef, Cid, type Header, isValueMap, RAW, recordCid, type Value } from "@pol/zu";
import { type Context, Service } from "cordis";
import { type FileDb, isCopy, openFileDb, type StoredFile } from "./file-db.ts";
import { grantedList, grantOf } from "./grant.ts";
import { deleteIndexedDb, isPublicCopy, noteOpened, pageLocks, pageStorage, sweepIdle } from "./kept-names.ts";
import { LinkError, type NextStep, sentenceOf, stepOf } from "./link-error.ts";
import { deviceClockNow, wallClockNow } from "./now.ts";
import { idbLockName } from "./record-db.ts";
import { pendingBlobRetries, removeOpfsAuxDir } from "./sqlite-aux.ts";
import { VERSION } from "./version.ts";

export type { FileState, KeptFile } from "@pol/contract/files";

declare module "cordis" {
  interface Context {
    files: FileService;
  }
  interface Events {
    "files/db"(name: string, keep?: string): FileDb | undefined;
    "files/changed"(cid: string): void;
  }
}

export interface FilesConfig {
  readonly maxBytes: Volatile<number>;
  readonly maxReadBytes: Volatile<number>;
  readonly keep: string;
  readonly name: string;
  readonly tickMs: Volatile<number>;
  readonly recheckMs: Volatile<number>;
  readonly uploadMs: Volatile<number>;
  readonly cacheBytes?: Volatile<number>;
  readonly publicCacheDays?: Volatile<number>;
  readonly deliveryOrigin?: string;
}

const CACHE_BYTES = 256 * 1024 * 1024;
const PUBLIC_CACHE_DAYS = 30;
const TOUCH_MS = 3_600_000;
const MAX_RECHECK_MS = 6 * 3_600_000;
const UPLOAD_LEASE_MARGIN_MS = 30_000;
const LARGE_BLOB_PROBE_BYTES = 64 * 1024;
const MAX_CONCURRENT_FETCHES = 6;
const MAX_CONCURRENT_DATA_FETCHES = 4;
const MAX_CONCURRENT_MEDIA_FETCHES = 2;

type FetchTier = 0 | 1 | 2;
const FETCH_TIER_MEDIA: FetchTier = 0;
const FETCH_TIER_DATA: FetchTier = 1;
const FETCH_TIER_VISUAL: FetchTier = 2;

export interface FileSource {
  readonly url: string;
  release(): void;
}

export class FileError extends Error {
  override name = "FileError";
  readonly word: string;
  readonly step: NextStep;
  readonly detail: string;
  readonly words?: Words;
  constructor(word: string, detail: string, said: string | Words = sentenceOf(word)) {
    super(typeof said === "string" ? said : fillWords(said.s, said.values));
    if (typeof said !== "string") this.words = said;
    this.word = word;
    this.step = stepOf(word);
    this.detail = detail;
  }
}

const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}(\s*;.*)?$/i;

function allows(entry: string, type: string): boolean {
  const essence = (type.split(";")[0] ?? "").trim().toLowerCase();
  const want = entry.trim().toLowerCase();
  if (want === "*/*") return true;
  return want.endsWith("/*") ? essence.startsWith(want.slice(0, -1)) : essence === want;
}

function blobCidsIn(value: Value | undefined): Set<string> {
  const cids = new Set<string>();
  const walk = (v: Value | undefined): void => {
    if (v === undefined || v === null || typeof v !== "object" || v instanceof Uint8Array || v instanceof Cid) return;
    if (Array.isArray(v)) {
      for (const child of v) walk(child);
      return;
    }
    if (isValueMap(v) && v.$type === "blob" && v.ref instanceof Cid && v.ref.codec === RAW) {
      cids.add(v.ref.toString());
      return;
    }
    for (const child of Object.values(v)) walk(child);
  };
  walk(value);
  return cids;
}

function rawCid(text: string): Cid | undefined {
  try {
    const cid = Cid.parse(text);
    return cid.codec === RAW ? cid : undefined;
  } catch {
    return undefined;
  }
}

const stateOf = (file: StoredFile | undefined): FileState => {
  if (!file) return "absent";
  if (file.delivery === undefined) return "sent";
  return file.delivery === "pending" ? "pending" : "refused";
};

function assertKernelFileCaller(ctx: Context, op: string): void {
  const name = (ctx as { fiber?: { name?: unknown } }).fiber?.name;
  if (typeof name === "string" && name.startsWith("@app/")) {
    throw new FileError("deny", `${name} may not call kernel file operation ${op}`);
  }
}

interface Shown {
  readonly url: string;
  count: number;
}

interface FetchWaiter {
  readonly signal?: AbortSignal | undefined;
  readonly waitForPersist?: boolean | undefined;
  readonly resolve: (bytes: Uint8Array | undefined) => void;
  readonly reject: (err: unknown) => void;
  cleanup?: (() => void) | undefined;
}

interface FetchTask {
  readonly id: string;
  readonly parsed: Cid;
  readonly controller: AbortController;
  started: boolean;
  tier: FetchTier;
  startedTier?: FetchTier;
  order: number;
  readonly waiters: Set<FetchWaiter>;
}

const { integer: i, string: s, volatile: v } = field;

function sniffBlobMimeType(bytes: Uint8Array, declaredType: string): string {
  const at = (i: number, ...b: number[]) => bytes.byteLength >= i + b.length && b.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.byteLength, 512))).trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  const clean = declaredType.trim();
  if (/^image\/svg\+xml(?:\s*;|$)/i.test(clean)) return "application/octet-stream";
  return clean || "application/octet-stream";
}

export class FileService extends Service implements AppFacing, AppFiles {
  static readonly about = {
    title: "Files",
    summary: "Store app images, audio, and files locally before syncing to the city",
    version: VERSION,
  };

  static readonly inject = ["link"];

  static readonly Config = fields<FilesConfig>({
    maxBytes: v(i(1, 1024 * 1024 * 1024, 200 * 1024 * 1024)),
    maxReadBytes: v(i(1, 4 * 1024 * 1024 * 1024, 200 * 1024 * 1024)),
    keep: s("auto"),
    name: s("pol-files"),
    tickMs: v(i(10, 600_000, 5_000)),
    recheckMs: v(i(10, 86_400_000, 60_000)),
    uploadMs: v(i(1, 3_600_000, 300_000)),
    cacheBytes: v(i(0, 64 * 1024 * 1024 * 1024, CACHE_BYTES)),
    publicCacheDays: v(i(0, 3_650, PUBLIC_CACHE_DAYS)),
    deliveryOrigin: s("auto"),
  });

  readonly [appSurface] = ["put", "read", "state", "watch"];
  private readonly config: UnwrappedLive<FilesConfig>;
  private readonly home: Context;
  private readonly db: FileDb;
  private readonly injectedDb: boolean;
  private opened: Promise<void> | undefined;
  private readonly m = {
    files: new Map<string, StoredFile>(),
    unsavedRetries: new Set<string>(),
    later: new Map<string, number>(),
    laterTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    fetching: new Map<string, FetchTask>(),
    fetchQueue: [] as FetchTask[],
    activeFetches: 0,
    activeDataFetches: 0,
    activeMediaFetches: 0,
    fetchSeq: 0,
    writing: new Map<string, Uint8Array>(),
    writingTasks: new Map<string, Promise<void>>(),
    writeChain: Promise.resolve(),
    writeIdle: true,
    shown: new Map<string, Shown>(),
    watchers: new Set<(cid: string) => void>(),
    links: new Map<string, Context["link"]>(),
    draining: false,
    drainWork: undefined as Promise<void> | undefined,
    again: false,
    movedSeq: 0,
    openedReady: false,
    stopped: false,
    serial: 0,
    verifyOnDeliver: new Set<string>(),
    verifiedRead: new Set<string>(),
  };

  constructor(ctx: Context, rawConfig: LiveFields<FilesConfig>) {
    super(ctx, "files");
    this.home = ctx;
    const config = liveConfig(rawConfig);
    this.config = config;
    const injected = ctx.bail("files/db", config.name, config.keep);
    this.injectedDb = injected !== undefined;
    this.db = injected ?? openFileDb(config.keep, config.name);
    ctx.on("link/state", (state) => {
      if (state === "up") this.drain();
    });
    const handleRecordError = (error: unknown) => {
      if (this.m.stopped && error instanceof Error && error.name === "AbortError") return;
      throw error;
    };
    ctx.on("store/changed", (header) => this.recordMoved(header).catch(handleRecordError));
    ctx.on("store/written", (header) => this.recordWritten(header).catch(handleRecordError));
    ctx.on("loader/volatile-update", () => {
      this.armLater();
      if (this.opened !== undefined) void this.trim();
    });
    ctx.effect(() => {
      const unwatch = this.db.watch((cid) => void this.reread(cid));
      if (this.hasPendingHint()) this.drain();
      return () => {
        this.m.stopped = true;
        const tasks = new Set<FetchTask>([...this.m.fetching.values(), ...this.m.fetchQueue]);
        this.m.fetching.clear();
        this.m.fetchQueue.length = 0;
        for (const task of tasks) {
          const waiters = [...task.waiters];
          task.waiters.clear();
          for (const waiter of waiters) {
            waiter.cleanup?.();
            waiter.cleanup = undefined;
            waiter.resolve(undefined);
          }
          task.controller.abort();
        }
        clearTimeout(this.m.laterTimer);
        this.m.laterTimer = undefined;
        unwatch();
        for (const shown of this.m.shown.values()) URL.revokeObjectURL(shown.url);
        this.m.shown.clear();
        const closeDb = () => {
          if (this.db.closeAsync) return this.db.closeAsync();
          this.db.close();
          return undefined;
        };
        if (!this.m.writeIdle) {
          return this.m.writeChain.catch(() => undefined).then(() => closeDb());
        }
        return closeDb();
      };
    }, "files");
  }

  private get cacheBytes(): number {
    return this.config.cacheBytes ?? CACHE_BYTES;
  }

  private pendingHintKey(): string {
    return `pol.files.pending:${this.config.name}`;
  }

  private hasPendingHint(): boolean {
    if (this.opened !== undefined) return true;
    const storage = pageStorage();
    if (storage) {
      try {
        const flag = storage.getItem(this.pendingHintKey());
        if (flag === "1") return true;
        if (flag === "0") return false;
      } catch {
        return true;
      }
      return !isPublicCopy(this.config.name);
    }
    return this.injectedDb;
  }

  private syncPendingHint(): void {
    const storage = pageStorage();
    if (!storage) return;
    try {
      storage.setItem(this.pendingHintKey(), this.pending().length > 0 ? "1" : "0");
    } catch {}
  }

  private ensureOpen(): Promise<void> {
    this.opened ??= this.open();
    return this.opened;
  }

  /**
   * Keeps a file on this device, if the calling app may keep this media type,
   * and answers at once; the host gets it later. Put `ref` in the body of the
   * record that the file belongs to: the host takes the file only for a record
   * that refers to it.
   */
  async put(bytes: Uint8Array, type: string): Promise<KeptFile> {
    const caller = this.ctx.fiber.name;
    if (typeof type !== "string" || !MEDIA_TYPE.test(type)) {
      throw new FileError("bad", `${caller} gave ${JSON.stringify(type)}, which is not a media type`, "Invalid media type.");
    }
    if (!grantedList(grantOf(this.ctx, "files"), "write").some((entry) => allows(entry, type))) {
      throw new FileError("deny", `${caller} may not keep ${type} files`, "This app is not authorized to store files of this type.");
    }
    if (!(bytes instanceof Uint8Array)) throw new FileError("bad", `${caller} gave something that is not bytes`, "Invalid file payload.");
    if (bytes.length > this.config.maxBytes) {
      const mb = Math.floor(this.config.maxBytes / (1024 * 1024));
      throw new FileError("big", `${bytes.length} bytes is more than ${this.config.maxBytes}`, {
        s: "File is too large (up to {mb} MB).",
        values: { mb },
      });
    }
    const copy = bytes.slice();
    const ref = blobRef(copy, type);
    const cid = ref.ref.toString();
    await this.ensureOpen();
    await this.m.writingTasks.get(cid);
    const existing = this.m.files.get(cid);
    const activeOrigin = this.writeOrigin();
    if (!existing) {
      const file: StoredFile = {
        cid,
        size: copy.length,
        type,
        delivery: "pending",
        queued: this.stamp(),
        usedAt: deviceClockNow(this.home),
        ...(activeOrigin !== "" ? { targetOrigins: [activeOrigin] } : {}),
      };
      await this.db.put(file, copy);
      this.m.files.set(cid, file);
      this.syncPendingHint();
      this.changed(cid);
      this.drain();
    } else if (this.needsUploadForOrigin(existing, activeOrigin)) {
      await this.settle(existing, "pending", undefined, [activeOrigin]);
      this.drain();
    }
    return { cid, size: copy.length, type, ref };
  }

  /**
   * The bytes of a file: from this device when it holds them, otherwise from
   * the host, checked against the CID and kept. Undefined when neither has
   * them, or the host cannot be reached now.
   */
  async read(cid: string): Promise<Uint8Array | undefined> {
    return this.readBytes(cid, undefined, FETCH_TIER_DATA, true);
  }

  /** How a file stands; see FileState. */
  async state(cid: string): Promise<FileState> {
    await this.ensureOpen();
    const file = this.m.files.get(rawCid(cid)?.toString() ?? cid);
    const origin = this.pinnedOrigin;
    if (file && origin) {
      if (file.sentOrigins?.includes(origin)) return "sent";
      if (file.delivery === undefined && file.sentOrigins?.length) return "pending";
    }
    return stateOf(file);
  }

  /**
   * Calls `changed` with a file's CID whenever how it stands changes (kept,
   * on the host, refused, fetched), for as long as the calling app stays
   * loaded. Returns the way to stop.
   */
  watch(changed: (cid: string) => void): () => void {
    return this.ctx.effect(() => {
      this.m.watchers.add(changed);
      return () => this.m.watchers.delete(changed);
    }, "files.watch");
  }

  /** Resolves once what was kept on this device has been read. */
  ready(): Promise<void> {
    return this.ensureOpen();
  }

  /**
   * An address an <img> or <audio> can show for a file, made from the bytes on
   * this device (fetched from the host first when they are not here), with the
   * media type the record states. One address per file and type, shared;
   * revoked when the last `release` is called. Undefined when the file cannot
   * be had now.
   */
  async show(cid: string, type = "application/octet-stream", options?: { readonly signal?: AbortSignal }): Promise<FileSource | undefined> {
    const signal = options?.signal;
    if (signal?.aborted) return undefined;
    const tier = /^(?:video|audio)\//i.test(type.trim()) ? FETCH_TIER_MEDIA : FETCH_TIER_VISUAL;
    const bytes = await this.readBytes(cid, signal, tier);
    if (!bytes || this.m.stopped || signal?.aborted) return undefined;
    const effectiveType = sniffBlobMimeType(bytes, type);
    const key = `${rawCid(cid)?.toString() ?? cid}\u0000${effectiveType}`;
    let shown = this.m.shown.get(key);
    if (!shown) {
      shown = { url: URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: effectiveType })), count: 0 };
      this.m.shown.set(key, shown);
    }
    shown.count += 1;
    const held = shown;
    let released = false;
    return {
      url: held.url,
      release: () => {
        if (released) return;
        released = true;
        held.count -= 1;
        if (held.count > 0 || this.m.shown.get(key) !== held) return;
        this.m.shown.delete(key);
        URL.revokeObjectURL(held.url);
      },
    };
  }

  /** The files kept here that the host does not have yet, in the order they were kept. */
  pending(): StoredFile[] {
    return [...this.m.files.values()].filter((f) => f.delivery === "pending").sort((a, b) => (a.queued ?? 0) - (b.queued ?? 0));
  }

  /** The files the host would not take, with its word for each. */
  refused(): { file: StoredFile; word: string }[] {
    const out: { file: StoredFile; word: string }[] = [];
    for (const f of this.m.files.values()) if (f.delivery?.startsWith("refused:")) out.push({ file: f, word: f.delivery.slice(8) });
    return out;
  }

  async retry(cid: string): Promise<void> {
    await this.ensureOpen();
    const file = this.m.files.get(cid);
    if (!file || (!file.delivery?.startsWith("refused:") && !file.unreferenced?.length)) return;
    await this.settle({ ...file, unreferenced: [] }, "pending");
    this.drain();
  }

  /** Kernel only: waits for pending file uploads to drain up to `timeoutMs` (defaults to `uploadMs`). */
  async flush(options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<number> {
    assertKernelFileCaller(this.ctx, "flush");
    await this.ensureOpen();
    const budget = options?.timeoutMs ?? this.config.uploadMs;
    const deadline = wallClockNow() + Math.max(1, budget);
    for (let pass = 0; pass < 3; pass++) {
      if (this.m.stopped || options?.signal?.aborted) break;
      const list = this.pending();
      if (list.length === 0 && !this.m.draining) break;
      if (this.candidateReadLinks().every((link) => link.state === "down")) break;
      if (!this.m.draining) {
        const now = wallClockNow();
        if (!list.some((f) => (this.m.later.get(f.cid) ?? 0) <= now)) break;
        this.drain();
      }
      const work = this.m.drainWork;
      if (!work) break;
      const remaining = deadline - wallClockNow();
      if (remaining <= 0) break;
      const waited = await new Promise<"done" | "timeout">((resolve) => {
        let settled = false;
        const finish = (v: "done" | "timeout") => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options?.signal?.removeEventListener("abort", onAbort);
          resolve(v);
        };
        const onAbort = () => finish("timeout");
        const timer = setTimeout(() => finish("timeout"), remaining);
        options?.signal?.addEventListener("abort", onAbort, { once: true });
        void work.then(
          () => finish("done"),
          () => finish("done"),
        );
      });
      if (waited !== "done") break;
    }
    return this.pending().length;
  }

  /** Kernel only: every blob currently stored on this device, with its size, media type, and delivery state. */
  async inventory(): Promise<readonly StoredFile[]> {
    assertKernelFileCaller(this.ctx, "inventory");
    await this.ensureOpen();
    return [...this.m.files.values()].map((f) => ({ ...f }));
  }

  /** Kernel only: reads bytes already held in local storage without fetching from the host. */
  async bytesLocal(cid: string): Promise<Uint8Array | undefined> {
    assertKernelFileCaller(this.ctx, "bytesLocal");
    const parsed = rawCid(cid);
    if (!parsed) return undefined;
    await this.ensureOpen();
    const id = parsed.toString();
    if (!this.m.files.has(id)) return undefined;
    const staged = this.m.writing.get(id);
    if (staged) return staged.slice();
    return (await this.db.bytes(id))?.slice();
  }

  /**
   * Kernel only: imports a raw blob from a verified archive after checking its SHA-256 CID.
   * When `queue` is true, marks the file pending delivery to the current city host.
   */
  async accept(cid: string, bytes: Uint8Array, type = "application/octet-stream", queue = false): Promise<"kept" | "held" | "bad"> {
    assertKernelFileCaller(this.ctx, "accept");
    const parsed = rawCid(cid);
    if (!parsed || !(bytes instanceof Uint8Array) || !parsed.matches(bytes)) return "bad";
    const id = parsed.toString();
    const mime = typeof type === "string" && MEDIA_TYPE.test(type) ? type : "application/octet-stream";
    await this.ensureOpen();
    await this.m.writingTasks.get(id);
    const existing = this.m.files.get(id);
    const origin = queue ? this.writeOrigin() : "";
    if (existing) {
      if (queue && existing.delivery !== "pending") {
        await this.settle(existing, "pending", undefined, origin ? [origin] : []);
        this.drain();
      }
      return "held";
    }
    const copy = bytes.slice();
    const file: StoredFile = {
      cid: id,
      size: copy.length,
      type: mime,
      usedAt: deviceClockNow(this.home),
      ...(queue ? { delivery: "pending", queued: this.stamp() } : {}),
      ...(origin ? { targetOrigins: [origin] } : {}),
    };
    await this.db.put(file, copy);
    this.m.files.set(id, file);
    this.syncPendingHint();
    this.changed(id);
    if (queue) this.drain();
    return "kept";
  }

  /** Kernel only: queues locally held blobs so they upload to the target or current city host once referring records arrive. */
  async queueAll(cids: readonly string[], targetOrigin?: string): Promise<number> {
    assertKernelFileCaller(this.ctx, "queueAll");
    await this.ensureOpen();
    const origin = targetOrigin || this.pinnedOrigin || undefined;
    let count = 0;
    for (const raw of cids) {
      const id = rawCid(raw)?.toString() ?? raw;
      const file = this.m.files.get(id);
      if (!file) continue;
      if (origin !== undefined) {
        if (file.sentOrigins?.includes(origin)) continue;
        if (file.delivery === "pending" && file.targetOrigins?.includes(origin)) continue;
        const nextTargets = [...new Set([...(file.targetOrigins ?? []), origin])];
        await this.settle(file, "pending", undefined, nextTargets, true);
        count += 1;
        continue;
      }
      if (file.delivery === "pending") continue;
      await this.settle(file, "pending");
      count += 1;
    }
    if (count > 0) this.drain();
    return count;
  }

  private async open(): Promise<void> {
    for (const file of await this.db.load()) this.m.files.set(file.cid, file);
    this.m.openedReady = true;
    this.syncPendingHint();
    const now = deviceClockNow(this.home);
    const name = this.config.name;
    noteOpened(pageStorage(), name, now);
    void sweepIdle({
      storage: pageStorage(),
      locks: pageLocks(),
      family: "pol-files:pub:",
      own: name,
      days: this.config.publicCacheDays ?? PUBLIC_CACHE_DAYS,
      now,
      held: (other) => [`pol-opfs-lock:${other}`, idbLockName(other)],
      drop: async (other) => {
        await removeOpfsAuxDir(other);
        return deleteIndexedDb(other);
      },
    }).catch((err: unknown) => this.home.logger("files").warn(err));
  }

  private async currentFile(cid: string): Promise<StoredFile | undefined> {
    const file = await this.db.file(cid);
    if (!this.m.unsavedRetries.has(cid)) return file;
    const local = this.m.files.get(cid);
    if (file?.delivery !== "pending" || !local || file.queued !== local.queued) {
      this.m.unsavedRetries.delete(cid);
      return file;
    }
    const unreferenced = pendingBlobRetries(new Set(file.sentOrigins), file.targetOrigins ?? [], file, local);
    return { ...file, unreferenced };
  }

  private async reread(cid: string): Promise<void> {
    await this.ensureOpen();
    const file = await this.currentFile(cid);
    this.m.later.delete(cid);
    if (!file) {
      if (this.m.files.delete(cid)) this.changed(cid);
      return;
    }
    this.m.files.set(cid, file);
    this.syncPendingHint();
    this.changed(cid);
    if (file.delivery === "pending") this.drain();
  }

  private rememberLink(link: Context["link"] | undefined): Context["link"] | undefined {
    if (link && link.origin !== "") this.m.links.set(link.origin, link);
    return link;
  }

  private activeLink(): Context["link"] {
    const places = this.home.get("places");
    const shownLink = places && places.shown !== "" ? this.rememberLink(places.syncOf(places.shown)?.link) : undefined;
    return shownLink ?? this.rememberLink(this.home.get("link")) ?? this.home.link;
  }

  private get pinnedOrigin(): string | undefined {
    const origin = this.config.deliveryOrigin;
    return origin === "auto" ? undefined : origin;
  }

  private writeOrigin(): string {
    const active = this.activeLink().origin;
    return this.pinnedOrigin === undefined || this.pinnedOrigin === active ? active : "";
  }

  private linkForWrite(to: string | undefined): Context["link"] | undefined {
    if (this.pinnedOrigin !== undefined && (!this.writeOrigin() || (to && this.home.get("places")?.shown !== to))) return undefined;
    const places = this.home.get("places");
    if (places && places.shown !== "") {
      const carrier = places.carrier(to, true);
      if (carrier === "") return undefined;
      const found = this.rememberLink(places.syncOf(carrier)?.link);
      if (found) return found;
    }
    return this.activeLink();
  }

  private resolveOriginLink(origin: string): Context["link"] | undefined {
    if (this.pinnedOrigin !== undefined && (!origin || origin !== this.writeOrigin())) return undefined;
    if (origin === "") return this.activeLink();
    const active = this.activeLink();
    if (active.origin === origin) return active;
    const homeLink = this.rememberLink(this.home.get("link"));
    if (homeLink?.origin === origin) return homeLink;
    const places = this.home.get("places");
    if (places) {
      const anchorLink = this.rememberLink(places.syncOf(places.carrier(undefined, true))?.link);
      if (anchorLink?.origin === origin) return anchorLink;
    }
    return this.m.links.get(origin);
  }

  private candidateReadLinks(): Context["link"][] {
    if (this.pinnedOrigin !== undefined) return this.writeOrigin() ? [this.activeLink()] : [];
    const seen = new Set<string>();
    const out: Context["link"][] = [];
    const add = (link: Context["link"] | undefined): void => {
      if (!link || seen.has(link.origin)) return;
      seen.add(link.origin);
      this.rememberLink(link);
      out.push(link);
    };
    add(this.activeLink());
    const places = this.home.get("places");
    if (places && places.shown !== "") {
      add(places.syncOf(places.carrier(undefined, false))?.link);
    }
    add(this.home.get("link"));
    for (const link of this.m.links.values()) add(link);
    return out;
  }

  private async recordMoved(header: Header): Promise<void> {
    if (header.body === null) return;
    const recId = recordCid(header).toString();
    const checkSent = this.m.verifyOnDeliver.has(recId);
    if (!checkSent && this.m.later.size === 0 && !this.m.draining && (this.opened === undefined || this.pending().length === 0)) return;
    const me = this.home.get("keys")?.did();
    if (me === undefined || header.by !== me) {
      this.m.verifyOnDeliver.delete(recId);
      return;
    }
    const store = this.home.get("store");
    const entry = store ? await store.entryOf(recId) : undefined;
    if (!store || !entry || entry.delivery !== undefined || this.m.stopped) return;
    this.m.verifyOnDeliver.delete(recId);
    const body = await store.bodyOf(entry);
    const cids = blobCidsIn(body);
    if (cids.size === 0) return;
    if (checkSent) {
      await this.ensureOpen();
      if (this.m.stopped) return;
    }
    const origin = this.linkForWrite(header.to)?.origin;
    let woke = false;
    for (const cid of cids) {
      const file = this.m.files.get(cid);
      if (!file) continue;
      if (file.delivery === "pending") {
        this.m.movedSeq += 1;
        await this.wake(file, origin, origin && !file.targetOrigins?.length ? [origin] : undefined);
        woke = true;
        continue;
      }
      if (checkSent && origin && file.sentOrigins?.includes(origin)) {
        const rechecked = await this.recheckSent(file, origin);
        if (rechecked) {
          const nextTargets = [...new Set([...(rechecked.targetOrigins ?? []), origin])];
          this.m.movedSeq += 1;
          await this.wake(rechecked, origin, nextTargets);
          woke = true;
        }
      }
    }
    if (woke) this.drain();
  }

  private async wake(file: StoredFile, origin: string | undefined, targets?: readonly string[]): Promise<boolean> {
    const cleared = this.m.later.delete(file.cid);
    if (!targets && !file.unreferenced?.some((r) => r.origin === origin)) return cleared;
    const unreferenced = file.unreferenced?.filter((r) => r.origin !== origin) ?? [];
    await this.settle({ ...file, unreferenced }, "pending", undefined, targets, targets !== undefined);
    return true;
  }

  private needsUploadForOrigin(file: StoredFile, origin: string): boolean {
    if (origin === "") return false;
    if (file.sentOrigins?.includes(origin)) return false;
    if (file.delivery === "pending" && file.targetOrigins?.includes(origin)) return false;
    return true;
  }

  private async recordWritten(header: Header): Promise<void> {
    if (header.body === null) {
      this.m.verifiedRead.clear();
      return;
    }
    const recId = recordCid(header).toString();
    this.m.verifyOnDeliver.add(recId);
    const store = this.home.get("store");
    const entry = store ? await store.entryOf(recId) : undefined;
    if (!store || !entry || this.m.stopped) {
      this.m.verifyOnDeliver.delete(recId);
      return;
    }
    const body = await store.bodyOf(entry);
    const cids = blobCidsIn(body);
    if (cids.size === 0) {
      this.m.verifyOnDeliver.delete(recId);
      return;
    }
    await this.ensureOpen();
    if (this.m.stopped) return;
    const writeOrigin = this.linkForWrite(header.to)?.origin ?? "";
    let queuedAny = false;
    for (const cid of cids) {
      const known = this.m.files.get(cid);
      if (!known) continue;
      const existing = writeOrigin !== "" && known.sentOrigins?.includes(writeOrigin) ? await this.recheckSent(known, writeOrigin) : known;
      if (!existing) continue;
      if (writeOrigin !== "" && !(existing.sentOrigins?.includes(writeOrigin) ?? false)) {
        const replaceSpeculative =
          existing.delivery === "pending" && (existing.sentOrigins === undefined || existing.sentOrigins.length === 0);
        const nextTargets = replaceSpeculative ? [writeOrigin] : [...new Set([...(existing.targetOrigins ?? []), writeOrigin])];
        const changedTargets =
          existing.delivery !== "pending" ||
          existing.targetOrigins?.length !== nextTargets.length ||
          !nextTargets.every((o, i) => existing.targetOrigins?.[i] === o);
        if (await this.wake(existing, writeOrigin, changedTargets ? nextTargets : undefined)) queuedAny = true;
      }
    }
    if (queuedAny) this.drain();
  }

  private async recheckSent(file: StoredFile, origin: string): Promise<StoredFile | undefined> {
    const link = this.resolveOriginLink(origin);
    if (!link || link.state === "down" || this.m.stopped) return undefined;
    try {
      await link.request(`/.well-known/rasl/${file.cid}`, { method: "HEAD", credentials: "omit" }, { retry: false });
      return undefined;
    } catch (err) {
      if (!(err instanceof LinkError)) throw err;
      if (err.status !== 404) return undefined;
    }
    const latest = this.m.files.get(file.cid);
    if (this.m.stopped || !latest?.sentOrigins?.includes(origin)) return undefined;
    const { sentOrigins: _, ...rest } = latest;
    const sentOrigins = latest.sentOrigins.filter((o) => o !== origin);
    return sentOrigins.length > 0 ? { ...rest, sentOrigins } : rest;
  }

  private armLater(): void {
    clearTimeout(this.m.laterTimer);
    this.m.laterTimer = undefined;
    if (this.m.stopped || this.m.later.size === 0) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const due of this.m.later.values()) {
      if (due < earliest) earliest = due;
    }
    if (!Number.isFinite(earliest)) return;
    const delay = Math.max(0, earliest - wallClockNow());
    this.m.laterTimer = setTimeout(() => {
      this.m.laterTimer = undefined;
      this.drain();
    }, delay);
  }

  private drain(): void {
    if (this.m.stopped) return;
    if (this.opened === undefined && !this.hasPendingHint()) return;
    if (this.m.draining) {
      this.m.again = true;
      return;
    }
    if (this.candidateReadLinks().every((link) => link.state === "down")) return;
    clearTimeout(this.m.laterTimer);
    this.m.laterTimer = undefined;
    this.m.draining = true;
    const work = this.uploadAll()
      .catch((err: unknown) => this.home.logger("files").warn(err))
      .finally(() => {
        this.m.draining = false;
        if (this.m.drainWork === work) this.m.drainWork = undefined;
        if (this.m.again) {
          this.m.again = false;
          this.drain();
          return;
        }
        this.armLater();
      });
    this.m.drainWork = work;
  }

  private async uploadAll(): Promise<void> {
    await this.ensureOpen();
    for (const initial of this.pending()) {
      if (this.m.stopped) return;
      if ((this.m.later.get(initial.cid) ?? 0) > wallClockNow()) continue;
      this.m.later.delete(initial.cid);
      const file = this.m.files.get(initial.cid);
      if (file?.delivery !== "pending") continue;
      if (this.pinnedOrigin !== undefined && !file.targetOrigins?.length) continue;
      const rawTargets = file.targetOrigins && file.targetOrigins.length > 0 ? file.targetOrigins : [this.activeLink().origin];
      const sent = file.sentOrigins;
      const unsent = rawTargets.filter((origin) => origin === "" || !sent?.includes(origin));
      if (unsent.length === 0) {
        await this.settle(file, undefined, undefined, [], true);
        continue;
      }
      let due = Number.POSITIVE_INFINITY;
      let sawWait = false;
      for (const origin of unsent) {
        const current = this.m.files.get(initial.cid);
        if (this.m.stopped || current?.delivery !== "pending") break;
        const link = this.resolveOriginLink(origin);
        if (!link || link.state === "down") {
          sawWait = true;
          continue;
        }
        due = Math.min(due, await this.uploadOnce(current, link));
      }
      if (sawWait && unsent.some((origin) => this.resolveOriginLink(origin)?.state === "up")) {
        due = Math.min(due, wallClockNow() + this.config.recheckMs);
      }
      if (Number.isFinite(due) && !this.m.again && this.m.files.get(file.cid)?.delivery === "pending") this.m.later.set(file.cid, due);
    }
  }

  private retryAt(file: StoredFile, origin: string): number | undefined {
    const at = file.unreferenced?.find((r) => r.origin === origin)?.retryAtMs;
    const now = wallClockNow();
    return at !== undefined && at > now && at - now <= MAX_RECHECK_MS ? at : undefined;
  }

  private async uploadOnce(file: StoredFile, link: Context["link"]): Promise<number> {
    const at = this.retryAt(file, link.origin);
    if (at !== undefined) return at;
    if (!this.db.tryUpload) return this.sendPending(file, link);
    const holdMs = this.config.uploadMs + UPLOAD_LEASE_MARGIN_MS;
    let due = wallClockNow() + Math.min(holdMs, this.config.recheckMs);
    const send = async () => {
      const current = await this.currentFile(file.cid);
      if (this.m.stopped) return;
      if (current) this.m.files.set(file.cid, current);
      else this.m.files.delete(file.cid);
      if (current?.delivery !== "pending") {
        this.syncPendingHint();
        this.changed(file.cid);
        return;
      }
      due = this.retryAt(current, link.origin) ?? (await this.sendPending(current, link));
    };
    try {
      await this.db.tryUpload(file.cid, holdMs, send);
    } catch (err) {
      this.home.logger("files").warn(err);
    }
    return due;
  }

  private async sendPending(file: StoredFile, link: Context["link"]): Promise<number> {
    const origin = link.origin;
    if (this.pinnedOrigin !== undefined && (!file.targetOrigins?.length || this.writeOrigin() !== origin)) return Number.POSITIVE_INFINITY;
    const targets = file.targetOrigins?.length ? file.targetOrigins : [this.activeLink().origin];
    if (!targets.includes(origin) || file.sentOrigins?.includes(origin)) return Number.POSITIVE_INFINITY;
    const seqBefore = this.m.movedSeq;
    const word = await this.upload(file, link);
    const latest = this.m.files.get(file.cid);
    if (this.m.stopped || latest?.delivery !== "pending") return Number.POSITIVE_INFINITY;
    if (word === "wait") return wallClockNow() + this.config.recheckMs;
    if (word === "later") {
      if (this.m.movedSeq !== seqBefore || (latest.targetOrigins?.length && !latest.targetOrigins.includes(origin))) {
        this.m.again = true;
        return Number.POSITIVE_INFINITY;
      }
      const tries = (file.unreferenced?.find((r) => r.origin === origin)?.tries ?? 0) + 1;
      const retryAtMs = wallClockNow() + Math.min(this.config.recheckMs * 2 ** (tries - 1), MAX_RECHECK_MS);
      const unreferenced = latest.unreferenced?.filter((r) => r.origin !== origin) ?? [];
      unreferenced.push({ origin, tries, retryAtMs });
      const next = { ...latest, unreferenced };
      this.m.files.set(file.cid, next);
      try {
        await this.db.update(next);
        this.m.unsavedRetries.delete(file.cid);
      } catch (err) {
        if (this.m.files.get(file.cid)?.unreferenced === unreferenced) this.m.unsavedRetries.add(file.cid);
        this.home.logger("files").warn(err);
      }
      return retryAtMs;
    }
    if (word !== "ok") {
      await this.settle(latest, `refused:${word}`, undefined, [], true);
    } else {
      const sent = new Set([...(latest.sentOrigins ?? []), origin]);
      const remaining = (latest.targetOrigins ?? targets).filter((o) => o !== "" && !sent.has(o));
      await this.settle(latest, remaining.length > 0 ? "pending" : undefined, origin, remaining, true);
    }
    return Number.POSITIVE_INFINITY;
  }

  private async upload(file: StoredFile, link: Context["link"]): Promise<string> {
    if (file.size > LARGE_BLOB_PROBE_BYTES) {
      try {
        const headRes = await link.request(`/.well-known/rasl/${file.cid}`, { method: "HEAD", credentials: "omit" }, { retry: false });
        const headCt = (headRes.headers.get("content-type") ?? "").toLowerCase();
        if (headRes.status === 200 && !headCt.includes("text/html")) {
          return "ok";
        }
        if (headCt.includes("text/html")) {
          link.lost();
          return "wait";
        }
      } catch (err) {
        if (!(err instanceof LinkError)) throw err;
        if (err.step === "wait") return "wait";
      }
    }
    const bytes = await this.db.bytes(file.cid);
    if (!bytes) return "none";
    try {
      const putRes = await link.request(
        `/.well-known/zu-blob/${file.cid}`,
        { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: bytes as Uint8Array<ArrayBuffer> },
        { retry: false, deadlineMs: this.config.uploadMs },
      );
      const putCt = (putRes.headers.get("content-type") ?? "").toLowerCase();
      if ((putRes.status !== 201 && putRes.status !== 204) || putCt.includes("text/html")) {
        link.lost();
        return "wait";
      }
      return "ok";
    } catch (err) {
      if (!(err instanceof LinkError)) throw err;
      if (err.step === "wait") return "wait";
      if (err.status === 403) return "later";
      return err.word;
    }
  }

  private async readBytes(
    cid: string,
    signal?: AbortSignal,
    tier: FetchTier = FETCH_TIER_DATA,
    waitForPersist = false,
  ): Promise<Uint8Array | undefined> {
    const parsed = rawCid(cid);
    if (!parsed) throw new FileError("bad", `${JSON.stringify(cid)} is not the CID of a file`, "Invalid file reference.");
    if (signal?.aborted || this.m.stopped) return undefined;
    if (!this.m.openedReady) {
      await this.ensureOpen();
      if (signal?.aborted || this.m.stopped) return undefined;
    }
    const id = parsed.toString();
    const known = this.m.files.get(id);
    if (known) {
      const staged = this.m.writing.get(id);
      if (staged) {
        if (waitForPersist) await this.m.writingTasks.get(id);
        this.touch(id);
        return staged.slice();
      }
      const bytes = await this.db.bytes(id);
      if (signal?.aborted || this.m.stopped) return undefined;
      if (bytes) {
        this.touch(id);
        this.maybeHealStranded(known, bytes);
        return bytes.slice();
      }
    }
    if (signal?.aborted || this.m.stopped) return undefined;
    return this.enqueueFetch(id, parsed, signal, tier, waitForPersist);
  }

  private enqueueFetch(
    id: string,
    parsed: Cid,
    signal: AbortSignal | undefined,
    tier: FetchTier,
    waitForPersist: boolean,
  ): Promise<Uint8Array | undefined> {
    if (signal?.aborted || this.m.stopped) return Promise.resolve(undefined);
    let task = this.m.fetching.get(id);
    const order = ++this.m.fetchSeq;
    if (task) {
      if (tier > task.tier) task.tier = tier;
      if (tier >= task.tier) task.order = order;
    } else {
      task = {
        id,
        parsed,
        controller: new AbortController(),
        started: false,
        tier,
        order,
        waiters: new Set(),
      };
      this.m.fetching.set(id, task);
      this.m.fetchQueue.push(task);
    }
    const activeTask = task;
    return new Promise<Uint8Array | undefined>((resolve, reject) => {
      const waiter: FetchWaiter = { signal, waitForPersist, resolve, reject };
      if (signal) {
        const onAbort = (): void => {
          waiter.cleanup?.();
          waiter.cleanup = undefined;
          if (!activeTask.waiters.delete(waiter)) return;
          resolve(undefined);
          if (activeTask.waiters.size === 0) {
            if (this.m.fetching.get(id) === activeTask) this.m.fetching.delete(id);
            const at = this.m.fetchQueue.indexOf(activeTask);
            if (at >= 0) this.m.fetchQueue.splice(at, 1);
            if (activeTask.started) activeTask.controller.abort();
          }
        };
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
      }
      activeTask.waiters.add(waiter);
      this.pumpFetches();
    });
  }

  private canStartTier(tier: FetchTier): boolean {
    if (tier === FETCH_TIER_VISUAL) return true;
    if (tier === FETCH_TIER_DATA) return this.m.activeDataFetches < MAX_CONCURRENT_DATA_FETCHES;
    return this.m.activeMediaFetches < MAX_CONCURRENT_MEDIA_FETCHES;
  }

  private pumpFetches(): void {
    while (!this.m.stopped && this.m.activeFetches < MAX_CONCURRENT_FETCHES && this.m.fetchQueue.length > 0) {
      let best = -1;
      for (let idx = 0; idx < this.m.fetchQueue.length; idx += 1) {
        const candidate = this.m.fetchQueue[idx];
        if (!candidate || candidate.waiters.size === 0 || !this.canStartTier(candidate.tier)) continue;
        if (best < 0) {
          best = idx;
          continue;
        }
        const current = this.m.fetchQueue[best];
        if (current && (candidate.tier > current.tier || (candidate.tier === current.tier && candidate.order > current.order))) {
          best = idx;
        }
      }
      if (best < 0) break;
      const [task] = this.m.fetchQueue.splice(best, 1);
      if (!task || task.waiters.size === 0) continue;
      task.started = true;
      task.startedTier = task.tier;
      this.m.activeFetches += 1;
      if (task.startedTier === FETCH_TIER_DATA) this.m.activeDataFetches += 1;
      else if (task.startedTier === FETCH_TIER_MEDIA) this.m.activeMediaFetches += 1;
      void this.fetch(task.parsed, task.controller.signal).then(
        (bytes) => {
          this.finishFetch(task, bytes);
        },
        (err: unknown) => {
          this.finishFetch(task, undefined, err, true);
        },
      );
    }
  }

  private finishFetch(task: FetchTask, bytes: Uint8Array | undefined, err?: unknown, failed = false): void {
    this.m.activeFetches -= 1;
    if (task.startedTier === FETCH_TIER_DATA) this.m.activeDataFetches -= 1;
    else if (task.startedTier === FETCH_TIER_MEDIA) this.m.activeMediaFetches -= 1;
    if (this.m.fetching.get(task.id) === task) this.m.fetching.delete(task.id);
    const waiters = [...task.waiters];
    task.waiters.clear();
    const pendingWrite = !failed ? this.m.writingTasks.get(task.id) : undefined;
    for (const waiter of waiters) {
      waiter.cleanup?.();
      waiter.cleanup = undefined;
      if (waiter.signal?.aborted || this.m.stopped) {
        waiter.resolve(undefined);
      } else if (failed) {
        waiter.reject(err);
      } else if (waiter.waitForPersist && pendingWrite) {
        const copy = bytes?.slice();
        void pendingWrite.then(
          () => waiter.resolve(this.m.stopped || waiter.signal?.aborted ? undefined : copy),
          () => waiter.resolve(this.m.stopped || waiter.signal?.aborted ? undefined : copy),
        );
      } else {
        waiter.resolve(bytes?.slice());
      }
    }
    this.pumpFetches();
  }

  private async fetch(cid: Cid, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    if (signal?.aborted || this.m.stopped) return undefined;
    const links = this.candidateReadLinks().filter((link) => link.state !== "down");
    if (links.length === 0) return undefined;
    for (const link of links) {
      if (signal?.aborted || this.m.stopped) return undefined;
      let res: Response;
      try {
        res = await link.request(
          `/.well-known/rasl/${cid}`,
          { credentials: "omit" },
          { retry: false, deadlineMs: this.config.uploadMs, ...(signal ? { signal } : {}) },
        );
      } catch (err) {
        if (signal?.aborted || this.m.stopped) return undefined;
        if (err instanceof LinkError) continue;
        throw err;
      }
      if (signal?.aborted || this.m.stopped) {
        await res.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const length = Number(res.headers.get("content-length") ?? "0");
      if (length > this.config.maxReadBytes) {
        await res.body?.cancel().catch(() => undefined);
        continue;
      }
      let buffer: ArrayBuffer;
      try {
        buffer = await res.arrayBuffer();
      } catch (err) {
        if (signal?.aborted || this.m.stopped) return undefined;
        if (err instanceof LinkError) continue;
        throw err;
      }
      if (signal?.aborted || this.m.stopped) return undefined;
      const bytes = new Uint8Array(buffer);
      if (bytes.length > this.config.maxReadBytes || !cid.matches(bytes)) continue;
      const id = cid.toString();
      if (!this.m.files.has(id) && !this.m.stopped) {
        const file: StoredFile = {
          cid: id,
          size: bytes.length,
          type: sniffBlobMimeType(bytes, "application/octet-stream"),
          kept: "copy",
          usedAt: deviceClockNow(this.home),
          ...(link.origin !== "" ? { sentOrigins: [link.origin] } : {}),
        };
        const persisted = bytes.slice();
        this.m.files.set(id, file);
        this.m.writing.set(id, persisted);
        this.changed(id);
        const evicted = this.evictCopiesInMemory(id);
        this.persistCopyInBackground(file, persisted, evicted);
      }
      return bytes;
    }
    return undefined;
  }

  private evictCopiesInMemory(spare?: string): StoredFile[] {
    const copies = [...this.m.files.values()].filter(isCopy);
    let total = copies.reduce((sum, f) => sum + f.size, 0);
    if (total <= this.cacheBytes) return [];
    const shown = new Set([...this.m.shown.keys()].map((key) => key.split("\u0000")[0]));
    copies.sort((a, b) => (a.usedAt ?? 0) - (b.usedAt ?? 0));
    const evicted: StoredFile[] = [];
    for (const file of copies) {
      if (total <= this.cacheBytes) break;
      if (file.cid === spare || shown.has(file.cid) || this.m.fetching.has(file.cid)) continue;
      this.m.files.delete(file.cid);
      this.m.writing.delete(file.cid);
      total -= file.size;
      evicted.push(file);
      this.changed(file.cid);
    }
    return evicted;
  }

  private persistCopyInBackground(file: StoredFile, bytes: Uint8Array, evicted: readonly StoredFile[]): void {
    const run = async (): Promise<void> => {
      try {
        const current = this.m.files.get(file.cid);
        const writeOp = current && isCopy(current) ? this.db.put(current, bytes) : undefined;
        const removeOps = evicted.map((victim) => this.db.remove(victim.cid));
        if (writeOp) await writeOp;
        if (removeOps.length > 0) await Promise.all(removeOps);
      } catch (err) {
        this.home.logger("files").warn(err);
      } finally {
        if (this.m.writing.get(file.cid) === bytes) this.m.writing.delete(file.cid);
      }
    };
    const wasIdle = this.m.writeIdle;
    this.m.writeIdle = false;
    const op = wasIdle ? run() : this.m.writeChain.then(run);
    this.m.writingTasks.set(file.cid, op);
    const next = op.finally(() => {
      if (this.m.writingTasks.get(file.cid) === op) this.m.writingTasks.delete(file.cid);
      if (this.m.writeChain === next) this.m.writeIdle = true;
    });
    this.m.writeChain = next;
  }

  private async settle(
    file: StoredFile,
    delivery: string | undefined,
    sentOrigin?: string,
    targetOrigins?: readonly string[],
    replaceTargets = false,
  ): Promise<void> {
    const origins = sentOrigin && sentOrigin !== "" ? [...new Set([...(file.sentOrigins ?? []), sentOrigin])] : file.sentOrigins;
    const mergedTargets = replaceTargets ? (targetOrigins ?? []) : [...new Set([...(file.targetOrigins ?? []), ...(targetOrigins ?? [])])];
    const keptTargets = delivery === "pending" ? mergedTargets.filter((o) => o !== "") : [];
    const unreferenced =
      delivery === "pending" ? file.unreferenced?.filter((r) => keptTargets.length === 0 || keptTargets.includes(r.origin)) : undefined;
    const next: StoredFile = {
      cid: file.cid,
      size: file.size,
      type: file.type,
      ...(delivery === undefined ? {} : { delivery }),
      ...(delivery === "pending" ? { queued: file.delivery === "pending" && file.queued !== undefined ? file.queued : this.stamp() } : {}),
      ...(origins && origins.length > 0 ? { sentOrigins: origins } : {}),
      ...(keptTargets.length > 0 ? { targetOrigins: keptTargets } : {}),
      ...(unreferenced?.length ? { unreferenced } : {}),
      ...(file.kept === "copy" && delivery === undefined ? { kept: "copy" as const } : {}),
      ...(file.usedAt === undefined ? {} : { usedAt: file.usedAt }),
    };
    if (sentOrigin && sentOrigin !== "") this.m.verifiedRead.add(`${sentOrigin}\u0000${file.cid}`);
    this.m.later.delete(file.cid);
    this.m.unsavedRetries.delete(file.cid);
    this.m.files.set(file.cid, next);
    await this.m.writingTasks.get(file.cid);
    await this.db.update(next);
    this.syncPendingHint();
    this.changed(file.cid);
  }

  private touch(cid: string): void {
    const file = this.m.files.get(cid);
    if (!file) return;
    const now = deviceClockNow(this.home);
    const kept = file.usedAt !== undefined && now - file.usedAt < TOUCH_MS;
    const next = { ...file, usedAt: now };
    this.m.files.set(cid, next);
    if (!kept && !this.m.writing.has(cid)) {
      void this.db.update(next).catch((err: unknown) => this.home.logger("files").warn(err));
    }
  }

  private maybeHealStranded(file: StoredFile, bytes: Uint8Array): void {
    if (isCopy(file) || file.delivery !== undefined) return;
    const link = this.activeLink();
    const origin = this.writeOrigin();
    if (origin === "" || link.state === "down" || !file.sentOrigins?.includes(origin)) return;
    const key = `${origin}\u0000${file.cid}`;
    if (this.m.verifiedRead.has(key)) return;
    this.m.verifiedRead.add(key);
    void (async () => {
      try {
        const headRes = await link.request(`/.well-known/rasl/${file.cid}`, { method: "HEAD", credentials: "omit" }, { retry: false });
        const headCt = (headRes.headers.get("content-type") ?? "").toLowerCase();
        if (headRes.status === 200 && !headCt.includes("text/html")) return;
        this.m.verifiedRead.delete(key);
        return;
      } catch (err) {
        if (!(err instanceof LinkError) || err.status !== 404) {
          this.m.verifiedRead.delete(key);
          return;
        }
      }
      if (this.m.stopped) return;
      try {
        const putRes = await link.request(
          `/.well-known/zu-blob/${file.cid}`,
          { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: bytes.slice() as Uint8Array<ArrayBuffer> },
          { retry: false, deadlineMs: this.config.uploadMs },
        );
        const putCt = (putRes.headers.get("content-type") ?? "").toLowerCase();
        if ((putRes.status !== 201 && putRes.status !== 204) || putCt.includes("text/html")) {
          this.m.verifiedRead.delete(key);
        }
      } catch (err) {
        if (!(err instanceof LinkError) || err.status !== 403) {
          this.m.verifiedRead.delete(key);
        }
      }
    })();
  }

  private async trim(spare?: string): Promise<void> {
    const evicted = this.evictCopiesInMemory(spare);
    for (const file of evicted) {
      await this.db.remove(file.cid);
    }
  }

  private stamp(): number {
    this.m.serial += 1;
    return deviceClockNow(this.home) * 1000 + (this.m.serial % 1000);
  }

  private changed(cid: string): void {
    this.home.emit("files/changed", cid);
    for (const watcher of [...this.m.watchers]) {
      try {
        watcher(cid);
      } catch (err) {
        this.home.logger("files").warn(err);
      }
    }
  }
}
