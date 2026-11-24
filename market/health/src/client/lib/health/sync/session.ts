/* pol: the LAN sync session (the health repo's docs/lan-sync.md §6, §9, §10), ported rule for rule from the desktop
   app's health-api/src/sync.rs (health c21aa51): one exchange between this device and one peer over a reliable,
   ordered channel. Sans-IO: the caller moves frames between `poll` and the peer's `onFrame`. No network, no clock
   (`now` is an argument). What it reads and writes goes through a host (the database worker, the sealed scratch).

   A session runs once: hello → inventories → wants → packs → done. The caller starts a new one when either side has
   changed since. Calls are taken one at a time (each waits for the one before), since the host is asynchronous.

   Framing: every frame is [kind, last, payload…], at most MAX_FRAME bytes. kind is `c` (a control message, JSON),
   `i` (the inventory, text) or `p` (pack bytes). last is 1 on a message's final frame. A message's frames are never
   interleaved with another's. */

import type { MergeReport } from "../db/merge.ts";
import type { Cursor } from "../db/subset.ts";
import {
  type Inventory,
  inventoryText,
  MAX_LINES,
  parseInventory,
  readSettings,
  type Settings,
  type SettingsApplied,
  type Skip,
  type SyncState,
  type Want,
  wants,
  wire,
} from "../db/sync.ts";
import type { Job, PackCheck } from "../db/sync-pack.ts";

export type { Job, PackCheck };

import { sha256 } from "@noble/hashes/sha2.js";
import { MAX_TIME_MS } from "../db/write.ts";

export const PROTO = 1;
export const MAX_FRAME = 16 * 1024;
/** Devices remembered in the sync state; the least recently seen go first */
export const MAX_PEERS = 64;
/** The largest pack a side takes when its hello doesn't say (the web's) */
export const WEB_MAX_PACK = 256 * 1024 * 1024;
/** A peer's refusal for clock skew is retried after this long (§6.4) */
export const SKEW_RETRY_MS = 3_600_000;
/** Every other negative cache entry is retried after a day */
export const SKIP_RETRY_MS = 86_400_000;
const MIB = 1024 * 1024;

/** Bounds on what a peer may send, and how large a batch is (§6.5, §12) */
export interface Limits {
  control: number;
  inventory: number;
  pack: number;
  /** Rows per batch, and per part of a split import */
  batchRows: number;
  /** This side keeps files (the web doesn't yet: lan-sync §6.4) */
  files: boolean;
}

/** The web's: packs are held in memory, so at most 256 MiB; no files kept */
export const WEB_LIMITS: Limits = { control: 32 * MIB, inventory: 64 * MIB, pack: WEB_MAX_PACK, batchRows: 50_000, files: false };

export interface Part {
  uid: string;
  next?: Cursor;
}

export type Msg =
  | { t: "hello"; proto: number; device: string; name: string; digest: string; lacks: number; max_pack: number; files: boolean }
  | {
      t: "want";
      imports: string[];
      after: Record<string, Cursor>;
      corrections: boolean;
      settings: boolean;
      aliases: boolean;
      blobs: string[];
    }
  | { t: "pack"; bytes: number; password: string; imports: number; part?: Part }
  | ({ t: "settings" } & Settings)
  | { t: "served" }
  | { t: "done"; digest: string; lacks: number }
  | { t: "bye"; code: string };

export type Question = { ask: "join"; imports: number } | { ask: "erase"; imports: number; rows: number };

export type Status =
  | { state: "starting" }
  | { state: "asking"; question: Question }
  | { state: "syncing"; received: number; wanted: number }
  /** Both sides hold the same data */
  | { state: "up_to_date" }
  /** Finished, but some things the merge refused differ (`skipped`: negative cache entries for this peer) */
  | { state: "partly"; skipped: number }
  /** Ended early; `code` says why (here or at the peer) */
  | { state: "ended"; code: string };

export interface Report {
  packs: number;
  imports: number;
  erased: number;
  settings: boolean;
  whoop_disconnected: boolean;
  blobs: number;
  /** Packs too large for the peer, left out */
  oversize: number;
}

/** What the session reads and writes, on this device */
export interface SessionHost {
  deviceId: string;
  /** This device's inventory now (database lines plus the synced settings; no lacks when it keeps no files) */
  inventory(): Promise<Inventory>;
  /** Imports done or pending here, for the join question */
  joinable(): Promise<number>;
  importStatus(uid: string): Promise<string | null>;
  hasBlob(sha: string): Promise<boolean>;
  loadState(): Promise<SyncState>;
  saveState(s: SyncState): Promise<void>;
  /** The settings this device holds, as the `settings` message carries them */
  settings(): Promise<Settings>;
  /** Takes the peer's settings (writing only what applies) */
  applySettings(s: Settings, now: number): Promise<SettingsApplied>;
  /** Exports a job and wraps it (iter = 1): the pack's bytes and password, and for a part where the next starts */
  makePack(job: Job, batchRows: number, now: number): Promise<{ bytes: Uint8Array; password: string; next: Cursor | null }>;
  /** Unwraps a pack and merges it, `check` inside the merge's transaction */
  takePack(bytes: Uint8Array, password: string, check: PackCheck, now: number): Promise<{ merge: MergeReport; restoredBlobs: number }>;
}

