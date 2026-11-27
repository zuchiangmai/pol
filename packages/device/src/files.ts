// Files for apps, `ctx.files` (ARCHITECTURE.md "Kernel and default plugins": device-files):
// pictures, sound and other bytes that records point at with a blob
// reference (specs/data-model.md "`blob` Type"; specs/blob.md).
//
// Local first, as records are (records.ts). `put` keeps the bytes on this
// device at once and answers without the network; the file waits in a queue,
// kept between visits, and is given to the city's host afterwards. A host
// takes a file only once it holds a record that refers to it ("Uploading"), so
// the app writes the record with the reference `put` gave, and an upload the
// host answers with 403 waits until a record of this person has reached the
// host, or until `recheckMs` has passed. `read` answers from this device, and
// otherwise fetches the file from the host by its CID (specs/retrieval.md),
// checks it, and keeps it. What is kept that way is a copy: the copies take
// at most `cacheBytes` on the device, and the one read longest ago goes first.
// The person's own files (kept by `put` or an archive) are never let go here,
// and neither is a file that waits for the host or that it refused.
//
// Grants come from the caller's row: `intercept.files.write` lists the media
// types the app may keep, as `image/png` or `image/*`. Reading needs no grant:
// the host serves every file a record refers to to anyone who knows its CID
// (specs/blob.md "Security and Privacy Considerations").

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppFiles } from "@pol/contract/app";
import type { FileState, KeptFile } from "@pol/contract/files";
import { blobRef, Cid, type Header, isValueMap, RAW, recordCid, type Value } from "@pol/zu";
import { type Context, Service } from "cordis";
import { type FileDb, isCopy, openFileDb, type StoredFile } from "./file-db.ts";
import { grantedList, grantOf } from "./grant.ts";
import { deleteIndexedDb, noteOpened, pageLocks, pageStorage, sweepIdle } from "./kept-names.ts";
import { LinkError, type NextStep, sentenceOf, stepOf } from "./link.ts";
import { idbLockName } from "./record-db.ts";
import { VERSION } from "./version.ts";

// What the contract keeps for an app and the kernel both, given here too.
export type { FileState, KeptFile } from "@pol/contract/files";

declare module "cordis" {
  interface Context {
    files: FileService;
  }
  interface Events {
    /** A capability event: a plugin that keeps files another way gives its database; undefined leaves it to `keep`. */
    "files/db"(name: string): FileDb | undefined;
    /** A run event: how a file stands on this device or on the host has changed. */
    "files/changed"(cid: string): void;
  }
}

export interface FilesConfig {
  /** The largest file an app may keep, in bytes. */
  readonly maxBytes: number;
  /** The largest file read from the host, in bytes. */
  readonly maxReadBytes: number;
  /** Where files are kept between visits: "auto" (IndexedDB where the page has it), "indexeddb" or "memory". */
  readonly keep: string;
  /** The name of the database on this device. */
  readonly name: string;
  /** How often the queue is looked at, in milliseconds. */
  readonly tickMs: number;
  /** How long a file the host would not take for want of a record waits before it is offered again. */
  readonly recheckMs: number;
  /** How long one upload may take. */
  readonly uploadMs: number;
  /** How many bytes the copies of files fetched from the host may take on this device, at most. */
  readonly cacheBytes?: number;
  /** Days the public copy of a city a visitor's page showed (`pol-files:pub:<city>`) is kept unopened; 0 keeps it. */
  readonly publicCacheDays?: number;
}

/** What `cacheBytes` is when a row leaves it out. */
const CACHE_BYTES = 256 * 1024 * 1024;
/** What `publicCacheDays` is when a row leaves it out. */
const PUBLIC_CACHE_DAYS = 30;
/** When a file was last read is written down again only when it was written this long ago. */
const TOUCH_MS = 3_600_000;

/** Kernel only: an address an <img> or <audio> can show, until `release`. */
export interface FileSource {
  readonly url: string;
  release(): void;
}

