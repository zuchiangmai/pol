import { type KeyringKv, mergeHeld, normalizeHeld } from "@pol/contract/identity";
import { onPodAccountPurge, POD_ACCOUNT_CHANNEL } from "@pol/contract/pod";
import { equalBytes } from "@pol/zu";
import { browserOpfsPage, mayKeepOpfs, type OpfsChannelLike, type OpfsLockManagerLike, type OpfsPageLike } from "./opfs-db.ts";
import { OpfsUnsupported } from "./opfs-serve.ts";
import {
  type AuxInit,
  type AuxOp,
  accountOwnerOfDb,
  belongsToAccount,
  collectAuxTransfers,
  decodeForLegacyIdb,
  dirtyFlagsEqual,
  encodeLegacyKeyringValue,
  executeAuxRpc,
  extractDirtyKeyringDelta,
  IDB_DIRTY_KEY,
  idbKeyringName,
  isDirtyKeyLog,
  isKeyringDirtyFlag,
  KEYRING_DB,
  LEGACY_KEYRING_IDB,
  moveAuxIndexedDb,
  normalizeIdbKeyringEntries,
  openExistingIdb,
  recordDirtyKeyOps,
  rewriteIdbKeysStore,
  type SqliteAuxStore,
} from "./sqlite-aux.ts";
import { isPermanentOpfsError } from "./wasm-sqlite.ts";

export type AuxWorkerRequest =
  | { readonly kind: "init"; readonly init: AuxInit }
  | {
      readonly kind: "rpc";
      readonly id: number;
      readonly op: AuxOp;
      readonly args: readonly unknown[];
      readonly clientId?: string | undefined;
    }
  | { readonly kind: "close" };

/** Message sent from the auxiliary OPFS SQLite Worker back to the main thread. */
export type AuxWorkerResponse =
  | { readonly kind: "progress"; readonly copied: number }
  | { readonly kind: "ready"; readonly copied: number; readonly workerBus?: boolean | undefined }
  | { readonly kind: "init-error"; readonly reason: "unsupported" | "failed"; readonly message: string }
  | { readonly kind: "reply"; readonly id: number; readonly ok: true; readonly value: unknown; readonly watched?: boolean | undefined }
  | { readonly kind: "reply"; readonly id: number; readonly ok: false; readonly message: string }
  | { readonly kind: "closed" };

export type AuxBusMessage =
  | {
      readonly kind: "follower-req";
      readonly clientId: string;
      readonly reqId: number;
      readonly op: AuxOp;
      readonly args: readonly unknown[];
    }
  | {
      readonly kind: "follower-res";
      readonly clientId: string;
      readonly reqId: number;
      readonly ok: true;
      readonly value: unknown;
      readonly watched?: boolean | undefined;
    }
  | {
      readonly kind: "follower-res";
      readonly clientId: string;
      readonly reqId: number;
      readonly ok: false;
      readonly message: string;
    }
  | { readonly kind: "hello"; readonly clientId: string }
  | { readonly kind: "leader"; readonly leaderId: string }
  | { readonly kind: "starting" }
  | { readonly kind: "failed"; readonly message: string };

