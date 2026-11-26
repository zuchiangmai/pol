// @vitest-environment happy-dom
//
// 档案馆's page, given made-up sources and actions: what a person does on it
// reaches the actions as the plugin hands them over. An item of the add
// sheet goes to the place it was opened from; 添加 counts what the typed text
// would add; 不公开 is off until turned on; a block's visibility, a comment,
// deleting after asking, a new topic, each goes to its action.

import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { click, materials, page, settle, type, unmount } = await import("./screens/draw.tsx");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const added = (asked: unknown[][]) => asked.filter((a) => a[0] === "add");

/** Opens the add sheet from the topic's page. */
async function addSheet(asked: unknown[][]): Promise<HTMLTextAreaElement> {
  await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"), asked);
  await vi.waitFor(() => expect(document.querySelector(".aa-in")).not.toBeNull());
  return document.querySelector(".aa-in") as HTMLTextAreaElement;
}

test("the shelf's rows lead to their pages at the archive's addresses", async () => {
  const box = await page("");
  expect([...box.querySelectorAll(".ar-shelf-row")].map((r) => r.getAttribute("href"))).toEqual([
    `/archive/c/${data.EVENT}`,
    `/archive/c/${data.TOPIC}`,
  ]);
  // Someone who may add somewhere has 添加素材.
  expect(box.querySelector(".ar-add-b")).not.toBeNull();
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
  const seg = [...box.querySelectorAll(".ar-state button")].map((b) => b.textContent);
  expect(seg).toEqual(["公开", "隐藏", "不公开", "删除…"]);
  await act(async () => (box.querySelectorAll(".ar-state button")[1] as HTMLElement).click());
  expect(asked.at(-1)).toEqual(["mark", data.TEXT, "hide"]);

  const say = box.querySelector(".ar-say") as HTMLElement;
  say.textContent = "写得好";
  await act(async () => say.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(asked.at(-1)).toEqual(["comment", data.TEXT, "写得好"]);

  await act(async () => click(box, ".ar-drop"));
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
  await page(`u/${data.ME}`, {}, (box) => click(box, ".ar-new"), asked, { go: (to: string) => void went.push(to) });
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
