// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import type { EventPhase, EventRole, EventSurface } from "@pol-market/events";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ArchiveProps } from "../src/client/face.ts";
import type { ArcConn, Archive, Block, BlockMay, Chan } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { choose, click, labelOf, moveTo, openMenu, owner, page, place, settle, type, unmount } = await import("./screens/draw.tsx");
const { ArchiveRecap, ArchiveStrip } = await import("../src/client/materials.tsx");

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
const wallOf = (box: HTMLElement) => [...box.querySelectorAll(".ar-items [data-block]")].map((x) => x.getAttribute("data-block"));
const short = (id: string): string => id.slice(0, 10);

test("the home is the city's space: its rows lead to their pages, the latest updated first, in no months", async () => {
  const box = await page("");
  expect(rowsOf(box)).toEqual([`/archive/c/${short(data.EVENT)}`, `/archive/c/${short(data.TOPIC)}`]);
  expect(box.querySelector(".ar-month, .ar-month > h2")).toBeNull();
  expect(headOf(box)).toEqual(["测试城", "活动 1 场·专题 1 个·素材 10 件"]);
  const [event, topic] = [...box.querySelectorAll(".ar-row")];
  expect(event?.querySelector(".ar-row-day")?.textContent).toBe("1611月 周一");
  expect(event?.querySelector(".ar-row-m")?.textContent).toBe("7 件·今天 2:00 更新");
  expect(topic?.querySelector(".ar-row-by")?.textContent).toBe("小明");
  expect(topic?.querySelector(".ar-row-who")?.textContent).toBe("所有人可添加");
  expect(box.querySelector(".ar-rest")?.textContent).toBe("另有 1 场活动暂无素材");
  expect(box.querySelector(".ar-fab [data-add]")?.textContent).toBe("添加素材");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")?.textContent).toBe("新建专题");
});

