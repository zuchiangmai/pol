// @vitest-environment happy-dom

import { ARCHIVE_TEXT_LIMIT, cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { hookOf } from "@pol/ui/testing";
import { LayoutService } from "@pol/ui-layout";
import { ViewService } from "@pol/views";
import type { EventPhase, EventSurface } from "@pol-market/events";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ArchiveProps } from "../src/client/store.ts";
import type { ArcConn, Archive, Block, BlockMay, Chan } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { choose, click, labelOf, materials, moveTo, openMenu, page, settle, type, unmount } = await import("./screens/draw.tsx");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const added = (asked: unknown[][]) => asked.filter((a) => a[0] === "add");

async function addSheet(asked: unknown[][]): Promise<HTMLTextAreaElement> {
  await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"), asked);
  await vi.waitFor(() => expect(document.querySelector(".aa-in")).not.toBeNull());
  return document.querySelector(".aa-in") as HTMLTextAreaElement;
}

const tabsOf = (box: HTMLElement) =>
  [...box.querySelectorAll(".ar-tabs button")].map((b) => [b.textContent, b.getAttribute("aria-pressed")]);
const headOf = (box: HTMLElement) => [box.querySelector(".ar-sp-head h2")?.textContent, box.querySelector(".ar-sp-count")?.textContent];
const rowsOf = (box: HTMLElement) => [...box.querySelectorAll(".ar-rows > .ar-row")].map((r) => r.getAttribute("href"));
const blocksView = (box: HTMLElement): void => click(box, ".ar-sp-tools .ar-seg button:nth-child(2)");
const wallOf = (box: HTMLElement) => [...box.querySelectorAll(".ar-wall > .ar-wc")].map((x) => x.getAttribute("data-block"));
const short = (id: string): string => id.slice(0, 10);

test("a resident sees city collections on the home page and cannot create one for the city", async () => {
  const box = await page("", { community: true });
  expect(rowsOf(box)).toEqual([`/archive/c/${short(data.TOPIC)}`]);
  expect(box.querySelector(".ar-month, .ar-month > h2")).toBeNull();
  expect(headOf(box)).toEqual(["测试城", "活动 1 场·专题 1 个·素材 10 件"]);
  const [topic] = [...box.querySelectorAll(".ar-row")];
  expect(topic?.textContent).not.toContain("小明");
  expect(topic?.querySelector(".ar-row-who")?.textContent).toBe("所有人可添加");
  expect(box.querySelector(`.ar-row[data-chan="${data.EVENT}"], .ar-row.event, .ar-rest`)).toBeNull();
  expect(box.querySelector(".ar-fab [data-add]")?.textContent).toBe("添加素材");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")).toBeNull();
});

test("a coordinator sees only community collections in the city, even when they also own personal ones", async () => {
  const a = archiveOf({ community: true, steward: true });
  const shared = a.chans.get(data.TOPIC);
  if (!shared) throw new Error("Missing collection");
  const personal = { ...shared, id: "4".repeat(64), ref: `${data.ME}~t2`, owner: data.ME };
  const empty = { ...personal, id: "5".repeat(64), ref: `${data.ME}~t3`, list: [] };
  const chans = new Map(a.chans);
  chans.set(shared.id, { ...shared, status: "closed" });
  chans.set(personal.id, personal);
  chans.set(empty.id, empty);
  const useArchive = hookOf(cell({ ...a, chans }));
  const city = await page("", {}, undefined, [], { useArchive });
  expect(rowsOf(city)).toEqual([`/archive/c/${short(shared.id)}`]);
  expect(city.querySelector(".ar-row-who")?.textContent).toBe(appWords("archive")("Coordinators only"));
  await unmount();
  const mine = await page("", { pref: { space: "me" } }, undefined, [], { useArchive });
  expect(rowsOf(mine)).toEqual([`/archive/c/${short(personal.id)}`, `/archive/c/${short(empty.id)}`]);
});

test("a row shows its latest materials: five cells on a wide screen, four on a phone, the last 「+N」 when there are more", async () => {
  const a = archiveOf({ community: true });
  const topic = a.chans.get(data.TOPIC) as Chan;
  const full: Archive = { ...a, chans: new Map(a.chans).set(data.TOPIC, { ...topic, list: (a.chans.get(data.EVENT) as Chan).list }) };
  const cellsOf = (box: HTMLElement) => {
    const row = box.querySelector(`.ar-row[data-chan="${data.TOPIC}"]`) as HTMLElement;
    return [row.querySelectorAll(".ar-row-cell").length, row.querySelector(".ar-row-more")?.textContent];
  };
  expect(cellsOf(await page("", {}, undefined, [], { useArchive: hookOf(cell(full)) }))).toEqual([3, "+4"]);
  await unmount();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const wide = await page("", {}, undefined, [], { useArchive: hookOf(cell(full)) });
  expect(cellsOf(wide)).toEqual([4, "+3"]);
  await unmount();
  const plain = await page("", { community: true });
  expect(plain.querySelectorAll(`.ar-row[data-chan="${data.TOPIC}"] .ar-row-cell`)).toHaveLength(2);
  expect(plain.querySelector(`.ar-row[data-chan="${data.TOPIC}"] .ar-row-more`)).toBeNull();
});

test("the home opens on the city's space with 我的 after it, and choosing a space is remembered on this device", async () => {
  const asked: unknown[][] = [];
  const box = await page("", {}, undefined, asked);
  expect(tabsOf(box)).toEqual([
    ["测试城", "true"],
    ["我的", "false"],
  ]);
  expect(box.querySelector(".ar-space > .ar-tabs")).not.toBeNull();
  await act(async () => click(box, ".ar-tabs button:last-child"));
  expect(asked.filter((a) => a[0] === "setPref")).toEqual([["setPref", "space", "me"]]);
});

test("remembered, 我的 is the person's own space: their topics, works naming them as creator or uploaded by them, 新建专题", async () => {
  const box = await page("", { pref: { space: "me" } });
  expect(tabsOf(box)).toEqual([
    ["测试城", "false"],
    ["我的", "true"],
  ]);
  expect(headOf(box)).toEqual(["小明", "专题 1 个·素材 5 件"]);
  expect(box.querySelector(".ar-sp-head .btn")).toBeNull();
  expect(rowsOf(box)).toEqual([`/archive/c/${short(data.TOPIC)}`]);
  expect(box.querySelector(".ar-row-by")).toBeNull();
  expect(box.querySelector(".ar-row-who")?.textContent).toBe("所有人可添加");
  expect(box.querySelector(".ar-row-m")?.textContent).toBe("2 件·5 天前更新");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")).not.toBeNull();
  expect(box.querySelector(".ar-rest")).toBeNull();
  await act(async () => blocksView(box));
  expect(wallOf(box)).toEqual([data.MINUTES, data.LOOSE, data.TEXT, data.DOC, data.NOTE]);
});

test("on a wide screen the choice of space and 添加素材 are at the top bar's right, the city first; the search box is at the head's right", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const bars: [string, object][] = [];
  const renderFactorySlot: ArchiveProps["renderFactorySlot"] = (name, props, options) => {
    bars.push([name, props]);
    return options?.fallback ?? null;
  };
  const box = await page("", {}, undefined, [], { renderFactorySlot });
  expect(bars.filter(([name]) => name === "city.bar").at(-1)?.[1]).toHaveProperty("actions");
  const acts = box.querySelector(".ar-frame > .v2bar > .v2bar-acts") as HTMLElement;
  expect([...acts.children].map((x) => x.className)).toEqual(["ar-seg ar-tabs", "ar-add-b"]);
  expect([...acts.querySelectorAll(".ar-tabs button")].map((b) => b.textContent)).toEqual(["测试城", "我的"]);
  expect(box.querySelector(".ar-space > .ar-tabs")).toBeNull();
  expect(box.querySelector(".ar-bar")).toBeNull();
  const head = box.querySelector(".ar-sp-head") as HTMLElement;
  expect([...head.children].map((x) => x.className || x.firstElementChild?.getAttribute("class"))).toEqual([
    "sigil",
    "ar-sp-name",
    "ar-search",
  ]);
  await unmount();

  const mine = await page(`u/${data.ME}`);
  const mineActs = mine.querySelector(".ar-frame > .v2bar > .v2bar-acts") as HTMLElement;
  expect([...mineActs.children].map((x) => x.className)).toEqual(["ar-seg ar-tabs", "ar-add-b"]);
  expect(mine.querySelector(".ar-space > .ar-tabs")).toBeNull();
  expect(
    [...(mine.querySelector(".ar-sp-head")?.children ?? [])].map((x) => x.className || x.firstElementChild?.getAttribute("class")),
  ).toEqual(["sigil", "ar-sp-name", "ar-search"]);
});

test("remembered 我的 with no identity unlocked shows the city's space, and no choice of space", async () => {
  const box = await page("", { me: "", pref: { space: "me" } });
  expect(tabsOf(box)).toEqual([]);
  expect(headOf(box)[0]).toBe("测试城");
});

test("the city's 素材 lists new uploads first across events and material types", async () => {
  const box = await page("", {}, blocksView);
  expect(wallOf(box)).toEqual([
    data.LOOSE,
    data.MINUTES,
    data.TEXT,
    data.LINK,
    data.PHOTO,
    data.DOC,
    data.AUDIO,
    data.HIDDEN,
    data.NOTE,
    data.KEPT,
  ]);
  expect(box.querySelector(".ar-wall > .wide")).toBeNull();
  expect(box.querySelector(`[data-block="${data.LOOSE}"] > a.ar-pick`)?.getAttribute("href")).toBe(`/archive/b/${short(data.LOOSE)}`);
  const choices = () => [...box.querySelectorAll(".ar-look button")];
  expect(choices().map((b) => b.textContent)).toEqual(["全部10", "回顾稿1", "录音1", "照片2", "文件1", "链接2", "文字3"]);
  await act(async () => (choices()[3] as HTMLElement).click());
  expect(wallOf(box)).toEqual([data.LOOSE, data.PHOTO]);
});

test("a later revision keeps its first upload date in the city wall and on its card", async () => {
  const a = withBlock(archiveOf({}), data.DOC, { at: data.NOW, addedAt: data.NOW - 5 * 86_400_000, creator: [] });
  const box = await page("", {}, blocksView, [], { useArchive: hookOf(cell(a)) });
  expect(wallOf(box).slice(-3)).toEqual([data.NOTE, data.DOC, data.KEPT]);
  expect(box.querySelector(`[data-block="${data.DOC}"] .ar-wc-by`)?.textContent).toContain("5 天前");
});

test("100 new uploads to an older event stay first across filters and transcript hydration", async () => {
  const a = archiveOf({});
  const blocks = new Map([...a.blocks].reverse());
  const audio = blocks.get(data.AUDIO);
  if (!audio) throw new Error("Missing recording");
  const older = [];
  for (let i = 0; i < 100; i++) {
    const id = i.toString(16).padStart(64, "0");
    const link = { chan: data.QUIET, block: id, by: audio.by, at: data.NOW, own: true };
    blocks.set(id, { ...audio, id, ref: id, take: "", kind: "deck", at: data.NOW, event: data.QUIET, in: [link] });
    older.push(id);
  }
  const source = cell<Archive>({ ...a, blocks });
  const box = await page("", {}, blocksView, [], { useArchive: hookOf(source) });
  const order = wallOf(box);
  expect(order).toHaveLength(blocks.size);
  expect(order.slice(0, 101)).toEqual([...older, data.LOOSE]);
  await act(async () => source.set({ ...a, blocks: new Map(blocks).set(audio.id, { ...audio, transcribed: true }) }));
  expect(wallOf(box)).toEqual(order);
  await act(async () => click(box, ".ar-look button:nth-child(2)"));
  expect(wallOf(box)).toEqual([...older, data.AUDIO]);
  await act(async () => click(box, ".ar-look button:first-child"));
  expect(wallOf(box)).toEqual(order);
});

test("filtering the city wall to one event keeps the recap and replay before the file and photos", async () => {
  const a = withBlock(archiveOf({}), data.AUDIO, { transcribed: true });
  const box = await page(`e/${short(data.EVENT)}`, {}, undefined, [], { useArchive: hookOf(cell(a)) });
  expect(wallOf(box)).toEqual([data.MINUTES, data.AUDIO, data.DOC, data.LINK, data.TEXT, data.HIDDEN, data.PHOTO]);
});

test("an event link never falls back to the city wall while loading, when missing or when its code belongs to a collection", async () => {
  const a = archiveOf({});
  const chans = new Map(a.chans);
  chans.delete(data.EVENT);
  const source = cell<Archive>({ ...a, chans, syncing: true });
  const box = await page(`e/opening-night-${short(data.EVENT)}`, {}, undefined, [], { useArchive: hookOf(source) });
  expect(box.querySelector(".ar-space [role=status]")).not.toBeNull();
  expect(box.querySelector(".ar-wall, .ar-sp-count, [data-add], .ar-none")).toBeNull();
  await act(async () => source.set({ ...a, chans }));
  const missing = appWords("archive")("Event or collection not found");
  expect(box.querySelector(".ar-none")?.textContent).toBe(missing);
  expect(box.querySelector(".ar-wall, [data-add]")).toBeNull();
  await act(async () => source.set({ ...a, syncing: true }));
  expect(wallOf(box)).toContain(data.PHOTO);
  expect(wallOf(box)).not.toContain(data.LOOSE);
  expect(box.querySelector(".ar-sp-count")).toBeNull();
  await act(async () => source.set(a));
  await moveTo(`e/${short(data.TOPIC)}`);
  expect(box.querySelector(".ar-none")?.textContent).toBe(missing);
  expect(box.querySelector(".ar-wall, [data-add]")).toBeNull();
});

