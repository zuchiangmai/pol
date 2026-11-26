// @vitest-environment happy-dom
//
// 档案馆's page, given made-up sources and actions: what a person does on it
// reaches the actions as the plugin hands them over. An item of the add
// sheet goes to the place it was opened from; 添加 counts what the typed text
// would add; 不公开 is off until turned on; a block's visibility (in its 「…」
// menu), a comment, deleting after asking, a new topic, each goes to its
// action. A block's page: its 活动 and 所在专题, nothing folded, and on a wide
// screen a layer over the page it was opened in. The home is a space page:
// the city's or the person's own (我的), the one remembered on this device; a
// person's page is one too.

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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

/** Opens the add sheet from the topic's page. */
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

test("the home is the city's space: its rows lead to their pages, the latest updated first, in no months", async () => {
  const box = await page("");
  expect(rowsOf(box)).toEqual([`/archive/c/${data.EVENT}`, `/archive/c/${data.TOPIC}`]);
  expect(box.querySelector(".ar-month, .ar-month > h2")).toBeNull();
  expect(headOf(box)).toEqual(["测试城", "活动 1 场·专题 1 个·素材 10 件"]);
  // An event's row: its day in its own zone, how many and when it was last added to; a topic's: its owner, who may add.
  const [event, topic] = [...box.querySelectorAll(".ar-row")];
  expect(event?.querySelector(".ar-row-day")?.textContent).toBe("1611月 周一");
  expect(event?.querySelector(".ar-row-m")?.textContent).toBe("7 件·10 小时前更新");
  expect(topic?.querySelector(".ar-row-by")?.textContent).toBe("小明");
  expect(topic?.querySelector(".ar-row-who")?.textContent).toBe("所有人可添加");
  expect(box.querySelector(".ar-rest")?.textContent).toBe("另有 1 场活动暂无素材");
  // Someone who may add somewhere has 添加素材, and a resident 新建专题.
  expect(box.querySelector(".ar-add-b")).not.toBeNull();
  expect(box.querySelector(".ar-sp-tools .ar-new-t")?.textContent).toBe("新建专题");
});

test("a row shows its latest materials: five cells on a wide screen, four on a phone, the last 「+N」 when there are more", async () => {
  const cellsOf = (box: HTMLElement) => {
    const row = box.querySelector(`.ar-row[data-chan="${data.EVENT}"]`) as HTMLElement;
    return [row.querySelectorAll(".ar-row-cell").length, row.querySelector(".ar-row-more")?.textContent];
  };
  expect(cellsOf(await page(""))).toEqual([3, "+4"]);
  await unmount();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const wide = await page("");
  expect(cellsOf(wide)).toEqual([4, "+3"]);
  // The topic's two fit, with no 「+N」.
  expect(wide.querySelectorAll(`.ar-row[data-chan="${data.TOPIC}"] .ar-row-cell`)).toHaveLength(2);
  expect(wide.querySelector(`.ar-row[data-chan="${data.TOPIC}"] .ar-row-more`)).toBeNull();
});

test("the home opens on the city's space with 我的 beside it, and choosing a space is remembered on this device", async () => {
  const asked: unknown[][] = [];
  const box = await page("", {}, undefined, asked);
  expect(tabsOf(box)).toEqual([
    ["我的", "false"],
    ["测试城", "true"],
  ]);
  await act(async () => click(box, ".ar-tabs button:first-child"));
  expect(asked.filter((a) => a[0] === "setPref")).toEqual([["setPref", "space", "me"]]);
});

