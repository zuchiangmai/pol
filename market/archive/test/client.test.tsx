// @vitest-environment happy-dom

import { cell, recapBlockId } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { articleBytes } from "../src/article.ts";
import * as client from "../src/client/index.ts";
import type { ArchiveFace } from "../src/client/store.ts";
import { archiveCommands } from "../src/commands.ts";
import { eventMaterialsOf } from "../src/event-materials.ts";
import * as archiveApp from "../src/index.ts";
import type { Archive, ArchiveModel, ArcNewItem } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
let frame: Framed | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

function modelOf(archive: Archive = archiveOf({})) {
  const added: { chan: string; item: ArcNewItem; priv: boolean }[] = [];
  const designed: unknown[] = [];
  const cards: string[] = [];
  const no = async (): Promise<never> => {
    throw new Error("You don’t have permission.");
  };
  const archiveCell = cell(archive);
  const newChannel = vi.fn(async () => data.TOPIC);
  const commands = archiveCommands({
    readArchive: async () => archiveCell.getSnapshot(),
    setPref: async () => {},
    newChannel,
    async addItem(chan, item, priv = false) {
      added.push({ chan, item, priv });
      return "9".repeat(64);
    },
    addDeck: async () => "9".repeat(64),
    connect: async () => {},
    autoCollect: async () => {},
    reorder: async () => {},
    edit: async () => {},
    dropChannel: async () => {},
    comment: async () => {},
    mark: no,
    composeArticle: no,
    saveFlips: async () => {},
    setCredits: async () => {},
    setCollectionCredits: async () => {},
    saveArticle: async () => {},
    translateTake: async () => ({ done: 0, total: 0 }),
    transcribeTake: async () => {},
    transcriptVersions: async () => ({ previous: { segs: [] }, current: { segs: [] } }),
    importTranscript: async () => 0,
    fillCard: async () => {},
    async card(url) {
      cards.push(url);
      return { title: "Opening night", site: "Example" };
    },
    readFile: async () => undefined,
    loadTapes: async () => {},
    loadSearchTranscripts: () => {},
    loadReports: async () => {},
    async design(payload) {
      designed.push(payload);
      return { items: [] };
    },
  });
  const model: ArchiveModel = { sources: { archive: archiveCell, pref: cell({}) }, commands };
  return { model, added, designed, cards, newChannel, archiveCell };
}

async function up(m: ArchiveModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "archive")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.archive", m) }, "archive"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "archive")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "archive");
  return { app, face: entry?.inject?.() as unknown as ArchiveFace };
}

test("the plugin comes up with the app's model, draws the archive in main, says a refusal in the person's words, and goes with the app", async () => {
  const { model } = modelOf(archiveOf({ community: true }));
  const { app, face } = await up(model);
  const box = frame?.box as HTMLElement;
  frame?.open("archive");
  await vi.waitFor(() => expect(box.querySelector(".ar-row")).not.toBeNull(), { timeout: 5000 });
  expect([...box.querySelectorAll(".ar-row-n")].map((b) => b.textContent)).toEqual(["城史"]);
  (box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)") as HTMLElement | null)?.click();
  await vi.waitFor(() => expect(box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)")?.getAttribute("aria-pressed")).toBe("true"));
  frame?.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".ar-frame")).toBeNull());
  frame?.open("archive");
  await vi.waitFor(() => expect(box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)")?.getAttribute("aria-pressed")).toBe("true"));
  await expect(face.mark(data.TEXT, "hide")).rejects.toThrow("You don’t have permission");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ar-frame")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "archive")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((entry) => entry.options.key === "archive")).toBe(false);
});

test("under the shell, a block's layer has the focus once it is open, and its cell has it again once it is closed", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const { model } = modelOf(archiveOf({ community: true }));
  await up(model);
  const box = frame?.box as HTMLElement;
  frame?.open("archive", `c/${data.EVENT}`);
  const cell = await vi.waitFor(() => {
    const got = box.querySelector<HTMLElement>(`[data-block="${data.PHOTO}"] > a.ar-pick`);
    if (!got) throw new Error("no wall yet");
    return got;
  });
  const hold = (e: Event): void => e.preventDefault();
  window.addEventListener("click", hold, true);
  cell.click();
  window.removeEventListener("click", hold, true);
  frame?.open("archive", `c/${data.EVENT}/b/${data.PHOTO}`);
  const dialog = await vi.waitFor(() => {
    const got = box.querySelector<HTMLElement>('[role="dialog"]');
    if (!got) throw new Error("no layer yet");
    return got;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.activeElement).toBe(dialog);
  frame?.open("archive", `c/${data.EVENT}`);
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.activeElement).toBe(cell);
  frame?.open("archive", "");
  await vi.waitFor(() => expect(box.querySelector(".ar-wall")).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.activeElement?.classList.contains("pol-page")).toBe(true);
});

interface Carried {
  readonly types: readonly string[];
  readonly files: readonly File[];
  dropEffect: string;
  getData(type: string): string;
}
const carrying = (files: readonly File[], words: Readonly<Record<string, string>> = {}): Carried => ({
  types: [...(files.length ? ["Files"] : []), ...Object.keys(words)],
  files,
  dropEffect: "none",
  getData: (type) => words[type] ?? "",
});
const FILES: Carried = { types: ["Files"], files: [], dropEffect: "none", getData: () => "" };
function send(at: EventTarget, type: string, what: Carried): boolean {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, type === "paste" ? "clipboardData" : "dataTransfer", { value: what });
  at.dispatchEvent(e);
  return e.defaultPrevented;
}