test.each([false, true])("a missing item waits for its index and opens as soon as it arrives (dialog %s)", async (dialog) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(dialog ? 1280 : 390);
  const a = archiveOf({});
  const blocks = new Map(a.blocks);
  blocks.delete(data.TEXT);
  const source = cell<Archive>({ ...a, blocks, syncing: true });
  const route = `${dialog ? `c/${short(data.EVENT)}/` : ""}b/notes-${short(data.TEXT)}`;
  const box = await page(route, {}, undefined, [], { useArchive: hookOf(source) });
  const reader = () => (dialog ? document.querySelector(".ar-layer") : box);
  const missing = appWords("archive")("Item not found");
  expect(reader()?.textContent).not.toContain(missing);
  expect(reader()?.getAttribute("aria-label")).not.toBe(missing);
  expect(reader()?.querySelector("[role=status]")).toBeTruthy();
  await act(async () => source.set({ ...a, syncing: true }));
  expect(reader()?.textContent).toContain("第一段讲身份");
  await act(async () => source.set({ ...a, blocks }));
  expect(reader()?.textContent).toContain(missing);
});

test("a public deep link reads before another tab delivers the index and yields to local access rules", async () => {
  const a = archiveOf({});
  const blocks = new Map(a.blocks);
  blocks.delete(data.TEXT);
  const source = cell<Archive>({ ...a, blocks });
  const readPublicArticle = vi.fn(async () => ({
    lang: "en",
    article: {
      title: "Field notes",
      lead: "Public lead",
      sections: [{ title: "Findings", t: 0, slide: 0, paragraphs: [{ text: "Early body", t: 0 }] }],
    },
  }));
  const box = await page(`b/notes-${short(data.TEXT)}`, {}, undefined, [], { useArchive: hookOf(source), readPublicArticle });
  expect(box.querySelector("article")?.textContent).toContain("Early body");
  expect(box.querySelector("article")?.lang).toBe("en");
  expect(box.textContent).not.toContain(appWords("archive")("Item not found"));
  const item = a.blocks.get(data.TEXT);
  if (!item) throw new Error("Missing fixture");
  await act(async () => source.set({ ...a, blocks: new Map(a.blocks).set(item.id, { ...item, may: { ...item.may, see: false } }) }));
  expect(box.textContent).not.toContain("Early body");
  expect(box.textContent).toContain(appWords("archive")("Item not found"));
  await act(async () => source.set(a));
  expect(box.textContent).toContain("第一段讲身份");
  expect(readPublicArticle).toHaveBeenCalledTimes(1);
});

test("the public cover stays mounted while the local index and selected article file arrive independently", async () => {
  const a = archiveOf({});
  const item = a.blocks.get(data.TEXT);
  if (!item) throw new Error("Missing fixture");
  const blocks = new Map(a.blocks);
  blocks.delete(item.id);
  const source = cell<Archive>({ ...a, blocks });
  const readPublicArticle = vi.fn(async () => ({
    article: { title: "Field notes", sections: [{ title: "Opening", t: 0, slide: 0, paragraphs: [{ t: 0, text: "Public body" }] }] },
    cover: { cid: "bafkreipublishedcover", w: 1800, h: 900 },
    lang: "en",
  }));
  const loadEdition = vi.fn(async () => "unavailable" as const);
  const box = await page(`b/notes-${short(item.id)}`, {}, undefined, [], { useArchive: hookOf(source), readPublicArticle, loadEdition });
  const cover = box.querySelector("article figure img");
  expect(cover).toBeTruthy();
  const recap: Block = {
    ...item,
    kind: "recap",
    pending: false,
    articleCredits: new Map([["en", { by: item.by, key: "first", lang: "en", file: "first-version" }]]),
  };
  await act(async () => source.set({ ...a, blocks: new Map(a.blocks).set(item.id, recap) }));
  expect(loadEdition).toHaveBeenCalledWith(item.id, "en");
  expect(box.querySelector("article figure img")).toBe(cover);
  expect(box.textContent).toContain("Public body");
  await act(async () => source.set({ ...a, blocks: new Map(a.blocks).set(item.id, { ...recap, private: true }) }));
  expect(box.querySelector("article figure img")).toBeNull();
  expect(box.textContent).not.toContain("Public body");
});

test("a cold offline link can retry on reconnect, and a cached item never needs a public request", async () => {
  const a = archiveOf({});
  const blocks = new Map(a.blocks);
  blocks.delete(data.TEXT);
  const source = cell<Archive>({ ...a, blocks });
  const readPublicArticle = vi.fn(async () => undefined);
  let online = false;
  let reconnect: (() => void) | undefined;
  const box = await page(`b/${short(data.TEXT)}`, {}, undefined, [], {
    useArchive: hookOf(source),
    readPublicArticle,
    online: () => online,
    onReconnect: (retry) => {
      reconnect = retry;
      return () => {
        reconnect = undefined;
      };
    },
  });
  expect(readPublicArticle).not.toHaveBeenCalled();
  expect(box.textContent).toContain(appWords("archive")("Try Again"));
  expect(box.textContent).not.toContain(appWords("archive")("Item not found"));
  online = true;
  await act(async () => reconnect?.());
  expect(readPublicArticle).toHaveBeenCalledTimes(1);
  expect(box.textContent).toContain(appWords("archive")("Item not found"));
  online = false;
  await act(async () => source.set(a));
  expect(box.textContent).toContain("第一段讲身份");
  expect(readPublicArticle).toHaveBeenCalledTimes(1);
});

test("a transient failure can be retried, and deleting an item clears the opening body", async () => {
  const a = archiveOf({});
  const item = a.blocks.get(data.TEXT);
  if (!item) throw new Error("Missing fixture");
  const blocks = new Map(a.blocks);
  blocks.delete(item.id);
  const source = cell<Archive>({ ...a, blocks });
  const read = vi
    .fn(async () => ({
      article: { title: "Arrival", lead: "Open immediately", sections: [] },
      lang: "en",
    }))
    .mockRejectedValueOnce(new Error("Unavailable"));
  const box = await page(`b/${short(item.id)}`, {}, undefined, [], { useArchive: hookOf(source), readPublicArticle: read });
  expect(box.textContent).not.toContain(appWords("archive")("Item not found"));
  await act(async () => click(box, ".ar-ms-wait button"));
  expect(box.textContent).toContain("Open immediately");
  await act(async () => source.set({ ...a, blocks: new Map(a.blocks).set(item.id, { ...item, state: "drop" }) }));
  expect(box.textContent).not.toContain("Open immediately");
  expect(box.textContent).toContain(appWords("archive")("This item was deleted."));
});

test("moving to a different item aborts a pending public read and ignores late responses", async () => {
  const a = archiveOf({});
  let finish!: (value: undefined) => void;
  const pending = new Promise<undefined>((resolve) => {
    finish = resolve;
  });
  const read = vi.fn((_slug: string, _lang: string | null, _signal: AbortSignal) => pending);
  const box = await page("b/notes-1234567890", {}, undefined, [], { useArchive: hookOf(cell(a)), readPublicArticle: read });
  expect(box.textContent).not.toContain(appWords("archive")("Item not found"));
  await moveTo(`b/${short(data.TEXT)}`);
  expect(read.mock.calls[0]?.[2].aborted).toBe(true);
  await act(async () => finish(undefined));
  expect(box.textContent).toContain("第一段讲身份");
  expect(read).toHaveBeenCalledTimes(1);
});

test("a contributor can add to an empty event offline and cannot change the destination", async () => {
  const asked: unknown[][] = [];
  const submitGuestItem = vi.fn();
  const box = await page(`e/${short(data.QUIET)}`, {}, undefined, asked, { online: () => false, submitGuestItem });
  expect(box.querySelector(".ar-add-b")?.textContent).toBe(appWords("archive")("Upload Materials"));
  expect(box.querySelector(".ar-add-b")?.getAttribute("data-add")).toBe(data.QUIET);
  expect(box.querySelector(".ar-fab [data-add]")?.getAttribute("data-add")).toBe(data.QUIET);
  await act(async () => click(box, ".ar-add-b"));
  await settle();
  expect(document.querySelector(".aa-locked .aa-dest-name")?.textContent).toBe("读书会");
  expect(document.querySelector(".aa-sel, .aa-guest-note")).toBeNull();
  await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "现场合影"));
  await act(async () => click(document, ".aa-go"));
  await settle();
  expect(added(asked).at(-1)?.slice(0, 4)).toMatchObject(["add", data.QUIET, { kind: "text", body: "现场合影" }, false]);
  expect(submitGuestItem).not.toHaveBeenCalled();
  await moveTo(`e/${short(data.EVENT)}`);
  expect(document.querySelector(".aa-sheet")).toBeNull();
});

test("only a public, approved event offers a guest upload, even if the viewer can add to another collection", async () => {
  const a = archiveOf({ me: "", empty: true });
  const chan = a.chans.get(data.EVENT);
  if (!chan?.ev) throw new Error("Missing event");
  const visitor = { ...chan, may: { add: false, file: false } };
  const ev = { ...chan.ev, guestUpload: true as const };
  const snapshot = (c: Chan): Archive => ({
    ...a,
    chans: new Map(a.chans).set(c.id, c),
    dests: a.dests.filter((d) => d.id !== c.id),
  });
  const source = cell<Archive>(snapshot(visitor));
  const submitGuestItem = vi
    .fn<NonNullable<ArchiveProps["submitGuestItem"]>>()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue("sent");
  const asked: unknown[][] = [];
  const toast = vi.fn();
  const box = await page(`e/${short(chan.id)}`, {}, undefined, asked, { useArchive: hookOf(source), submitGuestItem, toast });
  expect(box.querySelector("[data-add]")).toBeNull();
  const open = snapshot({ ...visitor, ev });
  for (const blocked of [
    { ...open, closed: true },
    snapshot({ ...visitor, ev, pending: true }),
    snapshot({ ...visitor, ev: { ...ev, state: "cancelled" } }),
    snapshot({ ...visitor, ev: { ...ev, review: "pending" } }),
    snapshot({ ...visitor, ev: { ...ev, review: "no" } }),
  ]) {
    await act(async () => source.set(blocked));
    expect(box.querySelector("[data-add]")).toBeNull();
  }
  await act(async () => source.set(open));
  await act(async () => click(box, ".ar-fab [data-add]"));
  await settle();
  expect(document.querySelector(".aa-locked .aa-dest-name")?.textContent).toBe(chan.title);
  expect(document.querySelector(".aa-guest-note")).not.toBeNull();
  await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "Guest notes"));
  await act(async () => click(document, ".aa-go"));
  await settle();
  expect(document.querySelector(".aa-done")?.textContent).toContain("Offline");
  expect(submitGuestItem.mock.calls[0]).toMatchObject([chan.ref, { kind: "text", body: "Guest notes" }]);
  await act(async () => click(document, ".aa-done-a button"));
  await settle();
  expect(submitGuestItem.mock.calls[1]).toEqual(submitGuestItem.mock.calls[0]);
  expect(document.querySelector(".aa-sheet")).toBeNull();
  expect(toast).toHaveBeenCalledWith(appWords("archive")("Sent {n}. They’ll be public once the host approves them.", { n: 1 }));
  expect(added(asked)).toEqual([]);
});

function publicEventArchive(me = data.ME) {
  const a = archiveOf({ me });
  const chan = a.chans.get(data.EVENT);
  if (!chan?.ev) throw new Error("Missing event");
  const event = { ...chan, ev: { ...chan.ev, guestUpload: true as const } };
  const snapshot = (c: Chan): Archive => ({ ...a, chans: new Map(a.chans).set(c.id, c) });
  return { event, snapshot, source: cell(snapshot(event)) };
}

test("the shell leaves a public event’s materials link to the same tab but still handles a private event", async () => {
  const { event, source } = publicEventArchive("");
  const shell = new Context();
  const initial = location.href;
  try {
    await shell.use(ViewService);
    await shell.use(renderer);
    await shell.use(LayoutService, { prefix: "" });
    shell.layout.go("/events/e1");
    const box = await materials(event.ref, { owner: { guestUpload: true, uploadTitle: event.title } }, undefined, [], {
      useArchive: hookOf(source),
      usePanelInfo: hookOf(shell.layout.panelInfo),
    });
    const press = async (target: string) => {
      const link = box.querySelector<HTMLAnchorElement>(".arc-mat-see");
      if (!link) throw new Error("Missing materials link");
      expect(link.target).toBe(target);
      const handled = vi.fn();
      link.addEventListener(
        "click",
        (e) => {
          handled(e.defaultPrevented);
          e.preventDefault();
        },
        { once: true },
      );
      await act(async () => link.click());
      return handled;
    };
    expect(await press("_top")).toHaveBeenCalledWith(false);
    expect(shell.layout.panelInfo.getSnapshot().path).toBe("/events/e1");
    await act(async () => source.set(archiveOf({ me: "" })));
    expect(await press("")).toHaveBeenCalledWith(true);
    expect(shell.layout.panelInfo.getSnapshot().path).toBe(`/archive/e/${short(event.id)}`);
  } finally {
    await unmount();
    await shell.fiber.dispose();
    history.replaceState(null, "", initial);
  }
});