export interface AuxWorkerLike {
  postMessage(message: AuxWorkerRequest): void;
  onmessage: ((event: MessageEvent<AuxWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface AuxWorkerScopeLike {
  postMessage(message: AuxWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<AuxWorkerRequest>) => void) | null;
}

export interface OpenedAuxStore {
  readonly store: SqliteAuxStore;
  release(): void;
}

export interface ServeAuxDeps {
  open(init: AuxInit): Promise<OpenedAuxStore>;
  idb(): IDBFactory | undefined;
  now(): number;
  createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
}

const errorMessageOf = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

function emitAuxWatch(
  watchChannel: OpfsChannelLike | undefined,
  kind: AuxInit["kind"],
  op: AuxOp,
  args: readonly unknown[],
  value: unknown,
  origin?: string,
): boolean {
  if (!watchChannel) return false;
  if (kind === "files") {
    if (op === "files.put" || op === "files.update") {
      const cid = (args[0] as { cid?: unknown } | null)?.cid;
      if (typeof cid === "string") {
        watchChannel.postMessage({ cid, ...(origin ? { origin } : {}) });
        return true;
      }
      return false;
    }
    if (op === "files.remove") {
      if (typeof args[0] === "string") {
        watchChannel.postMessage({ cid: args[0], ...(origin ? { origin } : {}) });
        return true;
      }
      return false;
    }
    if (op === "files.clear" || op === "files.reconcile") {
      if (Array.isArray(value)) {
        for (const cid of value) {
          if (typeof cid === "string") watchChannel.postMessage({ cid, ...(origin ? { origin } : {}) });
        }
        return true;
      }
      return false;
    }
    return false;
  }
  if (kind === "data") {
    if (op === "data.put" || op === "data.remove" || op === "data.replace" || op === "data.batch") {
      watchChannel.postMessage({ kind: "changed", ...(origin ? { origin } : {}) });
      return true;
    }
  }
  return false;
}

export function serveAux(scope: AuxWorkerScopeLike, deps: ServeAuxDeps): void {
  let opened: OpenedAuxStore | undefined;
  let activeKind: AuxInit["kind"] | undefined;
  let busChannel: OpfsChannelLike | undefined;
  let watchChannel: OpfsChannelLike | undefined;
  let onBusMsg: ((event: MessageEvent) => void) | undefined;
  let started = false;
  let queue: Promise<void> = Promise.resolve();
  const post = (msg: AuxWorkerResponse, transfer?: Transferable[]): void => scope.postMessage(msg, transfer);

  const release = (): void => {
    if (busChannel && onBusMsg) busChannel.removeEventListener("message", onBusMsg);
    onBusMsg = undefined;
    try {
      busChannel?.close();
    } catch {}
    busChannel = undefined;
    try {
      watchChannel?.close();
    } catch {}
    watchChannel = undefined;
    const was = opened;
    opened = undefined;
    try {
      was?.release();
    } catch {}
  };

  const handleFollowerBus = (raw: unknown): void => {
    if (raw === null || typeof raw !== "object") return;
    const msg = raw as Partial<AuxBusMessage> & { kind?: unknown };
    if (msg.kind !== "follower-req") return;
    if (typeof msg.clientId !== "string" || typeof msg.reqId !== "number" || typeof msg.op !== "string") return;
    const { clientId, reqId, op } = msg;
    const args = Array.isArray(msg.args) ? msg.args : [];
    queue = queue.then(async () => {
      const store = opened?.store;
      const channel = busChannel;
      if (!store || !channel) return;
      try {
        const value = await executeAuxRpc(store, op, args);
        const watched = activeKind ? emitAuxWatch(watchChannel, activeKind, op, args, value, clientId) : false;
        const reply: AuxBusMessage = {
          kind: "follower-res",
          clientId,
          reqId,
          ok: true,
          value,
          ...(watched ? { watched: true } : {}),
        };
        channel.postMessage(reply);
      } catch (err) {
        const reply: AuxBusMessage = { kind: "follower-res", clientId, reqId, ok: false, message: errorMessageOf(err) };
        channel.postMessage(reply);
      }
    });
  };

  const start = async (init: AuxInit): Promise<void> => {
    if (started) return;
    started = true;
    let have: OpenedAuxStore | undefined;
    try {
      have = await deps.open(init);
      const copied = await moveAuxIndexedDb(have.store, init, {
        idb: deps.idb(),
        now: deps.now(),
        progress: (n) => post({ kind: "progress", copied: n }),
      });
      opened = have;
      activeKind = init.kind;
      const channel = deps.createChannel?.(`pol-opfs-bus:${init.dbName}`);
      if (channel) {
        onBusMsg = (ev: MessageEvent) => handleFollowerBus(ev.data);
        channel.addEventListener("message", onBusMsg);
        busChannel = channel;
      }
      if (init.kind === "files") watchChannel = deps.createChannel?.(`pol-files:${init.dbName}`);
      else if (init.kind === "data") watchChannel = deps.createChannel?.(`pol-data-watch:${init.dbName}`);
      post({ kind: "ready", copied, ...(busChannel ? { workerBus: true } : {}) });
    } catch (err) {
      try {
        have?.release();
      } catch {}
      post({ kind: "init-error", reason: err instanceof OpfsUnsupported ? "unsupported" : "failed", message: errorMessageOf(err) });
    }
  };

  scope.onmessage = (event: MessageEvent<AuxWorkerRequest>) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "init") {
      const init = msg.init;
      queue = queue.then(() => start(init));
      return;
    }
    if (msg.kind === "close") {
      queue = queue.then(() => {
        release();
        post({ kind: "closed" });
      });
      return;
    }
    if (msg.kind === "rpc") {
      queue = queue.then(async () => {
        const store = opened?.store;
        if (!store) {
          post({ kind: "reply", id: msg.id, ok: false, message: "OPFS SQLite Worker is not ready" });
          return;
        }
        try {
          const value = await executeAuxRpc(store, msg.op, msg.args);
          const watched = activeKind ? emitAuxWatch(watchChannel, activeKind, msg.op, msg.args, value, msg.clientId) : false;
          post({ kind: "reply", id: msg.id, ok: true, value, ...(watched ? { watched: true } : {}) }, collectAuxTransfers(value));
        } catch (err) {
          post({ kind: "reply", id: msg.id, ok: false, message: errorMessageOf(err) });
        }
      });
    }
  };
}

export interface OpfsAuxEnv {
  readonly locks?: OpfsLockManagerLike | undefined;
  readonly createWorker?: (() => AuxWorkerLike) | undefined;
  readonly createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
  readonly page?: OpfsPageLike | undefined;
  readonly startMs?: number | undefined;
  readonly helloMs?: number | undefined;
  readonly rpcMs?: number | undefined;
}

const windowPage = browserOpfsPage;

const DEFAULT_START_MS = 20_000;
const DEFAULT_HELLO_MS = 1_500;
const DEFAULT_RPC_MS = 30_000;
const STOP_AUX_WORKER_SAFETY_MS = 5_000;
let nextAuxClientSerial = 1;

class AuxSuspendInterrupt extends Error {
  override name = "AuxSuspendInterrupt";
}

interface AuxRpcOutcome {
  readonly value: unknown;
  readonly watched?: boolean | undefined;
}

interface PendingAuxRpc {
  readonly op: AuxOp;
  readonly args: readonly unknown[];
  readonly resolve: (outcome: AuxRpcOutcome) => void;
  readonly reject: (reason: Error) => void;
  timer?: ReturnType<typeof setTimeout> | undefined;
}

type Phase = "electing" | "leader" | "follower" | "suspended" | "closed";

