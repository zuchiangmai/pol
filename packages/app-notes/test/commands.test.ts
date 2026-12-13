import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { openNodeIdempotencyStore } from "@pol/device/node-storage";
import { afterEach, expect, test } from "vitest";
import { ALICE, CITY, type Rig, rig } from "../../device/test/rig.ts";
import { notesCommands } from "../src/commands.ts";
import { NOTE_TYPE, type NotesModel, notesModel } from "../src/index.ts";

let r: Rig | undefined;
const tempDirs: string[] = [];

afterEach(async () => {
  await r?.stop();
  r = undefined;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const modelOn = (rigged: Rig, who: () => string | undefined = () => ALICE): Promise<NotesModel> =>
  rigged.granted([NOTE_TYPE], async (store) =>
    notesModel({
      store,
      projections: rigged.device.projections,
      onIdentity: (listener) => rigged.device.on("keys/loaded", listener),
      city: CITY,
      who,
    }),
  );

test("notes commands pass checkCommandSchemas and checkCommandsOffline with a dead host", async () => {
  r = await rig({ city: true });
  r.online(false);
  const model = await modelOn(r);

  expect(checkCommandSchemas("notes", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("notes", model.commands)).toEqual([]);
});

test("notes commands execute list, write, remove, and return structured errors with nextStep", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r);

  const initial = await model.commands.list.run({});
  expect(initial).toEqual({ ok: true, data: { notes: [] } });

  const written = await model.commands.write.run({ text: "hello command" });
  expect(written).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

  const blank = await model.commands.write.run({ text: "   " });
  expect(blank).toEqual({ ok: true, data: { written: false } });

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  expect(listed.data.notes).toHaveLength(1);
  expect(listed.data.notes[0]?.text).toBe("hello command");
  const key = listed.data.notes[0]?.key ?? "";
  expect(written.ok && written.data.key).toBe(key);
  expect(await model.commands.get.run({ key })).toEqual({ ok: true, data: { note: listed.data.notes[0] } });
  expect(model.commands.remove.confirm).toBe(true);

  const removed = await model.commands.remove.run({ key });
  expect(removed).toEqual({ ok: true, data: { removed: true, key } });
  expect(await model.commands.get.run({ key })).toMatchObject({ ok: false, error: { code: "not_found", field: "key" } });

  const missing = await model.commands.remove.run({ key: "non-existent" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }

  const tooLong = await model.commands.write.run({ text: "x".repeat(20_001) });
  expect(tooLong.ok).toBe(false);
  if (!tooLong.ok) {
    expect(tooLong.error.code).toBe("invalid");
    expect(tooLong.error.nextStep).toBeTruthy();
  }
});

test("notes write and remove return unauthorized with nextStep when signed out", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r, () => undefined);

  expect(await model.commands.list.run({})).toEqual({ ok: true, data: { notes: [] } });
  expect(await model.commands.get.run({ key: "guest" })).toMatchObject({ ok: false, error: { code: "forbidden" } });

  const writeRes = await model.commands.write.run({ text: "nope" });
  expect(writeRes.ok).toBe(false);
  if (!writeRes.ok) {
    expect(writeRes.error.code).toBe("forbidden");
    expect(writeRes.error.nextStep).toBeTruthy();
  }

  const removeRes = await model.commands.remove.run({ key: "k1" });
  expect(removeRes.ok).toBe(false);
  if (!removeRes.ok) {
    expect(removeRes.error.code).toBe("forbidden");
    expect(removeRes.error.nextStep).toBeTruthy();
  }
});

