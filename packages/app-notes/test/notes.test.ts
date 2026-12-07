import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { identityOf } from "@pol/contract/identity";
import { CityService, KeyService, LinkService, ProjectionService, RecordClient } from "@pol/device";
import { NodeStorageService } from "@pol/device/node-storage";
import { randomSecretKey } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { ALICE, CITY, type Rig, rig } from "../../device/test/rig.ts";
import * as appNotes from "../src/index.ts";
import { NOTE_TYPE, type NotesModel, notesModel, readNotes, writeNote } from "../src/index.ts";

let r: Rig | undefined;
const tempDirs: string[] = [];

afterEach(async () => {
  await r?.stop();
  r = undefined;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const texts = (notes: Awaited<ReturnType<typeof readNotes>>): unknown[] => notes.map((n) => n.body?.text);

test("a note written is in the list at once, and again when the device is opened again", async () => {
  r = await rig({ city: true });
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  expect(await writeNote(store, NOTE_TYPE, CITY, "  first note  ")).toBe(true);
  expect(await writeNote(store, NOTE_TYPE, CITY, "second note")).toBe(true);
  expect(await writeNote(store, NOTE_TYPE, CITY, "   ")).toBe(false);
  expect(texts(await readNotes(store, NOTE_TYPE, ALICE))).toEqual(["second note", "first note"]);

  const again = await r.reopen();
  expect(texts(await readNotes(again.store, NOTE_TYPE, ALICE))).toEqual(["second note", "first note"]);
});

test("with no way to the city a note is kept here and listed as waiting", async () => {
  r = await rig({ city: true });
  r.online(false);
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await writeNote(store, NOTE_TYPE, CITY, "offline note");
  const [note] = await readNotes(store, NOTE_TYPE, ALICE);
  expect(note).toMatchObject({ body: { text: "offline note" }, pending: true, unkept: false });
});

test("a note the city refuses at once is not kept, and the write says why", async () => {
  r = await rig({ city: true, accepts: (header) => header.type !== NOTE_TYPE });
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await expect(writeNote(store, NOTE_TYPE, CITY, "refused")).rejects.toThrow(/./);
  expect(await readNotes(store, NOTE_TYPE, ALICE)).toEqual([]);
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

const listed = (model: NotesModel): unknown[] => model.sources.notes.getSnapshot().list.map((n) => [n.text, n.pending, n.unkept]);

test("the model lists, writes, and removes the person's notes from this device", async () => {
  r = await rig({ city: true });
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await writeNote(store, NOTE_TYPE, CITY, "earlier");
  const model = await modelOn(r);
  expect(model.sources.notes.getSnapshot()).toMatchObject({ by: ALICE, ready: false });
  await vi.waitFor(() => expect(model.sources.notes.getSnapshot().ready).toBe(true));
  expect(listed(model)).toEqual([["earlier", false, false]]);
  expect(await model.write("  second ")).toBe(true);
  expect(listed(model)).toEqual([
    ["second", false, false],
    ["earlier", false, false],
  ]);
  const allRows = await model.list();
  expect(allRows).toHaveLength(2);
  const targetKey = allRows[0]?.key ?? "";
  expect(await model.remove(targetKey)).toBe(true);
  expect(await model.remove("non-existent-key")).toBe(false);
  expect(await model.remove("   ")).toBe(false);
  expect((await model.list()).map((n) => n.text)).toEqual(["earlier"]);

  const before = model.sources.notes.getSnapshot();
  expect(await model.write("   ")).toBe(false);
  expect(model.sources.notes.getSnapshot()).toBe(before);
});

test("with no way to the city a note written through the model is kept here and listed as waiting", async () => {
  r = await rig({ city: true });
  r.online(false);
  const model = await modelOn(r);
  await model.write("offline note");
  expect(listed(model)).toEqual([["offline note", true, false]]);
});

test("a note this device comes to hold by other ways shows in the model's source when subscribed", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r);
  const told = vi.fn();
  const stop = model.sources.notes.subscribe(told);
  await vi.waitFor(() => expect(model.sources.notes.getSnapshot().ready).toBe(true));
  const store = await r.granted([NOTE_TYPE], async (s) => s);
  await writeNote(store, NOTE_TYPE, CITY, "elsewhere");
  await vi.waitFor(() => expect(listed(model)).toEqual([["elsewhere", false, false]]));
  expect(told).toHaveBeenCalled();
  stop();
});

test("with no one on this device nothing is listed or written", async () => {
  r = await rig({ city: true });
  const model = await modelOn(r, () => undefined);
  await vi.waitFor(() => expect(model.sources.notes.getSnapshot()).toEqual({ by: undefined, ready: true, list: [] }));
  await expect(model.write("no identity")).rejects.toThrow("Sign in first.");
  await expect(model.remove("k1")).rejects.toThrow("Sign in first.");
});

test("app-notes plugin provides model.notes headlessly and persists across NodeStorageService restarts", async () => {
  const dir = join(tmpdir(), `pol-app-notes-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  tempDirs.push(dir);
  const secret = randomSecretKey();

  const bootHeadless = async (): Promise<Context> => {
    const root = new Context();
    root.on("link/fetch", () => Promise.reject(new TypeError("offline")));
    await root.use(NodeStorageService, { dir });
    await root.use(KeyService, { sensitive: [] });
    root.keys.load(identityOf(ALICE, secret));
    await root.use(LinkService, { origin: "http://127.0.0.1:9" });
    await root.use(CityService, { city: CITY, label: "Test City" });
    await root.use(RecordClient, { directory: "http://127.0.0.1:9", dev: true, name: `pol-records:${ALICE}` });
    await root.use(ProjectionService, { settleMs: 0 });
    await root.intercept("keys", { types: [NOTE_TYPE] }).use(appNotes);
    return root;
  };

  const root1 = await bootHeadless();
  const model1 = root1.get("model.notes") as NotesModel;
  expect(await model1.write("persisted note 1")).toBe(true);
  expect(await model1.write("persisted note 2")).toBe(true);
  expect((await model1.list()).map((n) => n.text)).toEqual(["persisted note 2", "persisted note 1"]);
  await root1.nodeStorage.flush();
  await root1.fiber.dispose();

  const root2 = await bootHeadless();
  const model2 = root2.get("model.notes") as NotesModel;
  const reopened = await model2.list();
  expect(reopened.map((n) => n.text)).toEqual(["persisted note 2", "persisted note 1"]);
  await root2.fiber.dispose();
});
