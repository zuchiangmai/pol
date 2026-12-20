import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { type ConversationId, createRegistry, Harness, StorageRequestError } from "@earendil-works/pi-durable";
import { expect, onTestFinished, test } from "vitest";
import type { Change } from "../src/pi-control.ts";
import { openPiStorage } from "../src/pi-storage.ts";

const change: Change = {
  key: "job",
  state: { clients: [], checkpoints: [], seq: 1, restoreSeq: 0, approvalSeq: 0 },
  events: [{ seq: 1, kind: "user", data: JSON.stringify({ text: "first" }), at: 1 }],
};

function database() {
  const dir = mkdtempSync(join(tmpdir(), "pol-pi-storage-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "durable.sqlite");
}

test("a synchronous control commit survives immediate process exit without close", async () => {
  const path = database();
  execFileSync(process.execPath, [
    "--input-type=module",
    "--eval",
    `const { openPiStorage } = await import(process.argv[1]);
     openPiStorage(process.argv[2]).control("commit", [JSON.parse(process.argv[3])]);
     process.exit(0);`,
    new URL("../src/pi-storage.ts", import.meta.url).href,
    path,
    JSON.stringify(change),
  ]);
  const pi = openPiStorage(path);
  try {
    expect(pi.control("load").get(change.key)).toEqual(change.state);
    expect(pi.control("events", change.key, 0)).toEqual(change.events);
  } finally {
    await pi.storage.close(ctx);
  }
});

test("handles share the file's allocator and release it on the last close", async () => {
  const path = database();
  const a = openPiStorage(path);
  const b = openPiStorage(path);
  try {
    const first = await a.storage.mintId();
    expect(await b.storage.mintId()).toBeGreaterThan(first);
    await a.storage.close(ctx);
    await a.storage.close(ctx);
    expect(() => a.control("load")).toThrow(/closed/);
    b.control("commit", [change]);
  } finally {
    await a.storage.close(ctx);
    await b.storage.close(ctx);
  }
  const reopened = openPiStorage(path);
  try {
    expect(reopened.control("load").get(change.key)).toEqual(change.state);
  } finally {
    await reopened.storage.close(ctx);
  }
});

test("control writes interleave with a Harness transaction without stealing its entry ID", async () => {
  const pi = openPiStorage(":memory:");
  const harness = await Harness.open(pi.storage, { registry: createRegistry(), models: createModels() }, ctx);
  try {
    const root = await harness.root(ctx);
    const entry = await harness.commit(async (tx) => {
      const result = await tx.appendEntry(root.id, { kind: "note", data: "only in the transcript" });
      pi.control("commit", [change]);
      return result;
    }, ctx);
    expect(pi.control("events", change.key, 0)).toEqual(change.events);
    const local = { ...ctx, callback: () => {} };
    expect((await pi.storage.entry(entry.id, local))?.entry).toEqual(entry);
    expect((await pi.storage.entry(root.id, entry.id, local))?.entry).toEqual(entry);
    expect(() => pi.control("commit", [change])).toThrow(/Out of order/);
    expect(pi.control("events", change.key, 1)).toEqual([]);
  } finally {
    await harness.close(ctx);
  }
});

test("memory handles are independent and only committed batches receive ordered receipts", async () => {
  const a = openPiStorage(":memory:");
  const b = openPiStorage(":memory:");
  try {
    a.control("commit", [change]);
    expect(b.control("load").size).toBe(0);
    const create = async () => [{ type: "conversation" as const, value: { id: await b.storage.mintId<ConversationId>() } }];
    const first = await create();
    const receipts: number[][] = [];
    const result = await b.storage.commit([first, await create(), first], (i, seq) => receipts.push([i, seq]), ctx);
    expect(result).toMatchObject({ kind: "refused", stored: 2 });
    expect(receipts).toEqual([
      [0, 1],
      [1, 2],
    ]);
    const conversationId = await b.storage.mintId<ConversationId>();
    await expect(b.storage.scanEntries({ conversationId }, 10, undefined, ctx)).rejects.toBeInstanceOf(StorageRequestError);
  } finally {
    await a.storage.close(ctx);
    await b.storage.close(ctx);
  }
});