test("remembered, 我的 is the person's own space: their topics, the materials they shared, 新建专题", async () => {
  const box = await page("", { pref: { space: "me" } });
  expect(tabsOf(box)).toEqual([
    ["我的", "true"],
    ["测试城", "false"],
  ]);
  expect(headOf(box)).toEqual(["小明", "专题 1 个·素材 5 件"]);
  // Their own garden, as their page has always had it.
  expect(box.querySelector(".ar-sp-head .btn")?.textContent).toBe("你的花园");
  expect(box.querySelector(".ar-sp-head .btn")?.getAttribute("href")).toBe(`/@${data.ME.slice(0, 16)}`);
  expect(rowsOf(box)).toEqual([`/archive/c/${data.TOPIC}`]);
  // All their topics are theirs: who may add leads the line, no owner above the name.
  expect(box.querySelector(".ar-row-by")).toBeNull();
  expect(box.querySelector(".ar-row-m")?.textContent).toBe("所有人可添加·2 件·5 天前更新");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")).not.toBeNull();
  expect(box.querySelector(".ar-rest")).toBeNull();
  await act(async () => blocksView(box));
  expect(wallOf(box)).toEqual([data.LOOSE, data.MINUTES, data.TEXT, data.DOC, data.NOTE]);
});

test("remembered 我的 with no identity unlocked shows the city's space, and no choice of space", async () => {
  const box = await page("", { me: "", pref: { space: "me" } });
  expect(tabsOf(box)).toEqual([]);
  expect(headOf(box)[0]).toBe("测试城");
});

test("the city's 素材 is one wall of every material, newest first, those in no event or topic too, with 查看", async () => {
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
  // One cell each, and each leads to the block's own page, in no event or topic.
  expect(box.querySelector(".ar-wall > .wide")).toBeNull();
  expect(box.querySelector(`[data-block="${data.LOOSE}"]`)?.getAttribute("href")).toBe(`/archive/b/${data.LOOSE}`);
  const choices = () => [...box.querySelectorAll(".ar-look button")];
  expect(choices().map((b) => b.textContent)).toEqual(["全部10", "纪要1", "录音1", "图片2", "文件1", "链接2", "文字3"]);
  await act(async () => (choices()[3] as HTMLElement).click());
  expect(wallOf(box)).toEqual([data.LOOSE, data.PHOTO]);
});

test("the person's own page is 我的 with its choice of space; choosing the city's goes to the home", async () => {
  const asked: unknown[][] = [];
  const went: string[] = [];
  const box = await page(`u/${data.ME}`, {}, undefined, asked, { go: (to: string) => void went.push(to) });
  expect(tabsOf(box)).toEqual([
    ["我的", "true"],
    ["测试城", "false"],
  ]);
  expect(box.querySelector(".ar-sp-head .btn")?.textContent).toBe("你的花园");
  expect(box.querySelector(".ar-add-b")).not.toBeNull();
  await act(async () => click(box, ".ar-tabs button:last-child"));
  expect(asked.filter((a) => a[0] === "setPref")).toEqual([["setPref", "space", "city"]]);
  expect(went).toEqual(["/archive"]);
});

test("someone else's page is their space, with 花园 and no choice of space", async () => {
  const box = await page(`u/${data.ADA}`);
  expect(tabsOf(box)).toEqual([]);
  expect(headOf(box)).toEqual(["阿达", "专题 0 个·素材 4 件"]);
  expect(box.querySelector(".ar-sp-head .btn")?.getAttribute("href")).toBe(`/@${data.ADA.slice(0, 16)}`);
  expect(box.querySelector(".ar-sp-head .btn")?.textContent).toBe("花园");
  expect(box.querySelector(".ar-none")?.textContent).toBe("暂无专题");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")).toBeNull();
  expect(box.querySelector(".ar-add-b")).toBeNull();
  await act(async () => blocksView(box));
  expect(wallOf(box)).toEqual([data.LINK, data.PHOTO, data.AUDIO, data.HIDDEN]);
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
  expect(cells[0]?.getAttribute("href")).toBe(`/archive/c/${data.EVENT}/b/${data.AUDIO}`);
  // No sections by kind are left.
  expect(box.querySelector(".ar-sec")).toBeNull();
  // What was written here and not sent yet says so on its cell; a hidden one carries its mark.
  expect(box.querySelector(`[data-block="${data.TEXT}"] .unsent`)).not.toBeNull();
  expect(box.querySelector(`[data-block="${data.HIDDEN}"] .ar-hid`)?.textContent).toBe("已隐藏");
});

