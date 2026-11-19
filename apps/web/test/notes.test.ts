// 日志's notes (src/notes.ts): what the page writes is what it reads back.
// A note is written through a plugin granted only its type, as the shell's
// own is, on a real device store over a real host (packages/device's rig):
// it is in the list at once, also while the city cannot be reached, and after
// the page is opened again; one the city refuses at once is not kept, and the
// write says why (the page shows it under the field).

import { afterEach, expect, test } from "vitest";
import { ALICE, CITY, type Rig, rig } from "../../../packages/device/test/rig.ts";
import { readNotes, writeNote } from "../src/notes.ts";

/** src/config.ts NOTE_TYPE (that module reads the page's location, which a test in Node has not). */
const NOTE_TYPE = "pol/note";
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
