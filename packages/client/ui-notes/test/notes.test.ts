// 日志's notes (src/notes.ts): what the page writes is what it reads back.
// A note is written through a plugin granted only its type, as the shell's
// own is, on a real device store over a real host (packages/device's rig):
// it is in the list at once, also while the city cannot be reached, and after
// the page is opened again; one the city refuses at once is not kept, and the
// write says why (the page shows it under the field). The model hands the
// page the same list as a source, which follows the store by itself.

import { afterEach, expect, test, vi } from "vitest";
import { ALICE, CITY, type Rig, rig } from "../../../device/test/rig.ts";
import { NOTE_TYPE, type NotesModel, notesModel, readNotes, writeNote } from "../src/notes.ts";

let r: Rig | undefined;

afterEach(async () => {
  await r?.stop();
  r = undefined;
});

const texts = (notes: Awaited<ReturnType<typeof readNotes>>): unknown[] => notes.map((n) => n.body?.text);

test("a note written is in the list at once, and again when the page is opened again", async () => {
  r = await rig({ city: true });
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  expect(await writeNote(store, NOTE_TYPE, CITY, "  第一条  ")).toBe(true);
  expect(await writeNote(store, NOTE_TYPE, CITY, "第二条")).toBe(true);
  // Nothing but space is not a note: nothing is signed.
  expect(await writeNote(store, NOTE_TYPE, CITY, "   ")).toBe(false);
  expect(texts(await readNotes(store, NOTE_TYPE, ALICE))).toEqual(["第二条", "第一条"]);

  const again = await r.reopen();
  expect(texts(await readNotes(again.store, NOTE_TYPE, ALICE))).toEqual(["第二条", "第一条"]);
});

test("with no way to the city a note is kept here and listed as waiting", async () => {
  r = await rig({ city: true });
  r.online(false);
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await writeNote(store, NOTE_TYPE, CITY, "断网时写的");
  const [note] = await readNotes(store, NOTE_TYPE, ALICE);
  expect(note).toMatchObject({ body: { text: "断网时写的" }, pending: true, unkept: false });
});

test("a note the city refuses at once is not kept, and the write says why", async () => {
  r = await rig({ city: true, accepts: (header) => header.type !== NOTE_TYPE });
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await expect(writeNote(store, NOTE_TYPE, CITY, "城不收")).rejects.toThrow(/./);
  expect(await readNotes(store, NOTE_TYPE, ALICE)).toEqual([]);
});

/** 日志's model on a store granted the notes' type alone, for the person `who` says. */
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

const listed = (model: NotesModel): unknown[] => model.sources.notes.getSnapshot().list.map((n) => [n.text, n.pending, n.unkept]);

test("the model reads the person's notes from this device; one written through it is in its source at once", async () => {
  r = await rig({ city: true });
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await writeNote(store, NOTE_TYPE, CITY, "早先的一条");
  const model = await modelOn(r);
  expect(model.sources.notes.getSnapshot()).toMatchObject({ by: ALICE, ready: false });
  await vi.waitFor(() => expect(model.sources.notes.getSnapshot().ready).toBe(true));
  expect(listed(model)).toEqual([["早先的一条", false, false]]);
  expect(await model.write("  第二条 ")).toBe(true);
  expect(listed(model)).toEqual([
    ["第二条", false, false],
    ["早先的一条", false, false],
  ]);
  // Nothing but space is not a note: nothing is signed, and the list stays the same list.
  const before = model.sources.notes.getSnapshot();
  expect(await model.write("   ")).toBe(false);
  expect(model.sources.notes.getSnapshot()).toBe(before);
});

test("with no way to the city a note written through the model is kept here and listed as waiting", async () => {
  r = await rig({ city: true });
  r.online(false);
  const model = await modelOn(r);
  await model.write("断网时写的");
  expect(listed(model)).toEqual([["断网时写的", true, false]]);
});

test("a note this device comes to hold by other ways shows in the model's source by itself", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r);
  await vi.waitFor(() => expect(model.sources.notes.getSnapshot().ready).toBe(true));
  const told = vi.fn();
  model.sources.notes.subscribe(told);
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await writeNote(store, NOTE_TYPE, CITY, "另一处写的");
  await vi.waitFor(() => expect(listed(model)).toEqual([["另一处写的", false, false]]));
  expect(told).toHaveBeenCalled();
});

test("with no one on this device there is no page, and nothing is written", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r, () => undefined);
  await vi.waitFor(() => expect(model.sources.notes.getSnapshot()).toEqual({ by: undefined, ready: true, list: [] }));
  await expect(model.write("没有身份")).rejects.toThrow("要先登录。");
});
