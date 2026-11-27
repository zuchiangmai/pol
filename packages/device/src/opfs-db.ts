// Browser OPFS WASM SQLite `PagedRecordDb` (`OpfsRecordDb`). One page of the origin holds the Web Lock
// `pol-opfs-lock:<name>` and runs the worker that has the database's files open (the leader); the other pages send it
// their requests over a `BroadcastChannel` (followers), and wait in line for the lock to take over when it goes.
//
// - Ready (`ready()`): the leader once its worker has opened the database and moved IndexedDB into it
//   (idb-migrate.ts, which can take a while on a device that kept many records); a follower once the leader says it
//   is ready. A worker that cannot open, or a leader that never answers, rejects it: the page then keeps its records
//   in IndexedDB (record-db.ts `chooseRecordDb`).
// - A follower's request that no leader answers waits for the next one: it is sent again when a page says it leads,
//   or done by this page's own worker once this page leads. Every request is safe to do twice (record-db.ts).
// - A page put in the back-forward cache lets the lock and its worker go, and takes part again when it is shown.
// - An account removed from this device (contract pod.ts `broadcastPodAccountChange` with `purgedDid`) closes its
//   database on every page, so that its OPFS directory can be deleted (idb-migrate.ts `purgeOpfsRecordDb`).

import { POD_ACCOUNT_CHANNEL } from "@pol/contract/pod";
import type { NegentropyItem } from "@pol/zu";
import type { OpfsBusMessage, OpfsDbOp, OpfsWorkerRequest, OpfsWorkerResponse } from "./opfs-rpc.ts";
import {
  type PagedQuery,
  type PagedRecordDb,
  type PurgeForeignResult,
  parseWatchMessage,
  type SetFilter,
  type Slice,
  type StoredBatch,
  type StoredRecord,
  type StoredSet,
} from "./record-db.ts";

