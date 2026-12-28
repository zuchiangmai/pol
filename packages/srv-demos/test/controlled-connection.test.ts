import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { CollabStore, cardPredicate, type DemosThreadMessage, type MessageBlock } from "../src/collab.ts";
import { DemosConnection } from "../src/connection.ts";
import { importLegacyTarget, type LegacyTarget } from "../src/legacy-session.ts";
import { type CardBatch, withCardTarget } from "../src/tool-gate.ts";
import { dbFor, ownedFor } from "./connection-fixture.ts";
import { closeServer, makeDataDir, obey, openServer } from "./support.ts";

const other: MessageBlock = { kind: "text", text: "Other" };
const ownerId = "alice",
  botId = "demos";
function card(kind: CardBatch["kind"], id: string): MessageBlock {
  return kind === "question"
    ? { kind, questionId: id, prompt: "Choose", status: "pending" }
    : { kind, workId: id, connector: "ext", action: "publish", summary: "synthetic", payloadJson: "{}", status: "pending" };
}

describe.each(["question", "device_work"] as const)("%s progress after savepoint rollback", (kind) => {
  it.each([false, true])("looks up the first c in the latest message, rollback=%s", async (rollback) => {
    const db = new DemosConnection(":memory:");
    try {
      const store = new CollabStore(db, undefined, db.writeGate);
      const make = (threadId: string) => store.createThread({ threadId, ownerId, botId });
      const append = (threadId: string, blocks: MessageBlock[]) => store.appendMessage({ threadId, role: "bot", blocks }).message;
      make("A");
      make("B");
      const a = card(kind, "a"),
        b = card(kind, "b"),
        c = card(kind, "c");
      append("A", [a, b]);
      append("A", [other]);
      const bait = append("B", [c]);
      const batch = { kind, ids: new Set(["c", "b"]) };
      const order: string[] = [];
      store.onThreadEvent("A", (e) => order.push("event " + e.eventSeq + " " + db.isTransaction));
      store.onThreadMessage("A", (m) => order.push("message " + m.eventSeq + " " + db.isTransaction));
      const update = vi.fn((block: MessageBlock) => block);
      const find = () => {
        let hit: DemosThreadMessage | undefined;
        withCardTarget(kind, "c", batch, (test) => {
          hit = store.updateMessageBlock("A", cardPredicate(test), update);
        });
        return hit;
      };
      const write = db.prepare("UPDATE demos_messages SET blocks_json=? WHERE thread_id='A' AND seq=2");
      const rev = () => db.prepare("SELECT revision FROM demos_card_state").get()?.revision;
      const cursor = () => db.prepare("SELECT next_seq,next_event_seq FROM demos_threads WHERE thread_id='A'").get();
      const prepare = vi.spyOn(db, "prepare");
      const count = (prefix: string) => prepare.mock.calls.filter(([sql]) => sql.startsWith(prefix)).length;
      await store.runSerializedWrite(() => {
        db.begin("branch");
        expect(write.run(JSON.stringify([b])).changes).toBe(1);
        expect(rev()).toBe(4);
        expect(cursor()).toEqual({ next_seq: 3, next_event_seq: 3 });
        expect(find()).toBeUndefined();
        expect(count("SELECT seq, blocks_json FROM demos_messages")).toBe(1);
        expect(update).not.toHaveBeenCalled();
        const before = db.generation;
        if (rollback) {
          db.rollbackTo("branch");
          expect(rev()).toBe(3);
          expect(db.generation).not.toBe(before);
        }
        expect(write.run(JSON.stringify([c, b])).changes).toBe(1);
        expect(rev()).toBe(rollback ? 4 : 5);
        expect(cursor()).toEqual({ next_seq: 3, next_event_seq: 3 });
        prepare.mockClear();
        expect(find()).toMatchObject({ seq: 2, eventSeq: 3, blocks: [c, b] });
        expect(count("SELECT seq, blocks_json FROM demos_messages")).toBe(1);
        expect(count("SELECT * FROM demos_messages WHERE thread_id = ? AND seq = ?")).toBe(1);
        expect(update).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith(c);
        db.release("branch");
        expect(order).toEqual([]);
      });
      expect(order).toEqual(["message 3 false", "event 3 false"]);
      expect(store.listThreadEvents("A", 2)).toMatchObject([{ eventSeq: 3, eventType: "message.updated", messageSeq: 2 }]);
      expect(store.listMessages("B").messages).toEqual([bait]);
      expect(store.listThreadEvents("B", 1)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("drops only notifications undone by a same-name inner savepoint and commits the retry once", () => {
    const db = new DemosConnection(":memory:");
    try {
      const one = new CollabStore(db),
        two = new CollabStore(db);
      const { threadId } = one.createThread({ ownerId, botId });
      const append = (store: CollabStore, id: string) => store.appendMessage({ threadId, role: "bot", blocks: [card(kind, id)] }).message;
      const order: string[] = [];
      for (const store of [one, two]) {
        store.onThreadMessage(threadId, (m) => order.push("m" + m.eventSeq));
        store.onThreadEvent(threadId, (e) => order.push("e" + e.eventSeq));
      }
      db.begin("same");
      append(one, "first");
      db.begin("same");
      append(two, "undone");
      db.rollbackTo("same");
      expect(append(two, "retry").seq).toBe(2);
      db.release("same");
      append(one, "sibling");
      expect(order).toEqual([]);
      db.release("same");
      expect(order).toEqual(["m1", "m2", "m3", "e1", "e2", "e3"]);
      expect(one.listMessages(threadId).messages.map((m) => m.blocks)).toEqual(["first", "retry", "sibling"].map((id) => [card(kind, id)]));
    } finally {
      db.close();
    }
  });
});

it("rejects foreign queues and raw aliases before doing DDL", () => {
  const raw = new DatabaseSync(":memory:");
  const db = new DemosConnection(":memory:");
  const other = new DemosConnection(":memory:");
  try {
    expect(() => Reflect.construct(CollabStore, [raw])).toThrow(/Uncontrolled/);
    expect(() => new CollabStore(db, undefined, other.writeGate)).toThrow(/Uncontrolled/);
    for (const handle of [raw, db, other]) expect(handle.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
    expect(() => db.exec("SAVEPOINT untracked")).toThrow();
    expect(() => db.prepare("BEGIN IMMEDIATE")).toThrow();
    expect(db.isTransaction).toBe(false);
  } finally {
    other.close();
    db.close();
    raw.close();
  }
});

it("does not borrow a pending write or a second connection's transaction", async () => {
  const path = join(makeDataDir(), "isolated.sqlite");
  const db = new DemosConnection(path);
  const other = new DemosConnection(path);
  try {
    db.exec("PRAGMA journal_mode=WAL");
    const store = new CollabStore(db);
    const { threadId } = store.createThread({ ownerId, botId });
    store.appendMessage({ threadId, role: "bot", blocks: [card("question", "key")] });
    const match = vi.fn(() => true);
    const update = vi.fn((block: MessageBlock) => block);
    const it = db.prepare("UPDATE demos_messages SET blocks_json=blocks_json RETURNING seq").iterate();
    try {
      expect(it.next().value).toMatchObject({ seq: 1 });
      expect(() => store.updateMessageBlock(threadId, match, update)).toThrow(/busy/);
      expect(match).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    } finally {
      it.return(undefined);
    }
    const writeFromOther = () => new CollabStore(other).appendMessage({ threadId, role: "bot", blocks: [card("question", "key")] });
    expect(() =>
      store.updateMessageBlock(threadId, match, (block) => {
        writeFromOther();
        return block;
      }),
    ).toThrow(/lookup changed/);
    expect(store.latestEventSeq(threadId)).toBe(2);
    expect(store.updateMessageBlock(threadId, match, update)).toMatchObject({ seq: 2, eventSeq: 3 });
    expect(update).toHaveBeenCalledTimes(1);
  } finally {
    other.close();
    db.close();
  }
});

it("rejects reentry during predicate, updater and serialization without duplicate execution", () => {
  const db = new DemosConnection(":memory:");
  try {
    const store = new CollabStore(db);
    const { threadId } = store.createThread({ ownerId, botId });
    const insert = () => store.appendMessage({ threadId, role: "bot", blocks: [other] });
    insert();
    const match = vi.fn(() => true);
    const reenter = () => store.updateMessageBlock(threadId, match, (b) => b);
    expect(() =>
      store.updateMessageBlock(
        threadId,
        () => {
          reenter();
          return true;
        },
        (b) => b,
      ),
    ).toThrow(/busy/);
    expect(() =>
      store.updateMessageBlock(
        threadId,
        () => true,
        (b) => {
          insert();
          return b;
        },
      ),
    ).toThrow(/busy/);
    const serialize = vi.fn(() => {
      reenter();
      return other;
    });
    expect(() =>
      store.updateMessageBlock(
        threadId,
        () => true,
        () => ({ ...other, toJSON: serialize }),
      ),
    ).toThrow(/busy/);
    expect(serialize).toHaveBeenCalledTimes(1);
    expect(match).not.toHaveBeenCalled();
    expect(store.latestEventSeq(threadId)).toBe(1);
  } finally {
    db.close();
  }
});

it("limits import to one target, rolls back its rows, closes and skips completed work", () => {
  const dir = makeDataDir();
  const prep = vi.fn(),
    close = vi.fn();
  const copy = (target: LegacyTarget) => {
    expect(Object.keys(target.collab).sort()).toEqual(["appendMessage", "createThread", "ensureBot", "getBot", "getThread"]);
    target.collab.createThread({ ownerId, botId, threadId: "initial" });
    target.collab.appendMessage({ threadId: "initial", role: "bot", blocks: [other] });
  };
  expect(() =>
    importLegacyTarget(
      dir,
      prep,
      (t) => {
        copy(t);
        throw new Error("intentional abort");
      },
      close,
    ),
  ).toThrow("intentional abort");
  const rows = () => {
    const reader = new DatabaseSync(join(dir, "demos.sqlite"), { readOnly: true });
    try {
      return ["demos_threads", "demos_messages", "demos_thread_events", "demos_migrations"].map(
        (table) => reader.prepare("SELECT COUNT(*) n FROM " + table).get()?.n,
      );
    } finally {
      reader.close();
    }
  };
  expect(rows()).toEqual([0, 0, 0, 0]);
  expect(importLegacyTarget(dir, prep, copy, close)).toBe(true);
  expect(importLegacyTarget(dir, prep, copy, close)).toBe(false);
  expect(rows()).toEqual([1, 1, 1, 1]);
  expect(prep).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(3);
});

it("exposes neither the connection nor the storage adapter, and rechecks a startup decision", async () => {
  const dataDir = makeDataDir();
  const server = await openServer(obey, { dataDir });
  const engine = server.engine;
  expect("db" in engine).toBe(false);
  expect("db" in engine.piStorage).toBe(false);
  expect(Object.isFrozen(engine.piStorage)).toBe(true);
  const db = dbFor(engine);
  const held = ownedFor(engine);
  const { threadId } = server.threads.create({ ownerId });
  const start = engine.collab.latestEventSeq(threadId);
  db.prepare(
    "INSERT INTO demos_device_works (work_id,owner_id,thread_id,bot_id,connector,action,summary,payload_json,status,created_at,updated_at) VALUES ('synthetic','alice',?,'demos','ext','service_call','fake','{}','pending',1,1)",
  ).run(threadId);
  expect(engine.pendingServiceCalls()).toEqual([{ work_id: "synthetic", payload_json: "{}" }]);
  expect(engine.declinePendingServiceCall("synthetic", "changed", 2)).toBe(false);
  expect(engine.declinePendingServiceCall("synthetic", "{}", 3)).toBe(true);
  expect(engine.declinePendingServiceCall("synthetic", "{}", 4)).toBe(false);
  expect(db.prepare("SELECT status,reported,updated_at FROM demos_device_works WHERE work_id='synthetic'").get()).toEqual({
    status: "declined",
    reported: 1,
    updated_at: 3,
  });
  expect(engine.collab.latestEventSeq(threadId)).toBe(start);
  await closeServer(server);
  expect(() => engine.pendingServiceCalls()).toThrow(/Inactive/);
  const fresh = await openServer(obey, { dataDir });
  expect(ownedFor(fresh.engine)).not.toBe(held);
  expect(fresh.engine.pendingServiceCalls()).toEqual([]);
});
