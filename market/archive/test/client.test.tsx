// @vitest-environment happy-dom
//
// 档案馆's interface plugin on dsh's registry (client/index.ts): it comes up
// once the app hands its model, registers the archive's page under its name in
// `main` and its block in the place an event's page leaves (events.materials),
// says what an action throws in the person's words (here English), and goes,
// its entries with it, when the app unloads. Under the shell's frame, a block's
// layer takes focus as it opens and gives it back to its cell as it closes,
// after the shell has given focus to the page. What it does on the page's side
// (apply): an item of the add sheet reaches the model as the app takes it, a
// link's card is asked once, a file is checked before it is read, and AI 整理
// goes to the design assistant one batch after another.

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ArchiveFace } from "../src/client/face.ts";
import * as client from "../src/client/index.ts";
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

/** A model as 档案馆 hands it over, kept in memory, saying what it was asked. */
function modelOf(archive: Archive = archiveOf({})) {
  const added: { chan: string; item: ArcNewItem; priv: boolean }[] = [];
  const designed: unknown[] = [];
  const cards: string[] = [];
  const no = async (): Promise<never> => {
    throw new Error("没有权限");
  };
  const model: ArchiveModel = {
    sources: { archive: cell(archive), pref: cell({}) },
    setPref: async () => {},
    newChannel: async () => data.TOPIC,
    async addItem(chan, item, priv = false) {
      added.push({ chan, item, priv });
      return "9".repeat(64);
    },
    connect: async () => {},
    edit: async () => {},
    setStatus: async () => {},
    comment: async () => {},
    mark: no,
    fillCard: async () => {},
    async card(url) {
      cards.push(url);
      return { title: "Opening night", site: "Example" };
    },
    readFile: async () => undefined,
    async design(payload) {
      designed.push(payload);
      return { items: [] };
    },
  };
  return { model, added, designed, cards };
}

/** The page's layer, the app handing `m` through the door, and the plugin. */
async function up(m: ArchiveModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("archive")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("archive", m) }, "archive"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("archive")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "archive");
  return { app, face: entry?.inject?.() as unknown as ArchiveFace };
}

test("the plugin comes up with the app's model, draws the archive in main, says a refusal in the person's words, and goes with the app", async () => {
  const { model } = modelOf();
  const { app, face } = await up(model);
  const box = frame?.box as HTMLElement;
  frame?.open("archive");
  await vi.waitFor(() => expect(box.querySelector(".ar-row")).not.toBeNull(), { timeout: 5000 });
  expect([...box.querySelectorAll(".ar-row-n")].map((b) => b.textContent)).toEqual(["城邦夜谈：身份怎么带走", "城史"]);
  (box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)") as HTMLElement | null)?.click();
  await vi.waitFor(() => expect(box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)")?.getAttribute("aria-pressed")).toBe("true"));
  frame?.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".ar-frame")).toBeNull());
  frame?.open("archive");
  await vi.waitFor(() => expect(box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)")?.getAttribute("aria-pressed")).toBe("true"));
  await expect(face.mark(data.TEXT, "hide")).rejects.toThrow("You don’t have permission");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ar-frame")).toBeNull());
  expect(root?.ui.has("archive")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((entry) => entry.options.key === "archive")).toBe(false);
});

test("under the shell, a block's layer has the focus once it is open, and its cell has it again once it is closed", async () => {
  // A wide frame: a block opened in an event is a layer over its wall.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const { model } = modelOf();
  await up(model);
  const box = frame?.box as HTMLElement;
  frame?.open("archive", `c/${data.EVENT}`);
  const cell = await vi.waitFor(() => {
    const got = box.querySelector<HTMLElement>(`a.ar-wc[data-block="${data.PHOTO}"]`);
    if (!got) throw new Error("no wall yet");
    return got;
  });
  // The cell is pressed; here the move is made below, as the shell would (its own taking of the link is held back).
  const hold = (e: Event): void => e.preventDefault();
  window.addEventListener("click", hold, true);
  cell.click();
  window.removeEventListener("click", hold, true);
  // Each move gives focus to the page once it has drawn (ui-layout's frame): the layer takes it after that.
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
  // Another page of the shell is focused as the shell does it: the page itself.
  frame?.open("archive", "");
  await vi.waitFor(() => expect(box.querySelector(".ar-wall")).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.activeElement?.classList.contains("pol-page")).toBe(true);
});