export interface OpfsWorkerLike {
  postMessage(message: OpfsWorkerRequest): void;
  onmessage: ((event: MessageEvent<OpfsWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface OpfsChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  close(): void;
}

export interface OpfsLockManagerLike {
  request(
    name: string,
    options: { readonly ifAvailable?: boolean; readonly signal?: AbortSignal },
    callback: (lock: object | null) => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

/** Where the page hears that it is hidden into, or shown from, the back-forward cache. */
export interface OpfsPageLike {
  addEventListener(type: "pagehide" | "pageshow", listener: (event: { readonly persisted?: boolean }) => void): void;
  removeEventListener(type: "pagehide" | "pageshow", listener: (event: { readonly persisted?: boolean }) => void): void;
}

export interface OpfsEnv {
  readonly locks?: OpfsLockManagerLike | undefined;
  readonly createWorker?: (() => OpfsWorkerLike) | undefined;
  readonly createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
  readonly page?: OpfsPageLike | undefined;
  /** How long opening may go without a word of progress before it counts as failed. */
  readonly startMs?: number | undefined;
  /** How long a follower's request waits for a leader to answer it. */
  readonly rpcMs?: number | undefined;
  /** Days the worker keeps IndexedDB after the move (idb-migrate.ts). */
  readonly keepIndexedDbDays?: number | undefined;
}

/**
 * Whether this page might keep records in OPFS SQLite. Only a dedicated worker can tell for sure
 * (`createSyncAccessHandle` is exposed there alone), so this says only that trying is worth it.
 */
export function mayKeepOpfs(): boolean {
  return (
    typeof Worker === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function" &&
    typeof FileSystemFileHandle !== "undefined"
  );
}

/** The page's own `pagehide` and `pageshow`, where there is a window to hear them on. */
function windowPage(): OpfsPageLike | undefined {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
  return {
    addEventListener: (type, listener) => window.addEventListener(type, listener),
    removeEventListener: (type, listener) => window.removeEventListener(type, listener),
  };
}

const DEFAULT_START_MS = 20_000;
const DEFAULT_RPC_MS = 30_000;
let nextClientSerial = 1;

interface PendingRpc {
  readonly op: OpfsDbOp;
  readonly args: readonly unknown[];
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  timer?: ReturnType<typeof setTimeout> | undefined;
}

type Phase = "electing" | "leader" | "follower" | "suspended" | "closed";

export class OpfsRecordDb implements PagedRecordDb {
  readonly paged = true as const;

  private readonly name: string;
  private readonly clientId: string;
  private readonly locks: OpfsLockManagerLike | undefined;
  private readonly makeWorker: () => OpfsWorkerLike;
  private readonly busChannel: OpfsChannelLike | undefined;
  private readonly watchChannel: OpfsChannelLike | undefined;
  private readonly accountChannel: OpfsChannelLike | undefined;
  private readonly onAccount: (event: MessageEvent) => void;
  private readonly page: OpfsPageLike | undefined;
  private readonly startMs: number;
  private readonly rpcMs: number;
  private readonly keepIndexedDbDays: number;

  private phase: Phase = "electing";
  private started: Promise<void>;
  private leaderWorker: OpfsWorkerLike | undefined;
  private releaseLeaderLock: (() => void) | undefined;
  private standby: AbortController | undefined;
  private readonly workerPending = new Map<number, PendingRpc>();
  private readonly followerPending = new Map<number, PendingRpc>();
  /** The page that said last that it leads; a request it did not answer is sent again when another one says so. */
  private knownLeader: string | undefined;
  /** Told when a leader says it is ready, starting or failed, for a page waiting to become a follower. */
  private heard: ((kind: "leader" | "starting" | "failed", message?: string) => void) | undefined;
  private nextReqId = 1;
  private closingWorker: Promise<void> | undefined;
  private readonly onBusMsg: (event: MessageEvent) => void;
  private readonly onPageHide: (event: { readonly persisted?: boolean }) => void;
  private readonly onPageShow: (event: { readonly persisted?: boolean }) => void;

  constructor(name: string, env: OpfsEnv = {}) {
    this.name = name;
    this.clientId = `tab-${nextClientSerial++}-${Math.random().toString(36).slice(2, 10)}`;
    this.locks = env.locks ?? (typeof navigator !== "undefined" ? navigator.locks : undefined);
    this.makeWorker = env.createWorker ?? (() => new Worker(new URL("./record-db.worker.ts", import.meta.url), { type: "module" }));
    const makeChannel =
      env.createChannel ?? ((chName: string) => (typeof BroadcastChannel === "function" ? new BroadcastChannel(chName) : undefined));
    this.busChannel = makeChannel(`pol-opfs-bus:${name}`);
    this.watchChannel = makeChannel(`pol-records:${name}`);
    this.accountChannel = makeChannel(POD_ACCOUNT_CHANNEL);
    this.onAccount = (event: MessageEvent) => {
      const purged: unknown = (event.data as { purgedDid?: unknown } | null)?.purgedDid;
      if (typeof purged === "string" && name === `pol-records:${purged}`) this.close();
    };
    this.accountChannel?.addEventListener("message", this.onAccount);
    this.page = env.page ?? windowPage();
    this.startMs = env.startMs ?? DEFAULT_START_MS;
    this.rpcMs = env.rpcMs ?? DEFAULT_RPC_MS;
    this.keepIndexedDbDays = env.keepIndexedDbDays ?? 30;

    this.onBusMsg = (event: MessageEvent) => this.handleBusMessage(event.data);
    this.busChannel?.addEventListener("message", this.onBusMsg);
    this.onPageHide = (event) => {
      if (event.persisted === true) this.suspend();
      else this.close();
    };
    this.onPageShow = (event) => {
      if (event.persisted === true && this.phase === "suspended") this.started = this.elect();
    };
    this.page?.addEventListener("pagehide", this.onPageHide);
    this.page?.addEventListener("pageshow", this.onPageShow);

    this.started = this.elect();
    this.started.catch(() => undefined);
  }

  /** Resolves once requests are answered here (leader) or by a leader (follower); rejects when neither can be. */
  ready(): Promise<void> {
    return this.started;
  }

  /** Whether this page's own worker has the database open now. */
  leads(): boolean {
    return this.leaderWorker !== undefined;
  }

  // ----------------------------------------------------------- election

  private async elect(): Promise<void> {
    this.phase = "electing";
    // Requests sent before (a page hidden in the back-forward cache) go again to whichever page leads now.
    this.knownLeader = undefined;
    if (!this.locks) {
      // No Web Locks: this page cannot share the database with another, and opens it alone.
      await this.startLeaderWorker();
      return;
    }
    const acquired = await new Promise<boolean>((resolve, reject) => {
      void this.locks
        ?.request(`pol-opfs-lock:${this.name}`, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return undefined;
          }
          return new Promise<void>((release) => {
            this.releaseLeaderLock = release;
            this.startLeaderWorker().then(
              () => resolve(true),
              (err: unknown) => {
                this.releaseLeaderLock = undefined;
                release();
                reject(err instanceof Error ? err : new Error(String(err)));
              },
            );
          });
        })
        .catch(reject);
    });
    if (acquired) return;
    if (this.isClosed()) throw new Error("OPFS RecordDb is closed");
    // Another page leads: this one follows it, and waits in line to lead once it goes.
    this.phase = "follower";
    this.queueStandbyPromotion();
    await this.awaitLeader();
  }

  /** Waits for a leader's word that it is ready; each word that it is still opening gives it `startMs` more. */
  private awaitLeader(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (err?: Error): void => {
        if (timer !== undefined) clearTimeout(timer);
        this.heard = undefined;
        if (err) reject(err);
        else resolve();
      };
      const arm = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => finish(new Error("no OPFS leader answered")), this.startMs);
      };
      this.heard = (kind, message) => {
        if (kind === "leader") finish();
        else if (kind === "starting") arm();
        else finish(new Error(`the OPFS leader could not open: ${message ?? ""}`));
      };
      arm();
      const hello: OpfsBusMessage = { kind: "hello", clientId: this.clientId };
      this.busChannel?.postMessage(hello);
    });
  }

  private queueStandbyPromotion(): void {
    if (!this.locks || this.isClosed()) return;
    const standby = new AbortController();
    this.standby = standby;
    void this.locks
      .request(`pol-opfs-lock:${this.name}`, { signal: standby.signal }, (lock) => {
        if (!lock || this.isClosed() || standby.signal.aborted) return undefined;
        return new Promise<void>((release) => {
          this.releaseLeaderLock = release;
          this.startLeaderWorker().then(
            () => {
              // A follower that waited for a leader no longer needs one.
              this.heard?.("leader");
            },
            () => {
              this.releaseLeaderLock = undefined;
              release();
              // Another page may lead; this one waits in line again a little later.
              setTimeout(() => this.queueStandbyPromotion(), 1_000);
            },
          );
        });
      })
      .catch(() => {
        // Aborted when this page closes or is hidden before it needed to lead.
      });
  }

  private startLeaderWorker(): Promise<void> {
    if (this.isClosed()) return Promise.reject(new Error("OPFS RecordDb is closed"));
    if (this.leaderWorker) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      let worker: OpfsWorkerLike;
      try {
        worker = this.makeWorker();
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fail = (err: Error): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        worker.terminate();
        const message: OpfsBusMessage = { kind: "failed", message: err.message };
        this.busChannel?.postMessage(message);
        reject(err);
      };
      const arm = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => fail(new Error("OPFS SQLite took too long to open")), this.startMs);
      };

      worker.onmessage = (event: MessageEvent<OpfsWorkerResponse>) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.kind === "progress") {
          if (!settled) {
            arm();
            const starting: OpfsBusMessage = { kind: "starting" };
            this.busChannel?.postMessage(starting);
          }
          return;
        }
        if (msg.kind === "ready") {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          if (this.isClosed()) {
            worker.terminate();
            reject(new Error("OPFS RecordDb is closed"));
            return;
          }
          this.leaderWorker = worker;
          this.phase = "leader";
          // What this page asked of a leader that did not answer, its own worker answers now.
          for (const [reqId, pending] of this.followerPending) {
            this.followerPending.delete(reqId);
            if (pending.timer !== undefined) clearTimeout(pending.timer);
            this.callWorker(pending.op, pending.args).then(pending.resolve, pending.reject);
          }
          const leader: OpfsBusMessage = { kind: "leader", leaderId: this.clientId };
          this.busChannel?.postMessage(leader);
          resolve();
          return;
        }
        if (msg.kind === "init-error") {
          fail(new Error(`OPFS SQLite init failed (${msg.reason}): ${msg.message}`));
          return;
        }
        if (msg.kind === "reply") {
          const waiter = this.workerPending.get(msg.id);
          if (!waiter) return;
          this.workerPending.delete(msg.id);
          if (msg.ok) waiter.resolve(msg.value);
          else waiter.reject(new Error(msg.message));
        }
      };

      worker.onerror = (event: ErrorEvent) => {
        const err = new Error(event.message || "OPFS SQLite Worker crashed");
        if (!settled) {
          fail(err);
          return;
        }
        if (this.leaderWorker === worker) this.lostWorker(err);
      };

      arm();
      worker.postMessage({ kind: "init", dbName: this.name, keepIndexedDbDays: this.keepIndexedDbDays });
    });
  }

  /** The worker died while it led: what it was asked fails, the lock goes, and this page waits in line to lead again. */
  private lostWorker(err: Error): void {
    const worker = this.leaderWorker;
    this.leaderWorker = undefined;
    worker?.terminate();
    for (const [id, waiter] of this.workerPending) {
      this.workerPending.delete(id);
      waiter.reject(err);
    }
    const release = this.releaseLeaderLock;
    this.releaseLeaderLock = undefined;
    release?.();
    if (this.isClosed()) return;
    this.phase = "follower";
    this.queueStandbyPromotion();
  }

  // --------------------------------------------------------------- bus

  private handleBusMessage(raw: unknown): void {
    if (this.isClosed() || raw === null || typeof raw !== "object") return;
    const msg = raw as Partial<OpfsBusMessage> & { kind?: unknown };

    if (msg.kind === "hello") {
      if (this.leaderWorker) {
        const leader: OpfsBusMessage = { kind: "leader", leaderId: this.clientId };
        this.busChannel?.postMessage(leader);
      } else if (this.releaseLeaderLock) {
        const starting: OpfsBusMessage = { kind: "starting" };
        this.busChannel?.postMessage(starting);
      }
      return;
    }

    if (msg.kind === "leader") {
      this.heard?.("leader");
      const leaderId = typeof msg.leaderId === "string" ? msg.leaderId : "";
      if (leaderId === this.knownLeader) return;
      this.knownLeader = leaderId;
      // A new leader: what was sent to the one before and not answered is sent again.
      if (!this.leaderWorker) {
        for (const [reqId, pending] of this.followerPending) this.sendOverBus(reqId, pending);
      }
      return;
    }

    if (msg.kind === "starting") {
      this.heard?.("starting");
      return;
    }

    if (msg.kind === "failed") {
      this.heard?.("failed", typeof (raw as { message?: unknown }).message === "string" ? (raw as { message: string }).message : "");
      return;
    }

    if (msg.kind === "follower-req") {
      if (!this.leaderWorker || typeof msg.clientId !== "string" || typeof msg.reqId !== "number" || typeof msg.op !== "string") {
        return;
      }
      const { clientId, reqId, op } = msg;
      const args = Array.isArray(msg.args) ? msg.args : [];
      void this.callWorker(op, args).then(
        (value) => {
          const reply: OpfsBusMessage = { kind: "follower-res", clientId, reqId, ok: true, value };
          this.busChannel?.postMessage(reply);
        },
        (err: unknown) => {
          const reply: OpfsBusMessage = {
            kind: "follower-res",
            clientId,
            reqId,
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          };
          this.busChannel?.postMessage(reply);
        },
      );
      return;
    }

    if (msg.kind === "follower-res") {
      if (msg.clientId !== this.clientId || typeof msg.reqId !== "number") return;
      const pending = this.followerPending.get(msg.reqId);
      if (!pending) return;
      this.followerPending.delete(msg.reqId);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      if (msg.ok === true) {
        pending.resolve(msg.value);
      } else {
        const errText = (raw as { message?: unknown }).message;
        pending.reject(new Error(typeof errText === "string" ? errText : "Follower RPC failed"));
      }
    }
  }

  private sendOverBus(reqId: number, pending: PendingRpc): void {
    const req: OpfsBusMessage = { kind: "follower-req", clientId: this.clientId, reqId, op: pending.op, args: pending.args };
    this.busChannel?.postMessage(req);
  }

  private callWorker(op: OpfsDbOp, args: readonly unknown[]): Promise<unknown> {
    const worker = this.leaderWorker;
    if (!worker) return Promise.reject(new Error("Leader Worker is not active"));
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      this.workerPending.set(id, { op, args, resolve, reject });
      worker.postMessage({ kind: "rpc", id, op, args });
    });
  }

  private callLeaderOverBus(op: OpfsDbOp, args: readonly unknown[]): Promise<unknown> {
    if (!this.busChannel) return Promise.reject(new Error("BroadcastChannel is required to coordinate multi-tab OPFS access"));
    const reqId = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const pending: PendingRpc = { op, args, resolve, reject };
      pending.timer = setTimeout(() => {
        this.followerPending.delete(reqId);
        reject(new Error(`no OPFS leader answered ${op}`));
      }, this.rpcMs);
      this.followerPending.set(reqId, pending);
      this.sendOverBus(reqId, pending);
    });
  }

  private async call<T>(op: OpfsDbOp, ...args: unknown[]): Promise<T> {
    await this.started;
    if (this.isClosed()) throw new Error("OPFS RecordDb is closed");
    if (this.phase === "suspended") await this.whenShown();
    if (this.leaderWorker) return (await this.callWorker(op, args)) as T;
    return (await this.callLeaderOverBus(op, args)) as T;
  }

  private whenShown(): Promise<void> {
    return new Promise<void>((resolve) => {
      const shown = (event: { readonly persisted?: boolean }): void => {
        if (event.persisted !== true) return;
        this.page?.removeEventListener("pageshow", shown);
        void this.started.then(resolve, resolve);
      };
      this.page?.addEventListener("pageshow", shown);
    });
  }

  private isClosed(): boolean {
    return this.phase === "closed";
  }

  private notifyPeers(cids: readonly string[], removed?: readonly (readonly [string, StoredRecord])[]): void {
    if (cids.length === 0) return;
    if (removed && removed.length > 0) {
      this.watchChannel?.postMessage({ cids: [...cids], removed });
      return;
    }
    if (cids.length === 1) this.watchChannel?.postMessage(cids[0]);
    else this.watchChannel?.postMessage([...cids]);
  }

  // ------------------------------------------------------------ RecordDb

  async open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }> {
    return this.call("open");
  }

  async hasCids(cids: readonly string[]): Promise<Set<string>> {
    if (cids.length === 0) return new Set();
    return this.call("hasCids", cids);
  }

  async queryCurrentPage(q: PagedQuery): Promise<StoredRecord[]> {
    return this.call("queryCurrentPage", q);
  }

  async queryAllPage(q: PagedQuery): Promise<StoredRecord[]> {
    return this.call("queryAllPage", q);
  }

  async negentropyItems(filter: {
    readonly by?: string;
    readonly to?: string;
    readonly type?: string;
    readonly since?: number | bigint;
    readonly until?: number | bigint;
  }): Promise<NegentropyItem[]> {
    return this.call("negentropyItems", filter);
  }

  async purgeForeign(cityDid: string, keepAuthorDid: string): Promise<PurgeForeignResult> {
    const res = await this.call<PurgeForeignResult>("purgeForeign", cityDid, keepAuthorDid);
    if (res.removed.length > 0) {
      this.notifyPeers(
        res.removed.map((r) => r.cid),
        res.removed.map((r) => [r.cid, r] as const),
      );
    }
    return res;
  }

  async forgetSets(idle: readonly SetFilter[], kept: readonly SetFilter[], keepAuthorDid: string): Promise<PurgeForeignResult> {
    const res = await this.call<PurgeForeignResult>("forgetSets", idle, kept, keepAuthorDid);
    if (res.removed.length > 0) {
      this.notifyPeers(
        res.removed.map((r) => r.cid),
        res.removed.map((r) => [r.cid, r] as const),
      );
    }
    return res;
  }

  async slices(parts: readonly Slice[]): Promise<StoredRecord[]> {
    if (parts.length === 0) return [];
    return this.call("slices", parts);
  }

  async since(by: string, at: number): Promise<StoredRecord[]> {
    return this.call("since", by, at);
  }

  async records(cids: readonly string[]): Promise<StoredRecord[]> {
    if (cids.length === 0) return [];
    return this.call("records", cids);
  }

  async naming(bodies: readonly string[]): Promise<Map<string, string[]>> {
    if (bodies.length === 0) return new Map();
    return this.call("naming", bodies);
  }

  async putRecord(record: StoredRecord): Promise<void> {
    await this.call("putRecord", record);
    this.notifyPeers([record.cid]);
  }

  async putAll(batch: StoredBatch): Promise<void> {
    await this.call("putAll", batch);
    const cids = new Set(batch.records.map((r) => r.cid));
    if (batch.bodies.length > 0 && this.watchChannel) {
      const coveredBodies = new Set(batch.records.map((r) => r.body).filter((b) => b !== ""));
      const extraBodies = batch.bodies.map(([cid]) => cid).filter((cid) => !coveredBodies.has(cid));
      if (extraBodies.length > 0) {
        const named = await this.naming(extraBodies);
        for (const list of named.values()) {
          for (const cid of list) cids.add(cid);
        }
      }
    }
    if (cids.size > 0) {
      this.notifyPeers([...cids]);
    }
  }

  async deleteRecord(cid: string): Promise<void> {
    const prev = this.watchChannel ? await this.record(cid) : undefined;
    await this.call("deleteRecord", cid);
    this.notifyPeers([cid], prev ? [[cid, prev]] : undefined);
  }

  async record(cid: string): Promise<StoredRecord | undefined> {
    return this.call("record", cid);
  }

  async putBody(cid: string, bytes: Uint8Array): Promise<void> {
    await this.call("putBody", cid, bytes);
  }

  async body(cid: string): Promise<Uint8Array | undefined> {
    return this.call("body", cid);
  }

  async getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>> {
    if (cids.length === 0) return new Map();
    return this.call("getBodies", cids);
  }

  async bodiesHeld(cids: readonly string[]): Promise<Set<string>> {
    if (cids.length === 0) return new Set();
    return this.call("bodiesHeld", cids);
  }

  async deleteBody(cid: string): Promise<void> {
    await this.call("deleteBody", cid);
  }

  async putSet(set: StoredSet): Promise<void> {
    await this.call("putSet", set);
  }

  async deleteSet(id: string): Promise<void> {
    await this.call("deleteSet", id);
  }

  watch(changed: (cids: readonly string[], removed?: ReadonlyMap<string, StoredRecord>) => void): () => void {
    const channel = this.watchChannel;
    if (!channel) return () => {};
    const heard = (event: MessageEvent): void => {
      const parsed = parseWatchMessage(event.data);
      if (parsed) changed(parsed.cids, parsed.removed);
    };
    channel.addEventListener("message", heard);
    return () => channel.removeEventListener("message", heard);
  }

  /** Lets this page's worker and the lock go, for a page hidden into the back-forward cache; `pageshow` takes part again. */
  private suspend(): void {
    if (this.isClosed() || this.phase === "suspended") return;
    this.phase = "suspended";
    this.standby?.abort();
    this.standby = undefined;
    void this.stopWorker();
  }

  /** Flushes and closes the worker's VFS before the cross-tab Web Lock is released. */
  private stopWorker(): Promise<void> {
    const worker = this.leaderWorker;
    this.leaderWorker = undefined;
    const releaseLock = this.releaseLeaderLock;
    this.releaseLeaderLock = undefined;
    if (!worker) {
      releaseLock?.();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const prevHandler = worker.onmessage;
      const finish = (): void => {
        worker.terminate();
        for (const [id, waiter] of this.workerPending) {
          this.workerPending.delete(id);
          waiter.reject(new Error("OPFS RecordDb closed"));
        }
        releaseLock?.();
        resolve();
      };
      const safetyTimer = setTimeout(finish, 1_500);
      worker.onmessage = (event: MessageEvent<OpfsWorkerResponse>) => {
        prevHandler?.(event);
        if (event.data?.kind === "closed") {
          clearTimeout(safetyTimer);
          finish();
        }
      };
      try {
        worker.postMessage({ kind: "close" });
      } catch {
        clearTimeout(safetyTimer);
        finish();
      }
    });
  }

  /** Gracefully flushes and closes the Worker VFS before releasing the cross-tab Web Lock. */
  closeAsync(): Promise<void> {
    if (this.closingWorker) return this.closingWorker;
    this.phase = "closed";
    this.standby?.abort();
    this.standby = undefined;
    this.heard?.("failed", "closed");
    this.page?.removeEventListener("pagehide", this.onPageHide);
    this.page?.removeEventListener("pageshow", this.onPageShow);
    this.busChannel?.removeEventListener("message", this.onBusMsg);
    this.busChannel?.close();
    this.watchChannel?.close();
    this.accountChannel?.removeEventListener("message", this.onAccount);
    this.accountChannel?.close();
    for (const [reqId, pending] of this.followerPending) {
      this.followerPending.delete(reqId);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(new Error("OPFS RecordDb closed"));
    }
    this.closingWorker = this.stopWorker();
    return this.closingWorker;
  }

  close(): void {
    void this.closeAsync();
  }
}