export class SyncError extends Error {
  code: string;
  constructor(code: string, msg = code) {
    super(msg);
    this.code = code;
  }
}
const bad = (code: string, msg: string) => new SyncError(code, msg);
const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === "string" && c ? c : "sync_error";
};

const utf8 = new TextEncoder();
const utf8d = new TextDecoder("utf-8", { fatal: true });

function frames(kind: number, data: Uint8Array, out: Uint8Array[]): void {
  const room = MAX_FRAME - 2;
  if (!data.length) {
    out.push(Uint8Array.of(kind, 1));
    return;
  }
  const n = Math.ceil(data.length / room);
  for (let i = 0; i < n; i++) {
    const c = data.subarray(i * room, (i + 1) * room);
    const f = new Uint8Array(c.length + 2);
    f[0] = kind;
    f[1] = i + 1 === n ? 1 : 0;
    f.set(c, 2);
    out.push(f);
  }
}

const C = 0x63;
const I = 0x69;
const P = 0x70;

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
function hashLines(lines: readonly string[]): string {
  return hex(sha256(utf8.encode(lines.map((l) => `${l}\n`).join(""))));
}
const importText = (inv: Inventory, uid: string): string => {
  const l = inv.imports.get(uid);
  return l ? `${l.status} ${l.blob ?? "-"} ${l.fp ?? "-"}` : "-";
};
const rowsOf = (fp: string | null | undefined): number => {
  const n = fp ? Number(fp.slice(0, fp.indexOf(":"))) : 0;
  return Number.isFinite(n) ? n : 0;
};
const digestOf = (inv: Inventory): string => hex(sha256(utf8.encode(inventoryText(inv))));

/** What a negative cache key compares, with the per-inventory parts computed once */
class Keys {
  readonly erased: number;
  readonly theirDigest: string;
  constructor(mine: Inventory, theirs: Inventory) {
    this.erased = [...mine.imports.values()].filter((l) => l.status === "erased").length;
    this.theirDigest = digestOf(theirs);
  }
  /** This side's and the peer's line(s) for a cache key */
  current(mine: Inventory, theirs: Inventory, what: string): [string, string] | null {
    if (what.startsWith("i ")) {
      const uid = what.slice(2);
      /* what an import owns here also depends on the others: any erase here makes the entry stale */
      return [`${importText(mine, uid)} e${this.erased}`, importText(theirs, uid)];
    }
    /* a file the peer didn't send: kept out until the peer's data changes */
    if (what.startsWith("b ")) return ["", this.theirDigest];
    const pick = (i: Inventory) =>
      what === "c" ? hashLines(i.corrections) : what === "s" ? hashLines(i.settings) : what === "a" ? hashLines(i.aliases) : null;
    const l = pick(mine);
    const r = pick(theirs);
    return l === null || r === null ? null : [l, r];
  }
}

// ---- reading control messages (untrusted), as the desktop's serde does ------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const u64 = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const only = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const bool = (v: unknown, d: boolean): boolean => {
  if (v === undefined) return d;
  if (typeof v !== "boolean") throw new Error();
  return v;
};
function cursor(v: unknown): Cursor {
  /* Cursor takes unknown fields (no deny_unknown_fields on the desktop) */
  if (!isObj(v) || typeof v.code !== "string" || !Number.isSafeInteger(v.start_ms)) throw new Error();
  return { code: v.code, start_ms: v.start_ms as number };
}