export class OpfsAuxClient {
  private readonly init: AuxInit;
  private readonly clientId: string;
  private readonly locks: OpfsLockManagerLike | undefined;
  private readonly makeWorker: () => AuxWorkerLike;
  private readonly makeChannelFn: (name: string) => OpfsChannelLike | undefined;
  private readonly busChannel: OpfsChannelLike | undefined;
  private readonly accountChannel: OpfsChannelLike | undefined;
  private readonly onAccount: (event: MessageEvent) => void;
  private readonly offPurgeHook: (() => void) | undefined;
  private readonly page: OpfsPageLike | undefined;
  private readonly startMs: number;
  private readonly helloMs: number;
  private readonly rpcMs: number;

  private phase: Phase = "electing";
  private lifecycleEpoch = 0;
  private started: Promise<void>;
  private teardown: Promise<void> = Promise.resolve();
  private leaderWorker: AuxWorkerLike | undefined;
  private workerHandlesBus = false;
  private abortStarting: ((reason: Error, silent?: boolean) => void) | undefined;
  private releaseLeaderLock: (() => void) | undefined;
  private standby: AbortController | undefined;
  private readonly workerPending = new Map<number, PendingAuxRpc>();
  private readonly followerPending = new Map<number, PendingAuxRpc>();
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

