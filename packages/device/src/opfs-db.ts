import { POD_ACCOUNT_CHANNEL } from "@pol/contract/pod";
import { type Cell, cell, type Source } from "@pol/contract/source";
import type { NegentropyItem } from "@pol/zu";
import {
  type OpfsBusMessage,
  type OpfsChannelLike,
  type OpfsDbOp,
  type OpfsWorkerRequest,
  type OpfsWorkerResponse,
  packWatchPayload,
} from "./opfs-rpc.ts";
import {
  type DeltaEnvelope,
  type DeltaSinceResult,
  type HeldBackRelease,
  type MutationReceipt,
  type PagedQuery,
  type PagedRecordDb,
  type PurgeForeignResult,
  parseWatchMessage,
  type SetFilter,
  type Slice,
  type StoredBatch,
  type StoredRecord,
  type StoredSet,
  type UnitSnapshotRow,
} from "./record-db.ts";

export type { OpfsChannelLike };

export interface OpfsWorkerLike {
  postMessage(message: OpfsWorkerRequest): void;
  onmessage: ((event: MessageEvent<OpfsWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface OpfsLockManagerLike {
  request(
    name: string,
    options: { readonly ifAvailable?: boolean; readonly signal?: AbortSignal },
    callback: (lock: object | null) => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

export interface OpfsPageLike {
  readonly hidden?: boolean;
  addEventListener(
    type: "pagehide" | "pageshow" | "freeze" | "resume" | "visibilitychange",
    listener: (event: { readonly persisted?: boolean }) => void,
  ): void;
  removeEventListener(
    type: "pagehide" | "pageshow" | "freeze" | "resume" | "visibilitychange",
    listener: (event: { readonly persisted?: boolean }) => void,
  ): void;
}

export interface MultiTabCoordEnv {
  readonly dbName: string;
  readonly locks: OpfsLockManagerLike | undefined;
  readonly createChannel: (name: string) => OpfsChannelLike | undefined;
  readonly page: OpfsPageLike | undefined;
}

export interface OpfsEnv {
  readonly locks?: OpfsLockManagerLike | undefined;
  readonly createWorker?: (() => OpfsWorkerLike) | undefined;
  readonly createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
  readonly page?: OpfsPageLike | undefined;
  readonly startMs?: number | undefined;
  readonly helloMs?: number | undefined;
  readonly rpcMs?: number | undefined;
  readonly keepIndexedDbDays?: number | undefined;
}

export function mayKeepOpfs(): boolean {
  return (
    typeof Worker === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function" &&
    typeof FileSystemFileHandle !== "undefined"
  );
}

export function browserOpfsPage(): OpfsPageLike | undefined {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
  const doc = typeof document !== "undefined" && typeof document.addEventListener === "function" ? document : undefined;
  const wrappedListeners = new WeakMap<(event: { readonly persisted?: boolean }) => void, EventListener>();
  return {
    get hidden() {
      return doc?.visibilityState === "hidden";
    },
    addEventListener: (type, listener) => {
      if (type === "freeze" || type === "resume" || type === "visibilitychange") {
        let wrapped = wrappedListeners.get(listener);
        if (!wrapped) {
          wrapped = () => listener({});
          wrappedListeners.set(listener, wrapped);
        }
        doc?.addEventListener(type, wrapped);
      } else {
        window.addEventListener(type, listener);
      }
    },
    removeEventListener: (type, listener) => {
      if (type === "freeze" || type === "resume" || type === "visibilitychange") {
        const wrapped = wrappedListeners.get(listener);
        if (wrapped) doc?.removeEventListener(type, wrapped);
      } else {
        window.removeEventListener(type, listener);
      }
    },
  };
}

const DEFAULT_START_MS = 20_000;
const DEFAULT_HELLO_MS = 1_500;
const DEFAULT_RPC_MS = 30_000;
const STOP_WORKER_SAFETY_MS = 5_000;
let nextClientSerial = 1;

class SuspendInterrupt extends Error {
  override name = "SuspendInterrupt";
}

interface RpcOutcome {
  readonly value: unknown;
  readonly receipt?: MutationReceipt | undefined;
  readonly watched?: boolean | undefined;
}

interface PendingRpc {
  readonly op: OpfsDbOp;
  readonly args: readonly unknown[];
  readonly resolve: (outcome: RpcOutcome) => void;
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
  private readonly helloMs: number;
  private readonly rpcMs: number;
  private readonly keepIndexedDbDays: number;
  private readonly leadsCell: Cell<boolean> = cell(false);
  readonly leadsSource: Source<boolean> = this.leadsCell;
  readonly coordEnv: MultiTabCoordEnv;

  private phase: Phase = "electing";
  private lifecycleEpoch = 0;
  private started: Promise<void>;
  private teardown: Promise<void> = Promise.resolve();
  private leaderWorker: OpfsWorkerLike | undefined;
  private abortStarting: ((reason: Error, silent?: boolean) => void) | undefined;
  private workerHandlesBus = false;
  private releaseLeaderLock: (() => void) | undefined;
  private standby: AbortController | undefined;
  private readonly workerPending = new Map<number, PendingRpc>();
  private readonly followerPending = new Map<number, PendingRpc>();
  private lastWriteReceipt: MutationReceipt | undefined;
  private cachedHeldBackKnown = false;
  private cachedHeldBackAt: number | undefined;
  private knownLeader: string | undefined;
  private heard: ((kind: "leader" | "starting" | "failed" | "suspended", message?: string) => void) | undefined;
  private nextReqId = 1;
  private closingWorker: Promise<void> | undefined;
  private readonly onBusMsg: (event: MessageEvent) => void;
  private readonly onPageHide: (event: { readonly persisted?: boolean }) => void;
  private readonly onPageShow: (event: { readonly persisted?: boolean }) => void;
  private readonly onFreeze: () => void;
  private readonly onResume: () => void;
  private readonly onVisibility: () => void;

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
    this.page = env.page ?? browserOpfsPage();
    this.coordEnv = { dbName: name, locks: this.locks, createChannel: makeChannel, page: this.page };
    this.startMs = env.startMs ?? DEFAULT_START_MS;
    this.helloMs = env.helloMs ?? DEFAULT_HELLO_MS;
    this.rpcMs = env.rpcMs ?? DEFAULT_RPC_MS;
    this.keepIndexedDbDays = env.keepIndexedDbDays ?? 30;

    this.onBusMsg = (event: MessageEvent) => this.handleBusMessage(event.data);
    this.busChannel?.addEventListener("message", this.onBusMsg);
    this.onPageHide = (event) => {
      if (event.persisted === true) this.suspend();
      else this.close();
    };
    this.onPageShow = (event) => {
      if (event.persisted === true) this.resumeFromSuspend();
    };
    this.onFreeze = () => {
      this.suspend();
    };
    this.onResume = () => {
      this.resumeFromSuspend();
    };
    this.onVisibility = () => {
      if (this.isClosed()) return;
      if (this.page?.hidden === true) {
        this.suspend();
        return;
      }
      this.resumeFromSuspend();
    };
    this.page?.addEventListener("pagehide", this.onPageHide);
    this.page?.addEventListener("pageshow", this.onPageShow);
    this.page?.addEventListener("freeze", this.onFreeze);
    this.page?.addEventListener("resume", this.onResume);
    this.page?.addEventListener("visibilitychange", this.onVisibility);

    this.started = this.elect(this.lifecycleEpoch);
    this.started.catch(() => undefined);
  }

  private resumeFromSuspend(): void {
    if (this.phase !== "suspended") return;
    const epoch = ++this.lifecycleEpoch;
    this.started = this.elect(epoch);
    this.started.catch(() => undefined);
  }

  ready(): Promise<void> {
    return this.started;
  }

  leads(): boolean {
    return this.leaderWorker !== undefined;
  }

  private staleEpoch(epoch: number): boolean {
    return this.isClosed() || this.isSuspended() || epoch !== this.lifecycleEpoch;
  }

  private async elect(epoch: number): Promise<void> {
    this.phase = "electing";
    this.knownLeader = undefined;
    await this.teardown;
    if (this.staleEpoch(epoch)) return;
    if (!this.locks) {
      try {
        await this.startLeaderWorker(epoch);
      } catch (err) {
        if (err instanceof SuspendInterrupt || this.isSuspended() || epoch !== this.lifecycleEpoch) return;
        throw err;
      }
      return;
    }
    const outcome = await new Promise<"leader" | "busy" | "suspended">((resolve, reject) => {
      void this.locks
        ?.request(`pol-opfs-lock:${this.name}`, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve("busy");
            return undefined;
          }
          if (this.staleEpoch(epoch)) {
            resolve("suspended");
            return undefined;
          }
          return new Promise<void>((release) => {
            this.releaseLeaderLock = release;
            this.startLeaderWorker(epoch).then(
              () => resolve("leader"),
              (err: unknown) => {
                if (this.releaseLeaderLock === release) this.releaseLeaderLock = undefined;
                release();
                if (err instanceof SuspendInterrupt || this.isSuspended() || epoch !== this.lifecycleEpoch) {
                  resolve("suspended");
                  return;
                }
                reject(err instanceof Error ? err : new Error(String(err)));
              },
            );
          });
        })
        .catch(reject);
    });
    if (outcome === "leader" || outcome === "suspended") return;
    if (this.isClosed()) throw new Error("OPFS RecordDb is closed");
    if (this.staleEpoch(epoch)) return;
    this.phase = "follower";
    this.queueStandbyPromotion(epoch);
    await this.awaitLeader(epoch);
  }

  private awaitLeader(epoch: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.staleEpoch(epoch)) {
        resolve();
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (err?: Error): void => {
        if (timer !== undefined) clearTimeout(timer);
        this.heard = undefined;
        if (err) reject(err);
        else resolve();
      };
      const arm = (ms: number): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          if (this.isSuspended() || epoch !== this.lifecycleEpoch) finish();
          else finish(new Error("no OPFS leader answered"));
        }, ms);
      };
      this.heard = (kind, message) => {
        if (kind === "leader" || kind === "suspended") finish();
        else if (kind === "starting") arm(this.startMs);
        else finish(new Error(`the OPFS leader could not open: ${message ?? ""}`));
      };
      arm(Math.min(this.startMs, this.helloMs));
      const hello: OpfsBusMessage = { kind: "hello", clientId: this.clientId };
      this.busChannel?.postMessage(hello);
    });
  }

  private queueStandbyPromotion(epoch: number): void {
    if (!this.locks || this.staleEpoch(epoch)) return;
    const standby = new AbortController();
    this.standby = standby;
    void this.locks
      .request(`pol-opfs-lock:${this.name}`, { signal: standby.signal }, (lock) => {
        if (!lock || standby.signal.aborted || this.staleEpoch(epoch)) return undefined;
        this.heard?.("starting");
        this.busChannel?.postMessage({ kind: "starting" } satisfies OpfsBusMessage);
        return new Promise<void>((release) => {
          this.releaseLeaderLock = release;
          this.startLeaderWorker(epoch).then(
            () => {
              this.heard?.("leader");
            },
            (err: unknown) => {
              if (this.releaseLeaderLock === release) this.releaseLeaderLock = undefined;
              release();
              if (err instanceof SuspendInterrupt || this.staleEpoch(epoch)) return;
              if (this.heard) {
                this.heard("failed", err instanceof Error ? err.message : String(err));
                return;
              }
              if (this.phase === "follower") {
                setTimeout(() => this.queueStandbyPromotion(epoch), 1_000);
              }
            },
          );
        });
      })
      .catch(() => {});
  }

  private startLeaderWorker(epoch: number): Promise<void> {
    if (this.isClosed()) return Promise.reject(new Error("OPFS RecordDb is closed"));
    if (this.isSuspended() || epoch !== this.lifecycleEpoch) return Promise.reject(new SuspendInterrupt());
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
      const fail = (err: Error, silent = false): void => {
        if (settled) return;
        settled = true;
        if (this.abortStarting === fail) this.abortStarting = undefined;
        if (timer !== undefined) clearTimeout(timer);
        worker.terminate();
        if (!silent && !this.isClosed() && !this.isSuspended()) {
          const message: OpfsBusMessage = { kind: "failed", message: err.message };
          this.busChannel?.postMessage(message);
        }
        reject(err);
      };
      this.abortStarting = fail;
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
            if (!this.isClosed() && !this.isSuspended()) {
              const starting: OpfsBusMessage = { kind: "starting" };
              this.busChannel?.postMessage(starting);
            }
          }
          return;
        }
        if (msg.kind === "ready") {
          if (settled) return;
          settled = true;
          if (this.abortStarting === fail) this.abortStarting = undefined;
          if (timer !== undefined) clearTimeout(timer);
          if (this.isClosed()) {
            worker.terminate();
            reject(new Error("OPFS RecordDb is closed"));
            return;
          }
          if (this.isSuspended() || epoch !== this.lifecycleEpoch) {
            worker.terminate();
            reject(new SuspendInterrupt());
            return;
          }
          this.leaderWorker = worker;
          this.workerHandlesBus = msg.workerBus === true;
          this.phase = "leader";
          this.cachedHeldBackKnown = false;
          this.leadsCell.set(true);
          for (const [reqId, pending] of this.followerPending) {
            this.followerPending.delete(reqId);
            if (pending.timer !== undefined) clearTimeout(pending.timer);
            this.callWorkerWithReceipt(pending.op, pending.args).then(pending.resolve, pending.reject);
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
          if (msg.ok) waiter.resolve({ value: msg.value, receipt: msg.receipt, watched: msg.watched });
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

  private lostWorker(err: Error): void {
    const worker = this.leaderWorker;
    this.leaderWorker = undefined;
    this.workerHandlesBus = false;
    this.cachedHeldBackKnown = false;
    this.leadsCell.set(false);
    worker?.terminate();
    for (const [id, waiter] of this.workerPending) {
      this.workerPending.delete(id);
      waiter.reject(err);
    }
    const release = this.releaseLeaderLock;
    this.releaseLeaderLock = undefined;
    release?.();
    if (this.isClosed() || this.isSuspended()) return;
    this.phase = "follower";
    this.queueStandbyPromotion(this.lifecycleEpoch);
  }

  private handleBusMessage(raw: unknown): void {
    if (this.isClosed() || raw === null || typeof raw !== "object") return;
    const msg = raw as Partial<OpfsBusMessage> & { kind?: unknown };

    if (msg.kind === "hello") {
      if (this.leaderWorker) {
        if (this.page?.hidden === true) {
          this.busChannel?.postMessage({ kind: "starting" } satisfies OpfsBusMessage);
          this.suspend();
          return;
        }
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
      this.cachedHeldBackKnown = false;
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
      if (
        !this.leaderWorker ||
        this.workerHandlesBus ||
        typeof msg.clientId !== "string" ||
        typeof msg.reqId !== "number" ||
        typeof msg.op !== "string"
      ) {
        return;
      }
      const { clientId, reqId, op } = msg;
      const args = Array.isArray(msg.args) ? msg.args : [];
      void this.callWorkerWithReceipt(op, args).then(
        ({ value, receipt, watched }) => {
          const reply: OpfsBusMessage = {
            kind: "follower-res",
            clientId,
            reqId,
            ok: true,
            value,
            ...(receipt === undefined ? {} : { receipt }),
            ...(watched ? { watched: true } : {}),
          };
          this.busChannel?.postMessage(reply);
        },
        (err: unknown) => {
          if (err instanceof SuspendInterrupt || !this.leaderWorker || this.isClosed() || this.isSuspended()) return;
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
        pending.resolve({ value: msg.value, receipt: msg.receipt, watched: msg.watched });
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

  private callWorkerWithReceipt(op: OpfsDbOp, args: readonly unknown[]): Promise<RpcOutcome> {
    const worker = this.leaderWorker;
    if (!worker) return Promise.reject(new SuspendInterrupt());
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      this.workerPending.set(id, { op, args, resolve, reject });
      worker.postMessage({ kind: "rpc", id, op, args, clientId: this.clientId });
    });
  }

  private callLeaderOverBusWithReceipt(op: OpfsDbOp, args: readonly unknown[]): Promise<RpcOutcome> {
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

  private async callWithReceipt<T>(
    op: OpfsDbOp,
    ...args: unknown[]
  ): Promise<{ readonly value: T; readonly receipt?: MutationReceipt; readonly watched?: boolean }> {
    for (;;) {
      await this.started;
      if (this.isClosed()) throw new Error("OPFS RecordDb is closed");
      if (this.phase === "suspended") {
        await this.whenShown();
        continue;
      }
      if (this.phase === "electing") {
        await this.started;
        continue;
      }
      try {
        const outcome = this.leaderWorker ? await this.callWorkerWithReceipt(op, args) : await this.callLeaderOverBusWithReceipt(op, args);
        return {
          value: outcome.value as T,
          ...(outcome.receipt === undefined ? {} : { receipt: outcome.receipt }),
          ...(outcome.watched ? { watched: true } : {}),
        };
      } catch (err) {
        if (err instanceof SuspendInterrupt && !this.isClosed()) continue;
        throw err;
      }
    }
  }

  private async call<T>(op: OpfsDbOp, ...args: unknown[]): Promise<T> {
    return (await this.callWithReceipt<T>(op, ...args)).value;
  }

  private whenShown(): Promise<void> {
    if (this.phase !== "suspended")
      return this.started.then(
        () => undefined,
        () => undefined,
      );
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.page?.removeEventListener("pageshow", shown);
        this.page?.removeEventListener("resume", resumed);
        this.page?.removeEventListener("visibilitychange", visible);
        void this.started.then(resolve, resolve);
      };
      const shown = (event: { readonly persisted?: boolean }): void => {
        if (event.persisted !== true) return;
        done();
      };
      const resumed = (): void => {
        done();
      };
      const visible = (): void => {
        if (this.page?.hidden === true) return;
        done();
      };
      this.page?.addEventListener("pageshow", shown);
      this.page?.addEventListener("resume", resumed);
      this.page?.addEventListener("visibilitychange", visible);
    });
  }

  private isClosed(): boolean {
    return this.phase === "closed";
  }

  private isSuspended(): boolean {
    return this.phase === "suspended";
  }

  private broadcastDelta(
    receipt: MutationReceipt | undefined,
    watched: boolean | undefined,
    cids: readonly string[],
    inlineRecords?: readonly StoredRecord[],
    inlineBodies?: readonly (readonly [cid: string, bytes: Uint8Array])[],
    removed?: readonly (readonly [cid: string, record: StoredRecord])[],
  ): void {
    if (receipt) {
      this.lastWriteReceipt = receipt;
      this.cachedHeldBackKnown = true;
      this.cachedHeldBackAt = receipt.nextHeldBackAt;
    }
    if (watched === true || cids.length === 0 || !this.watchChannel) return;
    const payload = packWatchPayload(receipt, cids, inlineRecords, inlineBodies, removed);
    if (payload !== undefined) this.watchChannel.postMessage(payload);
  }

  lastReceipt(): MutationReceipt | undefined {
    const receipt = this.lastWriteReceipt;
    this.lastWriteReceipt = undefined;
    return receipt;
  }

  async open(): Promise<{
    ids: string[];
    sets: StoredSet[];
    waiting: StoredRecord[];
    dbEpoch?: string;
    seq?: number;
    nextHeldBackAt?: number | undefined;
  }> {
    const opened = await this.call<{
      ids: string[];
      sets: StoredSet[];
      waiting: StoredRecord[];
      dbEpoch?: string;
      seq?: number;
      nextHeldBackAt?: number | undefined;
    }>("open");
    if ("nextHeldBackAt" in opened) {
      this.cachedHeldBackKnown = true;
      this.cachedHeldBackAt = opened.nextHeldBackAt;
    }
    return opened;
  }

  async deltaSince(fromSeq: number): Promise<DeltaSinceResult> {
    const res = await this.call<DeltaSinceResult>("deltaSince", fromSeq);
    this.cachedHeldBackKnown = true;
    this.cachedHeldBackAt = res.nextHeldBackAt;
    return res;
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

  async nextHeldBackReleaseAt(): Promise<number | undefined> {
    if (this.cachedHeldBackKnown) return this.cachedHeldBackAt;
    const next = await this.call<number | undefined>("nextHeldBackReleaseAt");
    this.cachedHeldBackKnown = true;
    this.cachedHeldBackAt = next;
    return next;
  }

  async releaseHeldBack(nowMs: number): Promise<HeldBackRelease> {
    const { value: res, receipt, watched } = await this.callWithReceipt<HeldBackRelease>("releaseHeldBack", nowMs);
    this.cachedHeldBackKnown = true;
    this.cachedHeldBackAt = res.nextReleaseAt;
    if (res.released.length > 0) {
      this.broadcastDelta(
        receipt,
        watched,
        res.released.map((r) => r.cid),
        res.released,
      );
    }
    return res;
  }

  async purgeForeign(cityDid: string, keepAuthorDid: string, nowMs?: number): Promise<PurgeForeignResult> {
    const { value: res, receipt, watched } = await this.callWithReceipt<PurgeForeignResult>("purgeForeign", cityDid, keepAuthorDid, nowMs);
    if (res.removed.length > 0) {
      this.broadcastDelta(
        receipt,
        watched,
        res.removed.map((r) => r.cid),
        undefined,
        undefined,
        res.removed.map((r) => [r.cid, r] as const),
      );
    }
    return res;
  }

  async forgetSets(
    idle: readonly SetFilter[],
    kept: readonly SetFilter[],
    keepAuthorDid: string,
    nowMs?: number,
  ): Promise<PurgeForeignResult> {
    const { value: res, receipt, watched } = await this.callWithReceipt<PurgeForeignResult>("forgetSets", idle, kept, keepAuthorDid, nowMs);
    if (res.removed.length > 0) {
      this.broadcastDelta(
        receipt,
        watched,
        res.removed.map((r) => r.cid),
        undefined,
        undefined,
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

  async putRecord(record: StoredRecord, nowMs?: number): Promise<void> {
    const { receipt, watched } = await this.callWithReceipt<void>("putRecord", record, nowMs);
    this.broadcastDelta(receipt, watched, [record.cid], [record]);
  }

  async putAll(batch: StoredBatch, nowMs?: number): Promise<void> {
    const { receipt, watched } = await this.callWithReceipt<void>("putAll", batch, nowMs);
    const allRecords = receipt?.extraRecords ? [...batch.records, ...receipt.extraRecords] : batch.records;
    const cids = new Set(allRecords.map((r) => r.cid));
    if (cids.size === 0 && batch.bodies.length > 0 && !receipt && watched !== true && this.watchChannel) {
      const named = await this.naming(batch.bodies.map(([cid]) => cid));
      for (const list of named.values()) {
        for (const cid of list) cids.add(cid);
      }
    }
    this.broadcastDelta(receipt, watched, [...cids], allRecords, batch.bodies);
  }

  async deleteRecord(cid: string, nowMs?: number): Promise<void> {
    const { receipt, watched } = await this.callWithReceipt<void>("deleteRecord", cid, nowMs);
    this.broadcastDelta(receipt, watched, [cid], undefined, undefined, receipt?.removed);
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

  async listSets(): Promise<StoredSet[]> {
    return this.call("listSets");
  }

  async getUnitSnapshot(unitId: string): Promise<UnitSnapshotRow | undefined> {
    return this.call("getUnitSnapshot", unitId);
  }

  async putUnitSnapshot(row: UnitSnapshotRow): Promise<boolean> {
    return this.call("putUnitSnapshot", row);
  }

  async deleteUnitSnapshot(unitId: string): Promise<void> {
    await this.call("deleteUnitSnapshot", unitId);
  }

  async recoverViews(): Promise<void> {
    await this.call("recoverViews");
  }

  watch(changed: (cids: readonly string[], removed?: ReadonlyMap<string, StoredRecord>, delta?: DeltaEnvelope) => void): () => void {
    const channel = this.watchChannel;
    if (!channel) return () => {};
    const heard = (event: MessageEvent): void => {
      const raw: unknown = event.data;
      if (raw !== null && typeof raw === "object" && (raw as { origin?: unknown }).origin === this.clientId) return;
      const parsed = parseWatchMessage(raw);
      if (!parsed) return;
      if (parsed.delta) {
        this.cachedHeldBackKnown = true;
        this.cachedHeldBackAt = parsed.delta.nextHeldBackAt;
      }
      changed(parsed.cids, parsed.removed, parsed.delta);
    };
    channel.addEventListener("message", heard);
    return () => channel.removeEventListener("message", heard);
  }

  private suspend(): void {
    if (this.isClosed() || this.phase === "suspended") return;
    this.lifecycleEpoch += 1;
    this.phase = "suspended";
    this.cachedHeldBackKnown = false;
    this.leadsCell.set(false);
    this.standby?.abort();
    this.standby = undefined;
    this.heard?.("suspended");
    this.teardown = this.teardown.then(() => this.stopWorker("suspend"));
  }

  private stopWorker(mode: "suspend" | "close"): Promise<void> {
    const abort = this.abortStarting;
    this.abortStarting = undefined;
    if (abort) {
      if (mode === "suspend") abort(new SuspendInterrupt(), true);
      else abort(new Error("OPFS RecordDb closed"), false);
    }
    const worker = this.leaderWorker;
    this.leaderWorker = undefined;
    this.workerHandlesBus = false;
    this.leadsCell.set(false);
    const releaseLock = this.releaseLeaderLock;
    this.releaseLeaderLock = undefined;
    if (!worker) {
      releaseLock?.();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      const prevHandler = worker.onmessage;
      const finish = (): void => {
        if (done) return;
        done = true;
        worker.terminate();
        const reason = mode === "suspend" ? new SuspendInterrupt() : new Error("OPFS RecordDb closed");
        for (const [id, waiter] of this.workerPending) {
          this.workerPending.delete(id);
          waiter.reject(reason);
        }
        releaseLock?.();
        resolve();
      };
      const safetyTimer = setTimeout(finish, STOP_WORKER_SAFETY_MS);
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

  closeAsync(): Promise<void> {
    if (this.closingWorker) return this.closingWorker;
    this.lifecycleEpoch += 1;
    this.phase = "closed";
    this.cachedHeldBackKnown = false;
    this.leadsCell.set(false);
    this.standby?.abort();
    this.standby = undefined;
    this.heard?.("failed", "closed");
    this.page?.removeEventListener("pagehide", this.onPageHide);
    this.page?.removeEventListener("pageshow", this.onPageShow);
    this.page?.removeEventListener("freeze", this.onFreeze);
    this.page?.removeEventListener("resume", this.onResume);
    this.page?.removeEventListener("visibilitychange", this.onVisibility);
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
    this.teardown = this.teardown.then(() => this.stopWorker("close"));
    this.closingWorker = this.teardown;
    return this.closingWorker;
  }

  close(): void {
    void this.closeAsync();
  }
}