export function readMsg(bytes: Uint8Array): Msg {
  try {
    const v = JSON.parse(utf8d.decode(bytes)) as unknown;
    if (!isObj(v) || typeof v.t !== "string") throw new Error();
    switch (v.t) {
      case "hello": {
        if (!only(v, ["t", "proto", "device", "name", "digest", "lacks", "max_pack", "files"])) throw new Error();
        if (!u64(v.proto) || v.proto > 0xffffffff || typeof v.device !== "string" || typeof v.digest !== "string" || !u64(v.lacks))
          throw new Error();
        if (v.name !== undefined && typeof v.name !== "string") throw new Error();
        if (v.max_pack !== undefined && !u64(v.max_pack)) throw new Error();
        return {
          t: "hello",
          proto: v.proto,
          device: v.device,
          name: (v.name as string | undefined) ?? "",
          digest: v.digest,
          lacks: v.lacks,
          max_pack: (v.max_pack as number | undefined) ?? WEB_MAX_PACK,
          files: bool(v.files, true),
        };
      }
      case "want": {
        if (!only(v, ["t", "imports", "after", "corrections", "settings", "aliases", "blobs"])) throw new Error();
        const imports = v.imports ?? [];
        const blobs = v.blobs ?? [];
        const after = v.after ?? {};
        if (!strs(imports) || !strs(blobs) || !isObj(after)) throw new Error();
        const a: Record<string, Cursor> = {};
        for (const [k, c] of Object.entries(after)) a[k] = cursor(c);
        return {
          t: "want",
          imports,
          after: a,
          corrections: bool(v.corrections, false),
          settings: bool(v.settings, false),
          aliases: bool(v.aliases, false),
          blobs,
        };
      }
      case "pack": {
        if (!only(v, ["t", "bytes", "password", "imports", "part"])) throw new Error();
        if (!u64(v.bytes) || typeof v.password !== "string" || !u64(v.imports)) throw new Error();
        let part: Part | undefined;
        if (v.part != null) {
          if (!isObj(v.part) || !only(v.part, ["uid", "next"]) || typeof v.part.uid !== "string") throw new Error();
          part = { uid: v.part.uid, ...(v.part.next != null ? { next: cursor(v.part.next) } : {}) };
        }
        return { t: "pack", bytes: v.bytes, password: v.password, imports: v.imports, ...(part ? { part } : {}) };
      }
      case "settings":
        return { t: "settings", ...readSettings(v) };
      case "served":
        if (!only(v, ["t"])) throw new Error();
        return { t: "served" };
      case "done":
        if (!only(v, ["t", "digest", "lacks"]) || typeof v.digest !== "string" || (v.lacks !== undefined && !u64(v.lacks)))
          throw new Error();
        return { t: "done", digest: v.digest, lacks: (v.lacks as number | undefined) ?? 0 };
      case "bye":
        if (!only(v, ["t", "code"]) || typeof v.code !== "string") throw new Error();
        return { t: "bye", code: v.code };
      default:
        throw new Error();
    }
  } catch {
    throw bad("sync_message", "an unreadable message");
  }
}

/** The sync state's entry for a peer, made when it is new */
function peerOf(s: SyncState, id: string): SyncState["peers"][string] {
  let e = s.peers[id];
  if (!e) {
    e = { name: "", last_seen: 0, up_to_date: false };
    s.peers[id] = e;
  }
  return e;
}

// ---- the session ------------------------------------------------------------------------------------------------

export class Session {
  private host: SessionHost;
  private name: string;
  private expect: string | null;
  private limits: Limits;
  private st: Status = { state: "starting" };
  private out: Uint8Array[] = [];
  /** Control messages sent while a pack streams: they follow it, never split it */
  private held: Uint8Array[] = [];
  private mine: Inventory | null = null;
  private helloSent = false;
  private peerId: string | null = null;
  private peerHello: { digest: string; lacks: number } | null = null;
  private peerMaxPack = WEB_MAX_PACK;
  private peerFiles = true;
  private settingsGot = false;
  private myLacksAfter = 0;
  private peerInv: Inventory | null = null;
  private pendingWant: Want | null = null;
  private myWant: Want | null = null;
  private sentInventory = false;
  private jobs: Job[] = [];
  private sending: { bytes: Uint8Array; at: number } | null = null;
  private serving = false;
  private settingsOut: Settings | null = null;
  private servedSent = false;
  private asm: { kind: number; parts: Uint8Array[]; len: number } | null = null;
  private incoming: { parts: Uint8Array[]; left: number; password: string; part: Part | null } | null = null;
  private receivedImports = 0;
  private resumed = new Set<string>();
  private splitOpen = new Set<string>();
  private settingsRefused = false;
  private refusedImports = 0;
  private refusedCorrections = 0;
  private peerServed = false;
  private doneSent: string | null = null;
  private peerDone: { digest: string; lacks: number } | null = null;
  private finished = false;
  readonly report: Report = { packs: 0, imports: 0, erased: 0, settings: false, whoop_disconnected: false, blobs: 0, oversize: 0 };
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(host: SessionHost, name: string, expect: string | null, limits: Limits) {
    this.host = host;
    this.name = name;
    this.expect = expect;
    this.limits = limits;
  }

  /** Starts a session with a peer. `expect`: the device id signalling authenticated, when known */
  static async start(host: SessionHost, now: number, name: string, expect: string | null, limits: Limits = WEB_LIMITS): Promise<Session> {
    const s = new Session(host, name, expect, limits);
    const st = await host.loadState();
    if (!st.enabled) s.end("off");
    else if (st.paused) s.end("paused");
    else if (!st.joined) s.st = { state: "asking", question: { ask: "join", imports: await host.joinable() } };
    else await s.sendHello();
    void now;
    return s;
  }

  get status(): Status {
    return this.st;
  }
  /** The peer's device id, once its hello arrived */
  get peer(): string | null {
    return this.peerId;
  }
  /** A pack is being sent or received: the only time a session waits on the network rather than on a person (a
      question here or at the peer). Stalls are timed only then */
  get transferring(): boolean {
    return !!this.sending || !!this.incoming || this.jobs.length > 0;
  }
  /** Waiting for the peer's work: packs after a want (until `served`), or its `done` after this side's. Network wait,
      timed with a longer limit than a pack in flight, since the peer may build or merge a large pack */
  get awaitingPeer(): boolean {
    return (!!this.myWant && !this.peerServed) || (this.doneSent !== null && !this.peerDone);
  }
  /** The peer started a new session: start one here and give it the frame that ended this one */
  get restarted(): boolean {
    return this.st.state === "ended" && this.st.code === "restart";
  }
  /** Nothing more to send or receive */
  get isFinished(): boolean {
    return this.finished && !this.out.length && !this.held.length;
  }