/** What a drag or a paste carries, as the page reads it: its types, its files (none while dragging), its words by type. */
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
/** Files being dragged: the browser says they are files, and gives them only once they are dropped. */
const FILES: Carried = { types: ["Files"], files: [], dropEffect: "none", getData: () => "" };
/** A drag event (enter, over, leave, drop) or a paste, sent at `at` as the browser sends it; whether the page took it. */
function send(at: EventTarget, type: string, what: Carried): boolean {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, type === "paste" ? "clipboardData" : "dataTransfer", { value: what });
  at.dispatchEvent(e);
  return e.defaultPrevented;
}

/** A wide frame (archive.css's breakpoint is 700px), the plugin up with the app's model, and the archive at `sub`. */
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
  // Leaving the page takes the line away; nothing is opened.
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

  // The page's ears go with it.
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
  // The topic is the person's own: its title is edited in place, and takes what is pasted as plain words itself.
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
  // The topic is closed to the person (they may still add to the event: 添加素材 has no place chosen).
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

/** A registry that takes the place an event's page leaves (活动's view declares it; here a stand-in does). */
interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const TestArchiveEvent = ({ renderSlot }: { readonly renderSlot: (name: string, owner: object) => ReactNode }): ReactNode =>
  createElement("div", { className: "ev" }, renderSlot("events.materials", { sub: data.EVENTS[0]?.ref }));

test("the archive's block goes into the place an event's page leaves, and goes with the app", async () => {
  const { model } = modelOf();
  const { app } = await up(model);
  const slots = root?.slots as unknown as AnyPlace;
  // An event's page, as 活动's view leaves its places.
  slots.register(
    { name: "main", key: "events", children: { "events.materials": { kind: "list", scope: "root" } }, inject: () => ({}) },
    TestArchiveEvent,
  );
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.materials").map((e) => e.options.id)).toEqual(["archive"]));
  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.materials")).toEqual([]));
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
  await face.add(data.EVENT, { id: "t1", kind: "link", title: "", url }, true, { who: "一位讲者" });
  expect(added.at(-1)).toEqual({ chan: data.EVENT, item: { kind: "link", title: "opening night", url, site: "Example" }, priv: true });
  await expect(face.add(data.EVENT, { id: "t2", kind: "text", title: "", body: " " }, false, null)).rejects.toThrow(
    "Write something first",
  );
});

test("a file is checked before it is read: only PDF and PPTX where documents may go, pictures elsewhere", async () => {
  const { model, added } = modelOf();
  const { face } = await up(model);
  const ppt = new File([new Uint8Array([1, 2, 3])], "talk.ppt", { type: "application/vnd.ms-powerpoint" });
  const pdf = new File([new Uint8Array([1, 2, 3])], "talk.pdf", { type: "application/pdf" });
  // A topic takes no documents.
  await expect(face.add(data.TOPIC, { id: "f0", kind: "file", title: "talk", file: pdf }, false, null)).rejects.toThrow();
  // An event takes them, but not the old format; and a PDF that is not one is not read.
  await expect(face.add(data.EVENT, { id: "f1", kind: "file", title: "talk", file: ppt }, false, null)).rejects.toThrow();
  await expect(face.add(data.EVENT, { id: "f2", kind: "file", title: "talk", file: pdf }, false, null)).rejects.toThrow();
  expect(added).toEqual([]);
});

test("AI 整理 goes to the design assistant one batch after another, and nothing goes once it is turned off", async () => {
  const { model, designed } = modelOf();
  const { face } = await up(model);
  const items = [{ id: "a", kind: "link" as const, title: "Opening night", url: "https://example.org/a" }];
  const [one, two] = await Promise.all([
    face.tidy(data.CITY.id, items, new Map(), () => true),
    face.tidy(data.CITY.id, items, new Map(), () => true),
  ]);
  expect(one).toEqual({ ids: ["a"], items: [] });
  expect(two).toEqual({ ids: ["a"], items: [] });
  expect(designed).toHaveLength(2);
  expect(designed[0]).toMatchObject({
    v: 1,
    mode: "tidy",
    polis: data.CITY.id,
    items: [{ id: "i1", kind: "link", title: "Opening night", host: "example.org" }],
  });
  expect(await face.tidy(data.CITY.id, items, new Map(), () => false)).toBeNull();
  expect(designed).toHaveLength(2);
});