test("notes write idempotency replays identically, detects input conflicts, and persists in views.db across restart", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r);
  const dir = join(tmpdir(), `pol-notes-idem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  tempDirs.push(dir);
  const dbPath = join(dir, "views.db");

  const store1 = openNodeIdempotencyStore(dbPath);
  const first = await model.commands.write.run(
    { text: "idempotent note" },
    { app: "notes", idempotencyKey: "req-1", idempotencyStore: store1, now: () => 1_700_000_000_000 },
  );
  const second = await model.commands.write.run(
    { text: "idempotent note" },
    { app: "notes", idempotencyKey: "req-1", idempotencyStore: store1, now: () => 1_700_000_001_000 },
  );
  store1.close();

  expect(first).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });
  expect(second).toEqual(first);

  const store2 = openNodeIdempotencyStore(dbPath);
  try {
    const afterRestart = await model.commands.write.run(
      { text: "idempotent note" },
      { app: "notes", idempotencyKey: "req-1", idempotencyStore: store2, now: () => 1_700_000_002_000 },
    );
    expect(afterRestart).toEqual(first);

    const conflict = await model.commands.write.run(
      { text: "mutated payload" },
      { app: "notes", idempotencyKey: "req-1", idempotencyStore: store2, now: () => 1_700_000_003_000 },
    );
    expect(conflict).toMatchObject({
      ok: false,
      error: {
        code: "conflict",
        retryable: false,
        messageKey: "Idempotency key already used with different input.",
      },
    });
  } finally {
    store2.close();
  }

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.notes).toHaveLength(1);
    expect(listed.data.notes[0]?.text).toBe("idempotent note");
    expect(first.ok && first.data.key).toBe(listed.data.notes[0]?.key);
  }
});

test("notes.list filters before paginating and returns searchable offline notes by key", async () => {
  r = await rig({ city: true });
  r.online(false);
  const { commands } = await modelOn(r);
  await commands.write.run({ text: "Tea 茶" });
  await commands.write.run({ text: "Other" });
  const saved = await commands.write.run({ text: "TEA 茶" });
  const first = await commands.list.run({ query: " tea 茶 ", limit: 1 });
  expect(first).toMatchObject({ ok: true, data: { notes: [{ text: "TEA 茶", pending: true }], nextCursor: expect.any(String) } });
  if (!first.ok || !first.data.nextCursor) throw new Error("Missing next page");
  expect(saved.ok && saved.data.key).toBe(first.data.nextCursor);
  expect(await commands.list.run({ query: "tea 茶", limit: 1, cursor: first.data.nextCursor })).toMatchObject({
    ok: true,
    data: { notes: [{ text: "Tea 茶" }] },
  });
  expect(await commands.get.run({ key: first.data.nextCursor })).toEqual({ ok: true, data: { note: first.data.notes[0] } });
  expect(await commands.list.run({ query: "absent" })).toEqual({ ok: true, data: { notes: [] } });
});

test("notes.list paginates with limit and cursor and enforces runtime ret validation", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r);

  await model.commands.write.run({ text: "first note" });
  await model.commands.write.run({ text: "second note" });
  await model.commands.write.run({ text: "third note" });

  const full = await model.commands.list.run({});
  expect(full.ok).toBe(true);
  if (!full.ok) return;
  expect(full.data.notes).toHaveLength(3);
  expect(full.data.nextCursor).toBeUndefined();
  const keys = full.data.notes.map((n) => n.key);

  const p1 = await model.commands.list.run({ limit: 2 });
  expect(p1.ok).toBe(true);
  if (!p1.ok) return;
  expect(p1.data.notes.map((n) => n.key)).toEqual(keys.slice(0, 2));
  expect(p1.data.nextCursor).toBe(keys[1]);

  const p2 = await model.commands.list.run({ limit: 2, cursor: p1.data.nextCursor ?? "" });
  expect(p2.ok).toBe(true);
  if (!p2.ok) return;
  expect(p2.data.notes.map((n) => n.key)).toEqual(keys.slice(2));
  expect(p2.data.nextCursor).toBeUndefined();

  const broken: ReturnType<typeof notesCommands> = Reflect.apply(notesCommands, undefined, [
    {
      list: async () => JSON.parse('[{"key":123}]'),
    },
  ]);
  const rejected = await broken.list.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});