  /** One call at a time: each waits for the one before (the host is asynchronous) */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private end(code: string): void {
    if (!this.finished) {
      /* a pack being streamed is abandoned: the bye goes right after the frames already out */
      if (this.sending) {
        this.sending = null;
        this.out = this.out.filter((f) => f[0] !== P);
        this.held = [];
      }
      this.send({ t: "bye", code });
      this.st = { state: "ended", code };
      this.finished = true;
    }
    this.dropFiles();
  }

  private dropFiles(): void {
    this.jobs = [];
    this.sending = null;
    this.incoming = null;
  }

  private send(m: Msg): void {
    frames(C, utf8.encode(JSON.stringify(m)), this.sending ? this.held : this.out);
  }

  private async sendHello(): Promise<void> {
    const inv = await this.host.inventory();
    this.mine = inv;
    this.send({
      t: "hello",
      proto: PROTO,
      device: this.host.deviceId,
      name: this.name,
      digest: digestOf(inv),
      lacks: this.limits.files ? inv.lacks.size : 0,
      max_pack: this.limits.pack,
      files: this.limits.files,
    });
    this.helloSent = true;
    this.st = { state: "syncing", received: 0, wanted: 0 };
  }

  /** The person's answer to an `asking` status */
  answer(now: number, allow: boolean): Promise<void> {
    return this.serial(async () => {
      if (this.st.state !== "asking") throw new SyncError("not_asking", "nothing is being asked");
      const q = this.st.question;
      if (q.ask === "join") {
        if (!allow) return this.end("declined");
        await this.updateState((s) => {
          s.joined = true;
        });
        await this.sendHello();
        if (this.peerHello) await this.afterHellos(now);
      } else if (allow) {
        const w = this.pendingWant as Want;
        this.pendingWant = null;
        this.st = { state: "syncing", received: 0, wanted: w.imports.length };
        await this.sendWant(w);
      } else {
        /* tombstones can't be declined one by one: "Not now" pauses sync here (§10) */
        await this.updateState((s) => {
          s.paused = true;
        });
        this.end("paused");
      }
    });
  }

  private async updateState<T>(fn: (s: SyncState) => T): Promise<T> {
    const s = await this.host.loadState();
    const out = fn(s);
    await this.host.saveState(s);
    return out;
  }

  /** The next frame to send, building the next pack when the last one has gone */
  poll(now: number): Promise<Uint8Array | null> {
    return this.serial(async () => {
      const f = this.out.shift();
      if (f) return f;
      if (this.finished) return null;
      /* a pack left out (too large) queues nothing: go on until something is queued or nothing is left to do */
      while (!this.out.length && !this.finished) {
        const idle = !this.sending && !this.jobs.length && !this.settingsOut && (this.servedSent || !this.serving);
        if (idle) break;
        try {
          await this.pump(now);
        } catch (e) {
          this.end(codeOf(e));
          throw e;
        }
      }
      return this.out.shift() ?? null;
    });
  }

  private async pump(now: number): Promise<void> {
    if (this.sending) {
      const o = this.sending;
      const n = Math.min(MAX_FRAME - 2, o.bytes.length - o.at);
      const f = new Uint8Array(n + 2);
      const last = o.at + n === o.bytes.length;
      f[0] = P;
      f[1] = last ? 1 : 0;
      f.set(o.bytes.subarray(o.at, o.at + n), 2);
      o.at += n;
      this.out.push(f);
      if (last) {
        this.sending = null;
        this.out.push(...this.held);
        this.held = [];
      }
      return;
    }
    if (!this.serving) return;
    const job = this.jobs.shift();
    if (job) return this.build(now, job);
    if (this.settingsOut) {
      const s = this.settingsOut;
      this.settingsOut = null;
      this.send({ t: "settings", ...s });
      return;
    }
    if (!this.servedSent) {
      this.servedSent = true;
      this.send({ t: "served" });
      await this.maybeFinish(now);
    }
  }

