import { type MoveOptions, moveIndexedDb } from "./idb-migrate.ts";
import {
  collectReplyTransfers,
  executeCoreRpc,
  type OpfsBusMessage,
  type OpfsChannelLike,
  type OpfsDbOp,
  type OpfsInit,
  type OpfsWorkerRequest,
  type OpfsWorkerResponse,
} from "./opfs-rpc.ts";
import type { SqliteCore } from "./sqlite-core.ts";

export interface WorkerScopeLike {
  postMessage(message: OpfsWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<OpfsWorkerRequest>) => void) | null;
}

/** A database the worker opened, and the way to let its files go. */
export interface OpenedCore {
  readonly core: SqliteCore;
  release(): void;
}

/** This browser cannot keep SQLite on OPFS (no `createSyncAccessHandle` in workers, no VFS for it). */
export class OpfsUnsupported extends Error {
  override name = "OpfsUnsupported";
}

export interface ServeDeps {
  /** Opens the SQLite database kept for this name. Throws OpfsUnsupported when the browser has no way to. */
  open(init: OpfsInit): Promise<OpenedCore>;
  /** Where the move from IndexedDB reads from, in this scope, as it is when the database is opened. */
  move(): Pick<MoveOptions, "idb" | "ranges" | "locks" | "lot">;
  now(): number;
  /** Optional BroadcastChannel factory allowing the Leader Worker to answer Follower RPCs directly. */
  createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
}

const messageOf = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

export function serveRecords(scope: WorkerScopeLike, deps: ServeDeps): void {
  let opened: OpenedCore | undefined;
  let busChannel: OpfsChannelLike | undefined;
  let onBusMessage: ((event: MessageEvent) => void) | undefined;
  let started = false;
  let queue: Promise<void> = Promise.resolve();
  const post = (msg: OpfsWorkerResponse, transfer?: Transferable[]): void => scope.postMessage(msg, transfer);

  const release = (): void => {
    if (busChannel && onBusMessage) {
      busChannel.removeEventListener("message", onBusMessage);
    }
    try {
      busChannel?.close();
    } catch {}
    busChannel = undefined;
    onBusMessage = undefined;
    const was = opened;
    opened = undefined;
    try {
      was?.release();
    } catch {}
  };

  const bindBus = (dbName: string): boolean => {
    const channel = deps.createChannel?.(`pol-opfs-bus:${dbName}`);
    if (!channel) return false;
    busChannel = channel;
    onBusMessage = (event: MessageEvent) => {
      const raw = event.data;
      if (raw === null || typeof raw !== "object") return;
      const req = raw as Partial<OpfsBusMessage> & { kind?: unknown };
      if (req.kind !== "follower-req" || typeof req.clientId !== "string" || typeof req.reqId !== "number" || typeof req.op !== "string") {
        return;
      }
      const clientId = req.clientId;
      const reqId = req.reqId;
      const op = req.op as OpfsDbOp;
      const args = Array.isArray(req.args) ? req.args : [];
      queue = queue.then(() => {
        const core = opened?.core;
        if (!core) {
          const reply: OpfsBusMessage = { kind: "follower-res", clientId, reqId, ok: false, message: "OPFS SQLite Worker is not ready" };
          busChannel?.postMessage(reply);
          return;
        }
        try {
          const value = executeCoreRpc(core, op, args);
          const receipt = core.takeLastReceipt();
          const reply: OpfsBusMessage = {
            kind: "follower-res",
            clientId,
            reqId,
            ok: true,
            value,
            ...(receipt === undefined ? {} : { receipt }),
          };
          busChannel?.postMessage(reply);
        } catch (err) {
          const reply: OpfsBusMessage = { kind: "follower-res", clientId, reqId, ok: false, message: messageOf(err) };
          busChannel?.postMessage(reply);
        }
      });
    };
    channel.addEventListener("message", onBusMessage);
    return true;
  };

  const start = async (init: OpfsInit): Promise<void> => {
    if (started) return;
    started = true;
    let have: OpenedCore | undefined;
    try {
      have = await deps.open(init);
      const moved = await moveIndexedDb(have.core, init.dbName, {
        ...deps.move(),
        now: deps.now(),
        keepDays: init.keepIndexedDbDays,
        progress: (copied) => post({ kind: "progress", copied }),
      });
      opened = have;
      const workerBus = bindBus(init.dbName);
      post({ kind: "ready", copied: moved.copied, swept: moved.swept, ...(workerBus ? { workerBus: true } : {}) });
    } catch (err) {
      try {
        have?.release();
      } catch {}
      post({ kind: "init-error", reason: err instanceof OpfsUnsupported ? "unsupported" : "failed", message: messageOf(err) });
    }
  };

  scope.onmessage = (event: MessageEvent<OpfsWorkerRequest>) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "init") {
      const init: OpfsInit = { dbName: msg.dbName, keepIndexedDbDays: msg.keepIndexedDbDays };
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
      queue = queue.then(() => {
        const core = opened?.core;
        if (!core) {
          post({ kind: "reply", id: msg.id, ok: false, message: "OPFS SQLite Worker is not ready" });
          return;
        }
        try {
          const value = executeCoreRpc(core, msg.op, msg.args);
          const receipt = core.takeLastReceipt();
          post(
            { kind: "reply", id: msg.id, ok: true, value, ...(receipt === undefined ? {} : { receipt }) },
            collectReplyTransfers(value, receipt),
          );
        } catch (err) {
          post({ kind: "reply", id: msg.id, ok: false, message: messageOf(err) });
        }
      });
    }
  };
}
