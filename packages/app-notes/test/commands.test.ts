import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { afterEach, expect, test } from "vitest";
import { ALICE, CITY, type Rig, rig } from "../../device/test/rig.ts";
import { NOTE_TYPE, type NotesModel, notesModel } from "../src/index.ts";

let r: Rig | undefined;

afterEach(async () => {
  await r?.stop();
  r = undefined;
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