  /** Builds one pack for the peer and queues it */
  private async build(now: number, job0: Job): Promise<void> {
    let job = job0;
    /* a split import erased (or otherwise changed) since it was queued goes as it is now, whole: a tombstone */
    if (job.kind === "part" && (await this.host.importStatus(job.uid)) !== "done")
      job = { kind: "subset", uids: [job.uid], corrections: false, blobs: [] };
    const made = await this.host.makePack(job, this.limits.batchRows, now);
    let imports: number;
    let part: Part | undefined;
    if (job.kind === "part") {
      if (made.next) this.jobs.unshift({ kind: "part", uid: job.uid, after: made.next });
      imports = made.next ? 0 : 1;
      part = { uid: job.uid, ...(made.next ? { next: made.next } : {}) };
    } else imports = job.uids.length;
    const bytes = made.bytes.length;
    if (bytes > Math.min(this.peerMaxPack, this.limits.pack)) {
      /* too large for the peer: halve the batch, or split the files, or drop the file, or leave it out (the peer's
         negative cache then keeps it from being asked again). Never ends the session */
      if (job.kind === "subset") {
        const { uids, corrections, blobs } = job;
        if (uids.length > 1) {
          const h = Math.floor(uids.length / 2);
          const b = Math.floor(blobs.length / 2);
          this.jobs.unshift(
            { kind: "subset", uids: uids.slice(0, h), corrections, blobs: blobs.slice(0, b) },
            { kind: "subset", uids: uids.slice(h), corrections: false, blobs: blobs.slice(b) },
          );
        } else if (blobs.length > 1) {
          const b = Math.floor(blobs.length / 2);
          this.jobs.unshift(
            { kind: "subset", uids, corrections, blobs: blobs.slice(0, b) },
            { kind: "subset", uids: [], corrections: false, blobs: blobs.slice(b) },
          );
        } else if (blobs.length && uids.length) this.jobs.unshift({ kind: "subset", uids, corrections, blobs: [] });
      } else {
        /* the rest of a split import is dropped with this part */
        this.jobs = this.jobs.filter((j) => j.kind !== "part");
      }
      this.report.oversize++;
      return;
    }
    this.send({ t: "pack", bytes, password: made.password, imports, ...(part ? { part } : {}) });
    this.sending = { bytes: made.bytes, at: 0 };
  }

  /** One frame from the peer. An error ends the session (a bye goes out first) and is thrown */
  onFrame(now: number, f: Uint8Array): Promise<void> {
    return this.serial(async () => {
      if (this.finished) return;
      try {
        await this.frame(now, f);
      } catch (e) {
        this.end(codeOf(e));
        throw e;
      }
    });
  }

  private async frame(now: number, f: Uint8Array): Promise<void> {
    if (f.length < 2 || f.length > MAX_FRAME || (f[1] as number) > 1) throw bad("sync_frame", "a malformed frame");
    const kind = f[0] as number;
    const last = f[1] === 1;
    const data = f.subarray(2);
    if (kind === P) return this.packBytes(now, data, last);
    const cap = kind === C ? this.limits.control : kind === I ? this.limits.inventory : -1;
    if (cap < 0) throw bad("sync_frame", "an unknown frame kind");
    this.asm ??= { kind, parts: [], len: 0 };
    const a = this.asm;
    if (a.kind !== kind) throw bad("sync_frame", "interleaved messages");
    if (a.len + data.length > cap) throw bad("sync_large", "a message over the limit");
    a.parts.push(data.slice());
    a.len += data.length;
    if (!last) return;
    this.asm = null;
    const buf = new Uint8Array(a.len);
    let o = 0;
    for (const p of a.parts) {
      buf.set(p, o);
      o += p.length;
    }
    if (kind === I) {
      if (this.incoming) throw bad("sync_frame", "an inventory inside a pack");
      let inv: Inventory;
      try {
        inv = parseInventory(buf);
      } catch (e) {
        throw bad(codeOf(e) === "inventory_large" ? "inventory_large" : "bad_inventory", String(e));
      }
      return this.onInventory(now, inv);
    }
    const m = readMsg(buf);
    /* only a bye may cut a pack short */
    if (this.incoming && m.t !== "bye") throw bad("sync_frame", "a message inside a pack");
    return this.onMsg(now, m);
  }