test("a row shows its latest materials: four cells on a phone, the last 「+N」 when there are more", async () => {
  const box = await page("");
  const row = box.querySelector(`.ar-row[data-chan="${data.EVENT}"]`) as HTMLElement;
  expect([row.querySelectorAll(".ar-row-cell").length, row.querySelector(".ar-row-more")?.textContent]).toEqual([3, "+4"]);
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

test("remembered, 我的 is the person's own space: their topics, the materials they shared, 新建专题", async () => {
  const box = await page("", { pref: { space: "me" } });
  expect(tabsOf(box)).toEqual([
    ["测试城", "false"],
    ["我的", "true"],
  ]);
  expect(headOf(box)).toEqual(["小明", "专题 1 个·素材 5 件"]);
  expect(box.querySelector(".ar-sp-head .btn")?.textContent).toBe("你的花园");
  expect(box.querySelector(".ar-sp-head .btn")?.getAttribute("href")).toBe(`/@${data.ME}`);
  expect(rowsOf(box)).toEqual([`/archive/c/${short(data.TOPIC)}`]);
  expect(box.querySelector(".ar-row-by")).toBeNull();
  expect(box.querySelector(".ar-row-m")?.textContent).toBe("所有人可添加·2 件·11月13日 12:00 更新");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")).not.toBeNull();
  expect(box.querySelector(".ar-rest")).toBeNull();
  await act(async () => blocksView(box));
  expect(wallOf(box)).toEqual([data.LOOSE, data.MINUTES, data.TEXT, data.DOC, data.NOTE]);
});

test("on a wide screen the side list takes the place of the choice of space and 专题 / 素材: the home is all the materials, 添加素材 at the top bar's right", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const bars: [string, object][] = [];
  const renderFactorySlot: ArchiveProps["renderFactorySlot"] = (name, props, options) => {
    bars.push([name, props]);
    return options?.fallback ?? null;
  };
  const box = await page("", { pref: { space: "me" } }, undefined, [], { renderFactorySlot });
  const acts = box.querySelector(".ar-frame > .v2bar > .v2bar-acts") as HTMLElement;
  expect([...acts.children].map((x) => x.className)).toEqual(["ar-add-b"]);
  expect(box.querySelector(".ar-tabs, .ar-sp-tools")).toBeNull();
  expect(box.querySelector(".ar-sp-head h2")?.textContent).toBe("全部资料");
  expect(wallOf(box)).toHaveLength(10);
  const side = box.querySelector(".ar-nav") as HTMLElement;
  expect([...side.querySelectorAll("a")].map((x) => [x.getAttribute("href"), x.textContent, x.getAttribute("aria-current")])).toEqual([
    ["/archive", "全部资料10", "page"],
    [`/archive/u/${data.ME}`, "我上传的5", null],
    ["/archive", "未归入活动3", null],
    ["/archive/events", "全部活动1", null],
    [`/archive/c/${short(data.EVENT)}`, "城邦夜谈：身份怎么带走11月16日 周一7", null],
    [`/archive/c/${short(data.TOPIC)}`, "城史2", null],
  ]);
  expect([...side.querySelectorAll(".ar-nav-h")].map((x) => x.textContent)).toEqual(["最近活动", "专题"]);
  expect(side.querySelector(".ar-nav-all")).toBeNull();
  expect(side.querySelector(".ar-nav-new")?.getAttribute("aria-label")).toBe("新建专题");
  await act(async () => click(side, "a:nth-of-type(3)"));
  expect(box.querySelector(".ar-sp-head h2")?.textContent).toBe("未归入活动");
  expect(side.querySelector('a[aria-current="page"]')?.textContent).toBe("未归入活动3");
  expect(wallOf(box)).toHaveLength(3);
  await unmount();

  const mine = await page(`u/${data.ME}`, {}, undefined, [], { renderFactorySlot });
  const mineActs = mine.querySelector(".ar-frame > .v2bar > .v2bar-acts") as HTMLElement;
  expect([...mineActs.children].at(-1)?.className).toBe("ar-add-b");
  expect(mine.querySelector(".ar-tabs, .ar-sp-tools")).toBeNull();
  expect(mine.querySelector('.ar-nav a[aria-current="page"]')?.getAttribute("href")).toBe(`/archive/u/${data.ME}`);
  expect(
    [...(mine.querySelector(".ar-sp-head")?.children ?? [])].map((x) => x.className || x.firstElementChild?.getAttribute("class")),
  ).toEqual(["sigil", "ar-sp-name", "btn"]);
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
  expect(box.querySelector(`[data-block="${data.LOOSE}"]`)?.getAttribute("href")).toBe(`/archive/b/${short(data.LOOSE)}`);
  const choices = () => [...box.querySelectorAll(".ar-tb-kinds button")];
  expect(choices().map((b) => b.textContent)).toEqual(["全部10", "纪要1", "录音1", "图片2", "文件1", "链接2", "文字3"]);
  await act(async () => (choices()[3] as HTMLElement).click());
  expect(wallOf(box)).toEqual([data.LOOSE, data.PHOTO]);
});

test("the person's own page is 我的 with its choice of space; choosing the city's goes to the home", async () => {
  const asked: unknown[][] = [];
  const went: string[] = [];
  const box = await page(`u/${data.ME}`, {}, undefined, asked, { go: (to: string) => void went.push(to) });
  expect(tabsOf(box)).toEqual([
    ["测试城", "false"],
    ["我的", "true"],
  ]);
  expect(box.querySelector(".ar-sp-head .btn")?.textContent).toBe("你的花园");
  expect(box.querySelector(".ar-add-b")).not.toBeNull();
  await act(async () => click(box, ".ar-tabs button:first-child"));
  expect(asked.filter((a) => a[0] === "setPref")).toEqual([["setPref", "space", "city"]]);
  expect(went).toEqual(["/archive"]);
});

test("someone else's page is their space, with 花园 and no choice of space", async () => {
  const box = await page(`u/${data.ADA}`);
  expect(tabsOf(box)).toEqual([]);
  expect(headOf(box)).toEqual(["阿达", "专题 0 个·素材 4 件"]);
  expect(box.querySelector(".ar-sp-head .btn")?.getAttribute("href")).toBe(`/@${data.ADA}`);
  expect(box.querySelector(".ar-sp-head .btn")?.textContent).toBe("花园");
  expect(box.querySelector(".ar-none")?.textContent).toBe("暂无专题");
  expect(box.querySelector(".ar-sp-tools .ar-new-t")).toBeNull();
  expect(box.querySelector(".ar-add-b")).toBeNull();
  await act(async () => blocksView(box));
  expect(wallOf(box)).toEqual([data.LINK, data.PHOTO, data.AUDIO, data.HIDDEN]);
});

test("an event's page is one shelf of its materials, newest first, rows on a phone and tiles on a wide screen, each a link to the block in this page", async () => {
  const box = await page(`c/${data.EVENT}`);
  expect(box.querySelector(".ar-crumb")?.textContent).toBe("档案馆活动");
  expect(box.querySelector(".ar-wh-line")?.textContent).toContain("主办");
  expect(box.querySelector(".ar-wh-cols, .ar-kind, .ar-look")).toBeNull();
  expect(box.querySelector(".ar-tb-n")?.textContent).toBe("7 件");
  expect(wallOf(box)).toEqual([data.MINUTES, data.TEXT, data.LINK, data.PHOTO, data.DOC, data.AUDIO, data.HIDDEN]);
  expect(box.querySelectorAll(".ar-list > a.ar-li")).toHaveLength(7);
  expect(box.querySelector(".ar-lh")).toBeNull();
  expect(box.querySelector(`[data-block="${data.AUDIO}"]`)?.getAttribute("href")).toBe(
    `/archive/c/${short(data.EVENT)}/b/${short(data.AUDIO)}`,
  );
  expect(box.querySelector(`[data-block="${data.TEXT}"] .unsent`)).not.toBeNull();
  expect(box.querySelector(`[data-block="${data.HIDDEN}"] .ar-hid`)?.textContent).toBe("已隐藏");
  expect(box.querySelector(`[data-block="${data.PHOTO}"] .ar-li-sub`)?.textContent).toBe("图片 · 4 × 3 · 昨天 5:00");
  await unmount();

  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const wide = await page(`c/${data.EVENT}`);
  expect(wide.querySelectorAll(".ar-grid > a.ar-tile")).toHaveLength(7);
  expect(wide.querySelector(`[data-block="${data.DOC}"] .ar-tile-fmt`)?.textContent).toBe("PDF");
  await act(async () => click(wide, ".ar-tb-lay button:last-child"));
  expect([...wide.querySelectorAll(".ar-lh > span")].map((x) => x.textContent)).toEqual([
    "名称",
    "类型",
    "规格",
    "大小",
    "上传人",
    "上传时间",
  ]);
  expect([...(wide.querySelector(`[data-block="${data.PHOTO}"]`)?.children ?? [])].map((x) => x.textContent)).toEqual([
    "合影",
    "图片",
    "4 × 3",
    "—",
    "阿达",
    "昨天 5:00",
  ]);
});

test("the toolbar finds by words in a name, who shared it or its event, orders by name or oldest first, and its tiles or rows are remembered", async () => {
  const box = await page(`c/${data.EVENT}`);
  await act(async () => type(box.querySelector(".ar-tb-find input") as HTMLInputElement, "合影"));
  expect(wallOf(box)).toEqual([data.PHOTO]);
  expect(box.querySelector(".ar-tb-n")?.textContent).toBe("找到 1 件");
  await act(async () => type(box.querySelector(".ar-tb-find input") as HTMLInputElement, "没有这种东西"));
  expect(box.querySelector(".ar-items .ar-none")?.textContent).toBe("没有找到「没有这种东西」");
  await act(async () => type(box.querySelector(".ar-tb-find input") as HTMLInputElement, ""));
  expect(wallOf(box)).toHaveLength(7);
  await act(async () => click(box, ".ar-tb-lay button:first-child"));
  expect(box.querySelectorAll(".ar-grid > a.ar-tile")).toHaveLength(7);
  await moveTo(`c/${data.TOPIC}`);
  expect(box.querySelector(".ar-grid")).not.toBeNull();
  expect(box.querySelector<HTMLInputElement>(".ar-tb-find input")?.value).toBe("");
});

test("a picture whose file is not to be had here shows the picture's icon on its row and tile, a document its format, never an empty square", async () => {
  const withoutPictures = {
    useFile: (cid: string): string | undefined => (cid === "bafy-photo" || cid === "bafy-cover" || !cid ? undefined : `blob:${cid}`),
  };
  const box = await page(`c/${data.EVENT}`, {}, undefined, [], withoutPictures);
  const photo = box.querySelector(`[data-block="${data.PHOTO}"]`) as HTMLElement;
  expect(photo.querySelector("img")).toBeNull();
  expect(photo.querySelector(".ar-li-thumb svg.ar-ic")).not.toBeNull();
  expect(photo.querySelector(".ar-li-main b")?.textContent).toBe("合影");
  const doc = box.querySelector(`[data-block="${data.DOC}"]`) as HTMLElement;
  expect(doc.querySelector("img")).toBeNull();
  expect(doc.querySelector(".ar-li-main b")?.textContent).toBe("讲稿");
  await act(async () => click(box, ".ar-tb-lay button:first-child"));
  expect(box.querySelector(`[data-block="${data.PHOTO}"] .ar-tile-face .ar-tile-ic svg`)).not.toBeNull();
  await unmount();
  const own = await page(`c/${data.EVENT}/b/${data.PHOTO}`, {}, undefined, [], withoutPictures);
  expect(own.querySelector(".ar-bview > img")).toBeNull();
  expect(own.querySelector(".ar-bview > svg.ar-bnone")).not.toBeNull();
  expect(own.textContent).not.toContain("送往发布台");
});

test("查看 shows only the chosen kind on the wall, and 全部 everything again", async () => {
  const box = await page(`c/${data.EVENT}`);
  const choices = () => [...box.querySelectorAll(".ar-tb-kinds button")];
  expect(choices().map((b) => b.textContent)).toEqual(["全部7", "纪要1", "录音1", "图片1", "文件1", "链接1", "文字2"]);
  const shown = () => [...box.querySelectorAll(".ar-items [data-block]")].map((x) => x.getAttribute("data-block"));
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

test("on a block of her own: hide it, copy its address, delete it after asking, and go back to where it was", async () => {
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

  expect([...box.querySelectorAll(".ar-btns > .btn")].map((x) => x.textContent)).toEqual(["复制文字", "复制链接", "添加到…", ""]);
  await act(async () => click(box, ".ar-btns > .btn:nth-child(2)"));
  await settle();
  expect(asked.at(-1)).toEqual(["copy", `https://city.test/archive/b/${short(data.TEXT)}`]);
  expect(box.querySelector(".ar-comment, .ar-say")).toBeNull();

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
  expect(asked.at(-1)).toEqual(["newChannel", "读书", false]);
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

const ROLES: readonly EventRole[] = ["host", "steward", "crew", "attendee", "visitor", "curator", "space-admin"];
const PHASES: readonly EventPhase[] = ["before", "day", "after", "cancelled"];
const SURFACES: readonly EventSurface[] = ["public", "prepare", "live", "recap", "settings", "create", "drawer"];
const each = (phases: readonly EventPhase[], surfaces: readonly EventSurface[], roles: readonly EventRole[]) =>
  phases.flatMap((p) => surfaces.flatMap((s) => roles.map((r) => `${p}/${s}/${r}`)));
const drawnIn = async (part: Parameters<typeof place>[0], who: ReturnType<typeof owner>, shape = {}): Promise<string> => {
  const box = await place(part, who, shape);
  const html = box.innerHTML;
  await unmount();
  return html;
};

test("each place draws only where its owner says: 传资料 beside the way in for hosts and crew, the way in for others once something is shared", async () => {
  const where: Record<string, string[]> = { upload: [], see: [], recap: [] };
  for (const phase of PHASES)
    for (const surface of SURFACES)
      for (const role of ROLES) {
        const at = `${phase}/${surface}/${role}`;
        const who = owner({ phase, surface, role });
        const strip = await drawnIn(ArchiveStrip, who, { crew: [data.ME] });
        if (strip.includes("data-upload")) where.upload?.push(at);
        else if (strip !== "") where.see?.push(at);
        if ((await drawnIn(ArchiveRecap, who)) !== "") where.recap?.push(at);
      }
  const RECORDERS: readonly EventRole[] = ["host", "steward", "crew"];
  const OTHERS = ROLES.filter((r) => !RECORDERS.includes(r));
  const sorted = (xs: string[]) => xs.sort((a, b) => order(a) - order(b));
  expect(where.upload).toEqual(
    sorted([
      ...each(["before"], ["prepare"], RECORDERS),
      ...each(["day"], ["public", "live"], RECORDERS),
      ...each(["after"], ["public"], RECORDERS),
    ]),
  );
  expect(where.see).toEqual(sorted([...each(["day"], ["public", "live"], OTHERS), ...each(["after"], ["public"], OTHERS)]));
  expect(where.recap).toEqual(each(["after"], ["recap"], ROLES));
}, 60_000);
const order = (at: string): number => {
  const [p = "", s = "", r = ""] = at.split("/");
  return PHASES.indexOf(p as EventPhase) * 1000 + SURFACES.indexOf(s as EventSurface) * 10 + ROLES.indexOf(r as EventRole);
};

test("one capsule: 资料 N 件 opens the event in 档案馆 with how many of each kind, and 传资料 beside it adds in place for crew", async () => {
  const asked: unknown[][] = [];
  const box = await place(ArchiveStrip, owner({ role: "crew" }), { crew: [data.ME] }, asked);
  const see = box.querySelector("a.arc-mat-see");
  expect(see?.textContent).toBe("资料6 件");
  expect(hrefOf(see).path).toBe(`/archive/c/${short(data.EVENT)}`);
  expect(see?.getAttribute("title")).toMatch(/^(\S+ \d+)( · \S+ \d+)*$/);
  expect(box.querySelectorAll(".arc-peek-t").length).toBe(3);
  expect(box.querySelector("[data-upload]")?.textContent).toBe("传资料");
  expect(box.querySelector(".arm, .arm-t")).toBeNull();
  await act(async () => click(box, "[data-upload]"));
  await settle();
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".aa-locked .aa-dest-name")?.textContent).toBe("城邦夜谈：身份怎么带走");
  await act(async () => type(sheet.querySelector(".aa-in") as HTMLTextAreaElement, "现场补充的白板要点"));
  await act(async () => (sheet.querySelector(".aa-go") as HTMLButtonElement).click());
  await settle();
  expect(added(asked).at(-1)?.slice(0, 4)).toMatchObject(["add", data.EVENT, { kind: "text", body: "现场补充的白板要点" }, false]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  await unmount();

  const said = await place(ArchiveStrip, owner({ role: "crew" }));
  expect(said.querySelector("[data-upload]")).toBeNull();
  expect(said.querySelector("a.arc-mat-see")?.textContent).toBe("资料6 件");
  await unmount();
  const attendee = await place(ArchiveStrip, owner({ role: "attendee" }), { crew: [data.ME] });
  expect(attendee.querySelector("[data-upload]")).toBeNull();
  await unmount();
  const host = await place(ArchiveStrip, owner({ role: "host" }), { me: data.ADA });
  expect(host.querySelector("[data-upload]")).not.toBeNull();
});

test("after the event the hosts' 复盘 has the same way in, wide, naming how many of each kind; uploads stay open there", async () => {
  const box = await place(ArchiveRecap, owner({ phase: "after", surface: "recap" }), { me: data.ADA });
  expect(box.querySelector(".arc-mat.wide")).not.toBeNull();
  expect(box.querySelector(".arc-mat-n")?.textContent).toBe("资料6 件");
  expect(box.querySelector(".arc-mat-k")?.textContent).toMatch(/^(\S+ \d+)( · \S+ \d+)+$/);
  expect(hrefOf(box.querySelector("a.arc-mat-see")).path).toBe(`/archive/c/${short(data.EVENT)}`);
  expect(box.querySelector("[data-upload]")).not.toBeNull();
  await unmount();
  const empty = await place(ArchiveRecap, owner({ phase: "after", surface: "recap" }), { empty: true, me: data.ADA });
  expect(empty.querySelector(".arc-mat-none")?.textContent).toBe("还没有资料");
  expect(empty.querySelector("[data-upload]")).not.toBeNull();
  await unmount();
  expect(await drawnIn(ArchiveRecap, owner({ phase: "after", surface: "recap", role: "attendee" }), { empty: true })).toBe("");
});

test("with 档案馆 off no way to upload is drawn, and the way in still opens what was shared, as each may see it", async () => {
  const off = { off: true, me: data.ADA, crew: [data.ADA] } as const;
  expect(await drawnIn(ArchiveStrip, owner({ phase: "before", surface: "prepare" }), off)).toBe("");
  const day = await place(ArchiveStrip, owner(), off);
  expect(day.querySelector("[data-upload]")).toBeNull();
  expect(day.querySelector("a.arc-mat-see")).not.toBeNull();
  await unmount();
  const box = await place(ArchiveRecap, owner({ phase: "after", surface: "recap" }), off);
  expect(box.querySelector("[data-upload]")).toBeNull();
  expect(box.querySelector(".arc-mat-n")?.textContent).toBe("资料6 件");
});

test("nothing shared draws nothing for those who may not upload; private and hidden materials are not counted", async () => {
  expect(await drawnIn(ArchiveStrip, owner({ role: "attendee" }), { empty: true })).toBe("");
  const host = await place(ArchiveStrip, owner(), { empty: true, me: data.ADA });
  expect(host.querySelector("[data-upload]")?.textContent).toBe("传资料");
  expect(host.querySelector("a.arc-mat-see")).toBeNull();
  await unmount();
  const a = archiveOf({});
  const ids = [...(a.chans.get(data.EVENT)?.list ?? [])].map((x) => x.block ?? "");
  const [first = "", second = ""] = ids;
  const hidden = withBlock(withBlock(a, first, { private: true }), second, { state: "hide" });
  const box = await place(ArchiveStrip, owner({ role: "attendee" }), {}, [], { useArchive: hookOf(cell(hidden)) });
  expect(box.querySelector(".arc-mat-see")?.textContent).toBe("资料4 件");
});

test("a cancelled event and a closed city take no uploads; the way in stays open in a closed city", async () => {
  const a = archiveOf({ me: data.ADA });
  const ev = a.chans.get(data.EVENT) as Chan;
  const cancelled: Archive = {
    ...a,
    chans: new Map(a.chans).set(data.EVENT, { ...ev, ev: { ...(ev.ev as NonNullable<Chan["ev"]>), state: "cancelled" } }),
  };
  const gone = await place(ArchiveStrip, owner(), {}, [], { useArchive: hookOf(cell(cancelled)) });
  expect(gone.querySelector("[data-upload]")).toBeNull();
  await unmount();
  const useCity = hookOf(
    cell<CityNow>({ did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [], closed: data.NOW - 86_400_000 }),
  );
  const shut = await place(ArchiveStrip, owner(), { me: data.ADA }, [], { useCity });
  expect(shut.querySelector("[data-upload]")).toBeNull();
  expect(shut.querySelector(".arc-mat-see")?.textContent).toBe("资料6 件");
  await unmount();
  const recap = await place(ArchiveRecap, owner({ phase: "after", surface: "recap" }), { me: data.ADA }, [], { useCity });
  expect(recap.querySelector("[data-upload]")).toBeNull();
  expect(recap.querySelector(".arc-mat-n")?.textContent).toBe("资料6 件");
});

const hrefOf = (a: Element | null): { readonly path: string; readonly from: string | null } => {
  const url = new URL(a?.getAttribute("href") ?? "", "https://city.test");
  return { path: decodeURIComponent(url.pathname), from: url.searchParams.get("from") };
};

test("links out carry the event's page they came from, and an unsafe one is dropped", async () => {
  const day = await place(ArchiveStrip, owner({ role: "attendee", from: "/events/e1" }));
  expect(hrefOf(day.querySelector("a"))).toEqual({ path: `/archive/c/${short(data.EVENT)}`, from: "/events/e1" });
  await unmount();
  for (const from of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com"]) {
    const bad = await place(ArchiveStrip, owner({ phase: "after", role: "attendee", from: from as InternalRoute }));
    expect(hrefOf(bad.querySelector("a.arc-mat-see"))).toEqual({ path: `/archive/c/${short(data.EVENT)}`, from: null });
    await unmount();
  }
});

test("a page opened from an event goes back to it by its from; an unsafe from goes back where it would have", async () => {
  const asked: unknown[][] = [];
  const back: unknown[] = [];
  const renderFactorySlot: ArchiveProps["renderFactorySlot"] = (_name, _props, options) => options?.fallback ?? null;
  const box = await page(`c/${data.EVENT}/b/${data.LINK}`, {}, undefined, asked, {
    backTo: () => "/events/e1",
    came: () => undefined,
    renderFactorySlot,
  });
  await act(async () => click(box, ".v2bar > .sq.dark"));
  expect(asked.filter((a) => a[0] === "replace")).toEqual([["replace", "/events/e1"]]);
  await unmount();
  const went = await page(`c/${data.EVENT}/b/${data.LINK}`, {}, undefined, asked, {
    backTo: () => "/events/e1",
    came: () => "/events/e1",
    back: () => void back.push("back"),
    renderFactorySlot,
  });
  await act(async () => click(went, ".v2bar > .sq.dark"));
  expect(back).toEqual(["back"]);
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
const headings = (box: HTMLElement) => [...box.querySelectorAll(".ar-bside .ar-side-h")].map((x) => x.textContent);
const topicsOn = (box: HTMLElement) => [...(rowOf(box, "专题")?.querySelectorAll("a") ?? [])].map((x) => x.getAttribute("href"));

test("活动 names the event a block came from first, then the events it was placed into later, each a link to its page with its day", async () => {
  const box = await drawWith(`b/${data.TEXT}`, data.TEXT, {
    in: [placed(data.QUIET, data.TEXT), placed(data.EVENT, data.TEXT), placed(data.TOPIC, data.TEXT)],
  });
  expect([...box.querySelectorAll(".ar-kv dt")].map((x) => x.textContent)).toEqual(["上传人", "活动", "专题", "规格", "上传时间"]);
  const row = rowOf(box, "活动");
  expect(row?.querySelector("dd")?.textContent).toBe("城邦夜谈：身份怎么带走 · 11月16日、读书会 · 11月13日");
  expect([...(row?.querySelectorAll("a") ?? [])].map((x) => x.getAttribute("href"))).toEqual([
    `/archive/c/${short(data.EVENT)}`,
    `/archive/c/${short(data.QUIET)}`,
  ]);
  expect(topicsOn(box)).toEqual([`/archive/c/${short(data.TOPIC)}`]);
});

test("a block of no event has no 活动, one placed into an event later lists that event, and one in no topic has no 专题", async () => {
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
  expect(rowOf(text, "专题")).toBeUndefined();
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
  expect(await offered(`${inEvent}${data.AUDIO}`, data.AUDIO, { by: data.ME, may: own })).toEqual(["生成纪要", "公开", "隐藏", "删除…"]);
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
  const wall = box.querySelector(".ar-items");
  frame.scrollTop = 120;
  const opened = box.querySelector(`a[data-block="${data.PHOTO}"]`) as HTMLElement;
  box.addEventListener("click", (e) => e.preventDefault());
  await act(async () => opened.click());
  await moveTo(`c/${data.EVENT}/b/${data.PHOTO}`);

  const dialog = box.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.getAttribute("aria-label")).toBe("合影");
  expect(document.activeElement).toBe(dialog);
  expect(box.querySelector(".ar-items")).toBe(wall);
  expect(frame.hasAttribute("inert")).toBe(true);
  expect(dialog.closest(".ar-frame")).toBeNull();
  const top = dialog.querySelector(".ar-lnav") as HTMLElement;
  expect(top.querySelector("a")?.getAttribute("href")).toBe(`/archive/c/${short(data.EVENT)}`);
  expect(top.querySelector(".ar-pager-n")?.textContent).toBe("4 / 7");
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
  expect(box.querySelector(".ar-items")).toBe(wall);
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
  expect(narrow.querySelector(".ar-bside .ar-bnav .ar-pager-n")?.textContent).toBe("4 / 7");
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

test("a block opened at its address on a wide screen is drawn once, in its layer; across the frame's breakpoint a title being typed is kept", async () => {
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

  const title = box.querySelector('.ar-btitle[data-edit="title"]') as HTMLElement;
  title.textContent = "新的名字";
  title.dispatchEvent(new Event("input", { bubbles: true }));
  await widen(390);
  expect(box.querySelector('[role="dialog"]')).toBeNull();
  expect(asked.filter((a) => a[0] === "edit")).toEqual([["edit", "b", data.DOC, "title", "新的名字"]]);
  await widen(1280);
  expect(box.querySelector('[role="dialog"] .ar-bpage')).not.toBeNull();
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
  [...box.querySelectorAll('button.ar-pick[aria-pressed="true"]')].map((x) => x.getAttribute("data-block"));
const connects = (asked: unknown[][]) => asked.filter((a) => a[0] === "connect").map((a) => a.slice(1));
async function choosing(box: HTMLElement, ids: readonly string[]): Promise<void> {
  await act(async () => click(box, ".ar-sel-b"));
  for (const id of ids) await act(async () => click(box, `button.ar-pick[data-block="${id}"]`));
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

  box = await page("", {}, undefined, [], { go: (to: string) => void went.push(to) });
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

test("on a wide screen a Shift-click selects from the cell clicked last to this one, in the wall's order; 全选 adds what 查看 shows", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const box = await page(`c/${data.EVENT}`);
  const shift = (id: string) =>
    act(async () => {
      box.querySelector(`button.ar-pick[data-block="${id}"]`)?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    });
  await choosing(box, [data.TEXT]);
  await shift(data.PHOTO);
  expect(selected(box)).toEqual([data.TEXT, data.LINK, data.PHOTO]);
  expect(box.querySelector(".ui-bulk-label")?.textContent).toBe("已选 3");
  await act(async () => click(box, `button.ar-pick[data-block="${data.LINK}"]`));
  expect(selected(box)).toEqual([data.TEXT, data.PHOTO]);
  await shift(data.MINUTES);
  expect(selected(box)).toEqual([data.MINUTES, data.TEXT, data.LINK, data.PHOTO]);
  await act(async () => click(box, `button.ar-pick[data-block="${data.LINK}"]`));
  const choices = () => [...box.querySelectorAll<HTMLElement>(".ar-tb-kinds button")];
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
      .querySelector(`button.ar-pick[data-block="${data.PHOTO}"]`)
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
  await act(async () => click(box, ".ar-addto"));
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
  const shut = domain("archive")("这座城已关闭，不能再添加或更改内容。");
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
  expect([...box.querySelectorAll(".ar-btns > .btn")].map((x) => x.textContent)).toEqual(["复制文字", "复制链接"]);
  expect(box.querySelector(".ar-bside .ar-shut")?.textContent).toBe(shut);
  await unmount();

  box = await page(`u/${data.ME}`, {}, undefined, [], { useCity });
  expect(box.querySelector(".ar-new-t")).toBeNull();
  await unmount();

  box = await place(ArchiveRecap, owner({ phase: "after", surface: "recap" }), { me: data.ADA }, [], { useCity });
  expect(box.querySelector(".arc-mat-n")?.textContent).toBe("资料6 件");
  expect(box.querySelector("[data-upload]")).toBeNull();
});

test("space 素材 wall filters blocks by event tags and resets cleanly", async () => {
  const a = archiveOf({});
  const ev = a.chans.get(data.EVENT) as Chan;
  const taggedEv: Chan = {
    ...ev,
    ...(ev.ev ? { ev: { ...ev.ev, tags: ["治理", "共居"] } } : {}),
  };
  const withTags: Archive = {
    ...a,
    chans: new Map(a.chans).set(data.EVENT, taggedEv),
  };
  const box = await page("", {}, undefined, [], { useArchive: hookOf(cell(withTags)) });
  await act(async () => blocksView(box));

  const tagChips = [...box.querySelectorAll<HTMLButtonElement>(".ar-tag-chip")];
  expect(tagChips.map((c) => c.textContent)).toEqual(["全部标签", "#共居", "#治理"]);
  expect(wallOf(box)).toContain(data.LOOSE);

  const govChip = tagChips.find((c) => c.textContent === "#治理");
  expect(govChip).toBeDefined();
  await act(async () => govChip?.click());
  expect(wallOf(box)).not.toContain(data.LOOSE);
  expect(wallOf(box)).toContain(data.PHOTO);

  const allChip = tagChips.find((c) => c.textContent === "全部标签");
  await act(async () => allChip?.click());
  expect(wallOf(box)).toContain(data.LOOSE);
});

test("channels, blocks, and contributor pages use readable slugs and @handles while surviving title renames", async () => {
  const base = archiveOf({});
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
  expect(adaBox.querySelector(".ar-sp-head .btn")?.getAttribute("href")).toBe("/@ada");
});