  constructor(init: AuxInit, env: OpfsAuxEnv = {}) {
    this.init = init;
    this.clientId = `aux-${nextAuxClientSerial++}-${Math.random().toString(36).slice(2, 10)}`;
    this.locks = env.locks ?? (typeof navigator !== "undefined" ? navigator.locks : undefined);
    this.makeWorker = env.createWorker ?? (() => new Worker(new URL("./opfs-aux.worker.ts", import.meta.url), { type: "module" }));
    this.makeChannelFn =
      env.createChannel ?? ((chName: string) => (typeof BroadcastChannel === "function" ? new BroadcastChannel(chName) : undefined));
    this.busChannel = this.makeChannelFn(`pol-opfs-bus:${init.dbName}`);
    this.accountChannel = this.makeChannelFn(POD_ACCOUNT_CHANNEL);
    this.onAccount = (event: MessageEvent) => {
      const purged: unknown = (event.data as { purgedDid?: unknown } | null)?.purgedDid;
      if (typeof purged === "string" && belongsToAccount(init.dbName, purged)) this.close();
    };
    this.accountChannel?.addEventListener("message", this.onAccount);
    const ownerDid = accountOwnerOfDb(init.dbName);
    this.offPurgeHook = ownerDid ? onPodAccountPurge(ownerDid, () => this.close()) : undefined;
    this.page = env.page ?? windowPage();
    this.startMs = env.startMs ?? DEFAULT_START_MS;
    this.helloMs = env.helloMs ?? DEFAULT_HELLO_MS;
    this.rpcMs = env.rpcMs ?? DEFAULT_RPC_MS;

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

  id(): string {
    return this.clientId;
  }

  openChannel(name: string): OpfsChannelLike | undefined {
    return this.makeChannelFn(name);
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
        if (err instanceof AuxSuspendInterrupt || this.isSuspended() || epoch !== this.lifecycleEpoch) return;
        throw err;
      }
      return;
    }
    const outcome = await new Promise<"leader" | "busy" | "suspended">((resolve, reject) => {
      void this.locks
        ?.request(`pol-opfs-lock:${this.init.dbName}`, { ifAvailable: true }, (lock) => {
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
                if (err instanceof AuxSuspendInterrupt || this.isSuspended() || epoch !== this.lifecycleEpoch) {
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
    if (this.isClosed()) throw new Error(`OPFS store ${this.init.dbName} is closed`);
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
          else finish(new Error(`no OPFS leader answered for ${this.init.dbName}`));
        }, ms);
      };
      this.heard = (kind, message) => {
        if (kind === "leader" || kind === "suspended") finish();
        else if (kind === "starting") arm(this.startMs);
        else finish(new Error(`the OPFS leader could not open: ${message ?? ""}`));
      };
      arm(Math.min(this.startMs, this.helloMs));
      const hello: AuxBusMessage = { kind: "hello", clientId: this.clientId };
      this.busChannel?.postMessage(hello);
    });
  }

  private queueStandbyPromotion(epoch: number): void {
    if (!this.locks || this.staleEpoch(epoch)) return;
    const standby = new AbortController();
    this.standby = standby;
    void this.locks
      .request(`pol-opfs-lock:${this.init.dbName}`, { signal: standby.signal }, (lock) => {
        if (!lock || standby.signal.aborted || this.staleEpoch(epoch)) return undefined;
        this.heard?.("starting");
        this.busChannel?.postMessage({ kind: "starting" } satisfies AuxBusMessage);
        return new Promise<void>((release) => {
          this.releaseLeaderLock = release;
          this.startLeaderWorker(epoch).then(
            () => {
              this.heard?.("leader");
            },
            (err: unknown) => {
              if (this.releaseLeaderLock === release) this.releaseLeaderLock = undefined;
              release();
              if (err instanceof AuxSuspendInterrupt || this.staleEpoch(epoch)) return;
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
    if (this.isClosed()) return Promise.reject(new Error(`OPFS store ${this.init.dbName} is closed`));
    if (this.isSuspended() || epoch !== this.lifecycleEpoch) return Promise.reject(new AuxSuspendInterrupt());
    if (this.leaderWorker) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      let worker: AuxWorkerLike;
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
          const message: AuxBusMessage = { kind: "failed", message: err.message };
          this.busChannel?.postMessage(message);
        }
        reject(err);
      };
      this.abortStarting = fail;
      const arm = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => fail(new Error("OPFS SQLite took too long to open")), this.startMs);
      };

      worker.onmessage = (event: MessageEvent<AuxWorkerResponse>) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.kind === "progress") {
          if (!settled) {
            arm();
            if (!this.isClosed() && !this.isSuspended()) {
              const starting: AuxBusMessage = { kind: "starting" };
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
            reject(new Error(`OPFS store ${this.init.dbName} is closed`));
            return;
          }
          if (this.isSuspended() || epoch !== this.lifecycleEpoch) {
            worker.terminate();
            reject(new AuxSuspendInterrupt());
            return;
          }
          this.leaderWorker = worker;
          this.workerHandlesBus = msg.workerBus === true;
          this.phase = "leader";
          for (const [reqId, pending] of this.followerPending) {
            this.followerPending.delete(reqId);
            if (pending.timer !== undefined) clearTimeout(pending.timer);
            this.callWorker(pending.op, pending.args).then(pending.resolve, pending.reject);
          }
          const leader: AuxBusMessage = { kind: "leader", leaderId: this.clientId };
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
          if (msg.ok) waiter.resolve({ value: msg.value, watched: msg.watched });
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
      worker.postMessage({ kind: "init", init: this.init });
    });
  }

  private lostWorker(err: Error): void {
    const worker = this.leaderWorker;
    this.leaderWorker = undefined;
    this.workerHandlesBus = false;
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
    const msg = raw as Partial<AuxBusMessage> & { kind?: unknown };

    if (msg.kind === "hello") {
      if (this.leaderWorker) {
        if (this.page?.hidden === true) {
          this.busChannel?.postMessage({ kind: "starting" } satisfies AuxBusMessage);
          this.suspend();
          return;
        }
        const leader: AuxBusMessage = { kind: "leader", leaderId: this.clientId };
        this.busChannel?.postMessage(leader);
      } else if (this.releaseLeaderLock) {
        const starting: AuxBusMessage = { kind: "starting" };
        this.busChannel?.postMessage(starting);
      }
      return;
    }

    if (msg.kind === "leader") {
      this.heard?.("leader");
      const leaderId = typeof msg.leaderId === "string" ? msg.leaderId : "";
      if (leaderId === this.knownLeader) return;
      this.knownLeader = leaderId;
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
      void this.callWorker(op, args).then(
        ({ value, watched }) => {
          const reply: AuxBusMessage = {
            kind: "follower-res",
            clientId,
            reqId,
            ok: true,
            value,
            ...(watched ? { watched: true } : {}),
          };
          this.busChannel?.postMessage(reply);
        },
        (err: unknown) => {
          if (err instanceof AuxSuspendInterrupt || !this.leaderWorker || this.isClosed() || this.isSuspended()) return;
          const reply: AuxBusMessage = {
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
        pending.resolve({ value: msg.value, watched: msg.watched });
      } else {
        const errText = (raw as { message?: unknown }).message;
        pending.reject(new Error(typeof errText === "string" ? errText : "Follower RPC failed"));
      }
    }
  }

  private sendOverBus(reqId: number, pending: PendingAuxRpc): void {
    const req: AuxBusMessage = { kind: "follower-req", clientId: this.clientId, reqId, op: pending.op, args: pending.args };
    this.busChannel?.postMessage(req);
  }

  private callWorker(op: AuxOp, args: readonly unknown[]): Promise<AuxRpcOutcome> {
    const worker = this.leaderWorker;
    if (!worker) return Promise.reject(new AuxSuspendInterrupt());
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      this.workerPending.set(id, { op, args, resolve, reject });
      worker.postMessage({ kind: "rpc", id, op, args, clientId: this.clientId });
    });
  }

  private callLeaderOverBus(op: AuxOp, args: readonly unknown[]): Promise<AuxRpcOutcome> {
    if (!this.busChannel) return Promise.reject(new Error("BroadcastChannel is required to coordinate multi-tab OPFS access"));
    const reqId = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const pending: PendingAuxRpc = { op, args, resolve, reject };
      pending.timer = setTimeout(() => {
        this.followerPending.delete(reqId);
        reject(new Error(`no OPFS leader answered ${op}`));
      }, this.rpcMs);
      this.followerPending.set(reqId, pending);
      this.sendOverBus(reqId, pending);
    });
  }

  async callWithMeta<T>(op: AuxOp, ...args: unknown[]): Promise<{ readonly value: T; readonly watched?: boolean }> {
    for (;;) {
      await this.started;
      if (this.isClosed()) throw new Error(`OPFS store ${this.init.dbName} is closed`);
      if (this.phase === "suspended") {
        await this.whenShown();
        continue;
      }
      if (this.phase === "electing") {
        await this.started;
        continue;
      }
      try {
        const outcome = this.leaderWorker ? await this.callWorker(op, args) : await this.callLeaderOverBus(op, args);
        return {
          value: outcome.value as T,
          ...(outcome.watched ? { watched: true } : {}),
        };
      } catch (err) {
        if (err instanceof AuxSuspendInterrupt && !this.isClosed()) continue;
        throw err;
      }
    }
  }

  async call<T>(op: AuxOp, ...args: unknown[]): Promise<T> {
    return (await this.callWithMeta<T>(op, ...args)).value;
  }

  private whenShown(): Promise<void> {
    if (this.phase !== "suspended") {
      return this.started.then(
        () => undefined,
        () => undefined,
      );
    }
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

  private suspend(): void {
    if (this.isClosed() || this.phase === "suspended") return;
    this.lifecycleEpoch += 1;
    this.phase = "suspended";
    this.standby?.abort();
    this.standby = undefined;
    this.heard?.("suspended");
    this.teardown = this.teardown.then(() => this.stopWorker("suspend"));
  }

  private stopWorker(mode: "suspend" | "close"): Promise<void> {
    const abort = this.abortStarting;
    this.abortStarting = undefined;
    if (abort) {
      if (mode === "suspend") abort(new AuxSuspendInterrupt(), true);
      else abort(new Error(`OPFS store ${this.init.dbName} closed`), false);
    }
    const worker = this.leaderWorker;
    this.leaderWorker = undefined;
    this.workerHandlesBus = false;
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
        const reason = mode === "suspend" ? new AuxSuspendInterrupt() : new Error(`OPFS store ${this.init.dbName} closed`);
        for (const [id, waiter] of this.workerPending) {
          this.workerPending.delete(id);
          waiter.reject(reason);
        }
        releaseLock?.();
        resolve();
      };
      const safetyTimer = setTimeout(finish, STOP_AUX_WORKER_SAFETY_MS);
      worker.onmessage = (event: MessageEvent<AuxWorkerResponse>) => {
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
    this.standby?.abort();
    this.standby = undefined;
    this.heard?.("failed", "closed");
    this.offPurgeHook?.();
    this.page?.removeEventListener("pagehide", this.onPageHide);
    this.page?.removeEventListener("pageshow", this.onPageShow);
    this.page?.removeEventListener("freeze", this.onFreeze);
    this.page?.removeEventListener("resume", this.onResume);
    this.page?.removeEventListener("visibilitychange", this.onVisibility);
    this.busChannel?.removeEventListener("message", this.onBusMsg);
    this.busChannel?.close();
    this.accountChannel?.removeEventListener("message", this.onAccount);
    this.accountChannel?.close();
    for (const [reqId, pending] of this.followerPending) {
      this.followerPending.delete(reqId);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(new Error(`OPFS store ${this.init.dbName} closed`));
    }
    this.teardown = this.teardown.then(() => this.stopWorker("close"));
    this.closingWorker = this.teardown;
    return this.closingWorker;
  }

  close(): void {
    void this.closeAsync();
  }
}