async function wideAt(sub: string, archive?: Archive, width = 1280) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  const m = modelOf(archive);
  const { app } = await up(m.model);
  const box = frame?.box as HTMLElement;
  frame?.open("archive", sub);
  await vi.waitFor(() => expect(box.querySelector(sub ? ".ar-wh" : ".ar-sp-head")).not.toBeNull(), { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { ...m, app, box };
}
const sheet = (): HTMLElement | null => document.querySelector(".aa-sheet");
const trayOf = (): string[] => [
  ...[...document.querySelectorAll(".aa-pic")].map(() => "image"),
  ...[...document.querySelectorAll(".aa-row")].map((r) => r.getAttribute("data-kind") ?? ""),
];
const destOf = (): string | null | undefined => document.querySelector(".aa-dest .aa-sel > span")?.textContent;
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

test("on a wide screen, files dragged over an event's page show one quiet line, and dropped open 添加素材 there with them in its tray", async () => {
  const { app, box } = await wideAt(`c/${data.EVENT}`);
  const cell = box.querySelector(".ar-wc") as HTMLElement;
  expect(send(cell, "dragenter", FILES)).toBe(false);
  expect(send(cell, "dragover", FILES)).toBe(true);
  await vi.waitFor(() => expect(document.querySelector(".ar-drop")?.textContent).toBe("Drop files here, or paste links and text"));
  send(cell, "dragleave", FILES);
  await vi.waitFor(() => expect(document.querySelector(".ar-drop")).toBeNull());
  expect(sheet()).toBeNull();

  const pdf = new File([new Uint8Array([1, 2, 3])], "talk.pdf", { type: "application/pdf" });
  const pic = new File([new Uint8Array([4, 5, 6])], "stage.png", { type: "image/png" });
  send(cell, "dragenter", FILES);
  send(cell, "dragover", FILES);
  expect(send(cell, "drop", carrying([pdf, pic]))).toBe(true);
  await vi.waitFor(() => expect(sheet()).not.toBeNull());
  expect(destOf()).toBe("城邦夜谈：身份怎么带走");
  expect(trayOf()).toEqual(["image", "file"]);
  expect(document.querySelector(".ar-drop")).toBeNull();

  const off = vi.spyOn(document, "removeEventListener");
  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ar-frame")).toBeNull());
  expect(off.mock.calls.map(([type]) => type)).toEqual(expect.arrayContaining(["drop", "paste", "dragover", "dragenter", "dragleave"]));
});

test("a link dropped on a topic's page opens 添加素材 with the topic as the place and the link in its tray, and is added there", async () => {
  const { box, added, cards } = await wideAt(`c/${data.TOPIC}`);
  const url = "https://example.org/opening-night";
  const link = carrying([], { "text/uri-list": url, "text/plain": url });
  send(box.querySelector(".ar-wh") as HTMLElement, "dragenter", link);
  send(box.querySelector(".ar-wh") as HTMLElement, "dragover", link);
  expect(send(box.querySelector(".ar-wh") as HTMLElement, "drop", link)).toBe(true);
  await vi.waitFor(() => expect(sheet()).not.toBeNull());
  expect(destOf()).toBe("城史");
  expect(trayOf()).toEqual(["link"]);
  await vi.waitFor(() => expect(cards).toEqual([url]));
  const go = await vi.waitFor(() => {
    const got = document.querySelector<HTMLButtonElement>(".aa-go");
    if (!got) throw new Error("no 添加 yet");
    return got;
  });
  go.click();
  await vi.waitFor(() => expect(added.map((a) => [a.chan, a.item.kind])).toEqual([[data.TOPIC, "link"]]));
});

test("words pasted on a topic's page, with the focus in no field, open 添加素材 there with them in its tray", async () => {
  await wideAt(`c/${data.TOPIC}`);
  expect(send(document.body, "paste", carrying([], { "text/plain": "开幕夜的流程" }))).toBe(true);
  await vi.waitFor(() => expect(sheet()).not.toBeNull());
  expect(destOf()).toBe("城史");
  expect(trayOf()).toEqual(["text"]);
  expect((document.querySelector(".aa-row .aa-ti") as HTMLTextAreaElement).value).toBe("开幕夜的流程");
});

test("a paste in a field or an editable element is typing: nothing opens", async () => {
  const { box } = await wideAt(`c/${data.TOPIC}`);
  Object.assign(document, { execCommand: () => true });
  const title = box.querySelector('[data-edit="title"]') as HTMLElement;
  title.focus();
  send(title, "paste", carrying([], { "text/plain": "新的名字" }));
  await settled();
  expect(sheet()).toBeNull();
  const field = document.createElement("input");
  box.querySelector(".ar-wh")?.append(field);
  field.focus();
  expect(send(field, "paste", carrying([], { "text/plain": "https://example.org/a" }))).toBe(false);
  await settled();
  expect(sheet()).toBeNull();
});

test("with a sheet open, what is dropped or pasted on the page is not taken: the sheet takes its own", async () => {
  const { box } = await wideAt(`c/${data.TOPIC}`);
  (box.querySelector(".ar-add-b") as HTMLElement).click();
  await vi.waitFor(() => expect(sheet()).not.toBeNull());
  expect(send(document.body, "paste", carrying([], { "text/plain": "开幕夜的流程" }))).toBe(false);
  const pdf = new File([new Uint8Array([1])], "talk.pdf", { type: "application/pdf" });
  expect(send(box.querySelector(".ar-wh") as HTMLElement, "dragover", FILES)).toBe(false);
  expect(send(box.querySelector(".ar-wh") as HTMLElement, "drop", carrying([pdf]))).toBe(false);
  await settled();
  expect(document.querySelectorAll(".aa-sheet")).toHaveLength(1);
  expect(trayOf()).toEqual([]);
  expect(document.querySelector(".ar-drop")).toBeNull();
});

test("someone who may not add to the page, the space page, and a phone take no drop and no paste", async () => {
  const base = archiveOf({});
  const closed: Archive = {
    ...base,
    chans: new Map([...base.chans].map(([id, c]) => [id, id === data.TOPIC ? { ...c, may: { add: false, file: false } } : c])),
    dests: base.dests.filter((d) => d.id !== data.TOPIC),
  };
  const pdf = new File([new Uint8Array([1])], "talk.pdf", { type: "application/pdf" });
  const tries = (at: HTMLElement): boolean[] => [
    send(at, "dragover", FILES),
    send(at, "drop", carrying([pdf])),
    send(document.body, "paste", carrying([], { "text/plain": "开幕夜的流程" })),
  ];
  const { box } = await wideAt(`c/${data.TOPIC}`, closed);
  expect(box.querySelector(".ar-add-b")?.getAttribute("data-add")).toBe("");
  expect(tries(box.querySelector(".ar-wh") as HTMLElement)).toEqual([false, false, false]);
  await settled();
  expect(sheet()).toBeNull();
  expect(document.querySelector(".ar-drop")).toBeNull();
  await root?.fiber.dispose();
  document.body.replaceChildren();

  const home = await wideAt("");
  expect(tries(home.box.querySelector(".ar-sp-head") as HTMLElement)).toEqual([false, false, false]);
  await settled();
  expect(sheet()).toBeNull();
  await root?.fiber.dispose();
  document.body.replaceChildren();

  const phone = await wideAt(`c/${data.TOPIC}`, undefined, 390);
  expect(tries(phone.box.querySelector(".ar-wh") as HTMLElement)).toEqual([false, false, false]);
  await settled();
  expect(sheet()).toBeNull();
});

interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const TestArchiveEvent = ({ renderSlot }: { readonly renderSlot: (name: string, owner: object) => ReactNode }): ReactNode =>
  createElement("div", { className: "ev" }, renderSlot("events.materials", { sub: data.EVENTS[0]?.ref }));

test("the archive's way in goes into the places an event's page leaves, and goes with the app", async () => {
  const { model } = modelOf();
  const { app } = await up(model);
  const slots = root?.slots as unknown as AnyPlace;
  const places = ["events.strip", "events.recap"] as const;
  slots.register(
    {
      name: "main",
      key: "events",
      children: Object.fromEntries(places.map((p) => [p, { kind: "list", scope: "root" }])),
      inject: () => ({}),
    },
    TestArchiveEvent,
  );
  for (const p of places) await vi.waitFor(() => expect(slots.entriesOfSlot(p).map((e) => e.options.id)).toEqual(["archive"]));
  await app.dispose();
  for (const p of places) await vi.waitFor(() => expect(slots.entriesOfSlot(p)).toEqual([]));
});

test("Demos groups visible, approved materials and recognizes a recording and a slide file without exposing hidden sources", async () => {
  const base = archiveOf({});
  const event = data.EVENTS[0];
  const c = base.chans.get(data.EVENT);
  const item = base.blocks.get(data.PHOTO);
  if (!event || !c || !item) throw new Error("Missing event materials");
  const archive = { ...base, chans: new Map(base.chans).set(c.id, { ...c, list: c.list.filter((x) => x.block === item.id) }) };
  const { model, archiveCell } = modelOf(archive);
  await up(model);
  const slots = root?.slots;
  if (!slots) throw new Error("Missing slots");
  slots.register(
    { name: "main", key: "demos", children: { "demos.materials": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
    ({ sub, renderSlot }) => (
      <>
        {renderSlot("demos.materials", { sub, view: "summary" }, { entryKey: "archive" })}
        {renderSlot("demos.materials", { sub, view: "organized" }, { entryKey: "archive" })}
      </>
    ),
  );
  frame?.open("demos", event.ref);
  const summary = () => frame?.box.querySelector(".arc-agent-summary");
  const status = () => eventMaterialsOf(archiveCell.getSnapshot()).get(event.ref);
  expect(status()).toEqual({ sources: "other", canUpload: true });
  await vi.waitFor(() => expect(summary()?.querySelector(".arc-kind-image")).toBeTruthy());
  for (const kind of ["questions", "transcript"] as const) {
    const title = `Workshop ${kind}`;
    archiveCell.set({ ...archive, blocks: new Map(archive.blocks).set(item.id, { ...item, kind, title }) });
    await vi.waitFor(() => expect(summary()?.querySelector(`.arc-kind-${kind}`)).toBeTruthy());
    expect(frame?.box.querySelector(".arc-agent-organized button")?.textContent).toContain(title);
  }
  for (const patch of [{ private: true }, { waiting: true }, { may: { ...item.may, see: false } }]) {
    archiveCell.set({ ...archive, blocks: new Map(archive.blocks).set(item.id, { ...item, ...patch }) });
    expect(status()).toEqual({ sources: "empty", canUpload: true });
    await vi.waitFor(() => expect(summary()?.getAttribute("data-empty")).toBe("true"));
    expect(summary()?.querySelector(".arc-kind-image")).toBeNull();
    expect(frame?.box.querySelector(".arc-agent-organized")?.textContent).toContain("No materials yet");
    archiveCell.set(archive);
    await vi.waitFor(() => expect(summary()?.querySelector(".arc-kind-image")).toBeTruthy());
  }
  const recording = { ...item, kind: "audio" as const, id: "sound", title: "Garden talk" };
  const slides = {
    ...item,
    kind: "file" as const,
    title: "Seed sharing",
    files: [{ name: "garden.pptx", type: "", size: 10, file: "garden" }],
  };
  const list = [recording.id, item.id].map((block) => ({ block, chan: c.id, by: item.by, at: item.at, own: true }));
  const pair = {
    ...archive,
    chans: new Map(archive.chans).set(c.id, { ...c, list }),
    blocks: new Map(archive.blocks).set(recording.id, recording).set(item.id, slides),
  };
  archiveCell.set(pair);
  expect(status()?.sources).toBe("pair");
  const published = { ...slides, kind: "recap" as const, articles: new Map([["", { title: "How to save seeds", sections: [] }]]) };
  archiveCell.set({ ...pair, blocks: new Map(pair.blocks).set(item.id, published) });
  expect(status()?.sources).toBe("article");
  const organized = () => frame?.box.querySelector(".arc-agent-organized")?.textContent;
  await vi.waitFor(() => expect(organized()).toContain("Recaps · 1"));
  archiveCell.set({ ...pair, blocks: new Map(pair.blocks).set(item.id, { ...published, private: true }) });
  expect(status()?.sources).toBe("recording");
  await vi.waitFor(() => expect(organized()).not.toContain("Recaps · 1"));
  archiveCell.set({ ...pair, blocks: new Map(pair.blocks).set(item.id, { ...slides, waiting: true }) });
  expect(status()?.sources).toBe("recording");
  archiveCell.set({ ...pair, blocks: new Map(pair.blocks).set(recording.id, { ...recording, private: true }) });
  expect(status()?.sources).toBe("slides");
  archiveCell.set({ ...archive, chans: new Map(archive.chans).set(c.id, { ...c, ev: { ...event, state: "cancelled" } }) });
  expect(status()).toBeUndefined();
  await vi.waitFor(() => expect(summary()).toBeNull());
  expect(eventMaterialsOf({ ...archive, closed: true }).size).toBe(0);
});

test("the agent uploads to the selected event only and loses the entry when access ends", async () => {
  const archive = archiveOf({});
  const { model, added, archiveCell } = modelOf(archive);
  const { app } = await up(model);
  const slots = root?.slots;
  if (!slots) throw new Error("Missing slots");
  slots.register(
    { name: "main", key: "demos", children: { "demos.materials": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
    ({ sub, renderSlot }) => renderSlot("demos.materials", { sub }, { entryKey: "archive" }),
  );
  const upload = () => frame?.box.querySelector<HTMLButtonElement>("[data-upload]");
  const event = data.EVENTS[0];
  const chan = archive.chans.get(data.EVENT);
  if (!event || !chan) throw new Error("Missing event");
  frame?.open("demos", event.ref);
  await vi.waitFor(() => expect(upload()?.textContent).toBe("Upload Materials"));
  upload()?.click();
  await vi.waitFor(() => expect(document.querySelector(".aa-locked .aa-dest-name")?.textContent).toBe(event.title));
  expect(document.querySelector(".aa-sel")).toBeNull();
  const file = new File([JSON.stringify({ doc_id: "deck-id" })], "talk.gslides", { type: "application/json" });
  const body = document.querySelector(".aa-body");
  if (!body) throw new Error("Missing drop area");
  send(body, "drop", carrying([file]));
  await vi.waitFor(() => expect(trayOf()).toEqual(["file"]));
  document.querySelector<HTMLButtonElement>(".aa-go")?.click();
  await vi.waitFor(() =>
    expect(added).toMatchObject([{ chan: data.EVENT, item: { kind: "link", url: "https://docs.google.com/presentation/d/deck-id/edit" } }]),
  );
  const confirmation = () => frame?.box.querySelector(".arc-agent-added[role=status]");
  await vi.waitFor(() => expect(sheet()).toBeNull());
  expect(confirmation()?.textContent).toBe("Added 1 item");
  upload()?.click();
  await vi.waitFor(() => expect(sheet()).not.toBeNull());
  expect(confirmation()).toBeNull();
  archiveCell.set({ ...archive, chans: new Map(archive.chans).set(chan.id, { ...chan, may: { add: false, file: false } }) });
  await vi.waitFor(() => expect(upload()).toBeNull());
  expect(sheet()).toBeNull();
  archiveCell.set(archive);
  await vi.waitFor(() => expect(upload()).not.toBeNull());
  expect(sheet()).toBeNull();
  archiveCell.set({ ...archive, chans: new Map(archive.chans).set(chan.id, { ...chan, ev: { ...event, state: "cancelled" } }) });
  await vi.waitFor(() => expect(upload()).toBeNull());
  archiveCell.set(archive);
  await vi.waitFor(() => expect(upload()).not.toBeNull());
  frame?.open("demos", data.TOPIC);
  await vi.waitFor(() => expect(upload()).toBeNull());
  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("demos.materials")).toEqual([]));
});

interface DeskPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly {
    readonly options: { readonly id?: string; readonly label?: string | (() => string) };
    readonly inject?: () => unknown;
  }[];
}

type DrawsWidget = (name: "desk.widget", owner: object, opts: { readonly only: string }) => ReactNode;

test("its widget 最新分享的素材 goes into the home's desk.widget place, is drawn there, and leaves with the app", async () => {
  const { model } = modelOf();
  const { app } = await up(model);
  const slots = root?.slots as unknown as DeskPlace;
  const owner = { size: "medium", mark: { icon: "p-shelves", ground: "p-shelves" }, name: "Latest Shared" };
  slots.register(
    { name: "main", key: "Desk", children: { "desk.widget": { kind: "list", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }: { readonly renderSlot: DrawsWidget }) =>
      createElement("div", { className: "desk-test" }, renderSlot("desk.widget", owner, { only: "archive/latest" })),
  );
  const keys = (): string[] =>
    slots.entriesOfSlot("desk.widget").map((e) => {
      const { label } = e.options;
      const face = e.inject?.() as { readonly widget?: { readonly shape: string; readonly page?: string } };
      return `${e.options.id}:${typeof label === "function" ? label() : label}:${face.widget?.shape}:${face.widget?.page}`;
    });
  await vi.waitFor(() =>
    expect(keys()).toEqual([
      "archive/recaps:Missing Media:large:admin",
      "archive/recordings:Recent Recordings:medium:share",
      "archive/latest:Latest Shared:medium:share",
    ]),
  );
  const box = frame?.box as HTMLElement;
  frame?.open("Desk");
  await vi.waitFor(() => expect(box.querySelectorAll(".desk-test .arc-w-item").length).toBeGreaterThan(0), { timeout: 5000 });
  expect(box.querySelector(".desk-test .dc-head-title")?.textContent).toBe("Latest Shared");
  await app.dispose();
  await vi.waitFor(() => expect(keys()).toEqual([]));
  expect(box.querySelector(".desk-test .dc")).toBeNull();
});

test("the client passes the requested collection owner to the model through the command", async () => {
  const { model, newChannel } = modelOf(archiveOf({ steward: true }));
  const { face } = await up(model);
  await face.newChannel("Townhall", false, data.CITY.id);
  expect(newChannel).toHaveBeenCalledWith("Townhall", false, data.CITY.id, {});
});

test("an item of the add sheet reaches the model as the app takes it; a link's card is asked once and fills in what was added", async () => {
  const { model, added, cards } = modelOf();
  const { face } = await up(model);
  await face.add(data.TOPIC, { id: "t0", kind: "text", title: "", body: "第一行\n第二行" }, false, null);
  expect(added.at(-1)).toEqual({ chan: data.TOPIC, item: { kind: "text", title: "第一行", body: "第一行\n第二行" }, priv: false });

  const url = "https://example.org/opening-night";
  expect(await face.card(url)).toEqual({ title: "Opening night", site: "Example" });
  expect(await face.card(url)).toEqual({ title: "Opening night", site: "Example" });
  expect(cards).toEqual([url]);
  await face.add(data.EVENT, { id: "t1", kind: "link", title: "", url }, true, { creator: [{ name: "一位讲者" }] });
  expect(added.at(-1)).toEqual({
    chan: data.EVENT,
    item: { kind: "link", title: "opening night", url, site: "Example", creator: [{ name: "一位讲者" }] },
    priv: true,
  });
  await expect(face.add(data.EVENT, { id: "t2", kind: "text", title: "", body: " " }, false, null)).rejects.toThrow(
    "Write something first",
  );
});

test("archives a Google Slides shortcut as its link, preserving visibility and discarding account details", async () => {
  const { model, added } = modelOf();
  const { face } = await up(model);
  const file = new File([JSON.stringify({ doc_id: "deck-id", email: "account" })], "talk.gslides", { type: "application/json" });
  await face.add(data.EVENT, { id: "g1", kind: "file", file, title: "Talk" }, true, null);
  expect(added).toEqual([
    { chan: data.EVENT, item: { kind: "link", title: "Talk", url: "https://docs.google.com/presentation/d/deck-id/edit" }, priv: true },
  ]);
  const fake = new File([JSON.stringify({ url: "https://example.org/link" })], "fake.gslides");
  await expect(face.add(data.EVENT, { id: "g2", kind: "file", file: fake, title: "Bad" }, false, null)).rejects.toThrow();
  expect(added).toHaveLength(1);
});

test("a file is checked before it is read: PDF, PPTX, and short videos where files may go, pictures elsewhere", async () => {
  const { model, added } = modelOf();
  const { face } = await up(model);
  const ppt = new File([new Uint8Array([1, 2, 3])], "talk.ppt", { type: "application/vnd.ms-powerpoint" });
  const pdf = new File([new Uint8Array([1, 2, 3])], "talk.pdf", { type: "application/pdf" });
  const badMp4 = new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], "bad.mp4", { type: "video/mp4" });
  const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const mp4 = new File([mp4Bytes], "highlight.mp4", { type: "video/mp4" });
  await expect(face.add(data.TOPIC, { id: "f0", kind: "file", title: "talk", file: pdf }, false, null)).rejects.toThrow();
  await expect(face.add(data.TOPIC, { id: "v0", kind: "video", title: "highlight", file: mp4 }, false, null)).rejects.toThrow();
  await expect(face.add(data.EVENT, { id: "f1", kind: "file", title: "talk", file: ppt }, false, null)).rejects.toThrow();
  await expect(face.add(data.EVENT, { id: "f2", kind: "file", title: "talk", file: pdf }, false, null)).rejects.toThrow();
  await expect(face.add(data.EVENT, { id: "v1", kind: "video", title: "bad", file: badMp4 }, false, null)).rejects.toThrow();
  expect(added).toEqual([]);

  await face.add(data.EVENT, { id: "v2", kind: "video", title: "开场短视频", file: mp4 }, false, null);
  expect(added).toEqual([
    {
      chan: data.EVENT,
      item: { kind: "video", title: "开场短视频", bytes: mp4Bytes, type: "video/mp4", name: "highlight.mp4" },
      priv: false,
    },
  ]);
});

test("AI 整理 queues only requested public uploads, leaving a manually edited title intact", async () => {
  const { model, added, designed } = modelOf();
  const { face } = await up(model);
  const item = { id: "a", kind: "link" as const, title: "Opening night", url: "https://example.org/a" };
  await face.add(data.EVENT, { ...item, tidy: true, edited: true }, false, null);
  await face.add(data.EVENT, { ...item, tidy: true }, true, null);
  await face.add(data.EVENT, item, false, null);
  expect(added[0]?.item.tidy).toEqual({ lang: "en", keepTitle: true });
  expect(added[1]?.item.tidy).toBeUndefined();
  expect(added[2]?.item.tidy).toBeUndefined();
  expect(designed).toHaveLength(0);
});

test("renders real archive space shell and SectionSkeleton while cold syncing", async () => {
  const { model } = modelOf({ ...archiveOf({}), read: false, chans: new Map(), blocks: new Map(), dests: [] });
  await up(model);
  const box = frame?.box as HTMLElement;
  frame?.open("archive");
  await vi.waitFor(() => expect(box.querySelector(".ar-sp-head")).not.toBeNull());
  expect(box.querySelector(".ar-sp-tools .ar-seg")).not.toBeNull();
  expect(box.querySelector(".ar-space .ui-sec-skel")).not.toBeNull();
  expect(box.querySelector(".ui-skel")).toBeNull();
});

test("the Plaza reader mounts on demand, changes editions, and drops its body when withdrawn", async () => {
  const base = archiveOf({});
  const item = base.blocks.get(data.PHOTO);
  if (!item) throw new Error("Missing test photo");
  const article = (text: string) => ({
    title: text,
    sections: [
      {
        t: 0,
        slide: 1,
        title: "A first look",
        paragraphs: [
          { t: 0, text, marks: [[0, 4]] as const },
          { t: 2, text: "A slide caption", kind: "figure" as const, slide: 1 },
        ],
      },
    ],
  });
  const deck = {
    ...item,
    kind: "deck" as const,
    articles: new Map([
      ["en", article("Open questions")],
      ["fr", article("Une question")],
    ]),
  };
  const archive = { ...base, blocks: new Map(base.blocks).set(item.id, deck) };
  const { model, archiveCell } = modelOf(archive);
  const { app } = await up(model);
  const slots = root?.slots;
  if (!slots || !frame) throw new Error("Missing test slots");
  slots.register(
    { name: "main", key: "plaza", children: { "plaza.article": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
    ({ sub, renderSlot }) => {
      const source = { blockId: item.id, language: sub, lang: sub };
      return (
        <>
          <h1>{renderSlot("plaza.article", { ...source, heading: "Talk" }, { entryKey: "archive" })}</h1>
          {renderSlot("plaza.article", source, { entryKey: "archive" })}
        </>
      );
    },
  );
  const { box } = frame;
  frame.open("plaza", "en");
  await vi.waitFor(() => expect(box.querySelector("article strong")?.textContent).toBe("Open"));
  expect(box.querySelector("h1")?.textContent).toBe("Open questions");
  expect(box.querySelector(".ar-ms-toc")).toBeNull();
  expect(box.querySelector("figcaption")?.textContent).toBe("A slide caption");
  frame.open("plaza", "fr");
  await vi.waitFor(() => expect(box.querySelector("article")?.textContent).toContain("Une question"));
  expect(box.querySelector("article")?.lang).toBe("fr");
  expect(box.querySelector("h1")?.textContent).toBe("Une question");
  expect(box.textContent).not.toContain("Open questions");
  archiveCell.set({ ...archive, blocks: new Map(archive.blocks).set(item.id, { ...deck, private: true }) });
  await vi.waitFor(() => expect(box.querySelector("article")).toBeNull());
  expect(box.textContent).not.toContain("A slide caption");
  expect(box.querySelector("h1")?.textContent).toBe("Talk");
  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("plaza.article")).toEqual([]));
});

test("the Plaza preview samples only the selected published edition and never opens slides", async () => {
  const base = archiveOf({});
  const item = base.blocks.get(data.PHOTO);
  if (!item) throw new Error("Missing test photo");
  const section = {
    t: 0,
    slide: 1,
    title: "Introduction",
    paragraphs: [
      { t: 0, text: "An illustration", kind: "figure" as const, slide: 1 },
      { t: 1, text: "The first paragraph." },
    ],
  };
  const english = {
    title: "A longer read",
    lead: "In brief",
    sections: [section, { ...section, paragraphs: [{ t: 2, text: "reading ".repeat(420) }] }],
  };
  const french = { title: "Un récit", lead: "Une introduction assez longue.", sections: [section] };
  const { creator: _, creditText: __, ...plainItem } = item;
  const deck = {
    ...plainItem,
    kind: "deck" as const,
    files: [{ file: "slides", name: "Slides", type: "application/pdf", size: 100 }],
    articleCredits: new Map(["en", "fr"].map((lang) => [lang, { lang, by: item.by, key: lang }])),
    articles: new Map([["en", english]]),
  };
  const archive = { ...base, blocks: new Map(base.blocks).set(item.id, deck) };
  const { model, archiveCell } = modelOf(archive);
  const readFile = vi.fn(model.commands.readFile.run);
  const readRange = vi.fn(model.commands.readRange.run);
  await up({
    ...model,
    commands: {
      ...model.commands,
      readRange: { ...model.commands.readRange, run: readRange },
      readFile: { ...model.commands.readFile, run: readFile },
    },
  });
  if (!root || !frame) throw new Error("Missing test slots");
  root.slots.register(
    { name: "main", key: "plaza", children: { "plaza.article": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
    ({ sub, renderSlot }) =>
      renderSlot("plaza.article", { blockId: item.id, language: sub, lang: sub, heading: "Talk", preview: true }, { entryKey: "archive" }),
  );
  const { box } = frame;
  const text = (part: string) => box.querySelector(`.ar-preview-${part}`)?.textContent;
  frame.open("plaza", "en");
  await vi.waitFor(() => expect(text("title")).toBe(english.title));
  expect(text("excerpt")).toBe("The first paragraph.");
  expect(text("meta")).toBe("2 sections · 2 min read");
  expect(readRange).not.toHaveBeenCalled();
  frame.open("plaza", "fr");
  await vi.waitFor(() => expect(readRange).toHaveBeenCalledOnce());
  expect(readRange.mock.calls[0]?.[0]).toEqual({ ref: item.ref, part: "article", lang: "fr", limit: 1 });
  expect(text("title")).toBe("Talk");
  expect(text("excerpt")).toBe("");
  expect(text("meta")).toBe("");
  const loaded = { ...deck, articles: new Map(deck.articles).set("fr", french) };
  const pending = {
    ...loaded,
    title: "Pending",
    articleCredits: new Map([["fr", { lang: "fr", by: item.by, key: "fr", pending: true as const }]]),
  };
  archiveCell.set({ ...archive, blocks: new Map(archive.blocks).set(item.id, pending) });
  frame.open("plaza", "en");
  await vi.waitFor(() => expect(text("title")).toBe(english.title));
  frame.open("plaza", "fr");
  await vi.waitFor(() => expect(text("title")).toBe("Talk"));
  expect(text("excerpt")).toBe("");
  expect(text("meta")).toBe("");
  archiveCell.set({ ...archive, blocks: new Map(archive.blocks).set(item.id, loaded) });
  await vi.waitFor(() => expect(text("title")).toBe(french.title));
  expect(text("excerpt")).toBe(french.lead);
  expect(box.querySelector(".ar-preview-excerpt")?.getAttribute("lang")).toBe("fr");
  expect(text("meta")).toBe("1 min read");
  archiveCell.set({ ...archive, blocks: new Map(archive.blocks).set(item.id, { ...loaded, private: true }) });
  await vi.waitFor(() => expect(text("title")).toBe("Talk"));
  expect(text("excerpt")).toBe("");
  expect(text("meta")).toBe("");
  expect(readRange).toHaveBeenCalledOnce();
  expect(readFile).not.toHaveBeenCalled();
});

test("the Plaza preview renders article creators, inherits deck credits, and hides cleared or private credits", async () => {
  const base = archiveOf({});
  const item = base.blocks.get(data.PHOTO);
  if (!item) throw new Error("Missing test photo");
  const section = {
    t: 0,
    slide: 1,
    title: "Opening",
    paragraphs: [{ t: 1, text: "The first paragraph." }],
  };
  const english = {
    title: "Credited read",
    lead: "Short lead.",
    sections: [section, { ...section, paragraphs: [{ t: 2, text: "reading ".repeat(420) }] }],
  };
  const french = { title: "Inherited read", lead: "Une introduction assez longue.", sections: [section] };
  const deck = {
    ...item,
    kind: "deck" as const,
    files: [{ file: "slides", name: "Slides", type: "application/pdf", size: 100 }],
    creator: [{ name: "Deck Speaker" }],
    articleCredits: new Map([
      ["en", { lang: "en", by: item.by, key: "en", creator: [{ name: "Alice" }, { did: "did:zu:bob123456" }] }],
      ["fr", { lang: "fr", by: item.by, key: "fr" }],
      ["es", { lang: "es", by: item.by, key: "es", creditsCleared: true as const }],
    ]),
    articles: new Map([["en", english]]),
  };
  const archive = { ...base, blocks: new Map(base.blocks).set(item.id, deck) };
  const { model, archiveCell } = modelOf(archive);
  await up(model);
  if (!root || !frame) throw new Error("Missing test slots");
  root.slots.register(
    { name: "main", key: "plaza", children: { "plaza.article": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
    ({ sub, renderSlot }) =>
      renderSlot("plaza.article", { blockId: item.id, language: sub, lang: sub, heading: "Talk", preview: true }, { entryKey: "archive" }),
  );
  const { box } = frame;
  const meta = () => box.querySelector(".ar-preview-meta")?.textContent;
  frame.open("plaza", "en");
  await vi.waitFor(() => expect(meta()).toBe("Alice, …123456 · 2 sections · 2 min read"));
  frame.open("plaza", "fr");
  await vi.waitFor(() => expect(meta()).toBe("Deck Speaker"));
  archiveCell.set({
    ...archive,
    blocks: new Map(archive.blocks).set(item.id, { ...deck, articles: new Map(deck.articles).set("fr", french) }),
  });
  await vi.waitFor(() => expect(meta()).toBe("Deck Speaker · 1 min read"));
  frame.open("plaza", "es");
  await vi.waitFor(() => expect(meta()).toBe(""));
  archiveCell.set({ ...archive, blocks: new Map(archive.blocks).set(item.id, { ...deck, private: true }) });
  frame.open("plaza", "en");
  await vi.waitFor(() => expect(meta()).toBe(""));
});

test("the Plaza reader renders a deck article reconnected from a Season and refuses one with an unauthorized missing event", async () => {
  const city = "did:zu:city";
  const coord = "did:zu:coord";
  const owner = "did:zu:owner";
  const bystander = "did:zu:bystander";
  const now = Date.UTC(2026, 0, 1);
  const seasonRef = `${coord}~ethcm`;
  const ceremonyRef = `${coord}~ceremony`;
  const reconnectedRef = `${owner}~reconnected`;
  const orphanedRef = `${owner}~orphaned`;
  const device = start(archiveApp, {
    city,
    me: coord,
    residents: [coord, owner, bystander],
    roles: ["coordinator"],
    now,
  });
  try {
    const okBytes = articleBytes("en", {
      title: "Opening Night Recap",
      sections: [{ t: 0, slide: 1, title: "Opening", paragraphs: [{ t: 0, text: "Reconnected from season body." }] }],
    });
    const okFile = (await device.ctx.files.put(okBytes, "application/json")).cid;
    const orphanBytes = articleBytes("en", {
      title: "Orphaned Recap",
      sections: [{ t: 0, slide: 1, title: "Hidden", paragraphs: [{ t: 0, text: "Orphaned secret body." }] }],
    });
    const orphanFile = (await device.ctx.files.put(orphanBytes, "application/json")).cid;

    device.seed(coord, {
      type: "ev/event",
      key: "ethcm",
      to: city,
      at: now - 200,
      body: { title: "ETHChiangMai", start: now - 180, end: now - 120, place: "Hall", about: "" },
    });
    device.seed(owner, {
      type: "arc/deck",
      key: "reconnected",
      to: city,
      at: now - 150,
      body: {
        event: seasonRef,
        title: "Opening Deck",
        pages: 1,
        files: [{ cid: "slides-ok", type: "application/pdf", size: 32 }],
      },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "reconnected-en",
      to: city,
      at: now - 140,
      body: { deck: reconnectedRef, lang: "en", file: okFile, size: okBytes.length },
    });
    device.seed(coord, {
      type: "ev/edit",
      key: seasonRef,
      to: city,
      at: now - 100,
      body: { title: "ETHChiangMai", start: now - 180, end: now - 120, place: "", about: "", kind: "season" },
    });
    device.seed(coord, {
      type: "ev/event",
      key: "ceremony",
      to: city,
      at: now - 90,
      body: { title: "Opening Ceremony", start: now - 85, end: now - 75, place: "Hall", about: "" },
    });
    device.seed(coord, {
      type: "arc/connect",
      key: "reconnect-deck",
      to: city,
      at: now - 50,
      body: { chan: ceremonyRef, to: reconnectedRef },
    });
    device.seed(owner, {
      type: "arc/deck",
      key: "orphaned",
      to: city,
      at: now - 145,
      body: {
        event: `${coord}~unknown`,
        title: "Orphan Deck",
        pages: 1,
        files: [{ cid: "slides-orphan", type: "application/pdf", size: 32 }],
      },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "orphaned-en",
      to: city,
      at: now - 135,
      body: { deck: orphanedRef, lang: "en", file: orphanFile, size: orphanBytes.length },
    });
    device.seed(bystander, {
      type: "arc/connect",
      key: "unauth-connect",
      to: city,
      at: now - 40,
      body: { chan: ceremonyRef, to: orphanedRef },
    });
    await device.settle();

    const model = device.model<ArchiveModel>("archive");
    const reconnectedId = recapBlockId(reconnectedRef);
    const orphanedId = recapBlockId(orphanedRef);
    expect(model.sources.archive.getSnapshot().blocks.get(reconnectedId)?.missingEvent).toBeUndefined();
    expect(model.sources.archive.getSnapshot().blocks.get(orphanedId)?.missingEvent).toBe(true);

    await up(model);
    if (!root || !frame) throw new Error("Missing test slots");
    root.slots.register(
      { name: "main", key: "plaza", children: { "plaza.article": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
      ({ sub, renderSlot }) => renderSlot("plaza.article", { blockId: sub, language: "en", lang: "en" }, { entryKey: "archive" }),
    );
    const { box } = frame;
    frame.open("plaza", reconnectedId);
    await vi.waitFor(() => expect(box.querySelector("article")?.textContent).toContain("Reconnected from season body."));

    frame.open("plaza", orphanedId);
    await vi.waitFor(() => expect(box.querySelector('[role="status"]')?.textContent).toContain("Can’t preview this file."));
    expect(box.querySelector("article")).toBeNull();
    expect(box.textContent).not.toContain("Orphaned secret body.");
  } finally {
    device.dispose();
  }
});
