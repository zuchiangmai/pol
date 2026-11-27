// What the OPFS worker does (record-db.worker.ts), apart from where its SQLite comes from: it opens the database once,
// moves what IndexedDB holds into it (idb-migrate.ts), says it is ready, and then answers requests one after another.
// Anything that fails while opening is told as `init-error`, and the page keeps its records in IndexedDB instead.

import { type MoveOptions, moveIndexedDb } from "./idb-migrate.ts";
import { collectReplyTransfers, executeCoreRpc, type OpfsInit, type OpfsWorkerRequest, type OpfsWorkerResponse } from "./opfs-rpc.ts";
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
}

const messageOf = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

export function serveRecords(scope: WorkerScopeLike, deps: ServeDeps): void {
  let opened: OpenedCore | undefined;
  let started = false;
  let queue: Promise<void> = Promise.resolve();
  const post = (msg: OpfsWorkerResponse, transfer?: Transferable[]): void => scope.postMessage(msg, transfer);

  const release = (): void => {
    const was = opened;
    opened = undefined;
    try {
      was?.release();
    } catch {
      // Released already.
    }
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
      post({ kind: "ready", copied: moved.copied, swept: moved.swept });
    } catch (err) {
      try {
        have?.release();
      } catch {
        // Released already.
      }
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
          post({ kind: "reply", id: msg.id, ok: true, value }, collectReplyTransfers(value));
        } catch (err) {
          post({ kind: "reply", id: msg.id, ok: false, message: messageOf(err) });
        }
      });
    }
  };
}