export class MemoryKeyringKv implements KeyringKv {
  private readonly map = new Map<string, Uint8Array>();

  async get(key: string): Promise<Uint8Array | undefined> {
    const val = this.map.get(key);
    return val ? new Uint8Array(val) : undefined;
  }

  async entries(): Promise<readonly (readonly [string, Uint8Array])[]> {
    return [...this.map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, new Uint8Array(v)] as const);
  }

  async put(key: string, value: Uint8Array): Promise<void> {
    this.map.set(key, new Uint8Array(value));
  }

  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }

  async batch(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): Promise<void> {
    for (const k of deletes) this.map.delete(k);
    for (const [k, v] of puts) this.map.set(k, new Uint8Array(v));
  }

  close(): void {}
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export interface IndexedKeyringOptions {
  readonly dirtyOnWrite?: boolean | undefined;
  readonly now?: (() => number) | undefined;
}

function keyringEntriesEqual(a: readonly (readonly [string, Uint8Array])[], b: readonly (readonly [string, Uint8Array])[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right || left[0] !== right[0] || !equalBytes(left[1], right[1])) return false;
  }
  return true;
}

export class IndexedKeyringKv implements KeyringKv {
  private readonly idb: IDBFactory;
  private readonly dbName: string;
  private readonly dirtyOnWrite: boolean;
  private readonly now: () => number;
  private dbPromise: Promise<IDBDatabase> | undefined;
  private existingPromise: Promise<IDBDatabase | undefined> | undefined;
  private migrated = false;
  private epoch = 0;

  constructor(idb: IDBFactory = indexedDB, dbName = LEGACY_KEYRING_IDB, options: IndexedKeyringOptions = {}) {
    this.idb = idb;
    this.dbName = dbName;
    this.dirtyOnWrite = options.dirtyOnWrite === true;
    this.now = options.now ?? (() => Date.now());
  }

  private attachDbHandlers(db: IDBDatabase): void {
    db.onversionchange = () => {
      db.close();
      this.dbPromise = undefined;
    };
    db.onclose = () => {
      this.dbPromise = undefined;
    };
  }

  private async migrateLegacyIfNeeded(db: IDBDatabase): Promise<void> {
    if (this.migrated) return;
    this.migrated = true;
    try {
      const rtx = db.transaction("keys", "readonly");
      const rdone = idbTx(rtx);
      const s = rtx.objectStore("keys");
      const [legacyRaw, curRaw] = await Promise.all([idbReq<unknown>(s.get("me")), idbReq<unknown>(s.get("current"))]);
      await rdone;
      const legacy = normalizeHeld(legacyRaw);
      if (!legacy) return;
      const wtx = db.transaction("keys", "readwrite");
      const wdone = idbTx(wtx);
      const ws = wtx.objectStore("keys");
      const existing = normalizeHeld(await idbReq<unknown>(ws.get(`account:${legacy.did}`)));
      ws.put(mergeHeld(existing, legacy, legacy.used ?? this.now()), `account:${legacy.did}`);
      if (typeof curRaw !== "string" || curRaw === "") ws.put(legacy.did, "current");
      ws.delete("me");
      await wdone;
    } catch (err) {
      this.migrated = false;
      throw err;
    }
  }