export class FileError extends Error {
  override name = "FileError";
  /** Why: "deny" (no grant), "big" (too large), "bad" (not a file or not a media type). */
  readonly word: string;
  readonly step: NextStep;
  /** For whoever repairs it; `message` is for the person. */
  readonly detail: string;
  constructor(word: string, detail: string, message = sentenceOf(word)) {
    super(message);
    this.word = word;
    this.step = stepOf(word);
    this.detail = detail;
  }
}

/** A media type as RFC 9110 writes one, parameters allowed. */
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}(\s*;.*)?$/i;

/** Whether a grant's entry, such as `image/png` or `image/*`, allows this media type. */
function allows(entry: string, type: string): boolean {
  const essence = (type.split(";")[0] ?? "").trim().toLowerCase();
  const want = entry.trim().toLowerCase();
  if (want === "*/*") return true;
  return want.endsWith("/*") ? essence.startsWith(want.slice(0, -1)) : essence === want;
}

/** A blob's CID from its string form, or undefined when it is not one with the raw codec. */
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

export class FileService extends Service implements AppFacing, AppFiles {
  static readonly about = { title: "文件", summary: "应用的图片、声音和别的文件：先存本机，再送本城", version: VERSION };

  static readonly inject = ["link"];

  static readonly Config = fields<FilesConfig>({
    maxBytes: field.integer(1, 1024 * 1024 * 1024, 50 * 1024 * 1024),
    maxReadBytes: field.integer(1, 4 * 1024 * 1024 * 1024, 100 * 1024 * 1024),
    keep: field.string("auto"),
    name: field.string("pol-files"),
    tickMs: field.integer(10, 600_000, 5_000),
    recheckMs: field.integer(10, 86_400_000, 60_000),
    uploadMs: field.integer(1, 3_600_000, 120_000),
    cacheBytes: field.integer(0, 64 * 1024 * 1024 * 1024, CACHE_BYTES),
    publicCacheDays: field.integer(0, 3_650, PUBLIC_CACHE_DAYS),
  });

  readonly [appSurface] = ["put", "read", "state", "watch"];
  private readonly config: FilesConfig;
  private readonly cacheBytes: number;
  /** The context this service was made in: its events and its work belong to it, not to a caller. */
  private readonly home: Context;
  private readonly db: FileDb;
  private readonly opened: Promise<void>;
  // One object for what changes, so that a call made for another plugin (on
  // an object derived from this one) reads and writes the same state.
  private readonly m = {
    files: new Map<string, StoredFile>(),
    later: new Map<string, number>(),
    fetching: new Map<string, Promise<Uint8Array | undefined>>(),
    shown: new Map<string, Shown>(),
    watchers: new Set<(cid: string) => void>(),
    links: new Map<string, Context["link"]>(),
    draining: false,
    again: false,
    movedSeq: 0,
    stopped: false,
    serial: 0,
  };

  constructor(ctx: Context, config: FilesConfig) {
    super(ctx, "files");
    this.home = ctx;
    this.config = config;
    this.cacheBytes = config.cacheBytes ?? CACHE_BYTES;
    this.db = ctx.bail("files/db", config.name) ?? openFileDb(config.keep, config.name);
    this.opened = this.open();
    ctx.on("link/state", (state) => {
      if (state === "up") this.drain();
    });
    ctx.on("store/changed", (header) => void this.recordMoved(header));
    ctx.on("store/written", (header) => void this.recordWritten(header));
    ctx.effect(() => {
      const timer = setInterval(() => this.drain(), config.tickMs);
      const unwatch = this.db.watch((cid) => void this.reread(cid));
      void this.opened.then(() => this.drain());
      return () => {
        this.m.stopped = true;
        clearInterval(timer);
        unwatch();
        for (const shown of this.m.shown.values()) URL.revokeObjectURL(shown.url);
        this.m.shown.clear();
        this.db.close();
      };
    }, "files");
  }

  // ------------------------------------------------------------ for apps

