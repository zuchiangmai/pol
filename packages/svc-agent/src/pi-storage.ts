import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { type CommitResult, type Seq, type Storage, StorageRequestError } from "@earendil-works/pi-durable";
import { createSyncFn } from "synckit";
import type { createControl } from "./pi-control.ts";

type Control = Awaited<ReturnType<typeof createControl>>;

export function openPiStorage(path: string) {
  const send = createSyncFn(new URL("./pi-storage-worker.ts", import.meta.url), { execArgv: [], timeout: 30_000 });
  const key = path === ":memory:" ? randomUUID() : resolve(path);
  let closed = false;
  function request(method: string, ...args: unknown[]) {
    if (closed) throw new Error("Pi storage is closed.");
    try {
      return send(key, method, args);
    } catch (error) {
      if (error instanceof Error && error.name === "StorageRequestError") throw new StorageRequestError(error.message);
      throw error;
    }
  }
  request("open", path);
  const read =
    (method: keyof Storage) =>
    async (...args: unknown[]) =>
      request(method, ...args.slice(0, -1));
  const storage: Storage = {
    mintId: read("mintId"),
    conversation: read("conversation"),
    scanConversations: read("scanConversations"),
    entry: read("entry"),
    findLatestHeadMarker: read("findLatestHeadMarker"),
    scanEntries: read("scanEntries"),
    task: read("task"),
    scanTasks: read("scanTasks"),
    submission: read("submission"),
    scanSubmissions: read("scanSubmissions"),
    submissionByRequest: read("submissionByRequest"),
    findDocument: read("findDocument"),
    document: read("document"),
    scanDocuments: read("scanDocuments"),
    async commit(batches, receive) {
      const { result, seqs }: { result: CommitResult; seqs: Seq[] } = request("commit", batches);
      for (const [index, seq] of seqs.entries()) receive(index, seq);
      return result;
    },
    async close() {
      if (closed) return;
      try {
        request("close");
      } finally {
        closed = true;
      }
    },
  };
  function control<K extends keyof Control>(method: K, ...args: Parameters<Control[K]>): Awaited<ReturnType<Control[K]>> {
    return request("control", method, ...args);
  }
  return { storage, control };
}