  private async onMsg(now: number, m: Msg): Promise<void> {
    switch (m.t) {
      case "hello": {
        if (m.proto !== PROTO) throw bad("sync_proto", "the other device speaks another sync version");
        const okId = /^[0-9a-f]{32}$/.test(m.device);
        if (okId && this.peerHello && this.peerId === m.device) {
          /* the peer started over (its session ended, e.g. a stall on its side): this one ends without a bye, and
             the caller starts a new one with this hello (lan-sync §6.3) */
          this.st = { state: "ended", code: "restart" };
          this.finished = true;
          this.dropFiles();
          this.out = [];
          this.held = [];
          return;
        }
        if (!okId || m.device === this.host.deviceId || (this.expect !== null && this.expect !== m.device) || this.peerHello)
          throw bad("sync_peer", "an unexpected device");
        const device = m.device;
        await this.updateState((s) => {
          const e = peerOf(s, device);
          e.last_seen = now;
          e.name = [...m.name].slice(0, 64).join("");
        });
        this.peerId = device;
        this.peerHello = { digest: m.digest, lacks: m.lacks };
        /* a pack must hold an import's rows: under 1 MiB is no limit to honour */
        this.peerMaxPack = Math.min(Math.max(m.max_pack, MIB), Math.max(this.limits.pack, MIB));
        this.peerFiles = m.files;
        if (this.helloSent) await this.afterHellos(now);
        return;
      }
      case "want":
        if (!this.sentInventory) throw bad("sync_order", "a want before the inventories");
        return this.serve(m);
      case "pack": {
        if (m.bytes > this.limits.pack || m.bytes === 0) throw bad("sync_large", "a pack over the limit");
        if (!this.myWant || this.peerServed || m.password.length > 128) throw bad("sync_order", "an unasked pack");
        const pt = m.part;
        if (pt) {
          const wanted = this.myWant.imports.includes(pt.uid);
          const c = pt.next;
          const len = c ? utf8.encode(c.code).length : 1;
          const sane = !c || (len > 0 && len <= 256 && c.start_ms >= 0 && c.start_ms <= MAX_TIME_MS);
          if (!wanted || !sane) throw bad("sync_pack", "a part of an import nobody asked for");
        }
        this.receivedImports = Math.min(Number.MAX_SAFE_INTEGER, this.receivedImports + m.imports);
        this.incoming = { parts: [], left: m.bytes, password: m.password, part: pt ?? null };
        return;
      }
      case "settings": {
        if (!this.myWant?.settings || this.settingsGot || this.peerServed) throw bad("sync_order", "unasked settings");
        this.settingsGot = true;
        const { t: _, ...s } = m;
        const applied = await this.host.applySettings(s, now);
        this.settingsRefused ||= applied.refused;
        this.report.settings ||= applied.profile || applied.whoop_stopped;
        this.report.whoop_disconnected ||= applied.whoop_disconnected;
        return;
      }
      case "served":
        if (!this.myWant || this.peerServed) throw bad("sync_order", "served before a want");
        this.peerServed = true;
        return this.finishReceiving(now);
      case "done":
        this.peerDone = { digest: m.digest, lacks: m.lacks };
        return this.maybeFinish(now);
      case "bye":
        this.st = { state: "ended", code: [...m.code].slice(0, 32).join("") };
        this.finished = true;
        this.dropFiles();
        this.out = [];
        this.held = [];
        return;
    }
  }

  /** Missing files count only when both sides keep files (§6.4): a fileless peer can't send or keep one */
  private filesSettled(mine: number, theirs: number): boolean {
    return !(this.limits.files && this.peerFiles) || (mine === 0 && theirs === 0);
  }

  private async afterHellos(now: number): Promise<void> {
    const { digest, lacks } = this.peerHello as { digest: string; lacks: number };
    const mine = this.mine as Inventory;
    const myLacks = this.limits.files ? mine.lacks.size : 0;
    if (digest === digestOf(mine) && this.filesSettled(myLacks, lacks)) {
      this.st = { state: "up_to_date" };
      this.finished = true;
      const peer = this.peerId as string;
      await this.updateState((s) => {
        /* equal: nothing differs, so nothing cached for this peer still means anything (files aside) */
        s.skip = s.skip.filter((k) => k.peer !== peer || k.what.startsWith("b "));
        const e = peerOf(s, peer);
        e.last_synced = now;
        e.up_to_date = true;
      });
      return;
    }
    /* a side that keeps no files lists none it lacks */
    frames(I, utf8.encode(this.limits.files ? wire(mine) : inventoryText(mine)), this.out);
    this.sentInventory = true;
    if (this.peerInv) await this.plan(now);
  }

  private async onInventory(now: number, inv: Inventory): Promise<void> {
    if (!this.peerHello || this.peerInv) throw bad("sync_order", "an inventory out of turn");
    this.peerInv = inv;
    if (this.sentInventory) await this.plan(now);
  }

  /** Works out what to ask the peer for, minus the negative cache, and asks first if it would erase a lot here */
  private async plan(now: number): Promise<void> {
    const peer = this.peerId as string;
    const mine = this.mine as Inventory;
    const theirs = this.peerInv as Inventory;
    const st = await this.host.loadState();
    /* entries that no longer match either side, or have expired (any peer's), go */
    const keys = new Keys(mine, theirs);
    st.skip = st.skip.filter((k) => {
      if (k.until !== undefined && k.until <= now) return false;
      if (k.peer !== peer) return true;
      const c = keys.current(mine, theirs, k.what);
      return !!c && c[0] === k.local && c[1] === k.remote;
    });
    /* cursors of imports no longer done here belong to nothing */
    for (const uid of Object.keys(st.resume)) if (mine.imports.get(uid)?.status !== "done") delete st.resume[uid];
    /* devices not seen for long are forgotten, with their entries */
    while (Object.keys(st.peers).length > MAX_PEERS) {
      let old = "";
      let seen = Number.POSITIVE_INFINITY;
      for (const [id, p] of Object.entries(st.peers).sort((a, b) => (a[0] < b[0] ? -1 : 1)))
        if (p.last_seen < seen) {
          seen = p.last_seen;
          old = id;
        }
      delete st.peers[old];
      st.skip = st.skip.filter((k) => k.peer !== old);
    }
    const skipped = new Set(st.skip.filter((k) => k.peer === peer).map((k) => k.what));
    const w = wants(mine, theirs, (uid) => skipped.has(`i ${uid}`));
    w.corrections &&= !skipped.has("c");
    w.settings &&= !skipped.has("s");
    w.aliases &&= !skipped.has("a");
    w.blobs = w.blobs.filter((b) => !skipped.has(`b ${b}`));
    if (!(this.limits.files && this.peerFiles)) w.blobs = [];
    await this.host.saveState(st);
    /* a large erase asks first (§10): tombstones of imports that hold rows here */
    let total = 0;
    for (const l of mine.imports.values()) if (l.status === "done") total += rowsOf(l.fp);
    let n = 0;
    let rows = 0;
    for (const uid of w.imports) {
      if (theirs.imports.get(uid)?.status !== "erased") continue;
      const l = mine.imports.get(uid);
      if (!l) continue;
      const r = rowsOf(l.fp);
      if (r > 0) {
        n++;
        rows += r;
      }
    }
    if (n > 20 || rows * 10 > total) {
      this.st = { state: "asking", question: { ask: "erase", imports: n, rows } };
      this.pendingWant = w;
      return;
    }
    this.st = { state: "syncing", received: 0, wanted: w.imports.length };
    await this.sendWant(w);
  }