test("viewing a new item on the current event’s full page does not reload the public gallery", async () => {
  const { event, source } = publicEventArchive();
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  const go = vi.fn();
  await page(`e/${short(event.id)}`, {}, (box) => click(box, ".ar-add-b"), [], { useArchive: hookOf(source), go });
  await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "New notes"));
  await act(async () => click(document, ".aa-go"));
  await settle();
  await act(async () => click(document, ".aa-done-a button"));
  await settle();
  expect(document.querySelector(".aa-sheet")).toBeNull();
  expect(assign).not.toHaveBeenCalled();
  expect(go).not.toHaveBeenCalled();
});

test("the event picker uses a document navigation only for a public event in the online web app", async () => {
  const { event, snapshot, source } = publicEventArchive();
  const go = vi.fn();
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  const box = await page("", {}, blocksView, [], { go, useArchive: hookOf(source) });
  const pick = async () => {
    await act(async () => click(box, ".ar-date-btn"));
    const row = [...document.querySelectorAll<HTMLButtonElement>(".ar-cal-ev-row")].find((b) => b.textContent?.includes(event.title));
    if (!row) throw new Error("Missing event picker row");
    await act(async () => row.click());
  };
  const href = `/archive/e/${short(event.id)}`;
  await pick();
  expect(assign).toHaveBeenCalledWith(href);
  expect(go).not.toHaveBeenCalled();
  await act(async () => source.set(snapshot({ ...event, pending: true })));
  await pick();
  await act(async () => source.set(snapshot(event)));
  const offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await pick();
  offline.mockRestore();
  const prefix = vi.spyOn(window.location, "pathname", "get").mockReturnValue("/another.test/archive");
  await pick();
  prefix.mockRestore();
  const frame = vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
  await pick();
  frame.mockRestore();
  vi.spyOn(window.location, "protocol", "get").mockReturnValue("app:");
  await pick();
  expect(assign).toHaveBeenCalledTimes(1);
  expect(go.mock.calls).toEqual([[href], [href], [href], [href], [href]]);
});

test("the event in a material’s details opens its public gallery, leaving collections and offline links in the shell", async () => {
  const { event, source } = publicEventArchive();
  const link = cell<"up" | "down">("up");
  const box = await page(`b/${short(data.PHOTO)}`, {}, undefined, [], { useArchive: hookOf(source), useLink: hookOf(link) });
  const eventLink = () => box.querySelector<HTMLAnchorElement>(".ar-evs a");
  expect(eventLink()?.getAttribute("href")).toBe(`/archive/e/${short(event.id)}`);
  expect(eventLink()?.target).toBe("_top");
  await act(async () => link.set("down"));
  expect(eventLink()?.target).toBe("");
  await act(async () => link.set("up"));
  await moveTo(`b/${short(data.NOTE)}`);
  expect(box.querySelector<HTMLAnchorElement>(".ar-ins a")?.target).toBe("");
});

test("the person's own page is 我的 with its choice of space; choosing the city's goes to the home", async () => {
  const asked: unknown[][] = [];
  const went: string[] = [];
  const box = await page(`u/${data.ME}`, {}, undefined, asked, { go: (to: string) => void went.push(to) });
  expect(tabsOf(box)).toEqual([
    ["测试城", "false"],
    ["我的", "true"],
  ]);
  expect(box.querySelector(".ar-sp-head .btn")).toBeNull();
  expect(box.querySelector(".ar-add-b")).not.toBeNull();
  await act(async () => click(box, ".ar-tabs button:first-child"));
  expect(asked.filter((a) => a[0] === "setPref")).toEqual([["setPref", "space", "city"]]);
  expect(went).toEqual(["/archive"]);
});

test("someone else's page is their space, with no garden button and no choice of space", async () => {
  const box = await page(`u/${data.ADA}`);
  expect(tabsOf(box)).toEqual([]);
  expect(headOf(box)).toEqual(["阿达", "专题 0 个·素材 3 件"]);
  expect(box.querySelector(".ar-sp-head .btn")).toBeNull();
  expect(box.querySelector(".ar-none")?.textContent).toBe("暂无专题");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")).toBeNull();
  expect(box.querySelector(".ar-add-b")).toBeNull();
  await act(async () => blocksView(box));
  expect(wallOf(box)).toEqual([data.PHOTO, data.AUDIO, data.HIDDEN]);
});

test("an event's page is one wall: recordings and minutes first and wide, each cell a link to the block in this page", async () => {
  const box = await page(`c/${data.EVENT}`);
  const cells = [...box.querySelectorAll(".ar-wall > .ar-wc")];
  expect(cells.map((x) => x.getAttribute("data-block"))).toEqual([
    data.AUDIO,
    data.MINUTES,
    data.TEXT,
    data.LINK,
    data.PHOTO,
    data.DOC,
    data.HIDDEN,
  ]);
  expect(cells.map((x) => x.classList.contains("wide"))).toEqual([true, true, false, false, false, false, false]);
  expect(cells[0]?.querySelector(":scope > a.ar-pick")?.getAttribute("href")).toBe(
    `/archive/c/${short(data.EVENT)}/b/${short(data.AUDIO)}`,
  );
  expect(box.querySelector(".ar-sec")).toBeNull();
  expect(box.querySelector(`[data-block="${data.TEXT}"] .unsent`)).not.toBeNull();
  expect(box.querySelector(`[data-block="${data.HIDDEN}"] .ar-hid`)?.textContent).toBe("已隐藏");
});

test("a cached photo downloads from the displayed blob with the actual format even when the record says JPEG", async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const read = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(bytes));
  const box = await page(`c/${data.EVENT}/b/${data.PHOTO}`, {}, undefined, [], { online: () => false });
  const save = box.querySelector<HTMLAnchorElement>(".ar-bview a[download]");
  await vi.waitFor(() => expect(save?.download).toBe("合影.png"));
  expect(save?.getAttribute("href")).toBe("blob:bafy-photo");
  expect(read.mock.calls.map(([url]) => url)).toEqual(["blob:bafy-photo"]);
});

test("a picture whose file is not to be had here shows the picture's icon and its name on its cell, a document its name, never an empty square", async () => {
  const withoutPictures = {
    useFile: (cid: string): string | undefined => (cid === "bafy-photo" || cid === "bafy-cover" || !cid ? undefined : `blob:${cid}`),
  };
  const box = await page(`c/${data.EVENT}`, {}, undefined, [], withoutPictures);
  const photo = box.querySelector(`[data-block="${data.PHOTO}"] .ar-wc-box.im`) as HTMLElement;
  expect(photo.querySelector("img")).toBeNull();
  expect(photo.querySelector(".ar-wc-none svg.ar-ic")).not.toBeNull();
  expect(photo.querySelector(".ar-wc-none b")?.textContent).toBe("合影");
  const doc = box.querySelector(`[data-block="${data.DOC}"] .ar-wc-box.dk`) as HTMLElement;
  expect(doc.querySelector("img")).toBeNull();
  expect(doc.querySelector("b")?.textContent).toBe("讲稿");
  await unmount();
  const own = await page(`c/${data.EVENT}/b/${data.PHOTO}`, {}, undefined, [], withoutPictures);
  expect(own.querySelector(".ar-bview > img")).toBeNull();
  expect(own.querySelector(".ar-bview a[download]")).toBeNull();
  expect(own.querySelector(".ar-bview > svg.ar-bnone")).not.toBeNull();
  expect(own.textContent).not.toContain("送往发布台");
});

test("查看 shows only the chosen kind on the wall, and 全部 everything again", async () => {
  const box = await page(`c/${data.EVENT}`);
  const choices = () => [...box.querySelectorAll(".ar-look button")];
  expect(choices().map((b) => b.textContent)).toEqual(["全部7", "回顾稿1", "录音1", "照片1", "文件1", "链接1", "文字2"]);
  const shown = () => [...box.querySelectorAll(".ar-wall > .ar-wc")].map((x) => x.getAttribute("data-block"));
  await act(async () => (choices()[6] as HTMLElement).click());
  expect(shown()).toEqual([data.TEXT, data.HIDDEN]);
  expect(choices().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "false", "false", "false", "true"]);
  await act(async () => (choices()[1] as HTMLElement).click());
  expect(shown()).toEqual([data.MINUTES]);
  await act(async () => (choices()[0] as HTMLElement).click());
  expect(shown()).toHaveLength(7);
});

test("text typed in the add sheet shows 添加 at once, without Enter, and pressing it adds what was typed into the topic it was opened from", async () => {
  const asked: unknown[][] = [];
  const input = await addSheet(asked);
  expect(document.querySelector(".aa-go")).toBeNull();
  await act(async () => type(input, "https://example.org/walkthrough 开幕夜的流程"));
  const go = document.querySelector(".aa-go") as HTMLButtonElement;
  expect(go.textContent).toBe("添加 2 件");
  await act(async () => go.click());
  await settle();
  expect(added(asked).map((a) => [a[1], (a[2] as { kind: string }).kind, a[3]])).toEqual([
    [data.TOPIC, "link", false],
    [data.TOPIC, "text", false],
  ]);
  expect(added(asked)[1]?.[2]).toMatchObject({ body: "开幕夜的流程" });
});

test("不公开 is a switch, off by default: items are added public unless it is turned on", async () => {
  const asked: unknown[][] = [];
  await addSheet(asked);
  const priv = document.querySelector("#aa-priv") as HTMLElement;
  expect(priv.getAttribute("role")).toBe("switch");
  expect(priv.getAttribute("aria-checked")).toBe("false");
  await act(async () => priv.click());
  expect(priv.getAttribute("aria-checked")).toBe("true");
  await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "只给协调者看"));
  await act(async () => (document.querySelector(".aa-go") as HTMLElement).click());
  await settle();
  expect(added(asked).at(-1)?.slice(0, 4)).toMatchObject(["add", data.TOPIC, { kind: "text", body: "只给协调者看" }, true]);
});

