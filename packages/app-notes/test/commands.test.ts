import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { openNodeIdempotencyStore } from "@pol/device/node-storage";
import { afterEach, expect, test } from "vitest";
import { ALICE, CITY, type Rig, rig } from "../../device/test/rig.ts";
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
  expect(written).toEqual({ ok: true, data: { written: true } });

  const blank = await model.commands.write.run({ text: "   " });
  expect(blank).toEqual({ ok: true, data: { written: false } });

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  expect(listed.data.notes).toHaveLength(1);
  expect(listed.data.notes[0]?.text).toBe("hello command");
  const key = listed.data.notes[0]?.key ?? "";

  const removed = await model.commands.remove.run({ key });
  expect(removed).toEqual({ ok: true, data: { removed: true, key } });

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

  expect(first).toEqual({ ok: true, data: { written: true } });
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
  }
});
