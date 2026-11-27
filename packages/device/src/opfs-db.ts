// Browser OPFS WASM SQLite `PagedRecordDb` (`OpfsRecordDb`) with multi-tab
// Web Locks Leader election, `BroadcastChannel` Follower RPC forwarding,
// automatic Leader failover on tab close / `pagehide`, and `store/batch` watch notifications.

import type { NegentropyItem } from "@pol/zu";
import type { OpfsBusMessage, OpfsDbOp, OpfsWorkerRequest, OpfsWorkerResponse } from "./opfs-rpc.ts";
import {
  type PagedQuery,
  type PagedRecordDb,
  type PurgeForeignResult,
  parseWatchMessage,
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

export interface OpfsEnv {
  readonly locks?: OpfsLockManagerLike | undefined;
  readonly createWorker?: (() => OpfsWorkerLike) | undefined;
  readonly createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
  readonly followerTimeoutMs?: number | undefined;
}

export function hasOpfsRecordDbSupport(): boolean {
  return (
    typeof Worker === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function" &&
    typeof FileSystemFileHandle !== "undefined" &&
    "createSyncAccessHandle" in FileSystemFileHandle.prototype
  );
}

const DEFAULT_FOLLOWER_TIMEOUT_MS = 2_000;
const MAX_FOLLOWER_RETRIES = 6;
let nextClientSerial = 1;

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  timer?: ReturnType<typeof setTimeout> | undefined;
}

export class OpfsRecordDb implements PagedRecordDb {
  readonly paged = true as const;

  private readonly name: string;
  private readonly clientId: string;
  private readonly locks: OpfsLockManagerLike | undefined;
  private readonly makeWorker: () => OpfsWorkerLike;
  private readonly busChannel: OpfsChannelLike | undefined;
  private readonly watchChannel: OpfsChannelLike | undefined;
  private readonly followerTimeoutMs: number;

  private readonly startup: Promise<void>;
  private leaderWorker: OpfsWorkerLike | undefined;
  private releaseLeaderLock: (() => void) | undefined;
  private readonly standbyAbort = new AbortController();
  private readonly workerPending = new Map<number, PendingRpc>();
  private readonly followerPending = new Map<number, PendingRpc>();
  private nextReqId = 1;
  private closed = false;
  private closingWorker: Promise<void> | undefined;
  private readonly onPageHide: (() => void) | undefined;
  private readonly onBusMsg: (event: MessageEvent) => void;

  constructor(name: string, env: OpfsEnv = {}) {
    this.name = name;
    this.clientId = `tab-${nextClientSerial++}-${Math.random().toString(36).slice(2, 10)}`;
    this.locks = env.locks ?? (typeof navigator !== "undefined" ? navigator.locks : undefined);
    this.makeWorker = env.createWorker ?? (() => new Worker(new URL("./record-db.worker.ts", import.meta.url), { type: "module" }));
    const makeChannel =
      env.createChannel ?? ((chName: string) => (typeof BroadcastChannel === "function" ? new BroadcastChannel(chName) : undefined));
    this.busChannel = makeChannel(`pol-opfs-bus:${name}`);
    this.watchChannel = makeChannel(`pol-records:${name}`);
    this.followerTimeoutMs = env.followerTimeoutMs ?? DEFAULT_FOLLOWER_TIMEOUT_MS;

    this.onBusMsg = (event: MessageEvent) => {
      this.handleBusMessage(event.data);
    };
    this.busChannel?.addEventListener("message", this.onBusMsg);

    if (typeof globalThis.addEventListener === "function") {
      this.onPageHide = () => {
        this.close();
      };
      globalThis.addEventListener("pagehide", this.onPageHide);
    }

    this.startup = this.electInitialRole();
  }