test("on a block of her own: hide it, comment on it, delete it after asking, and go back to where it was", async () => {
  const asked: unknown[][] = [];
  const box = await page(`c/${data.EVENT}/b/${data.TEXT}`, {}, undefined, asked);
  expect(box.querySelector(".ar-btns > :last-child")?.getAttribute("aria-label")).toBe("更多");
  let items = await openMenu(box);
  expect(items.map(labelOf)).toEqual(["公开", "隐藏", "不公开", "删除…"]);
  expect(items.map((x) => !!x.querySelector("svg.ar-tick"))).toEqual([true, false, false, false]);
  expect(items[0]?.textContent).toBe("当前 公开");
  await choose(items, "公开");
  expect(asked.filter((a) => a[0] === "mark")).toEqual([]);
  items = await openMenu(box);
  await choose(items, "隐藏");
  expect(asked.at(-1)).toEqual(["mark", data.TEXT, "hide"]);

  const say = box.querySelector(".ar-say") as HTMLElement;
  say.textContent = "写得好";
  await act(async () => say.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(asked.at(-1)).toEqual(["comment", data.TEXT, "写得好"]);

  await choose(await openMenu(box), "删除…");
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("删除此素材？");
  await act(async () => click(sheet, "[data-yes]"));
  await settle();
  expect(asked.slice(-2)).toEqual([
    ["mark", data.TEXT, "drop"],
    ["replace", `/archive/c/${short(data.EVENT)}`],
  ]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("on a topic of her own, 「…」 offers 删除…: after asking, it deletes the topic and goes to the archive; an event's page has no 「…」", async () => {
  const asked: unknown[][] = [];
  const went: string[] = [];
  const box = await page(`c/${data.TOPIC}`, {}, undefined, asked, { go: (to: string) => void went.push(to) });
  expect(box.querySelector(".ar-wh-act .ar-bmore")?.getAttribute("aria-label")).toBe("更多");
  await choose(await openMenu(box), "删除…");
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("删除此专题？");
  expect(sheet.textContent).toContain("其中的素材会保留，只删除专题本身；无法恢复");
  await act(async () => click(sheet, "[data-yes]"));
  await settle();
  expect(asked.at(-1)).toEqual(["dropChannel", data.TOPIC]);
  expect(went).toEqual(["/archive"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  await unmount();
  const ev = await page(`c/${data.EVENT}`);
  expect(ev.querySelector(".ar-wh-act .ar-bmore")).toBeNull();
});

test("a topic's page names no one: no creator before its title, in its line or in its details", async () => {
  const box = await page(`c/${data.TOPIC}`);
  expect(box.querySelector(".ar-wh-own")).toBeNull();
  expect(box.querySelector(".ar-wh")?.textContent).not.toContain("小明");
  expect([...box.querySelectorAll(".ar-wh .ar-kv dt, .ar-wh .ar-kv .k")].map((x) => x.textContent)).not.toContain("创建者");
});

test.each([
  { space: "city", steward: true, owner: data.CITY.id, restricted: false },
  { space: "city", steward: true, owner: data.CITY.id, restricted: true },
  { space: "me", steward: true, owner: data.ME, restricted: false },
  { space: "me", steward: false, owner: data.ME, restricted: false },
] as const)(
  "a collection created in $space uses its owner with steward=$steward and restricted=$restricted",
  async ({ space, steward, owner, restricted }) => {
    const asked: unknown[][] = [];
    await page("", { steward, pref: { space } }, (box) => click(box, ".ar-new-t"), asked);
    const sheet = document.querySelector(".ui-sheet") as HTMLElement;
    await act(async () => type(sheet.querySelector("input.ar-sheet-in") as HTMLInputElement, "读书"));
    if (restricted) await act(async () => click(sheet, ".ar-only input"));
    await act(async () => click(sheet, "[data-yes]"));
    expect(asked.at(-1)).toEqual(["newChannel", "读书", restricted, owner]);
  },
);

test("city collection management follows the granted role, including for the original signer", async () => {
  const signer = await page(`c/${data.TOPIC}`, { community: true });
  expect(signer.querySelector('[data-edit="title"], .ar-bmore')).toBeNull();
  await unmount();
  const editor = await page(`c/${data.TOPIC}`, { community: true, me: data.ADA, steward: true });
  expect(editor.querySelector('[data-edit="title"]')).not.toBeNull();
  expect(editor.querySelector(".ar-bmore")).not.toBeNull();
  expect(editor.querySelector(".ar-wh-act")?.textContent).toContain(appWords("archive")("Coordinators only"));
});

test("a new topic is made from the person's page, and the page moves to it", async () => {
  const asked: unknown[][] = [];
  const went: string[] = [];
  await page(`u/${data.ME}`, {}, (box) => click(box, ".ar-new-t"), asked, { go: (to: string) => void went.push(to) });
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  await act(async () => click(sheet, "[data-yes]"));
  expect(sheet.querySelector(".ui-sheet-error")?.textContent).toBe("请填写名称");
  await act(async () => type(sheet.querySelector("input.ar-sheet-in") as HTMLInputElement, "读书"));
  await act(async () => click(sheet, "[data-yes]"));
  await settle();
  expect(asked.at(-1)).toEqual(["newChannel", "读书", false, data.ME]);
  expect(went).toEqual([`/archive/c/${short(data.TOPIC)}`]);
});

test("a block opened from an event goes back to the event when the page was not opened from another, in its place in history", async () => {
  const went: string[] = [];
  const asked: unknown[][] = [];
  const box = await page(`c/${data.EVENT}/b/${data.LINK}`, {}, undefined, asked, { go: (to: string) => void went.push(to) });
  await act(async () => click(box, ".v2bar > button, .v2bar [data-city-back]"));
  expect(asked.filter((a) => a[0] === "replace")).toEqual([["replace", `/archive/c/${short(data.EVENT)}`]]);
  expect(went).toEqual([]);
});

test("an event's page holds only a way into its materials: how many, a link to 档案馆's materials narrowed to it, and 传资料 adding in place", async () => {
  const asked: unknown[][] = [];
  const ref = data.EVENTS[0]?.ref ?? "";
  const box = await materials(ref, {}, undefined, asked);
  expect(box.querySelector(".arc-mat-see")?.getAttribute("href")).toBe(`/archive/e/${short(data.EVENT)}`);
  expect(box.querySelector(".arc-mat-n")?.textContent).toBe("资料6 件");
  expect(box.querySelector(".ar-wall, .ar-wc")).toBeNull();

  await act(async () => click(box, ".arc-mat-up"));
  await settle();
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet).not.toBeNull();
  expect(sheet.querySelector(".aa-locked .aa-dest-name")?.textContent).toBe("城邦夜谈：身份怎么带走");
  await act(async () => type(sheet.querySelector(".aa-in") as HTMLTextAreaElement, "现场补充的白板要点"));
  await act(async () => (sheet.querySelector(".aa-go") as HTMLButtonElement).click());
  await settle();
  expect(added(asked).at(-1)?.slice(0, 4)).toMatchObject(["add", data.EVENT, { kind: "text", body: "现场补充的白板要点" }, false]);
  expect(document.querySelector(".ui-sheet")).toBeNull();

  await unmount();
  const emptyRef = data.EVENTS[1]?.ref ?? "";
  const emptyBox = await materials(emptyRef);
  expect(emptyBox.querySelector(".arc-mat-see")).toBeNull();
  expect(emptyBox.querySelector(".arc-mat-up")?.textContent).toBe("传资料");
  await unmount();
  const recapBox = await materials(emptyRef, { owner: { phase: "after", surface: "recap" } });
  expect(recapBox.querySelector(".arc-mat.wide .arc-mat-none")?.textContent).toBe("还没有资料");
  await unmount();
  const recapFull = await materials(ref, { owner: { phase: "after", surface: "recap" } });
  expect(recapFull.querySelector(".arc-mat-go")?.textContent).toBe("在档案馆查看");
  await unmount();
  const before = await materials(ref, { owner: { phase: "before", surface: "settings" } });
  expect(before.querySelector(".arc-mat")).toBeNull();
});

test("the calendar's side preview holds the same way in before, on and after the event; the strip stays off where it was off", async () => {
  const ref = data.EVENTS[0]?.ref ?? "";
  for (const phase of ["before", "day", "after"] as const) {
    const box = await materials(ref, { owner: { phase, surface: "drawer" } });
    expect(box.querySelector(".arc-mat:not(.wide) > .arc-mat-see")?.getAttribute("href"), phase).toBe(`/archive/e/${short(data.EVENT)}`);
    expect(box.querySelector(".arc-mat-n")?.textContent, phase).toBe("资料6 件");
    expect(box.querySelector(".arc-mat-up")?.textContent, phase).toBe("传资料");
    await unmount();
  }
  const peek = await materials(ref, { owner: { phase: "day", surface: "drawer" } });
  await act(async () => click(peek, ".arc-mat-up"));
  await settle();
  expect(document.querySelector(".ui-sheet .aa-locked .aa-dest-name")?.textContent).toBe("城邦夜谈：身份怎么带走");
  await unmount();
  const off: readonly (readonly [EventPhase, EventSurface])[] = [
    ["cancelled", "drawer"],
    ["cancelled", "public"],
    ["before", "live"],
    ["day", "prepare"],
    ["after", "live"],
    ["after", "prepare"],
    ["before", "home"],
    ["day", "create"],
    ["before", "settings"],
    ["after", "ticket"],
  ];
  for (const [phase, surface] of off) {
    const box = await materials(ref, { owner: { phase, surface } });
    expect(box.querySelector(".arc-mat"), `${phase} ${surface}`).toBeNull();
    await unmount();
  }
});

function withBlock(a: Archive, id: string, more: Partial<Block>): Archive {
  const b = a.blocks.get(id);
  if (!b) throw new Error(`no block ${id}`);
  return { ...a, blocks: new Map(a.blocks).set(id, { ...b, ...more }) };
}
const placed = (chan: string, block: string): ArcConn => ({ chan, block, by: data.ADA, at: data.NOW, own: false });
const drawWith = (sub: string, id: string, more: Partial<Block>, asked: unknown[][] = [], over: object = {}) =>
  page(sub, {}, undefined, asked, { useArchive: hookOf(cell(withBlock(archiveOf({}), id, more))), ...over });
const rowOf = (box: HTMLElement, name: string): Element | undefined =>
  [...box.querySelectorAll(".ar-kv > div")].find((r) => r.querySelector("dt")?.textContent === name);
const topicsOn = (box: HTMLElement) => [...box.querySelectorAll(".ar-ins .ar-in")].map((x) => x.getAttribute("href"));
const headings = (box: HTMLElement) => [...box.querySelectorAll(".ar-bside .ar-side-h")].map((x) => x.textContent);

test("editing a transcript keeps whitespace and rejects an oversized paste without losing the draft", async () => {
  const asked: unknown[][] = [];
  const box = await drawWith(`c/${data.EVENT}/b/${data.TEXT}`, data.TEXT, { by: data.ME, kind: "transcript" }, asked);
  const editor = box.querySelector<HTMLElement>('.ar-text[data-edit="body"]');
  if (!editor) throw new Error("Missing transcript editor");
  const change = async (text: string) => {
    await act(async () => {
      editor.textContent = text;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
  };
  const long = "a".repeat(ARCHIVE_TEXT_LIMIT + 1);
  await change(long);
  expect(editor.textContent === long).toBe(true);
  expect(editor.dataset.flag).toBe("正文太长，请缩短后重试。");
  expect(asked.some((entry) => entry[0] === "edit")).toBe(false);
  const revised = `\n  ${"a".repeat(200_001)}\nLast line\n`;
  await change(revised);
  const writes = asked.filter((entry) => entry[0] === "edit");
  expect(writes).toHaveLength(1);
  expect(writes[0]?.[4] === revised).toBe(true);
});

test.each([
  ["transcript", "转写稿"],
  ["questions", "报名提问"],
] as const)("shows a %s once, with a label and a partial-copy warning only when needed", async (kind, label) => {
  const body = `Start\n${"长文".repeat(12_000)}Last line`;
  const show = (incomplete: boolean) =>
    drawWith(`c/${data.EVENT}/b/${data.TEXT}`, data.TEXT, {
      kind,
      body,
      ...(incomplete ? { incomplete: true as const } : {}),
    });
  const partial = await show(true);
  expect(partial.querySelector(".ar-bside [role=status]")?.textContent).toBe("目前只能查看部分正文。");
  await unmount();
  const box = await show(false);
  expect(box.querySelector(".ar-bside .ar-who")?.textContent).toBe(label);
  expect(box.querySelector(".ar-bside [role=status]")).toBeNull();
  expect(box.querySelector(".ar-bview .ar-text")?.textContent === body).toBe(true);
  expect(box.querySelector(".ar-bside")?.textContent).not.toContain("Last line");
});

test("a visitor's material waiting to be taken in: 待收录 on its card and page, and the host takes it in or turns it away", async () => {
  const VISITOR = "did:zu:visitorvisitorvisit";
  const may = { see: true, talk: true, share: false, open: true, hide: true, drop: false, mine: false };
  const asked: unknown[][] = [];
  const box = await drawWith(`c/${data.EVENT}/b/${data.TEXT}`, data.TEXT, { by: VISITOR, waiting: true, may }, asked);
  expect(box.querySelector(".ar-wait .ar-who")?.textContent).toBe("待收录：非居民提交，收录后大家才看得到");
  const [take, refuse] = [...box.querySelectorAll<HTMLButtonElement>(".ar-wait button")];
  expect([take?.textContent, refuse?.textContent]).toEqual(["收录", "不收录"]);
  await act(async () => take?.click());
  await act(async () => refuse?.click());
  expect(asked.filter((a) => a[0] === "mark")).toEqual([
    ["mark", data.TEXT, "open"],
    ["mark", data.TEXT, "hide"],
  ]);
  await unmount();

  const own = await drawWith(`c/${data.EVENT}/b/${data.TEXT}`, data.TEXT, { waiting: true });
  expect(own.querySelector(".ar-wait .ar-who")?.textContent).toBe("待收录：主办或协调者收录后，大家才看得到");
  expect(own.querySelector(".ar-wait button")).toBeNull();
  await unmount();

  const wall = await drawWith(`c/${data.EVENT}`, data.TEXT, { waiting: true });
  expect(wall.querySelector(`[data-block="${data.TEXT}"] .ar-hid.wait`)?.textContent).toBe("待收录");
});

test("活动 names the event a block came from first, then the events it was placed into later, each a link to its materials with its day", async () => {
  const box = await drawWith(`b/${data.TEXT}`, data.TEXT, {
    in: [placed(data.QUIET, data.TEXT), placed(data.EVENT, data.TEXT), placed(data.TOPIC, data.TEXT)],
  });
  expect([...box.querySelectorAll(".ar-kv dt")].map((x) => x.textContent)).toEqual(["创作者", "活动", "添加于"]);
  const row = rowOf(box, "活动");
  expect(row?.querySelector("dd")?.textContent).toBe("城邦夜谈：身份怎么带走 · 11月16日、读书会 · 11月13日");
  expect([...(row?.querySelectorAll("a") ?? [])].map((x) => x.getAttribute("href"))).toEqual([
    `/archive/e/${short(data.EVENT)}`,
    `/archive/e/${short(data.QUIET)}`,
  ]);
  expect(headings(box)).toContain("所在专题1");
  expect(topicsOn(box)).toEqual([`/archive/c/${short(data.TOPIC)}`]);
});

test("a block of no event has no 活动, one placed into an event later lists that event, and 所在专题 says when there is none", async () => {
  const note = await page(`c/${data.TOPIC}/b/${data.NOTE}`);
  expect(rowOf(note, "活动")).toBeUndefined();
  expect(topicsOn(note)).toEqual([`/archive/c/${short(data.TOPIC)}`]);
  await unmount();

  const later = await drawWith(`c/${data.TOPIC}/b/${data.NOTE}`, data.NOTE, {
    in: [placed(data.TOPIC, data.NOTE), placed(data.EVENT, data.NOTE)],
  });
  expect(rowOf(later, "活动")?.querySelector("dd")?.textContent).toBe("城邦夜谈：身份怎么带走 · 11月16日");
  expect(topicsOn(later)).toEqual([`/archive/c/${short(data.TOPIC)}`]);
  await unmount();

  const text = await page(`c/${data.EVENT}/b/${data.TEXT}`);
  expect(headings(text)).toContain("所在专题");
  expect(topicsOn(text)).toEqual([]);
  expect(text.querySelector(".ar-bside .ar-none-s")?.textContent).toBe("未添加到专题");
});

test("someone else's material has its title to edit when she may rename it, as a coordinator does, and not otherwise", async () => {
  const titleOf = async (more: Partial<Block>): Promise<[string | null | undefined, string | null | undefined]> => {
    const box = await drawWith(`c/${data.EVENT}/b/${data.LINK}`, data.LINK, more);
    const h = box.querySelector(".ar-btitle");
    const out: [string | null | undefined, string | null | undefined] = [h?.getAttribute("data-edit"), h?.textContent];
    await unmount();
    return out;
  };
  const base = data.MAY[data.LINK] ?? { see: true, talk: true, share: false, open: false, hide: false, drop: false, mine: false };
  expect((await titleOf({ by: data.ADA, may: base }))[0]).toBeNull();
  const [edit, text] = await titleOf({ by: data.ADA, may: { ...base, name: true } });
  expect(edit).toBe("title");
  expect(text).not.toBe("");
});

test("the 「…」 menu offers what the person may do with the block, as the visibility control did, and is not there when she may do none", async () => {
  const may = (more: Partial<BlockMay>): BlockMay => ({
    see: true,
    talk: true,
    share: false,
    open: false,
    hide: false,
    drop: false,
    mine: false,
    ...more,
  });
  const offered = async (sub: string, id: string, more: Partial<Block>): Promise<string[]> => {
    const box = await drawWith(sub, id, more);
    const items = box.querySelector(".ar-bmore") ? (await openMenu(box)).map(labelOf) : [];
    await unmount();
    return items;
  };
  const inEvent = `c/${data.EVENT}/b/`;
  expect(await offered(`${inEvent}${data.LINK}`, data.LINK, {})).toEqual([]);
  expect(await offered(`${inEvent}${data.TEXT}`, data.TEXT, { by: data.ADA, may: may({ open: true, hide: true }) })).toEqual([
    "公开",
    "隐藏",
  ]);
  expect(
    await offered(`c/${data.TOPIC}/b/${data.NOTE}`, data.NOTE, { by: data.ADA, may: may({ open: true, hide: true, drop: true }) }),
  ).toEqual(["删除…"]);
  const box = await page(`c/${data.TOPIC}/b/${data.NOTE}`);
  const items = await openMenu(box);
  expect(items.map(labelOf)).toEqual(["公开", "不公开", "删除…"]);
  expect(items.map((x) => !!x.querySelector("svg.ar-tick"))).toEqual([false, true, false]);
  expect(box.querySelector(".ar-bside .ar-who")?.textContent).toBe("不公开仅本人和协调者可见");
  await unmount();
  const own = may({ share: true, open: true, hide: true, drop: true, mine: true });
  expect(await offered(`${inEvent}${data.AUDIO}`, data.AUDIO, { by: data.ME, may: own })).toEqual(["公开", "隐藏", "删除…"]);
  const hidden = await drawWith(`${inEvent}${data.TEXT}`, data.TEXT, { state: "hide" });
  expect((await openMenu(hidden)).filter((x) => x.querySelector("svg.ar-tick")).map(labelOf)).toEqual(["隐藏"]);
});

test("所用素材 and a recording's translation are drawn open under their headings, and nothing on a block's page folds", async () => {
  const minutes = await page(`c/${data.EVENT}/b/${data.MINUTES}`);
  expect(minutes.querySelector("details, summary")).toBeNull();
  expect(headings(minutes)).toContain("所用素材 2 件");
  expect([...minutes.querySelectorAll(".ar-from a")].map((x) => x.textContent)).toEqual(["会议笔记", "开幕回顾"]);
  await unmount();

  const audio = await page(`c/${data.EVENT}/b/${data.AUDIO}`);
  expect(audio.querySelector("details, summary")).toBeNull();
  expect(audio.querySelector(".ar-trs h3")?.textContent).toBe("译文 · 英语");
  expect(audio.querySelector(".ar-trs p")?.textContent).toBe("0:06Hello everyone, today is about identity.");
});

test("on a wide screen a block opened in an event is a modal layer over its wall: it takes focus, steps in place and closes, and the wall stays as it was", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const went: string[] = [];
  let heard: ((e: KeyboardEvent) => void)[] = [];
  const keys = (h: (e: KeyboardEvent) => void) => {
    heard.push(h);
    return () => {
      heard = heard.filter((x) => x !== h);
    };
  };
  const press = (key: string): void => {
    const e = new KeyboardEvent("keydown", { key, cancelable: true });
    for (const h of heard) h(e);
  };
  const asked: unknown[][] = [];
  const replaced = (): unknown[] => asked.filter((a) => a[0] === "replace").map((a) => a[1]);
  const box = await page(`c/${data.EVENT}`, {}, undefined, asked, { go: (to: string) => void went.push(to), keys });
  const frame = box.querySelector(".ar-frame") as HTMLElement;
  const wall = box.querySelector(".ar-wall");
  frame.scrollTop = 120;
  const opened = box.querySelector(`[data-block="${data.PHOTO}"] > a.ar-pick`) as HTMLElement;
  box.addEventListener("click", (e) => e.preventDefault());
  await act(async () => opened.click());
  await moveTo(`c/${data.EVENT}/b/${data.PHOTO}`);

  const dialog = box.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.getAttribute("aria-label")).toBe("合影");
  expect(document.activeElement).toBe(dialog);
  expect(box.querySelector(".ar-wall")).toBe(wall);
  expect(frame.hasAttribute("inert")).toBe(true);
  expect(dialog.closest(".ar-frame")).toBeNull();
  const top = dialog.querySelector(".ar-lnav") as HTMLElement;
  expect(top.querySelector("a")?.getAttribute("href")).toBe(`/archive/c/${short(data.EVENT)}`);
  expect(top.querySelector(".ar-pager-n")?.textContent).toBe("5 / 7");
  expect([...top.querySelectorAll("button")].map((x) => x.getAttribute("aria-label"))).toEqual(["上一件", "下一件", "关闭"]);
  expect(dialog.querySelector(".ar-bside .ar-bnav")).toBeNull();

  await act(async () => click(top, ".nx"));
  expect(replaced().at(-1)).toBe(`/archive/c/${short(data.EVENT)}/b/${short(data.DOC)}`);
  await act(async () => press("ArrowLeft"));
  expect(replaced().at(-1)).toBe(`/archive/c/${short(data.EVENT)}/b/${short(data.LINK)}`);
  await act(async () => press("Escape"));
  expect(replaced().at(-1)).toBe(`/archive/c/${short(data.EVENT)}`);
  await act(async () => click(top, ".ar-x"));
  expect(replaced().at(-1)).toBe(`/archive/c/${short(data.EVENT)}`);
  expect(went).toEqual([]);

  await moveTo(`c/${data.EVENT}`);
  expect(box.querySelector('[role="dialog"]')).toBeNull();
  expect(frame.hasAttribute("inert")).toBe(false);
  expect(box.querySelector(".ar-wall")).toBe(wall);
  expect(frame.scrollTop).toBe(120);
  expect(document.activeElement).toBe(opened);
});

test("a layer opened from its page closes with one step back; on a narrow screen the block is a page of its own", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const went: string[] = [];
  let backs = 0;
  const wide = await page(`c/${data.EVENT}/b/${data.PHOTO}`, {}, undefined, [], {
    go: (to: string) => void went.push(to),
    came: () => `/archive/c/${data.EVENT}`,
    back: () => void backs++,
  });
  await act(async () => click(wide, ".ar-lnav .ar-x"));
  expect([backs, went]).toEqual([1, []]);
  await unmount();
  vi.restoreAllMocks();

  const narrow = await page(`c/${data.EVENT}/b/${data.PHOTO}`);
  expect(narrow.querySelector('[role="dialog"]')).toBeNull();
  expect(narrow.querySelector(".ar-frame")?.hasAttribute("inert")).toBe(false);
  expect(narrow.querySelector(".ar-bside .ar-bnav .ar-pager-n")?.textContent).toBe("5 / 7");
});

function historyAt(...entries: { at: string; from?: string }[]) {
  const list = [...entries];
  let here = list.length - 1;
  const now = (): { at: string; from?: string } => list[here] ?? { at: "" };
  return {
    list,
    now,
    sub: (): string => now().at.replace(/^\/archive\/?/, ""),
    over: {
      go: (to: string): void => {
        list.splice(here + 1, list.length, { at: to, from: now().at });
        here += 1;
      },
      replace: (to: string): void => {
        list[here] = { ...now(), at: to };
      },
      back: (): void => {
        here -= 1;
      },
      came: (): string | undefined => now().from,
    },
  };
}

test("after any number of steps a layer closes to its wall once, and going back from the wall opens no block again", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const wallAt = `/archive/c/${short(data.EVENT)}`;
  const h = historyAt({ at: "/" }, { at: wallAt, from: "/" });
  const box = await page(h.sub(), {}, undefined, [], h.over);
  h.over.go(`${wallAt}/b/${short(data.PHOTO)}`);
  await moveTo(h.sub());
  for (const way of [".nx", ".nx", ".pv"]) {
    await act(async () => click(box, `.ar-lnav ${way}`));
    await moveTo(h.sub());
  }
  expect(h.list.map((x) => x.at)).toEqual(["/", wallAt, `${wallAt}/b/${short(data.DOC)}`]);
  await act(async () => click(box, ".ar-lnav .ar-x"));
  await moveTo(h.sub());
  expect(h.now().at).toBe(wallAt);
  expect(box.querySelector('[role="dialog"]')).toBeNull();
  h.over.back();
  expect(h.now().at).toBe("/");
  await unmount();

  const shared = historyAt({ at: "/" }, { at: `${wallAt}/b/${data.PHOTO}`, from: "/" });
  const again = await page(shared.sub(), {}, undefined, [], shared.over);
  await act(async () => click(again, ".ar-lnav .nx"));
  await moveTo(shared.sub());
  await act(async () => click(again, ".ar-lnav .ar-x"));
  await moveTo(shared.sub());
  expect(shared.list.map((x) => x.at)).toEqual(["/", wallAt]);
  shared.over.back();
  expect(shared.now().at).toBe("/");
});

function resizing() {
  const seen: (() => void)[] = [];
  class Watch {
    readonly #told: () => void;
    constructor(told: () => void) {
      this.#told = told;
    }
    observe(): void {
      seen.push(this.#told);
    }
    disconnect(): void {
      const at = seen.indexOf(this.#told);
      if (at >= 0) seen.splice(at, 1);
    }
  }
  vi.stubGlobal("ResizeObserver", Watch);
  let width = 0;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  return async (to: number): Promise<void> => {
    width = to;
    await act(async () => {
      for (const told of [...seen]) told();
    });
    await settle();
  };
}

test("a block opened at its address on a wide screen is drawn once, in its layer; across the frame's breakpoint what was typed stays", async () => {
  const at = `c/${data.EVENT}/b/${data.DOC}`;
  const widen = resizing();
  await widen(1280);
  let opened = 0;
  const openDeck = async (): Promise<never> => {
    opened += 1;
    throw new Error("无法预览此文件");
  };
  const asked: unknown[][] = [];
  const box = await page(at, {}, undefined, asked, { openDeck });
  expect(box.querySelector('[role="dialog"] .ar-bpage')).not.toBeNull();
  expect(opened).toBe(1);

  const say = box.querySelector(".ar-say") as HTMLElement;
  say.textContent = "写到一半";
  say.dispatchEvent(new Event("input", { bubbles: true }));
  const title = box.querySelector('.ar-btitle[data-edit="title"]') as HTMLElement;
  title.textContent = "新的名字";
  title.dispatchEvent(new Event("input", { bubbles: true }));
  await widen(390);
  expect(box.querySelector('[role="dialog"]')).toBeNull();
  expect(box.querySelector(".ar-say")?.textContent).toBe("写到一半");
  expect(asked.filter((a) => a[0] === "edit")).toEqual([["edit", "b", data.DOC, "title", "新的名字"]]);
  await widen(1280);
  expect(box.querySelector('[role="dialog"] .ar-say')?.textContent).toBe("写到一半");
});

test("a set's 「活动和专题」 after its wall are the space page's rows, each leading to its page", async () => {
  const SET = "4".repeat(64);
  const a = archiveOf({});
  const sub = (id: string): ArcConn => ({ chan: SET, sub: id, by: data.ADA, at: data.NOW, own: false });
  const set: Chan = {
    ...(a.chans.get(data.TOPIC) as Chan),
    id: SET,
    ref: `${data.ADA}~s1`,
    kind: "set",
    by: data.ADA,
    title: "精选",
    status: "closed",
    list: [sub(data.EVENT), sub(data.TOPIC)],
  };
  const box = await page(`c/${SET}`, {}, undefined, [], { useArchive: hookOf(cell({ ...a, chans: new Map(a.chans).set(SET, set) })) });
  expect([...box.querySelectorAll(".ar-sec .ar-rows > .ar-row")].map((r) => r.getAttribute("href"))).toEqual([
    `/archive/c/${short(data.EVENT)}`,
    `/archive/c/${short(data.TOPIC)}`,
  ]);
  expect(box.querySelector(".ar-sec h3")?.textContent).toBe("活动和专题2");
});

const barOf = (box: HTMLElement) => [...box.querySelectorAll(".ui-bulk button")].map((b) => b.textContent);
const selected = (box: HTMLElement) =>
  [...box.querySelectorAll('button.ar-pick[aria-pressed="true"]')].map((x) => x.parentElement?.getAttribute("data-block"));
const connects = (asked: unknown[][]) => asked.filter((a) => a[0] === "connect").map((a) => a.slice(1));
async function choosing(box: HTMLElement, ids: readonly string[]): Promise<void> {
  await act(async () => click(box, ".ar-sel-b"));
  for (const id of ids) await act(async () => click(box, `[data-block="${id}"] > button.ar-pick`));
}
async function press(box: HTMLElement, words: string): Promise<void> {
  const b = [...box.querySelectorAll<HTMLElement>(".ui-bulk button")].find((x) => x.textContent === words);
  if (!b) throw new Error(`no button ${words}`);
  await act(async () => b.click());
  await settle();
}
const toSheet = (): HTMLElement => {
  const sheet = document.querySelector<HTMLElement>(".ui-sheet.ar-to");
  if (!sheet) throw new Error("no 添加到… sheet");
  return sheet;
};
const placesOf = (sheet: HTMLElement) =>
  [...sheet.querySelectorAll(".ar-to-g")].map((g) => [
    g.querySelector("h3")?.textContent,
    [...g.querySelectorAll<HTMLButtonElement>(".ar-to-row")].map((r) => [
      r.querySelector("b")?.textContent,
      r.querySelector("small")?.textContent,
      r.getAttribute("aria-checked"),
      r.disabled,
    ]),
  ]);
const rowIn = (sheet: HTMLElement, chan: string): HTMLButtonElement =>
  sheet.querySelector(`.ar-to-row[data-chan="${chan}"]`) as HTMLButtonElement;

test("选择 is there for someone who may add here or has somewhere to add to; the bar offers what each may do", async () => {
  const went: string[] = [];
  let box = await page(`c/${data.EVENT}`);
  expect(box.querySelector(".ar-sel-b")?.textContent).toBe("选择");
  await choosing(box, [data.PHOTO]);
  expect(box.querySelector(".ar-sel-b")?.textContent).toBe("全选");
  expect(barOf(box)).toEqual(["添加到…", "制作海报", "生成纪要", "取消"]);
  expect(box.querySelector(".ar-fab")).toBeNull();
  await press(box, "取消");
  expect(box.querySelector(".ui-bulk")).toBeNull();
  expect(box.querySelector(".ar-sel-b")?.textContent).toBe("选择");
  await unmount();

  const a = archiveOf({});
  const ev = a.chans.get(data.EVENT) as Chan;
  const elsewhere: Archive = {
    ...a,
    chans: new Map(a.chans).set(data.EVENT, { ...ev, may: { add: false, file: false } }),
    dests: a.dests.filter((d) => d.id !== data.EVENT),
  };
  box = await page(`c/${data.EVENT}`, {}, undefined, [], { useArchive: hookOf(cell(elsewhere)) });
  await choosing(box, [data.PHOTO]);
  expect(barOf(box)).toEqual(["添加到…", "取消"]);
  await unmount();

  box = await page(`c/${data.EVENT}`, {}, undefined, [], { useArchive: hookOf(cell({ ...elsewhere, dests: [] })) });
  expect(box.querySelector(".ar-sel-b")).toBeNull();
  await unmount();
  box = await page(`c/${data.QUIET}`);
  expect(box.querySelector(".ar-sel-b")).toBeNull();
  await unmount();

  box = await page("", { community: true }, undefined, [], { go: (to: string) => void went.push(to) });
  expect(box.querySelector(".ar-sel-b")).toBeNull();
  await act(async () => blocksView(box));
  await choosing(box, [data.LOOSE, data.NOTE]);
  expect(barOf(box)).toEqual(["添加到…", "取消"]);
  expect(went).toEqual([]);
  await choosing(box, [data.LOOSE]);
  await act(async () => click(box, ".ar-sp-tools .ar-seg button:nth-child(1)"));
  expect(box.querySelector(".ui-bulk")).toBeNull();
  await unmount();
  box = await page("", {}, blocksView, [], { useArchive: hookOf(cell({ ...a, dests: [] })) });
  expect(box.querySelector(".ar-sel-b")).toBeNull();
});

const checkOf = (box: HTMLElement, id: string) => box.querySelector<HTMLElement>(`.ar-wall > [data-block="${id}"] > .ar-check`);

test("the round check at a cell's corner starts selecting with that cell and opens nothing; letting the last one go ends it", async () => {
  const went: string[] = [];
  const asked: unknown[][] = [];
  const box = await page(`c/${data.EVENT}`, {}, undefined, asked, { go: (to: string) => void went.push(to) });
  const checks = [...box.querySelectorAll(".ar-wall > .ar-wc > .ar-check")];
  expect(checks).toHaveLength(7);
  expect(checks.every((x) => x.tagName === "BUTTON" && x.getAttribute("aria-pressed") === "false" && !x.closest("a, .ar-pick"))).toBe(true);
  const check = checkOf(box, data.PHOTO) as HTMLElement;
  expect(check.getAttribute("aria-label")).toBe("选择 合影");
  expect(check.previousElementSibling?.matches("a.ar-pick")).toBe(true);

  await act(async () => check.click());
  expect(selected(box)).toEqual([data.PHOTO]);
  expect(box.querySelector(".ui-bulk-label")?.textContent).toBe("已选 1");
  expect(box.querySelector(".ar-sel-b")?.textContent).toBe("全选");
  expect(box.querySelector(".ar-wall a")).toBeNull();
  expect(box.querySelectorAll(".ar-wall > .ar-wc > span.ar-check[aria-hidden='true']")).toHaveLength(7);
  expect(box.querySelector(".ar-wall button.ar-check")).toBeNull();
  expect(went).toEqual([]);
  expect(asked.filter((a) => a[0] === "replace")).toEqual([]);

  await act(async () => click(box, `[data-block="${data.TEXT}"] > button.ar-pick`));
  expect(selected(box)).toEqual([data.TEXT, data.PHOTO]);
  await act(async () => click(box, `[data-block="${data.TEXT}"] > button.ar-pick`));
  await act(async () => click(box, `[data-block="${data.PHOTO}"] > button.ar-pick`));
  expect(box.querySelector(".ui-bulk")).toBeNull();
  expect(box.querySelector(".ar-sel-b")?.textContent).toBe("选择");
  expect(box.querySelector(`[data-block="${data.PHOTO}"] > a.ar-pick`)).not.toBeNull();
  expect(checkOf(box, data.PHOTO)?.tagName).toBe("BUTTON");
});

test("a check pressed from the keyboard hands the focus to its cell, which Enter or Space then toggles", async () => {
  const box = await page(`c/${data.EVENT}`);
  const check = checkOf(box, data.LINK) as HTMLElement;
  check.focus();
  await act(async () => {
    check.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
  });
  const cell = box.querySelector(`[data-block="${data.LINK}"] > button.ar-pick`);
  expect(document.activeElement).toBe(cell);
  expect(cell?.getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    cell?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
  });
  expect(box.querySelector(".ui-bulk")).toBeNull();
  expect(document.activeElement).toBe(box.querySelector(`[data-block="${data.LINK}"] > a.ar-pick`));
});

test("Escape ends a selection and leaves the page where it is; the next Escape goes back as before", async () => {
  let heard: ((e: KeyboardEvent) => void)[] = [];
  const keys = (h: (e: KeyboardEvent) => void) => {
    heard.push(h);
    return () => {
      heard = heard.filter((x) => x !== h);
    };
  };
  const press = (): KeyboardEvent => {
    const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    for (const h of [...heard]) h(e);
    return e;
  };
  const asked: unknown[][] = [];
  const replaced = (): unknown[] => asked.filter((a) => a[0] === "replace").map((a) => a[1]);
  const box = await page(`c/${data.EVENT}`, {}, undefined, asked, { keys });
  await act(async () => checkOf(box, data.PHOTO)?.click());
  await act(async () => click(box, `[data-block="${data.DOC}"] > button.ar-pick`));
  expect(selected(box)).toEqual([data.PHOTO, data.DOC]);
  let e: KeyboardEvent | undefined;
  await act(async () => {
    e = press();
  });
  expect(e?.defaultPrevented).toBe(true);
  expect(box.querySelector(".ui-bulk")).toBeNull();
  expect(box.querySelector(`[data-block="${data.PHOTO}"] > a.ar-pick`)).not.toBeNull();
  expect(replaced()).toEqual([]);
  await act(async () => {
    press();
  });
  expect(replaced()).toEqual(["/archive"]);
});

test("no round check where 选择 is not offered: nowhere to add to, or a page the person may not add to", async () => {
  const a = archiveOf({});
  const ev = a.chans.get(data.EVENT) as Chan;
  const nowhere: Archive = {
    ...a,
    chans: new Map(a.chans).set(data.EVENT, { ...ev, may: { add: false, file: false } }),
    dests: [],
  };
  let box = await page(`c/${data.EVENT}`, {}, undefined, [], { useArchive: hookOf(cell(nowhere)) });
  expect(box.querySelectorAll(".ar-wall > .ar-wc")).not.toHaveLength(0);
  expect(box.querySelector(".ar-check")).toBeNull();
  await unmount();
  box = await page(`c/${data.QUIET}`);
  expect(box.querySelector(".ar-sel-b")).toBeNull();
  expect(box.querySelector(".ar-check")).toBeNull();
  await unmount();
  box = await page("", {}, blocksView, [], { useArchive: hookOf(cell({ ...a, dests: [] })) });
  expect(box.querySelectorAll(".ar-wall > .ar-wc")).not.toHaveLength(0);
  expect(box.querySelector(".ar-check")).toBeNull();
  await unmount();
  box = await page("", {}, blocksView);
  expect(box.querySelectorAll(".ar-wall > .ar-wc > button.ar-check").length).toBe(box.querySelectorAll(".ar-wall > .ar-wc").length);
});

test("on a wide screen a Shift-click selects from the cell clicked last to this one, in the wall's order; 全选 adds what 查看 shows", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const box = await page(`c/${data.EVENT}`);
  const shift = (id: string) =>
    act(async () => {
      box.querySelector(`[data-block="${id}"] > button.ar-pick`)?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    });
  await choosing(box, [data.TEXT]);
  await shift(data.PHOTO);
  expect(selected(box)).toEqual([data.TEXT, data.LINK, data.PHOTO]);
  expect(box.querySelector(".ui-bulk-label")?.textContent).toBe("已选 3");
  await shift(data.MINUTES);
  expect(selected(box)).toEqual([data.MINUTES, data.TEXT, data.LINK, data.PHOTO]);
  await act(async () => click(box, `[data-block="${data.LINK}"] > button.ar-pick`));
  expect(selected(box)).toEqual([data.MINUTES, data.TEXT, data.PHOTO]);
  const choices = () => [...box.querySelectorAll<HTMLElement>(".ar-look button")];
  await act(async () => choices()[6]?.click());
  await act(async () => click(box, ".ar-sel-b"));
  expect(selected(box)).toEqual([data.TEXT, data.HIDDEN]);
  await act(async () => choices()[0]?.click());
  expect(selected(box)).toEqual([data.MINUTES, data.TEXT, data.PHOTO, data.HIDDEN]);
  await unmount();

  vi.restoreAllMocks();
  const narrow = await page(`c/${data.EVENT}`);
  await choosing(narrow, [data.TEXT]);
  await act(async () => {
    narrow
      .querySelector(`[data-block="${data.PHOTO}"] > button.ar-pick`)
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  });
  expect(selected(narrow)).toEqual([data.TEXT, data.PHOTO]);
});

test("添加到… for several: ticking adds those not there yet, unticking takes out those the person may, and leaves the others", async () => {
  const asked: unknown[][] = [];
  const mine = (chan: string, block: string): ArcConn => ({ chan, block, by: data.ME, at: data.NOW, own: true });
  let a = withBlock(archiveOf({}), data.LOOSE, { in: [mine(data.TOPIC, data.LOOSE), mine(data.QUIET, data.LOOSE)] });
  const photo = a.blocks.get(data.PHOTO) as Block;
  a = withBlock(a, data.PHOTO, { in: [...photo.in, placed(data.TOPIC, data.PHOTO), placed(data.QUIET, data.PHOTO)] });
  const box = await page("", {}, blocksView, asked, { useArchive: hookOf(cell(a)) });
  await choosing(box, [data.LOOSE, data.PHOTO]);
  await press(box, "添加到…");
  expect(box.querySelector(".ui-bulk")).toBeNull();
  const sheet = toSheet();
  expect(sheet.querySelector(".ar-to-n")?.textContent).toBe("2 件素材");
  expect(sheet.querySelectorAll(".ar-to-ths > .ar-tl")).toHaveLength(2);
  expect(placesOf(sheet)).toEqual([
    ["我的专题", [["城史", "2 件", "true", false]]],
    [
      "活动",
      [
        ["城邦夜谈：身份怎么带走", "11月16日", "mixed", false],
        ["读书会", "11月13日", "true", false],
      ],
    ],
  ]);
  await act(async () => rowIn(sheet, data.TOPIC).click());
  await settle();
  expect(connects(asked)).toEqual([
    [data.TOPIC, data.LOOSE, false],
    [data.TOPIC, data.PHOTO, false],
  ]);
  asked.length = 0;
  await act(async () => rowIn(sheet, data.QUIET).click());
  await settle();
  expect(connects(asked)).toEqual([[data.QUIET, data.LOOSE, false]]);
  asked.length = 0;
  await act(async () => rowIn(sheet, data.EVENT).click());
  await settle();
  expect(connects(asked)).toEqual([[data.EVENT, data.LOOSE, true]]);
});

test("添加到… says what went wrong with the page's toast", async () => {
  const said: unknown[][] = [];
  const box = await page(`c/${data.EVENT}`, {}, undefined, [], {
    connect: async () => {
      throw new Error("没有权限");
    },
    toast: (...args: unknown[]) => void said.push(args),
  });
  await choosing(box, [data.TEXT, data.LINK]);
  await press(box, "添加到…");
  await act(async () => rowIn(toSheet(), data.QUIET).click());
  await settle();
  expect(said).toEqual([["没有权限", true]]);
});

test("新建并添加 makes the topic and adds every block to it", async () => {
  const asked: unknown[][] = [];
  const box = await page(`c/${data.EVENT}`, {}, undefined, asked);
  await choosing(box, [data.TEXT, data.LINK]);
  await press(box, "添加到…");
  const sheet = toSheet();
  const input = sheet.querySelector(".ar-to-new input") as HTMLInputElement;
  await act(async () => type(input, "开幕夜的材料"));
  await act(async () => (sheet.querySelector(".ar-to-new button") as HTMLElement).click());
  await settle();
  expect(asked.filter((x) => x[0] === "newChannel" || x[0] === "connect")).toEqual([
    ["newChannel", "开幕夜的材料"],
    ["connect", data.TOPIC, data.TEXT, true],
    ["connect", data.TOPIC, data.LINK, true],
  ]);
  expect(input.value).toBe("");
});

test("a block's 添加到… opens the same sheet with its one block: its event stays ticked, ↑ ↓ go from row to row", async () => {
  const asked: unknown[][] = [];
  const box = await page(`c/${data.EVENT}/b/${data.TEXT}`, {}, undefined, asked);
  await act(async () => click(box, ".ar-btns .btn"));
  await settle();
  const sheet = toSheet();
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("添加到…");
  expect(sheet.querySelector(".ar-to-n")?.textContent).toBe("会议笔记");
  expect(sheet.querySelectorAll(".ar-to-ths > .ar-tl")).toHaveLength(1);
  expect(placesOf(sheet)).toEqual([
    ["我的专题", [["城史", "2 件", "false", false]]],
    [
      "活动",
      [
        ["城邦夜谈：身份怎么带走", "11月16日", "true", true],
        ["读书会", "11月13日", "false", false],
      ],
    ],
  ]);
  const find = sheet.querySelector(".ar-to-find input") as HTMLInputElement;
  expect(document.activeElement).toBe(find);
  const key = (k: string) =>
    act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    });
  await key("ArrowDown");
  expect(document.activeElement).toBe(rowIn(sheet, data.TOPIC));
  await key("ArrowDown");
  expect(document.activeElement).toBe(rowIn(sheet, data.QUIET));
  await key("ArrowUp");
  await key("ArrowUp");
  expect(document.activeElement).toBe(find);
  await act(async () => type(find, "读书"));
  expect(placesOf(sheet)).toEqual([["活动", [["读书会", "11月13日", "false", false]]]]);
  await act(async () => rowIn(sheet, data.QUIET).click());
  await settle();
  expect(connects(asked)).toEqual([[data.QUIET, data.TEXT, true]]);
  await act(async () => (sheet.querySelector(".ar-slink") as HTMLElement).click());
  await settle();
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("收入专题 stays as it was: a set the person may add to takes the whole event", async () => {
  const SET = "4".repeat(64);
  const a = archiveOf({});
  const set: Chan = {
    ...(a.chans.get(data.TOPIC) as Chan),
    id: SET,
    ref: `${data.ME}~s1`,
    kind: "set",
    title: "精选",
    status: "closed",
    list: [],
  };
  const asked: unknown[][] = [];
  const box = await page(`c/${data.EVENT}`, {}, undefined, asked, {
    useArchive: hookOf(cell({ ...a, chans: new Map(a.chans).set(SET, set) })),
  });
  const button = [...box.querySelectorAll<HTMLElement>(".ar-wh-act .btn")].find((b) => b.textContent === "收入专题");
  await act(async () => button?.click());
  await settle();
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("收入专题");
  expect([...sheet.querySelectorAll(".ar-conn li b")].map((x) => x.textContent)).toEqual(["精选"]);
  await act(async () => (sheet.querySelector(".ar-conn .ar-sbtn") as HTMLElement).click());
  await settle();
  expect(connects(asked)).toEqual([[SET, data.EVENT, true]]);
});

test("in a closed city the archive shows what it holds and nothing that adds or changes; where its buttons stood a page says why; reopened, they are back", async () => {
  const shut = appWords("archive")("This city has closed. You can no longer add or change anything here.");
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: data.NOW - 86_400_000 });
  const useCity = hookOf(city);

  let box = await page(`c/${data.EVENT}`, {}, undefined, [], { useCity });
  expect(wallOf(box).length).toBeGreaterThan(0);
  expect(box.querySelector(".ar-add-b")).toBeNull();
  expect(box.querySelector(".ar-fab")).toBeNull();
  expect(box.querySelector(".ar-sel-b")).toBeNull();
  expect(box.querySelector(".ar-wh-act .ar-shut")?.textContent).toBe(shut);
  await act(async () => city.set(open));
  expect(box.querySelector(".ar-add-b")).not.toBeNull();
  expect(box.querySelector(".ar-sel-b")).not.toBeNull();
  expect(box.querySelector(".ar-shut")).toBeNull();
  await unmount();

  await act(async () => city.set({ ...open, closed: data.NOW - 86_400_000 }));
  box = await page(`c/${data.TOPIC}`, {}, undefined, [], { useCity });
  expect(box.querySelector(".ar-title")?.textContent).toContain("城史");
  expect(box.querySelector("[data-edit]")).toBeNull();
  expect([...box.querySelectorAll(".ar-wh-act button")].map((b) => b.textContent)).toEqual([]);
  await unmount();

  box = await page(`c/${data.EVENT}/b/${data.TEXT}`, {}, undefined, [], { useCity });
  expect(box.querySelector(".ar-text")?.textContent).not.toBe("");
  expect(box.querySelector("[data-edit]")).toBeNull();
  expect(box.querySelector(".ar-btns")).toBeNull();
  expect(box.querySelector(".ar-say")).toBeNull();
  expect(box.querySelector(".ar-bside .ar-shut")?.textContent).toBe(shut);
  await unmount();

  box = await page(`u/${data.ME}`, {}, undefined, [], { useCity });
  expect(box.querySelector(".ar-new-t")).toBeNull();
  await unmount();

  const ref = data.EVENTS[0]?.ref ?? "";
  box = await materials(ref, {}, undefined, [], { useCity });
  expect(box.querySelector(".arc-mat-n")?.textContent).toBe("资料6 件");
  expect(box.querySelector(".arc-mat-up")).toBeNull();
});

test("the items wall opens a tagged event through the event picker without showing tag filters", async () => {
  const a = archiveOf({});
  const ev = a.chans.get(data.EVENT);
  if (!ev?.ev) throw new Error("Missing event");
  const tagged = { ...ev, ev: { ...ev.ev, tags: ["治理", "共居"] } };
  const h = historyAt({ at: "/archive" });
  const box = await page(h.sub(), {}, undefined, [], {
    ...h.over,
    useArchive: hookOf(cell({ ...a, chans: new Map(a.chans).set(data.EVENT, tagged) })),
  });
  await act(async () => blocksView(box));
  expect(box.textContent).not.toMatch(/全部标签|#共居|#治理/);
  expect(wallOf(box)).toContain(data.LOOSE);

  await act(async () => click(box, ".ar-date-btn"));
  const row = [...document.querySelectorAll<HTMLButtonElement>(".ar-cal-ev-row")].find((b) => b.textContent?.includes(ev.title));
  expect(row).toBeDefined();
  await act(async () => row?.click());
  expect(h.now().at).toBe(`/archive/e/${short(data.EVENT)}`);
  await moveTo(h.sub());
  expect(wallOf(box)).toContain(data.TEXT);
  expect(wallOf(box)).not.toContain(data.LOOSE);
  await act(async () => click(box, ".ar-ev-on-x"));
  await moveTo(h.sub());
  expect(wallOf(box)).toContain(data.LOOSE);
});

test("素材 lists no events at the top; an event's way in opens them narrowed to it, each still tagged with it, and the cross leads back to all", async () => {
  const went: string[] = [];
  const go = (to: string) => void went.push(to);
  const home = await page("", {}, undefined, [], { go });
  await act(async () => blocksView(home));
  expect(home.querySelector(".ar-ev-on, .ar-ev-chips, .ar-ev-chip")).toBeNull();
  expect(wallOf(home)).toContain(data.LOOSE);
  await unmount();

  const box = await page(`e/${short(data.EVENT)}`, {}, undefined, [], { go });
  expect(box.querySelector(".ar-ev-on")?.textContent).toBe("活动城邦夜谈：身份怎么带走");
  expect(box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)")?.getAttribute("aria-pressed")).toBe("true");
  expect(wallOf(box)).toContain(data.PHOTO);
  expect(wallOf(box)).not.toContain(data.LOOSE);
  expect(wallOf(box)).not.toContain(data.NOTE);
  const tagged = box.querySelector(`.ar-wc[data-block="${data.PHOTO}"] .ar-wc-ev`);
  expect(tagged?.textContent).toBe("城邦夜谈：身份怎么带走");
  expect(box.querySelector(".ar-tag-chips")).toBeNull();
  await act(async () => click(box, ".ar-ev-on-x"));
  await act(async () => click(box, ".ar-sp-tools .ar-seg button:nth-child(1)"));
  expect(went).toEqual(["/archive", "/archive"]);
});

test("channels, blocks, and contributor pages use readable slugs and @handles while surviving title renames", async () => {
  const base = archiveOf({ community: true });
  const topic = base.chans.get(data.TOPIC) as Chan;
  const doc = base.blocks.get(data.DOC) as Block;
  const world: Archive = {
    ...base,
    chans: new Map(base.chans).set(data.TOPIC, { ...topic, title: "Townhall Notes" }),
    blocks: new Map(base.blocks).set(data.DOC, { ...doc, title: "Slide Deck" }),
  };
  const useNames = hookOf({
    of: data.nameOf,
    handle: (did: string) => (did === data.ADA ? "ada" : undefined),
    didOfHandle: (h: string) => (h === "ada" ? data.ADA : undefined),
  });
  const home = await page("", {}, undefined, [], { useArchive: hookOf(cell(world)), useNames });
  expect(rowsOf(home)).toContain(`/archive/c/townhall-notes-${short(data.TOPIC)}`);
  await unmount();

  const renamedWorld: Archive = {
    ...world,
    chans: new Map(world.chans).set(data.TOPIC, { ...topic, title: "Renamed Collection" }),
    blocks: new Map(world.blocks).set(data.DOC, { ...doc, title: "Updated Slides" }),
  };
  const chanBox = await page(`c/townhall-notes-${short(data.TOPIC)}`, {}, undefined, [], {
    useArchive: hookOf(cell(renamedWorld)),
    useNames,
  });
  expect(chanBox.querySelector(".ar-title")?.textContent).toContain("Renamed Collection");
  await unmount();

  const blockBox = await page(`c/townhall-notes-${short(data.TOPIC)}/b/slide-deck-${short(data.DOC)}`, {}, undefined, [], {
    useArchive: hookOf(cell(renamedWorld)),
    useNames,
  });
  expect(blockBox.querySelector(".ar-btitle")?.textContent).toContain("Updated Slides");
  await unmount();

  const adaBox = await page("u/@ada", {}, undefined, [], { useArchive: hookOf(cell(world)), useNames });
  expect(headOf(adaBox)[0]).toBe("阿达");
  expect(adaBox.querySelector(".ar-sp-head .btn")).toBeNull();
});

test("wall cards and item details omit uploaders while showing explicit creators", async () => {
  const base = archiveOf({});
  const unattributed = withBlock(base, data.LINK, { sharer: null });
  const attributed = withBlock(unattributed, data.TEXT, { sharer: { who: "Desk" }, creator: [{ name: "Studio" }] });

  const wall = await page(`c/${data.EVENT}`, {}, undefined, [], { useArchive: hookOf(cell(attributed)) });
  expect(wall.querySelector(".ar-wall-wrap > .ar-wall")).not.toBeNull();
  const linkMeta = wall.querySelector(`[data-block="${data.LINK}"] .ar-wc-by`)?.textContent ?? "";
  expect(linkMeta).not.toContain("阿达");
  expect(linkMeta).toBe("昨天");
  const textMeta = wall.querySelector(`[data-block="${data.TEXT}"] .ar-wc-by`)?.textContent ?? "";
  expect(textMeta).toBe("Studio");
  expect(wall.querySelector(`[data-block="${data.TEXT}"] .ar-wc-by a`)).toBeNull();
  expect(textMeta).not.toContain("Desk");
  await unmount();

  const detailNoEdit = await drawWith(`c/${data.EVENT}/b/${data.LINK}`, data.LINK, { sharer: null });
  expect(rowOf(detailNoEdit, "创作者")).toBeUndefined();
  expect(rowOf(detailNoEdit, "上传者")).toBeUndefined();
  await unmount();

  const detailCanEdit = await drawWith(`c/${data.TOPIC}/b/${data.NOTE}`, data.NOTE, { sharer: null });
  const blank = rowOf(detailCanEdit, "创作者");
  expect(blank?.querySelector(".ar-sharer-v")?.textContent).toBe("");
  expect(blank?.querySelector(".ar-sharer-e")).toBeTruthy();
  expect(detailCanEdit.querySelector(".ar-sheet")).toBeNull();
  expect(rowOf(detailCanEdit, "上传者")).toBeUndefined();
});

test("agent credits open separately from a material’s primary byline", async () => {
  const editor = "did:web:editor.example";
  const box = await drawWith(`c/${data.EVENT}/b/${data.TEXT}`, data.TEXT, {
    creator: [{ name: "Speaker" }],
    contributor: [{ did: editor, name: "Editor", roleName: "Editing" }],
    agent: [{ name: "Recap Agent", operator: { name: "City" }, model: "example/writer-3", roleName: "Drafting", with: [editor] }],
  });
  expect(box.querySelector(".ar-sharer-v")?.textContent).toBe("Speaker");
  expect(box.textContent).not.toContain("Recap Agent");
  await act(async () => click(box, ".ar-contributions"));
  const list = document.querySelector(".ar-contributions-list");
  expect(list?.textContent).toContain("Editor");
  const contribution = list?.lastElementChild?.textContent;
  for (const value of ["Recap Agent", "Drafting", "example/writer-3", "City", "Editor"]) expect(contribution).toContain(value);
});

test("wall credits open an explicit creator’s works or search a plain byline without intercepting selection", async () => {
  const went: string[] = [];
  const did = "did:web:author.example";
  const box = await drawWith(
    `c/${data.EVENT}`,
    data.TEXT,
    {
      creator: [{ did, name: "Author", roleName: "Photographer" }, { name: "Studio" }],
      sharer: { who: "Desk" },
    },
    [],
    {
      go: (to: string) => void went.push(to),
      useNames: hookOf(cell({ of: data.nameOf, handle: (id: string) => (id === did ? "writer" : undefined) })),
    },
  );
  const card = `[data-block="${data.TEXT}"]`;
  const byline = box.querySelector(`${card} .ar-wc-by`);
  expect(byline?.textContent).toBe("Author、Studio");
  expect(byline?.querySelectorAll("button")).toHaveLength(2);
  expect(byline?.closest(".ar-pick")).toBeNull();
  await act(async () => click(box, `${card} .ar-wc-by button:last-child`));
  expect(went.pop()).toBe("/archive");
  await moveTo("");
  const input = box.querySelector<HTMLInputElement>(".ar-search input");
  if (!input) throw new Error("No search");
  expect(input.value).toBe("Studio");
  expect(box.querySelector(".ar-hit .ar-sn")?.textContent).toBe("Studio");
  expect(box.querySelector(".ar-hit .ar-src")?.textContent).toContain("Author");
  await act(async () => type(input, "photographer"));
  await settle();
  expect(box.querySelector(".ar-hit .ar-sn")?.textContent).toBe("Photographer");
  await act(async () => type(input, "Desk"));
  await settle();
  expect(box.querySelector(".ar-hit")).toBeNull();
  await moveTo(`c/${data.EVENT}`);
  await act(async () => click(box, `${card} .ar-wc-by button`));
  expect(went.pop()).toBe("/archive/u/@writer");
  await moveTo("u/@writer");
  expect(wallOf(box)).toEqual([data.TEXT]);
  await moveTo(`c/${data.EVENT}`);
  await act(async () => click(box, `${card} .ar-check`));
  expect(box.querySelector(`${card} a`)).toBeNull();
  expect(box.querySelector(`${card} button.ar-pick .ar-wc-by`)?.textContent).toContain("Author");
});

test("an explicit creator links to Garden and a correction can remove it without showing the uploader", async () => {
  const asked: unknown[][] = [];
  const w = withBlock(archiveOf({}), data.TEXT, {
    creator: [{ did: "did:web:author.example", name: "Author" }],
    sharer: { who: "Desk" },
  });
  const box = await page(`c/${data.EVENT}/b/${data.TEXT}`, {}, undefined, asked, {
    useArchive: hookOf(cell(w)),
    useNames: hookOf(cell({ of: data.nameOf, handle: (did: string) => (did === "did:web:author.example" ? "writer" : undefined) })),
  });
  const row = rowOf(box, "创作者");
  expect(row?.querySelector("a")?.textContent).toBe("Author");
  expect(row?.querySelector("a")?.getAttribute("href")).toBe("/@writer");
  expect(rowOf(box, "上传者")).toBeUndefined();
  await act(async () => click(box, ".ar-sharer-e"));
  await act(async () => click(document.body, ".ui-credit-name button"));
  await act(async () => click(document.body, '.ar-sheet-acts button[data-variant="primary"]'));
  expect(asked.find((call) => call[0] === "setCredits")).toEqual(["setCredits", data.TEXT, {}, undefined]);
  expect(asked.some((call) => call[0] === "edit")).toBe(false);
});

test.each(["Camera operator", ""])("editing a credit role to '%s' preserves every other credit field", async (roleName) => {
  const asked: unknown[][] = [];
  const person = { name: "Author", did: "did:web:author.example" };
  const studio = { name: "Studio", roleName: "Production" };
  const box = await drawWith(
    `c/${data.EVENT}/b/${data.TEXT}`,
    data.TEXT,
    {
      creator: [{ ...person, roleName: "Director" }, studio],
      creditText: "With thanks",
    },
    asked,
  );
  expect(rowOf(box, "创作者")?.textContent).toContain("Director");
  await act(async () => click(box, ".ar-sharer-e"));
  const input = document.querySelector<HTMLInputElement>('.ui-credit-name input[aria-label="Author 的角色"]');
  if (!input) throw new Error("Missing creator role");
  expect(input.value).toBe("Director");
  await act(async () => type(input, roleName));
  expect(document.querySelector(".ui-credit-name input")).toBe(input);
  await act(async () => click(document.body, '.ar-sheet-acts button[data-variant="primary"]'));
  expect(asked.find((call) => call[0] === "setCredits")).toEqual([
    "setCredits",
    data.TEXT,
    {
      creator: [roleName ? { ...person, roleName } : person, studio],
      creditText: "With thanks",
    },
    undefined,
  ]);
});

test("photo tags without summaries are editable only by their owner and clearing tags is explicit", async () => {
  const asked: unknown[][] = [];
  const catalog = { entries: [], keywords: ["Landscape", "Night"] };
  const box = await drawWith(`c/${data.EVENT}/b/${data.TEXT}`, data.TEXT, { catalog }, asked);
  expect(box.querySelector(".ar-catalog h3")).toBeNull();
  expect(box.querySelectorAll(".ar-catalog li")).toHaveLength(2);
  await act(async () => click(box, ".ar-catalog .ar-sharer-e"));
  const field = box.querySelector<HTMLTextAreaElement>(".ar-catalog textarea");
  if (!field) throw new Error("Missing tags");
  expect(field.value).toBe("Landscape\nNight");
  const save = () => click(box, '.ar-catalog button[data-variant="primary"]');
  for (const tooMuch of ["x".repeat(61), "1\n2\n3\n4\n5\n6\n7\n8\n9"]) {
    await act(async () => type(field, tooMuch));
    await act(async () => save());
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(asked.some(([k]) => k === "edit")).toBe(false);
  }
  await act(async () => type(field, " Forest \nforest\n Night "));
  await act(async () => save());
  expect(asked.find(([k]) => k === "edit")).toEqual(["edit", "b", data.TEXT, "keywords", ["Forest", "Night"]]);
  await act(async () => click(box, ".ar-catalog .ar-sharer-e"));
  const again = box.querySelector<HTMLTextAreaElement>(".ar-catalog textarea");
  if (!again) throw new Error("Missing tags");
  await act(async () => type(again, ""));
  await act(async () => save());
  expect(asked.filter(([k]) => k === "edit").at(-1)).toEqual(["edit", "b", data.TEXT, "keywords", []]);
  await unmount();
  const visitor = await drawWith(`c/${data.EVENT}/b/${data.LINK}`, data.LINK, { catalog });
  expect(visitor.querySelector(".ar-catalog li button")?.textContent).toBe("Landscape");
  expect(visitor.querySelector(".ar-catalog .ar-sharer-e")).toBeNull();
});

test("cleared keywords stay hidden on all summary languages", async () => {
  const catalog = { entries: [{ lang: "en", title: "Title", summary: "Summary", keywords: ["Discarded"] }], keywords: [] };
  const box = await drawWith(`c/${data.EVENT}/b/${data.LINK}`, data.LINK, { catalog });
  expect(box.querySelector(".ar-catalog p")?.textContent).toBe("Summary");
  expect(box.querySelector(".ar-catalog li")).toBeNull();
});

test("a document has one localized summary, selectable keywords and a cross-language search match on the personal shelf", async () => {
  const catalog = {
    title: "讲稿",
    entries: [
      { lang: "zh-Hans", title: "讲稿", summary: "这份讲稿介绍睡眠规律。", keywords: ["外周时钟", "节律"] },
      { lang: "en", title: "Slides", summary: "The slides explore regular sleep.", keywords: ["peripheral clocks", "rhythm"] },
    ],
  };
  const went: string[] = [];
  const box = await drawWith(`c/${data.EVENT}/b/${data.DOC}`, data.DOC, { catalog }, [], { go: (to: string) => void went.push(to) });
  expect(box.querySelector(".ar-catalog p")?.textContent).toBe("这份讲稿介绍睡眠规律。");
  expect(box.querySelector(".ar-catalog strong")).toBeNull();
  const language = box.querySelector<HTMLSelectElement>(".ar-catalog select");
  if (!language) throw new Error("Missing language selector");
  await act(async () => {
    language.value = "en";
    language.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(box.querySelector(".ar-catalog p")?.textContent).toBe("The slides explore regular sleep.");
  expect(box.querySelector(".ar-catalog li")?.textContent).toBe("peripheral clocks");
  expect(box.querySelector(".ar-btitle")?.textContent).toBe("讲稿");
  await act(async () => click(box, ".ar-catalog li button"));
  expect(went).toEqual(["/archive"]);
  await moveTo("");
  expect(box.querySelector<HTMLInputElement>(".ar-search input")?.value).toBe("peripheral clocks");
  expect(box.querySelector(".ar-hit .ar-sn")?.textContent).toBe("peripheral clocks");
  await moveTo(`c/${data.EVENT}`);
  expect(box.querySelector(`[data-block="${data.DOC}"] .ar-wc-summary`)).toBeNull();
  await moveTo(`u/${data.ME}`);
  const search = box.querySelector<HTMLInputElement>(".ar-search input");
  if (!search) throw new Error("Missing search field");
  await act(async () => type(search, "PERIPHERAL clocks"));
  await settle();
  expect(box.querySelectorAll(".ar-hit")).toHaveLength(1);
  expect(box.querySelector(".ar-hit .ar-sn")?.textContent).toBe("peripheral clocks");
});

test("space search uses the visible item scope, can widen in place and clears back to browsing", async () => {
  const box = await page("", { community: true }, blocksView);
  await act(async () => click(box, ".ar-look button:nth-child(4)"));
  const field = box.querySelector(".ar-search input") as HTMLInputElement;
  await act(async () => type(field, "身份"));
  expect([...box.querySelectorAll(".ar-hit")].map((a) => a.textContent)).toEqual([expect.stringContaining("合影")]);
  await act(async () => click(box, ".ar-scope button"));
  expect(box.querySelector(".ar-hit.tr")).not.toBeNull();
  expect(field.value).toBe("身份");
  await act(async () => click(box, ".ar-search button"));
  expect(document.activeElement).toBe(field);
  expect(wallOf(box)).toHaveLength(10);
});

test("cross-filter selections can be reviewed without losing any picked items", async () => {
  const box = await page("", { community: true }, blocksView);
  await choosing(box, [data.MINUTES, data.PHOTO]);
  await act(async () => click(box, ".ar-look button:nth-child(4)"));
  expect(selected(box)).toEqual([data.PHOTO]);
  await act(async () => click(box, ".ar-reveal"));
  expect(selected(box)).toEqual([data.MINUTES, data.PHOTO]);
  expect(box.querySelector(".ar-reveal")).toBeNull();
});

test("a search session loads transcripts once and waits before declaring no matches", async () => {
  let finish!: () => void;
  const promise = new Promise<void>((done) => {
    finish = done;
  });
  const loadTapes = vi.fn(() => promise);
  const box = await page("", { community: true }, blocksView, [], { loadTapes });
  const field = box.querySelector(".ar-search input") as HTMLInputElement;
  await act(async () => type(field, "zzz"));
  await act(async () => type(field, "zzzzz"));
  expect(loadTapes).toHaveBeenCalledTimes(1);
  expect(box.querySelector(".ar-none")).toBeNull();
  expect(box.querySelector(".ar-results")?.getAttribute("aria-busy")).toBe("true");
  await act(async () => finish());
  expect(box.querySelector(".ar-none")).not.toBeNull();
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(field.value).toBe("");
});

test("a failed search keeps local matches available and retries without retyping", async () => {
  const loadTapes = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
  const box = await page("", { community: true }, blocksView, [], { loadTapes });
  const field = box.querySelector(".ar-search input") as HTMLInputElement;
  await act(async () => type(field, "合影"));
  expect(box.querySelector(".ar-hit")?.textContent).toContain("合影");
  await act(async () => click(box, ".ar-results button"));
  expect(loadTapes).toHaveBeenCalledTimes(2);
  expect(box.querySelector(".ar-progress")).toBeNull();
  expect(field.value).toBe("合影");
});

test("the recording slider seeks with the keyboard, clamps to the recording and stays paused", async () => {
  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`);
  const slider = box.querySelector(".ar-wave") as HTMLElement;
  async function seek(key: string, seconds: number) {
    await act(async () => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    expect(slider.getAttribute("aria-valuenow")).toBe(String(seconds));
    expect(box.querySelector("audio")?.paused).toBe(true);
  }
  await seek("ArrowRight", 5);
  await seek("ArrowDown", 0);
  await seek("End", 125);
  await seek("ArrowUp", 125);
  await seek("Home", 0);
});
