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