  private async electInitialRole(): Promise<void> {
    if (!this.locks) {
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

    if (acquired || this.closed) return;

    // Another tab currently holds the OPFS SyncAccessHandle lock: queue for automatic promotion on its exit.
    this.queueStandbyPromotion();
  }

  private queueStandbyPromotion(): void {
    if (!this.locks || this.closed) return;
    void this.locks
      .request(`pol-opfs-lock:${this.name}`, { signal: this.standbyAbort.signal }, (lock) => {
        if (!lock || this.closed) return undefined;
        return new Promise<void>((release) => {
          this.releaseLeaderLock = release;
          void this.startLeaderWorker().catch(() => {
            this.releaseLeaderLock = undefined;
            release();
          });
        });
      })
      .catch(() => {
        // Aborted when this Follower tab closes before ever needing promotion.
      });
  }

  private startLeaderWorker(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("OPFS RecordDb is closed"));
    if (this.leaderWorker) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      const worker = this.makeWorker();
      let settled = false;

      worker.onmessage = (event: MessageEvent<OpfsWorkerResponse>) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.kind === "ready") {
          settled = true;
          this.leaderWorker = worker;
          resolve();
          return;
        }
        if (msg.kind === "init-error") {
          settled = true;
          worker.terminate();
          reject(new Error(`OPFS SQLite init failed: ${msg.message}`));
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
          settled = true;
          reject(err);
        }
        for (const [id, waiter] of this.workerPending) {
          this.workerPending.delete(id);
          waiter.reject(err);
        }
      };

      worker.postMessage({ kind: "init", dbName: this.name });
    });
  }

  private handleBusMessage(raw: unknown): void {
    if (this.closed || raw === null || typeof raw !== "object") return;
    const msg = raw as Partial<OpfsBusMessage>;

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

  private callWorker(op: OpfsDbOp, args: readonly unknown[]): Promise<unknown> {
    const worker = this.leaderWorker;
    if (!worker) return Promise.reject(new Error("Leader Worker is not active"));
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      this.workerPending.set(id, { resolve, reject });
      worker.postMessage({ kind: "rpc", id, op, args });
    });
  }

  private callLeaderOverBus(op: OpfsDbOp, args: readonly unknown[]): Promise<unknown> {
    const bus = this.busChannel;
    if (!bus) return Promise.reject(new Error("BroadcastChannel is required to coordinate multi-tab OPFS access"));
    const reqId = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.followerPending.delete(reqId);
        reject(new Error("OPFS Leader RPC timed out during failover"));
      }, this.followerTimeoutMs);
      this.followerPending.set(reqId, { resolve, reject, timer });
      const req: OpfsBusMessage = { kind: "follower-req", clientId: this.clientId, reqId, op, args };
      bus.postMessage(req);
    });
  }

  private async call<T>(op: OpfsDbOp, ...args: unknown[]): Promise<T> {
    await this.startup;
    for (let attempt = 0; attempt <= MAX_FOLLOWER_RETRIES; attempt++) {
      if (this.closed) throw new Error("OPFS RecordDb is closed");
      if (this.leaderWorker) {
        return (await this.callWorker(op, args)) as T;
      }
      try {
        return (await this.callLeaderOverBus(op, args)) as T;
      } catch (err) {
        if (this.closed || attempt === MAX_FOLLOWER_RETRIES) throw err;
        // Brief yield so standby Web Lock promotion can complete when the previous Leader tab closed.
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    throw new Error("OPFS RecordDb RPC exhausted retries");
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

  /** Gracefully flushes and closes the Worker VFS before releasing the cross-tab Web Lock. */
  closeAsync(): Promise<void> {
    if (this.closingWorker) return this.closingWorker;
    this.closed = true;
    this.standbyAbort.abort();

    if (this.onPageHide && typeof globalThis.removeEventListener === "function") {
      globalThis.removeEventListener("pagehide", this.onPageHide);
    }
    this.busChannel?.removeEventListener("message", this.onBusMsg);
    this.busChannel?.close();
    this.watchChannel?.close();

    for (const [reqId, pending] of this.followerPending) {
      this.followerPending.delete(reqId);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(new Error("OPFS RecordDb closed"));
    }

    const worker = this.leaderWorker;
    this.leaderWorker = undefined;
    const releaseLock = this.releaseLeaderLock;
    this.releaseLeaderLock = undefined;

    if (!worker) {
      releaseLock?.();
      this.closingWorker = Promise.resolve();
      return this.closingWorker;
    }

    this.closingWorker = new Promise<void>((resolve) => {
      const prevHandler = worker.onmessage;
      const finish = (): void => {
        worker.terminate();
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
    return this.closingWorker;
  }

  close(): void {
    void this.closeAsync();
  }
}