  private getExistingDb(): Promise<IDBDatabase | undefined> {
    if (this.dbPromise) return this.dbPromise;
    if (this.existingPromise) return this.existingPromise;
    const opEpoch = this.epoch;
    const p = (async () => {
      const db = await openExistingIdb(this.idb, this.dbName, "keys");
      if (!db) {
        if (opEpoch === this.epoch && this.dbPromise) return this.dbPromise;
        return undefined;
      }
      if (opEpoch !== this.epoch) {
        db.close();
        return undefined;
      }
      if (this.dbPromise) {
        db.close();
        return this.dbPromise;
      }
      this.attachDbHandlers(db);
      await this.migrateLegacyIfNeeded(db);
      if (opEpoch !== this.epoch) {
        db.close();
        return undefined;
      }
      if (this.dbPromise) {
        db.close();
        return this.dbPromise;
      }
      this.dbPromise = Promise.resolve(db);
      return db;
    })().finally(() => {
      if (this.existingPromise === p) this.existingPromise = undefined;
    });
    this.existingPromise = p;
    return p;
  }

  private getDb(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = this.idb.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("keys")) req.result.createObjectStore("keys");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    })
      .then(async (db) => {
        this.attachDbHandlers(db);
        await this.migrateLegacyIfNeeded(db);
        return db;
      })
      .catch((err) => {
        this.dbPromise = undefined;
        throw err;
      });
    return this.dbPromise;
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const db = await this.getExistingDb();
    if (!db) return undefined;
    const tx = db.transaction("keys", "readonly");
    const done = idbTx(tx);
    const raw = await idbReq<unknown>(tx.objectStore("keys").get(key));
    await done;
    return encodeLegacyKeyringValue(key, raw);
  }

  async entries(): Promise<readonly (readonly [string, Uint8Array])[]> {
    const db = await this.getExistingDb();
    if (!db) return [];
    const tx = db.transaction("keys", "readonly");
    const done = idbTx(tx);
    const s = tx.objectStore("keys");
    const [keys, vals] = await Promise.all([idbReq<IDBValidKey[]>(s.getAllKeys()), idbReq<unknown[]>(s.getAll())]);
    await done;
    const out: [string, Uint8Array][] = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof k !== "string") continue;
      const bytes = encodeLegacyKeyringValue(k, vals[i]);
      if (bytes) out.push([k, bytes]);
    }
    return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  async put(key: string, value: Uint8Array): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("keys", "readwrite");
    const done = idbTx(tx);
    const s = tx.objectStore("keys");
    const prev = this.dirtyOnWrite ? await idbReq<unknown>(s.get(IDB_DIRTY_KEY)) : undefined;
    s.put(decodeForLegacyIdb(key, value), key);
    if (this.dirtyOnWrite) s.put(recordDirtyKeyOps(prev, [key], []), IDB_DIRTY_KEY);
    await done;
  }

  async delete(key: string): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("keys", "readwrite");
    const done = idbTx(tx);
    const s = tx.objectStore("keys");
    const prev = this.dirtyOnWrite ? await idbReq<unknown>(s.get(IDB_DIRTY_KEY)) : undefined;
    s.delete(key);
    if (this.dirtyOnWrite) s.put(recordDirtyKeyOps(prev, [], [key]), IDB_DIRTY_KEY);
    await done;
  }

  async batch(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("keys", "readwrite");
    const done = idbTx(tx);
    const s = tx.objectStore("keys");
    const prev = this.dirtyOnWrite ? await idbReq<unknown>(s.get(IDB_DIRTY_KEY)) : undefined;
    for (const k of deletes) s.delete(k);
    for (const [k, v] of puts) s.put(decodeForLegacyIdb(k, v), k);
    if (this.dirtyOnWrite) {
      s.put(
        recordDirtyKeyOps(
          prev,
          puts.map(([k]) => k),
          deletes,
        ),
        IDB_DIRTY_KEY,
      );
    }
    await done;
  }

  async reconcileDirtyToOpfs(
    applyDelta: (
      puts: readonly (readonly [string, Uint8Array])[],
      deletes: readonly string[],
    ) => Promise<readonly (readonly [string, Uint8Array])[]>,
    applyReplace: (entries: readonly (readonly [string, Uint8Array])[]) => Promise<readonly (readonly [string, Uint8Array])[]>,
  ): Promise<void> {
    let db: IDBDatabase | undefined;
    try {
      db = await this.getExistingDb();
      if (!db) return;
      const probeTx = db.transaction("keys", "readonly");
      const probeDone = idbTx(probeTx);
      const probeFlag = await idbReq<unknown>(probeTx.objectStore("keys").get(IDB_DIRTY_KEY));
      await probeDone;
      if (!isKeyringDirtyFlag(probeFlag)) return;
    } catch {
      return;
    }

    for (;;) {
      let flag: unknown;
      let rawKeys: IDBValidKey[];
      let rawValues: unknown[];
      try {
        const rtx = db.transaction("keys", "readonly");
        const rdone = idbTx(rtx);
        const rs = rtx.objectStore("keys");
        [flag, rawKeys, rawValues] = await Promise.all([
          idbReq<unknown>(rs.get(IDB_DIRTY_KEY)),
          idbReq<IDBValidKey[]>(rs.getAllKeys()),
          idbReq<unknown[]>(rs.getAll()),
        ]);
        await rdone;
      } catch {
        return;
      }
      if (!isKeyringDirtyFlag(flag)) return;
      const snapNow = this.now();
      const normalized = normalizeIdbKeyringEntries(rawKeys, rawValues, snapNow);
      let merged: readonly (readonly [string, Uint8Array])[];
      if (isDirtyKeyLog(flag)) {
        const delta = extractDirtyKeyringDelta(flag, normalized);
        merged = await applyDelta(delta.puts, delta.deletes);
      } else {
        merged = await applyReplace(normalized);
      }

      try {
        const wtx = db.transaction("keys", "readwrite");
        const wdone = idbTx(wtx);
        const ws = wtx.objectStore("keys");
        const [recheck, checkKeys, checkValues] = await Promise.all([
          idbReq<unknown>(ws.get(IDB_DIRTY_KEY)),
          idbReq<IDBValidKey[]>(ws.getAllKeys()),
          idbReq<unknown[]>(ws.getAll()),
        ]);
        if (!isKeyringDirtyFlag(recheck)) {
          await wdone;
          return;
        }
        const checkNormalized = normalizeIdbKeyringEntries(checkKeys, checkValues, snapNow);
        if (!dirtyFlagsEqual(recheck, flag) || !keyringEntriesEqual(checkNormalized, normalized)) {
          await wdone;
          continue;
        }
        rewriteIdbKeysStore(ws, checkKeys, merged);
        ws.delete(IDB_DIRTY_KEY);
        await wdone;
      } catch {}
      return;
    }
  }

  async mirrorMutation(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): Promise<{ readonly dirty: boolean }> {
    if (puts.length === 0 && deletes.length === 0) return { dirty: false };
    const db = puts.length > 0 ? await this.getDb() : await this.getExistingDb();
    if (!db) return { dirty: false };
    const tx = db.transaction("keys", "readwrite");
    const done = idbTx(tx);
    const s = tx.objectStore("keys");
    const flag = await idbReq<unknown>(s.get(IDB_DIRTY_KEY));
    if (isKeyringDirtyFlag(flag)) {
      await done;
      return { dirty: true };
    }
    for (const k of deletes) {
      if (k !== IDB_DIRTY_KEY) s.delete(k);
    }
    for (const [k, v] of puts) {
      if (k !== IDB_DIRTY_KEY) s.put(decodeForLegacyIdb(k, v), k);
    }
    await done;
    return { dirty: false };
  }

  close(): void {
    this.epoch += 1;
    const p = this.dbPromise;
    this.dbPromise = undefined;
    void p?.then(
      (db) => db.close(),
      () => undefined,
    );
  }
}