  /**
   * Keeps a file on this device, if the calling app may keep this media type,
   * and answers at once; the host gets it later. Put `ref` in the body of the
   * record that the file belongs to: the host takes the file only for a record
   * that refers to it.
   */
  async put(bytes: Uint8Array, type: string): Promise<KeptFile> {
    const caller = this.ctx.fiber.name;
    if (typeof type !== "string" || !MEDIA_TYPE.test(type)) {
      throw new FileError("bad", `${caller} gave ${JSON.stringify(type)}, which is not a media type`, "这不是一种文件类型。");
    }
    if (!grantedList(grantOf(this.ctx, "files"), "write").some((entry) => allows(entry, type))) {
      throw new FileError("deny", `${caller} may not keep ${type} files`, "这个应用没有存这类文件的授权。");
    }
    if (!(bytes instanceof Uint8Array)) throw new FileError("bad", `${caller} gave something that is not bytes`, "这不是一个文件。");
    if (bytes.length > this.config.maxBytes) {
      const mb = Math.floor(this.config.maxBytes / (1024 * 1024));
      throw new FileError("big", `${bytes.length} bytes is more than ${this.config.maxBytes}`, `文件太大：最多 ${mb} MB。`);
    }
    // A copy, so that the app cannot change the bytes after they were named.
    const copy = bytes.slice();
    const ref = blobRef(copy, type);
    const cid = ref.ref.toString();
    await this.opened;
    const existing = this.m.files.get(cid);
    const activeOrigin = this.activeLink().origin;
    if (!existing) {
      const file: StoredFile = {
        cid,
        size: copy.length,
        type,
        delivery: "pending",
        queued: this.stamp(),
        usedAt: Date.now(),
        ...(activeOrigin !== "" ? { targetOrigins: [activeOrigin] } : {}),
      };
      await this.db.put(file, copy);
      this.m.files.set(cid, file);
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
    const parsed = rawCid(cid);
    if (!parsed) throw new FileError("bad", `${JSON.stringify(cid)} is not the CID of a file`, "这不是一个文件的地址。");
    await this.opened;
    const id = parsed.toString();
    if (this.m.files.has(id)) {
      const bytes = await this.db.bytes(id);
      if (bytes) {
        this.touch(id);
        return bytes.slice();
      }
    }
    let fetching = this.m.fetching.get(id);
    if (!fetching) {
      fetching = this.fetch(parsed).finally(() => this.m.fetching.delete(id));
      this.m.fetching.set(id, fetching);
    }
    return (await fetching)?.slice();
  }

  /** How a file stands; see FileState. */
  async state(cid: string): Promise<FileState> {
    await this.opened;
    return stateOf(this.m.files.get(rawCid(cid)?.toString() ?? cid));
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

  // ------------------------------------------------------- for the kernel

  /** Resolves once what was kept on this device has been read. */
  ready(): Promise<void> {
    return this.opened;
  }

  /**
   * An address an <img> or <audio> can show for a file, made from the bytes on
   * this device (fetched from the host first when they are not here), with the
   * media type the record states. One address per file and type, shared;
   * revoked when the last `release` is called. Undefined when the file cannot
   * be had now.
   */
  async show(cid: string, type = "application/octet-stream"): Promise<FileSource | undefined> {
    const bytes = await this.read(cid);
    if (!bytes || this.m.stopped) return undefined;
    const key = `${rawCid(cid)?.toString() ?? cid}\u0000${type}`;
    let shown = this.m.shown.get(key);
    if (!shown) {
      shown = { url: URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type })), count: 0 };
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

  /** Puts a refused file back in the queue: the person tries again (after making room, say). */
  async retry(cid: string): Promise<void> {
    await this.opened;
    const file = this.m.files.get(cid);
    if (!file?.delivery?.startsWith("refused:")) return;
    await this.settle(file, "pending");
    this.drain();
  }

  /** Kernel only: every blob currently stored on this device, with its size, media type, and delivery state. */
  async inventory(): Promise<readonly StoredFile[]> {
    assertKernelFileCaller(this.ctx, "inventory");
    await this.opened;
    return [...this.m.files.values()].map((f) => ({ ...f }));
  }

  /** Kernel only: reads bytes already held in local storage without fetching from the host. */
  async bytesLocal(cid: string): Promise<Uint8Array | undefined> {
    assertKernelFileCaller(this.ctx, "bytesLocal");
    const parsed = rawCid(cid);
    if (!parsed) return undefined;
    await this.opened;
    const id = parsed.toString();
    if (!this.m.files.has(id)) return undefined;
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
    await this.opened;
    const existing = this.m.files.get(id);
    if (existing) {
      if (queue && existing.delivery !== "pending") {
        await this.settle(existing, "pending");
        this.drain();
      }
      return "held";
    }
    const copy = bytes.slice();
    const file: StoredFile = {
      cid: id,
      size: copy.length,
      type: mime,
      usedAt: Date.now(),
      ...(queue ? { delivery: "pending", queued: this.stamp() } : {}),
    };
    await this.db.put(file, copy);
    this.m.files.set(id, file);
    this.changed(id);
    if (queue) this.drain();
    return "kept";
  }

  /** Kernel only: queues locally held blobs so they upload to the current city host once referring records arrive. */
  async queueAll(cids: readonly string[]): Promise<number> {
    assertKernelFileCaller(this.ctx, "queueAll");
    await this.opened;
    let count = 0;
    for (const raw of cids) {
      const id = rawCid(raw)?.toString() ?? raw;
      const file = this.m.files.get(id);
      if (!file || file.delivery === "pending") continue;
      await this.settle(file, "pending");
      count += 1;
    }
    if (count > 0) this.drain();
    return count;
  }

  // -------------------------------------------------------------- inside

  private async open(): Promise<void> {
    for (const file of await this.db.load()) this.m.files.set(file.cid, file);
    // The public copies of cities this device showed and left long ago go (kept-names.ts), behind the opening.
    const now = Date.now();
    const name = this.config.name;
    noteOpened(pageStorage(), name, now);
    void sweepIdle({
      storage: pageStorage(),
      locks: pageLocks(),
      family: "pol-files:pub:",
      own: name,
      days: this.config.publicCacheDays ?? PUBLIC_CACHE_DAYS,
      now,
      held: (other) => [idbLockName(other)],
      drop: deleteIndexedDb,
    }).catch((err: unknown) => this.home.logger("files").warn(err));
  }

  /** Another page of this device kept a file or changed how it stands: this page's copy follows. */
  private async reread(cid: string): Promise<void> {
    await this.opened;
    const file = await this.db.file(cid);
    if (!file) {
      // Let go by another page (`trim`).
      if (this.m.files.delete(cid)) this.changed(cid);
      return;
    }
    this.m.files.set(cid, file);
    this.changed(cid);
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

  private linkForWrite(to: string | undefined): Context["link"] {
    const places = this.home.get("places");
    if (places && places.shown !== "") {
      const carrier = places.carrier(to, true);
      const found = carrier !== "" ? this.rememberLink(places.syncOf(carrier)?.link) : undefined;
      if (found) return found;
    }
    return this.activeLink();
  }

  private resolveOriginLink(origin: string): Context["link"] | undefined {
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
    if (this.m.later.size === 0 && !this.m.draining) return;
    const me = this.home.get("keys")?.did();
    if (me === undefined || header.by !== me) return;
    const store = this.home.get("store");
    const entry = store ? await store.entryOf(recordCid(header).toString()) : undefined;
    if (!entry || entry.delivery !== undefined || this.m.stopped) return;
    this.m.movedSeq += 1;
    this.m.later.clear();
    this.drain();
  }

  private needsUploadForOrigin(file: StoredFile, origin: string): boolean {
    if (origin === "") return false;
    if (file.sentOrigins?.includes(origin)) return false;
    if (file.delivery === "pending" && file.targetOrigins?.includes(origin)) return false;
    return file.delivery === undefined || file.delivery === "pending";
  }

  private async recordWritten(header: Header): Promise<void> {
    if (header.body === null) return;
    await this.opened;
    const store = this.home.get("store");
    const entry = store ? await store.entryOf(recordCid(header).toString()) : undefined;
    if (!store || !entry || this.m.stopped) return;
    const body = await store.bodyOf(entry);
    if (!body) return;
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
    walk(body);
    const writeOrigin = this.linkForWrite(header.to).origin;
    let queuedAny = false;
    for (const cid of cids) {
      const existing = this.m.files.get(cid);
      if (!existing) continue;
      if (writeOrigin !== "" && !(existing.sentOrigins?.includes(writeOrigin) ?? false)) {
        const replaceSpeculative =
          existing.delivery === "pending" && (existing.sentOrigins === undefined || existing.sentOrigins.length === 0);
        const nextTargets = replaceSpeculative ? [writeOrigin] : [...new Set([...(existing.targetOrigins ?? []), writeOrigin])];
        const changedTargets =
          existing.delivery !== "pending" ||
          existing.targetOrigins?.length !== nextTargets.length ||
          !nextTargets.every((o, i) => existing.targetOrigins?.[i] === o);
        if (changedTargets) {
          this.m.later.delete(cid);
          await this.settle(existing, "pending", undefined, nextTargets, true);
          queuedAny = true;
        }
      }
    }
    if (queuedAny) this.drain();
  }

  /** Uploads what is waiting, in order, one loop at a time. */
  private drain(): void {
    if (this.m.stopped) return;
    if (this.m.draining) {
      this.m.again = true;
      return;
    }
    if (this.candidateReadLinks().every((link) => link.state === "down")) return;
    this.m.draining = true;
    void this.uploadAll()
      .catch((err: unknown) => this.home.logger("files").warn(err))
      .finally(() => {
        this.m.draining = false;
        if (this.m.again) {
          this.m.again = false;
          this.drain();
        }
      });
  }

  private async uploadAll(): Promise<void> {
    await this.opened;
    for (const initial of this.pending()) {
      if (this.m.stopped) return;
      if ((this.m.later.get(initial.cid) ?? 0) > Date.now()) continue;
      let file = this.m.files.get(initial.cid) ?? initial;
      const rawTargets = file.targetOrigins && file.targetOrigins.length > 0 ? file.targetOrigins : [this.activeLink().origin];
      const unsent = rawTargets.filter((origin) => origin === "" || !(file.sentOrigins?.includes(origin) ?? false));
      if (unsent.length === 0) {
        this.m.later.delete(file.cid);
        await this.settle(file, undefined, undefined, [], true);
        continue;
      }
      let sawLater = false;
      let sawWait = false;
      let refusedWord: string | undefined;
      for (const origin of unsent) {
        const link = this.resolveOriginLink(origin);
        if (!link || link.state === "down") {
          sawWait = true;
          continue;
        }
        const seqBefore = this.m.movedSeq;
        const word = await this.upload(file, link);
        if (word === "wait") {
          sawWait = true;
          continue;
        }
        if (word === "later") {
          if (this.m.movedSeq !== seqBefore) this.m.again = true;
          else sawLater = true;
          continue;
        }
        if (word !== "ok") {
          refusedWord = word;
          break;
        }
        const sentSet = new Set([...(file.sentOrigins ?? []), link.origin]);
        const remaining = rawTargets.filter((o) => o !== "" && !sentSet.has(o));
        await this.settle(file, remaining.length > 0 ? "pending" : undefined, link.origin, remaining, true);
        file = this.m.files.get(file.cid) ?? file;
      }
      if (refusedWord !== undefined) {
        this.m.later.delete(file.cid);
        await this.settle(file, `refused:${refusedWord}`, undefined, [], true);
        continue;
      }
      if (sawLater) {
        this.m.later.set(file.cid, Date.now() + this.config.recheckMs);
        continue;
      }
      if (!sawWait) {
        this.m.later.delete(file.cid);
      }
    }
  }

  /** PUT /.well-known/zu-blob/<cid> (specs/blob.md "Uploading"): "ok", "wait", "later" (403: no record refers to it yet) or the word for refusing it. */
  private async upload(file: StoredFile, link: Context["link"]): Promise<string> {
    const bytes = await this.db.bytes(file.cid);
    if (!bytes) return "none";
    try {
      await link.request(
        `/.well-known/zu-blob/${file.cid}`,
        { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: bytes as Uint8Array<ArrayBuffer> },
        { retry: false, deadlineMs: this.config.uploadMs },
      );
      return "ok";
    } catch (err) {
      if (!(err instanceof LinkError)) throw err;
      if (err.step === "wait") return "wait";
      if (err.status === 403) return "later";
      return err.word;
    }
  }

  /** One file by its CID from the host (specs/retrieval.md), checked and kept; undefined when it cannot be had. */
  private async fetch(cid: Cid): Promise<Uint8Array | undefined> {
    const links = this.candidateReadLinks().filter((link) => link.state !== "down");
    if (links.length === 0) return undefined;
    for (const link of links) {
      let res: Response;
      try {
        res = await link.request(`/.well-known/rasl/${cid}`, { credentials: "omit" }, { retry: false });
      } catch (err) {
        if (err instanceof LinkError) continue;
        throw err;
      }
      const length = Number(res.headers.get("content-length") ?? "0");
      if (length > this.config.maxReadBytes) {
        await res.body?.cancel();
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > this.config.maxReadBytes || !cid.matches(bytes)) continue;
      const id = cid.toString();
      if (!this.m.files.has(id)) {
        const file: StoredFile = {
          cid: id,
          size: bytes.length,
          type: "application/octet-stream",
          kept: "copy",
          usedAt: Date.now(),
          ...(link.origin !== "" ? { sentOrigins: [link.origin] } : {}),
        };
        await this.db.put(file, bytes);
        this.m.files.set(id, file);
        this.changed(id);
        await this.trim(id);
      }
      return bytes;
    }
    return undefined;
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
    const next: StoredFile = {
      cid: file.cid,
      size: file.size,
      type: file.type,
      ...(delivery === undefined ? {} : { delivery }),
      ...(delivery === "pending" ? { queued: file.delivery === "pending" && file.queued !== undefined ? file.queued : this.stamp() } : {}),
      ...(origins && origins.length > 0 ? { sentOrigins: origins } : {}),
      ...(keptTargets.length > 0 ? { targetOrigins: keptTargets } : {}),
      // A copy queued for a host (another city's, say) is the person's to send now: no longer a copy.
      ...(file.kept === "copy" && delivery === undefined ? { kept: "copy" as const } : {}),
      ...(file.usedAt === undefined ? {} : { usedAt: file.usedAt }),
    };
    this.m.files.set(file.cid, next);
    await this.db.update(next);
    this.changed(file.cid);
  }

  /** A file was read: it is the last to go of the copies. Written down at most once an hour. */
  private touch(cid: string): void {
    const file = this.m.files.get(cid);
    if (!file) return;
    const now = Date.now();
    const kept = file.usedAt !== undefined && now - file.usedAt < TOUCH_MS;
    const next = { ...file, usedAt: now };
    this.m.files.set(cid, next);
    if (!kept) void this.db.update(next).catch((err: unknown) => this.home.logger("files").warn(err));
  }

  /**
   * Lets copies go, the one read longest ago first, until the copies take no more than `cacheBytes`. A file that is
   * the person's own, waits for the host or was refused by it, is shown now, is being fetched, or is `spare`, stays.
   */
  private async trim(spare?: string): Promise<void> {
    const copies = [...this.m.files.values()].filter(isCopy);
    let total = copies.reduce((sum, f) => sum + f.size, 0);
    if (total <= this.cacheBytes) return;
    const shown = new Set([...this.m.shown.keys()].map((key) => key.split("\u0000")[0]));
    copies.sort((a, b) => (a.usedAt ?? 0) - (b.usedAt ?? 0));
    for (const file of copies) {
      if (total <= this.cacheBytes) break;
      if (file.cid === spare || shown.has(file.cid) || this.m.fetching.has(file.cid)) continue;
      await this.db.remove(file.cid);
      this.m.files.delete(file.cid);
      total -= file.size;
      this.changed(file.cid);
    }
  }

  /** A number that grows with each file queued, across the visits of one device. */
  private stamp(): number {
    this.m.serial += 1;
    return Date.now() * 1000 + (this.m.serial % 1000);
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