  private async sendWant(w: Want): Promise<void> {
    const resume = (await this.host.loadState()).resume;
    const after: Record<string, Cursor> = {};
    for (const u of w.imports) {
      const c = resume[u];
      if (c) after[u] = c;
    }
    this.resumed = new Set(Object.keys(after));
    this.send({
      t: "want",
      imports: w.imports,
      after,
      corrections: w.corrections,
      settings: w.settings,
      aliases: w.aliases,
      blobs: w.blobs,
    });
    this.myWant = w;
  }

  /** Queues the packs for what the peer wants (§6.3): tombstones with the tables first, then imports in uid order in
      batches of about batchRows rows, a larger import alone in parts, then the files, then the settings */
  private async serve(m: Extract<Msg, { t: "want" }>): Promise<void> {
    if (this.serving) throw bad("sync_order", "a second want");
    const mine = this.mine as Inventory;
    const wanted = [...new Set(m.imports)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (wanted.length > 2 * MAX_LINES) throw bad("sync_large", "too many imports wanted");
    const tombs: string[] = [];
    const live: Array<[string, number]> = [];
    for (const uid of wanted) {
      /* only what is settled here now: a running import is never sent */
      const now = await this.host.importStatus(uid);
      if (now === "erased") tombs.push(uid);
      else if (now === "done") live.push([uid, rowsOf(mine.imports.get(uid)?.fp)]);
      else if (now === "review") live.push([uid, 0]);
    }
    if (tombs.length || m.corrections || m.settings || m.aliases)
      this.jobs.push({ kind: "subset", uids: tombs, corrections: m.corrections, blobs: [] });
    /* an import's file travels in the same pack as the import (those present here), when both sides keep files */
    const filesOk = this.limits.files && this.peerFiles;
    const file = (uid: string): string[] => {
      const b = mine.imports.get(uid)?.blob;
      return b && filesOk && !mine.lacks.has(b) ? [b] : [];
    };
    let batch: string[] = [];
    let files: string[] = [];
    let rows = 0;
    for (const [uid, n] of live) {
      if (n > this.limits.batchRows) {
        /* a split import's file goes with the files at the end */
        this.jobs.push({ kind: "part", uid, after: m.after[uid] ?? null });
        continue;
      }
      if (rows + n > this.limits.batchRows && batch.length) {
        this.jobs.push({ kind: "subset", uids: batch, corrections: false, blobs: files });
        batch = [];
        files = [];
        rows = 0;
      }
      files.push(...file(uid));
      batch.push(uid);
      rows += n;
    }
    if (batch.length) this.jobs.push({ kind: "subset", uids: batch, corrections: false, blobs: files });
    const sent = new Set(this.jobs.flatMap((j) => (j.kind === "subset" ? j.blobs : [])));
    const rest = new Set([...(filesOk ? m.blobs : []), ...m.imports.flatMap(file)]);
    const left: string[] = [];
    for (const b of [...rest].sort()) if (!sent.has(b) && (await this.host.hasBlob(b))) left.push(b);
    if (left.length) this.jobs.push({ kind: "subset", uids: [], corrections: false, blobs: left });
    if (m.settings) this.settingsOut = await this.host.settings();
    this.serving = true;
  }

  private async packBytes(now: number, data: Uint8Array, last: boolean): Promise<void> {
    const inc = this.incoming;
    if (!inc) throw bad("sync_order", "pack bytes without a pack");
    if (data.length > inc.left || last !== (data.length === inc.left)) throw bad("sync_frame", "pack bytes don't match its size");
    inc.parts.push(data.slice());
    inc.left -= data.length;
    if (!last) return;
    this.incoming = null;
    const bytes = new Uint8Array(inc.parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of inc.parts) {
      bytes.set(p, o);
      o += p.length;
    }
    const theirs = this.peerInv as Inventory;
    const check: PackCheck = {
      want: (this.myWant as Want).imports,
      shownErased: [...theirs.imports].filter(([, l]) => l.status === "erased").map(([u]) => u),
      part: inc.part?.uid ?? null,
    };
    const got = await this.host.takePack(bytes, inc.password, check, now);
    this.report.packs++;
    this.report.erased += got.merge.erasedImports;
    this.report.imports += got.merge.addedImports + got.merge.confirmedReviews;
    this.report.blobs += got.restoredBlobs;
    this.refusedImports += got.merge.refusedImports;
    this.refusedCorrections += got.merge.refusedCorrections;
    /* merged first, then the cursor (a crash in between resends a part, never skips one) */
    const part = inc.part;
    if (part) {
      await this.updateState((s) => {
        if (part.next) s.resume[part.uid] = part.next;
        else delete s.resume[part.uid];
      });
      if (part.next) this.splitOpen.add(part.uid);
      else this.splitOpen.delete(part.uid);
    }
    if (this.st.state === "syncing")
      this.st = { state: "syncing", received: Math.min(this.receivedImports, this.st.wanted), wanted: this.st.wanted };
  }

  /** Everything asked for has arrived: what still differs and the merge left as it was goes into the negative cache
      (§6.4), then `done`. A real conflict is thus cached one round later, never a converging one */
  private async finishReceiving(now: number): Promise<void> {
    const peer = this.peerId as string;
    const w = this.myWant as Want;
    const cur = await this.host.inventory();
    const before = this.mine as Inventory;
    this.mine = null;
    const theirs = this.peerInv as Inventory;
    const still = wants(cur, theirs);
    const stillImports = new Set(still.imports);
    const until = (refused: boolean) => now + (refused ? SKEW_RETRY_MS : SKIP_RETRY_MS);
    const kn = new Keys(cur, theirs);
    const kb = new Keys(before, theirs);
    const add: Skip[] = [];
    const clear: string[] = [];
    for (const uid of w.imports) {
      if (this.splitOpen.has(uid)) continue;
      if (!stillImports.has(uid) || cur.imports.get(uid)?.status !== "done") {
        /* equal now, or no longer a done import here: no part of it is pending */
        clear.push(uid);
        continue;
      }
      if (this.resumed.has(uid)) {
        /* a transfer resumed from a cursor that still differs: once more from the start, not cached */
        clear.push(uid);
        continue;
      }
      const what = `i ${uid}`;
      const [local, remote] = kn.current(cur, theirs, what) as [string, string];
      if ((kb.current(before, theirs, what) as [string, string])[0] !== local) continue;
      /* absent here after the merge: refused (a uid from the future, perhaps), so retried later */
      const refused = !cur.imports.has(uid) && this.refusedImports > 0;
      add.push({ peer, what, local, remote, until: until(refused) });
    }
    for (const [flag, again, what, refused] of [
      [w.corrections, still.corrections, "c", this.refusedCorrections > 0],
      [w.settings, still.settings, "s", this.settingsRefused],
      [w.aliases, still.aliases, "a", false],
    ] as const) {
      if (!flag || !again) continue;
      const [local, remote] = kn.current(cur, theirs, what) as [string, string];
      if ((kb.current(before, theirs, what) as [string, string])[0] !== local) continue;
      add.push({ peer, what, local, remote, until: until(refused) });
    }
    for (const b of w.blobs) {
      if (!cur.lacks.has(b)) continue;
      const what = `b ${b}`;
      const [local, remote] = kn.current(cur, theirs, what) as [string, string];
      add.push({ peer, what, local, remote, until: now + SKIP_RETRY_MS });
    }
    await this.updateState((s) => {
      for (const uid of clear) delete s.resume[uid];
      const replaced = new Set(add.map((a) => a.what));
      s.skip = s.skip.filter((k) => !(k.peer === peer && replaced.has(k.what)));
      s.skip.push(...add);
    });
    const digest = digestOf(cur);
    const lacks = this.limits.files ? cur.lacks.size : 0;
    this.send({ t: "done", digest, lacks });
    this.myLacksAfter = lacks;
    this.doneSent = digest;
    this.mine = cur;
    await this.maybeFinish(now);
  }

  private async maybeFinish(now: number): Promise<void> {
    if (this.doneSent === null || !this.peerDone || !this.servedSent) return;
    const peer = this.peerId as string;
    /* the peer's done came after it merged what this side sent; this side's digest is from after its own merge */
    const same = this.doneSent === this.peerDone.digest;
    const equal = same && this.filesSettled(this.myLacksAfter, this.peerDone.lacks);
    const skipped = await this.updateState((s) => {
      if (same) s.skip = s.skip.filter((k) => k.peer !== peer || k.what.startsWith("b "));
      const e = peerOf(s, peer);
      e.last_synced = now;
      e.up_to_date = equal;
      return s.skip.filter((k) => k.peer === peer).length;
    });
    this.st = equal ? { state: "up_to_date" } : { state: "partly", skipped };
    this.finished = true;
  }
}