export class OpfsKeyringKv implements KeyringKv {
  private readonly client: OpfsAuxClient;

  constructor(name = KEYRING_DB, env: OpfsAuxEnv = {}) {
    this.client = new OpfsAuxClient({ kind: "keys", dbName: name }, env);
  }

  ready(): Promise<void> {
    return this.client.ready();
  }

  leads(): boolean {
    return this.client.leads();
  }

  get(key: string): Promise<Uint8Array | undefined> {
    return this.client.call("keys.get", key);
  }

  entries(): Promise<readonly (readonly [string, Uint8Array])[]> {
    return this.client.call("keys.entries");
  }

  put(key: string, value: Uint8Array): Promise<void> {
    return this.client.call("keys.put", key, value.slice());
  }

  delete(key: string): Promise<void> {
    return this.client.call("keys.delete", key);
  }

  batch(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): Promise<void> {
    return this.client.call(
      "keys.batch",
      puts.map(([k, v]) => [k, v.slice()] as const),
      [...deletes],
    );
  }

  replace(entries: readonly (readonly [string, Uint8Array])[]): Promise<void> {
    return this.client.call(
      "keys.replace",
      entries.map(([k, v]) => [k, v.slice()] as const),
    );
  }

  closeAsync(): Promise<void> {
    return this.client.closeAsync();
  }

  close(): void {
    this.client.close();
  }
}

export interface OpenKeyringOptions {
  readonly opfs?: OpfsAuxEnv | undefined;
  readonly idb?: IDBFactory | undefined;
}