test("查看 shows only the chosen kind on the wall, and 全部 everything again", async () => {
  const box = await page(`c/${data.EVENT}`);
  const choices = () => [...box.querySelectorAll(".ar-look button")];
  expect(choices().map((b) => b.textContent)).toEqual(["全部7", "纪要1", "录音1", "图片1", "文件1", "链接1", "文字2"]);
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
  // The four are in the 「…」 menu at the end of the row of buttons, named for a screen reader; the way it stands is checked.
  expect(box.querySelector(".ar-btns > :last-child")?.getAttribute("aria-label")).toBe("更多");
  let items = await openMenu(box);
  expect(items.map(labelOf)).toEqual(["公开", "隐藏", "不公开", "删除…"]);
  expect(items.map((x) => !!x.querySelector("svg.ar-tick"))).toEqual([true, false, false, false]);
  expect(items[0]?.textContent).toBe("当前 公开");
  // The checked one again writes nothing.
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
  expect(asked.at(-1)).toEqual(["mark", data.TEXT, "drop"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("a new topic is made from the person's page, and the page moves to it", async () => {
  const asked: unknown[][] = [];
  const went: string[] = [];
  await page(`u/${data.ME}`, {}, (box) => click(box, ".ar-new-t"), asked, { go: (to: string) => void went.push(to) });
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  // Nothing typed: it says so and makes nothing.
  await act(async () => click(sheet, "[data-yes]"));
  expect(sheet.querySelector(".ui-sheet-error")?.textContent).toBe("请填写名称");
  await act(async () => type(sheet.querySelector("input.ar-sheet-in") as HTMLInputElement, "读书"));
  await act(async () => click(sheet, "[data-yes]"));
  await settle();
  expect(asked.at(-1)).toEqual(["newChannel", "读书", false]);
  expect(went).toEqual([`/archive/c/${data.TOPIC}`]);
});

test("a block opened from an event goes back to the event when the page was not opened from another", async () => {
  const went: string[] = [];
  const box = await page(`c/${data.EVENT}/b/${data.LINK}`, {}, undefined, [], { go: (to: string) => void went.push(to) });
  await act(async () => click(box, ".ar-bar .home"));
  expect(went).toEqual([`/archive/c/${data.EVENT}`]);
});

test("on an event's materials block (public and manage): 添加素材 stays visible with items, opens a locked sheet in place, and closes on add", async () => {
  const asked: unknown[][] = [];
  const ref = data.EVENTS[0]?.ref ?? "";
  const box = await materials(ref, {}, undefined, asked);
  // Even with six items already in the event, both 添加素材 and 全部 6 are present.
  expect(box.querySelector(".arm-add")?.textContent).toContain("添加素材");
  expect(box.querySelector(".arm-all")?.textContent).toBe("全部 6");

  await act(async () => click(box, ".arm-add"));
  await settle();
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet).not.toBeNull();
  // Destination is locked to this event instead of showing the generic channel selector.
  expect(sheet.querySelector(".aa-locked .aa-dest-name")?.textContent).toBe("城邦夜谈：身份怎么带走");
  await act(async () => type(sheet.querySelector(".aa-in") as HTMLTextAreaElement, "现场补充的白板要点"));
  await act(async () => (sheet.querySelector(".aa-go") as HTMLButtonElement).click());
  await settle();
  expect(added(asked).at(-1)?.slice(0, 4)).toMatchObject(["add", data.EVENT, { kind: "text", body: "现场补充的白板要点" }, false]);
  expect(document.querySelector(".ui-sheet")).toBeNull();

  await unmount();
  const manageBox = await materials(ref, { variant: "manage" });
  expect(manageBox.querySelector(".arm-panel .arm-mbtn")?.textContent).toContain("添加素材");
  expect(manageBox.querySelector(".arm-panel .arm-all")?.textContent).toBe("全部 6");
});

/** A block of the made-up archive changed: drawn instead of the one data.ts has. */
function withBlock(a: Archive, id: string, more: Partial<Block>): Archive {
  const b = a.blocks.get(id);
  if (!b) throw new Error(`no block ${id}`);
  return { ...a, blocks: new Map(a.blocks).set(id, { ...b, ...more }) };
}
const placed = (chan: string, block: string): ArcConn => ({ chan, block, by: data.ADA, at: data.NOW, own: false });
/** The page at `sub` over the made-up archive with one block changed. */
const drawWith = (sub: string, id: string, more: Partial<Block>, asked: unknown[][] = [], over: object = {}) =>
  page(sub, {}, undefined, asked, { useArchive: hookOf(cell(withBlock(archiveOf({}), id, more))), ...over });
const rowOf = (box: HTMLElement, name: string): Element | undefined =>
  [...box.querySelectorAll(".ar-kv > div")].find((r) => r.querySelector("dt")?.textContent === name);
const topicsOn = (box: HTMLElement) => [...box.querySelectorAll(".ar-ins .ar-in")].map((x) => x.getAttribute("href"));
const headings = (box: HTMLElement) => [...box.querySelectorAll(".ar-bside .ar-side-h")].map((x) => x.textContent);

test("活动 names the event a block came from first, then the events it was placed into later, each a link to its page with its day", async () => {
  // Placed into 读书会 and a topic as well, the later event listed first among its places: the origin still leads.
  const box = await drawWith(`b/${data.TEXT}`, data.TEXT, {
    in: [placed(data.QUIET, data.TEXT), placed(data.EVENT, data.TEXT), placed(data.TOPIC, data.TEXT)],
  });
  expect([...box.querySelectorAll(".ar-kv dt")].map((x) => x.textContent)).toEqual(["分享者", "活动", "添加于"]);
  const row = rowOf(box, "活动");
  // Each day in the event's own zone (Asia/Shanghai), as the event's page writes it.
  expect(row?.querySelector("dd")?.textContent).toBe("城邦夜谈：身份怎么带走 · 11月16日、读书会 · 11月13日");
  expect([...(row?.querySelectorAll("a") ?? [])].map((x) => x.getAttribute("href"))).toEqual([
    `/archive/c/${data.EVENT}`,
    `/archive/c/${data.QUIET}`,
  ]);
  // 所在专题 lists the topic only.
  expect(headings(box)).toContain("所在专题1");
  expect(topicsOn(box)).toEqual([`/archive/c/${data.TOPIC}`]);
});

test("a block of no event has no 活动, one placed into an event later lists that event, and 所在专题 says when there is none", async () => {
  const note = await page(`c/${data.TOPIC}/b/${data.NOTE}`);
  expect(rowOf(note, "活动")).toBeUndefined();
  expect(topicsOn(note)).toEqual([`/archive/c/${data.TOPIC}`]);
  await unmount();

  const later = await drawWith(`c/${data.TOPIC}/b/${data.NOTE}`, data.NOTE, {
    in: [placed(data.TOPIC, data.NOTE), placed(data.EVENT, data.NOTE)],
  });
  expect(rowOf(later, "活动")?.querySelector("dd")?.textContent).toBe("城邦夜谈：身份怎么带走 · 11月16日");
  expect(topicsOn(later)).toEqual([`/archive/c/${data.TOPIC}`]);
  await unmount();

  // Only in its event: no topic, and the events are not listed under 所在专题.
  const text = await page(`c/${data.EVENT}/b/${data.TEXT}`);
  expect(headings(text)).toContain("所在专题");
  expect(topicsOn(text)).toEqual([]);
  expect(text.querySelector(".ar-bside .ar-none-s")?.textContent).toBe("未添加到专题");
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
  // Someone else's, who may do nothing with it: no menu.
  expect(await offered(`${inEvent}${data.LINK}`, data.LINK, {})).toEqual([]);
  // The host of the event someone's block came from: open or hide it.
  expect(await offered(`${inEvent}${data.TEXT}`, data.TEXT, { by: data.ADA, may: may({ open: true, hide: true }) })).toEqual([
    "公开",
    "隐藏",
  ]);
  // A coordinator, on someone's private block: only delete it.
  expect(
    await offered(`c/${data.TOPIC}/b/${data.NOTE}`, data.NOTE, { by: data.ADA, may: may({ open: true, hide: true, drop: true }) }),
  ).toEqual(["删除…"]);
  // Her own private note: open it again, keep it private (checked), delete it.
  const box = await page(`c/${data.TOPIC}/b/${data.NOTE}`);
  const items = await openMenu(box);
  expect(items.map(labelOf)).toEqual(["公开", "不公开", "删除…"]);
  expect(items.map((x) => !!x.querySelector("svg.ar-tick"))).toEqual([false, true, false]);
  // Its private line stays in the column.
  expect(box.querySelector(".ar-bside .ar-who")?.textContent).toBe("不公开仅本人和协调者可见");
  await unmount();
  // Her own recording: no 不公开 for a recording.
  const own = may({ share: true, open: true, hide: true, drop: true, mine: true });
  expect(await offered(`${inEvent}${data.AUDIO}`, data.AUDIO, { by: data.ME, may: own })).toEqual(["公开", "隐藏", "删除…"]);
  // Her own hidden text: 隐藏 is checked.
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

test("on a wide screen a block opened in an event is a modal layer over its wall: it takes focus, steps and closes, and the wall stays as it was", async () => {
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
  const box = await page(`c/${data.EVENT}`, {}, undefined, [], { go: (to: string) => void went.push(to), keys });
  const frame = box.querySelector(".ar-frame") as HTMLElement;
  const wall = box.querySelector(".ar-wall");
  frame.scrollTop = 120;
  // The cell is opened: its click goes up through the page (the shell would then move to its address).
  const opened = box.querySelector(`a.ar-wc[data-block="${data.PHOTO}"]`) as HTMLElement;
  box.addEventListener("click", (e) => e.preventDefault());
  await act(async () => opened.click());
  await moveTo(`c/${data.EVENT}/b/${data.PHOTO}`);

  const dialog = box.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.getAttribute("aria-label")).toBe("合影");
  expect(document.activeElement).toBe(dialog);
  // The wall is still drawn underneath, the same one, out of reach while the layer is open.
  expect(box.querySelector(".ar-wall")).toBe(wall);
  expect(frame.hasAttribute("inert")).toBe(true);
  expect(dialog.closest(".ar-frame")).toBeNull();
  // Its top line: the event, a link back to it; where the block stands on the wall; 上一件, 下一件, 关闭.
  const top = dialog.querySelector(".ar-lnav") as HTMLElement;
  expect(top.querySelector("a")?.getAttribute("href")).toBe(`/archive/c/${data.EVENT}`);
  expect(top.querySelector(".ar-pager-n")?.textContent).toBe("5 / 7");
  expect([...top.querySelectorAll("button")].map((x) => x.getAttribute("aria-label"))).toEqual(["上一件", "下一件", "关闭"]);
  // The column draws no top line of its own.
  expect(dialog.querySelector(".ar-bside .ar-bnav")).toBeNull();

  // The wall's order: after the picture the document, before it the link.
  await act(async () => click(top, ".nx"));
  expect(went.at(-1)).toBe(`/archive/c/${data.EVENT}/b/${data.DOC}`);
  await act(async () => press("ArrowLeft"));
  expect(went.at(-1)).toBe(`/archive/c/${data.EVENT}/b/${data.LINK}`);
  // Esc and 关闭 close it to the event's page (opened at its address, there is no step back to it).
  await act(async () => press("Escape"));
  expect(went.at(-1)).toBe(`/archive/c/${data.EVENT}`);
  await act(async () => click(top, ".ar-x"));
  expect(went.at(-1)).toBe(`/archive/c/${data.EVENT}`);

  await moveTo(`c/${data.EVENT}`);
  expect(box.querySelector('[role="dialog"]')).toBeNull();
  expect(frame.hasAttribute("inert")).toBe(false);
  expect(box.querySelector(".ar-wall")).toBe(wall);
  expect(frame.scrollTop).toBe(120);
  // Focus is back on the cell it was opened from.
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
    `/archive/c/${data.EVENT}`,
    `/archive/c/${data.TOPIC}`,
  ]);
  expect(box.querySelector(".ar-sec h3")?.textContent).toBe("活动和专题2");
});
