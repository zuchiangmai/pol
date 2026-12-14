import { type MoveOptions, moveIndexedDb } from "./idb-migrate.ts";
import {
  buildWorkerWatchPayload,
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

export interface OpenedCore {
  readonly core: SqliteCore;
  release(): void;
}

export class OpfsUnsupported extends Error {
  override name = "OpfsUnsupported";
}

export interface ServeDeps {
  open(init: OpfsInit): Promise<OpenedCore>;
  move(): Pick<MoveOptions, "idb" | "ranges" | "locks" | "lot">;
  now(): number;
  createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
}

const messageOf = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

export function serveRecords(scope: WorkerScopeLike, deps: ServeDeps): void {
  let opened: OpenedCore | undefined;
  let busChannel: OpfsChannelLike | undefined;
  let watchChannel: OpfsChannelLike | undefined;
  let onBusMessage: ((event: MessageEvent) => void) | undefined;
  let started = false;
  let queue: Promise<void> = Promise.resolve();
  const post = (msg: OpfsWorkerResponse, transfer?: Transferable[]): void => scope.postMessage(msg, transfer);

  const emitWatch = (
    core: SqliteCore,
    op: OpfsDbOp,
    args: readonly unknown[],
    value: unknown,
    receipt: ReturnType<SqliteCore["takeLastReceipt"]>,
    origin?: string,
  ): boolean => {
    if (!watchChannel) return false;
    const payload = buildWorkerWatchPayload(core, op, args, value, receipt, origin);
    if (payload !== undefined) watchChannel.postMessage(payload);
    return true;
  };

  const release = (): void => {
    if (busChannel && onBusMessage) {
      busChannel.removeEventListener("message", onBusMessage);
    }
    try {
      busChannel?.close();
    } catch {}
    try {
      watchChannel?.close();
    } catch {}
    busChannel = undefined;
    watchChannel = undefined;
    onBusMessage = undefined;
    const was = opened;
    opened = undefined;
    try {
      was?.release();
    } catch {}
  };

  const bindBus = (dbName: string): { readonly workerBus: boolean; readonly workerWatch: boolean } => {
    watchChannel = deps.createChannel?.(`pol-records:${dbName}`);
    const channel = deps.createChannel?.(`pol-opfs-bus:${dbName}`);
    if (!channel) return { workerBus: false, workerWatch: watchChannel !== undefined };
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
        if (!core) return;
        try {
          const value = executeCoreRpc(core, op, args);
          const receipt = core.takeLastReceipt();
          const watched = emitWatch(core, op, args, value, receipt, clientId);
          const reply: OpfsBusMessage = {
            kind: "follower-res",
            clientId,
            reqId,
            ok: true,
            value,
            ...(receipt === undefined ? {} : { receipt }),
            ...(watched ? { watched: true } : {}),
          };
          busChannel?.postMessage(reply);
        } catch (err) {
          const reply: OpfsBusMessage = { kind: "follower-res", clientId, reqId, ok: false, message: messageOf(err) };
          busChannel?.postMessage(reply);
        }
      });
    };
    channel.addEventListener("message", onBusMessage);
    return { workerBus: true, workerWatch: watchChannel !== undefined };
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
      const { workerBus, workerWatch } = bindBus(init.dbName);
      post({
        kind: "ready",
        copied: moved.copied,
        swept: moved.swept,
        ...(workerBus ? { workerBus: true } : {}),
        ...(workerWatch ? { workerWatch: true } : {}),
      });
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
          const watched = emitWatch(core, msg.op, msg.args, value, receipt, msg.clientId);
          post(
            {
              kind: "reply",
              id: msg.id,
              ok: true,
              value,
              ...(receipt === undefined ? {} : { receipt }),
              ...(watched ? { watched: true } : {}),
            },
            collectReplyTransfers(value, receipt),
          );
        } catch (err) {
          post({ kind: "reply", id: msg.id, ok: false, message: messageOf(err) });
        }
      });
    }
  };
}