/** Opens a `KeyringKv` supporting `"auto"`, `"opfs"`, `"indexeddb"`, and `"memory"`, with graceful fallback on `"auto"`. */
export function openKeyringKv(
  keep = "auto",
  name = KEYRING_DB,
  options: OpenKeyringOptions = {},
): KeyringKv & { closeAsync(): Promise<void>; degraded(): boolean } {
  const idb = options.idb ?? (typeof indexedDB === "undefined" ? undefined : indexedDB);
  const mirrorName = idbKeyringName(name);
  if (keep === "memory") {
    const mem = new MemoryKeyringKv();
    return {
      get: (k) => mem.get(k),
      entries: () => mem.entries(),
      put: (k, v) => mem.put(k, v),
      delete: (k) => mem.delete(k),
      batch: (p, d) => mem.batch(p, d),
      close: () => mem.close(),
      closeAsync: async () => mem.close(),
      degraded: () => false,
    };
  }
  if (keep === "indexeddb") {
    if (!idb) throw new RangeError("this page has no IndexedDB to keep keys in");
    const fallback = new IndexedKeyringKv(idb, mirrorName);
    return {
      get: (k) => fallback.get(k),
      entries: () => fallback.entries(),
      put: (k, v) => fallback.put(k, v),
      delete: (k) => fallback.delete(k),
      batch: (p, d) => fallback.batch(p, d),
      close: () => fallback.close(),
      closeAsync: async () => fallback.close(),
      degraded: () => false,
    };
  }
  if (keep !== "opfs" && keep !== "auto") {
    throw new RangeError(`keep is auto, opfs, indexeddb or memory, not ${keep}`);
  }
  const canTryOpfs = options.opfs?.createWorker !== undefined || mayKeepOpfs();
  if (!canTryOpfs) {
    if (keep === "opfs") throw new RangeError("this page has no OPFS Worker storage to keep keys in");
    const fallback: KeyringKv = idb ? new IndexedKeyringKv(idb, mirrorName, { dirtyOnWrite: true }) : new MemoryKeyringKv();
    return {
      get: (k) => fallback.get(k),
      entries: () => fallback.entries(),
      put: (k, v) => fallback.put(k, v),
      delete: (k) => fallback.delete(k),
      ...(fallback.batch ? { batch: (p, d) => (fallback.batch as NonNullable<KeyringKv["batch"]>)(p, d) } : {}),
      close: () => fallback.close(),
      closeAsync: async () => fallback.close(),
      degraded: () => false,
    };
  }

  let closed = false;
  let isDegraded = false;
  let activeOpfs: OpfsKeyringKv | undefined;
  let mirror: IndexedKeyringKv | undefined;
  let chosen: Promise<KeyringKv> | undefined;
  let closing: Promise<void> | undefined;
  const pendingOps = new Set<Promise<unknown>>();
  let opChain: Promise<unknown> = Promise.resolve();

  const ensure = (): Promise<KeyringKv> => {
    if (closed) return Promise.reject(new Error("KeyringKv is closed"));
    if (!chosen) {
      chosen = (async () => {
        const opfs = new OpfsKeyringKv(name, options.opfs);
        activeOpfs = opfs;
        try {
          await opfs.ready();
          if (closed) throw new Error("KeyringKv is closed");
          if (idb) mirror = new IndexedKeyringKv(idb, mirrorName);
          return opfs;
        } catch (err) {
          activeOpfs = undefined;
          const m = mirror;
          mirror = undefined;
          m?.close();
          await opfs.closeAsync();
          if (closed) throw err;
          const why = err instanceof Error ? err.message : String(err);
          if (keep === "opfs") throw new RangeError(`this page cannot keep keys in OPFS: ${why}`);
          if (idb) {
            isDegraded = !isPermanentOpfsError(err);
            return new IndexedKeyringKv(idb, mirrorName, { dirtyOnWrite: true });
          }
          return new MemoryKeyringKv();
        }
      })();
      chosen.catch(() => undefined);
    }
    return chosen;
  };

  const runOp = <T>(fn: (store: KeyringKv) => Promise<T>): Promise<T> => {
    const task = opChain.then(async () => {
      if (closed) throw new Error("KeyringKv is closed");
      const store = await ensure();
      if (closed) throw new Error("KeyringKv is closed");
      if (store === activeOpfs && mirror) {
        const target = activeOpfs;
        await mirror.reconcileDirtyToOpfs(
          async (puts, deletes) => {
            if (closed) throw new Error("KeyringKv is closed");
            await target.batch(puts, deletes);
            return target.entries();
          },
          async (entries) => {
            if (closed) throw new Error("KeyringKv is closed");
            await target.replace(entries);
            return entries;
          },
        );
      }
      if (closed) throw new Error("KeyringKv is closed");
      return await fn(store);
    });
    opChain = task.then(
      () => undefined,
      () => undefined,
    );
    pendingOps.add(task);
    void task.then(
      () => pendingOps.delete(task),
      () => pendingOps.delete(task),
    );
    return task;
  };

  const closeAsync = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      closed = true;
      if (chosen) await chosen.catch(() => undefined);
      while (pendingOps.size > 0) {
        await Promise.allSettled([...pendingOps]);
      }
      const m = mirror;
      mirror = undefined;
      m?.close();
      if (activeOpfs) {
        const target = activeOpfs;
        activeOpfs = undefined;
        await target.closeAsync();
        return;
      }
      if (!chosen) return;
      const resolved = await chosen.catch(() => undefined);
      if (resolved instanceof OpfsKeyringKv) await resolved.closeAsync();
      else resolved?.close();
    })();
    return closing;
  };

  return {
    get: (k) => runOp((store) => store.get(k)),
    entries: () => runOp((store) => store.entries()),
    put: (k, v) =>
      runOp(async (store) => {
        await store.put(k, v);
        if (store === activeOpfs && mirror) {
          await mirror.mirrorMutation([[k, v]], []).catch(() => undefined);
        }
      }),
    delete: (k) =>
      runOp(async (store) => {
        await store.delete(k);
        if (store === activeOpfs && mirror) {
          await mirror.mirrorMutation([], [k]).catch(() => undefined);
        }
      }),
    batch: (puts, deletes) =>
      runOp(async (store) => {
        if (store.batch) {
          await store.batch(puts, deletes);
        } else {
          for (const k of deletes) await store.delete(k);
          for (const [k, v] of puts) await store.put(k, v);
        }
        if (store === activeOpfs && mirror) {
          await mirror.mirrorMutation(puts, deletes).catch(() => undefined);
        }
      }),
    close: () => void closeAsync(),
    closeAsync,
    degraded: () => isDegraded,
  };
}
