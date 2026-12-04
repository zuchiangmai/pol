// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ArcAuto, Archive, Chan } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { click, page, settle, type, unmount } = await import("./screens/draw.tsx");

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

const TAGS: Readonly<Record<string, readonly string[]>> = { [data.EVENT]: ["身份", "Longevity"], [data.QUIET]: ["longevity"] };

function worldOf(o: { readonly auto?: ArcAuto; readonly may?: Chan["may"] } = {}): Archive {
  const a = archiveOf({});
  const chans = new Map<string, Chan>();
  for (const c of a.chans.values()) {
    const tags = TAGS[c.id];
    let next: Chan = c.ev && tags ? { ...c, ev: { ...c.ev, tags } } : c;
    if (c.id === data.TOPIC) next = { ...next, ...(o.auto ? { auto: o.auto } : {}), ...(o.may ? { may: o.may } : {}) };
    chans.set(c.id, next);
  }
  return { ...a, chans };
}

const button = (box: HTMLElement): HTMLElement | undefined =>
  [...box.querySelectorAll<HTMLElement>(".ar-wh-act button")].find((b) => b.textContent === "自动收录…");
const rowsOf = (sheet: HTMLElement) =>
  [...sheet.querySelectorAll(".ar-auto-list .ar-to-row")].map((r) => [r.querySelector("b")?.textContent, r.getAttribute("aria-checked")]);
const chipsOf = (sheet: HTMLElement) =>
  [...sheet.querySelectorAll(".ar-tag-chip")].map((c) => [c.textContent, c.getAttribute("aria-pressed")]);

async function sheetOf(w: Archive, asked: unknown[][]): Promise<HTMLElement> {
  await page(`c/${data.TOPIC}`, {}, (box) => button(box)?.click(), asked, { useArchive: hookOf(cell(w)) });
  return await vi.waitFor(() => {
    const got = document.querySelector<HTMLElement>(".ui-sheet");
    if (!got) throw new Error("no sheet yet");
    return got;
  });
}

test("the topic's creator opens 自动收录…, ticks an event and a tag, and 保存 sets what the topic collects", async () => {
  const asked: unknown[][] = [];
  const sheet = await sheetOf(worldOf(), asked);
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("自动收录");
  expect([...sheet.querySelectorAll(".ar-auto h3")].map((h) => h.textContent)).toEqual(["活动", "标签"]);
  expect(rowsOf(sheet)).toEqual([
    ["城邦夜谈：身份怎么带走", "false"],
    ["读书会", "false"],
  ]);
  expect(chipsOf(sheet)).toEqual([
    ["#Longevity", "false"],
    ["#身份", "false"],
  ]);

  await act(async () => type(sheet.querySelector(".ar-to-find input") as HTMLInputElement, "读书"));
  expect(rowsOf(sheet)).toEqual([["读书会", "false"]]);
  await act(async () => type(sheet.querySelector(".ar-to-find input") as HTMLInputElement, ""));
  await act(async () => click(sheet, `.ar-to-row[data-chan="${data.EVENT}"]`));
  await act(async () => (sheet.querySelectorAll<HTMLElement>(".ar-tag-chip")[0] as HTMLElement).click());
  expect(rowsOf(sheet)[0]).toEqual(["城邦夜谈：身份怎么带走", "true"]);
  expect(chipsOf(sheet)[0]).toEqual(["#Longevity", "true"]);
  await act(async () => click(sheet, "[data-yes]"));
  await settle();
  expect(asked.at(-1)).toEqual(["autoCollect", data.TOPIC, [data.EVENT], ["Longevity"]]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("the sheet opens on what the topic collects now; saved with nothing ticked, it collects nothing", async () => {
  const asked: unknown[][] = [];
  const sheet = await sheetOf(worldOf({ auto: { events: [data.QUIET], tags: ["longevity"] } }), asked);
  expect(rowsOf(sheet)).toEqual([
    ["城邦夜谈：身份怎么带走", "false"],
    ["读书会", "true"],
  ]);
  expect(chipsOf(sheet)).toEqual([
    ["#Longevity", "true"],
    ["#身份", "false"],
  ]);
  await act(async () => click(sheet, `.ar-to-row[data-chan="${data.QUIET}"]`));
  await act(async () => (sheet.querySelectorAll<HTMLElement>(".ar-tag-chip")[0] as HTMLElement).click());
  await act(async () => click(sheet, "[data-yes]"));
  await settle();
  expect(asked.at(-1)).toEqual(["autoCollect", data.TOPIC, [], []]);
});

test("a topic that collects by itself says so under its name, among its facts, and in its row on the space page", async () => {
  const w = worldOf({ auto: { events: [data.EVENT, data.QUIET], tags: ["longevity"] } });
  const box = await page(`c/${data.TOPIC}`, {}, undefined, [], { useArchive: hookOf(cell(w)) });
  expect(box.querySelector(".ar-wh-auto")?.textContent).toBe("自动收录 2 场活动·#longevity");
  const fact = [...box.querySelectorAll(".ar-kv > div")].find((d) => d.querySelector("dt")?.textContent === "自动收录");
  expect(fact?.querySelector("dd")?.textContent).toBe("活动 2 场·#longevity");
  await unmount();

  const tagsOnly = worldOf({ auto: { events: [], tags: ["身份", "longevity"] } });
  const home = await page("", {}, undefined, [], { useArchive: hookOf(cell(tagsOnly)) });
  const row = home.querySelector(`.ar-row[data-chan="${data.TOPIC}"] .ar-row-auto`);
  expect(row?.textContent).toBe("自动收录·#身份 #longevity");
});

test("no one else is offered 自动收录…, and a topic that collects nothing says nothing of it", async () => {
  const theirs = await page(`c/${data.TOPIC}`, {}, undefined, [], {
    useArchive: hookOf(cell(worldOf({ may: { add: true, file: false } }))),
  });
  expect(button(theirs)).toBeUndefined();
  expect(theirs.querySelector(".ar-wh-auto")).toBeNull();
  await unmount();
  const mine = await page(`c/${data.TOPIC}`);
  expect(button(mine)).toBeDefined();
  expect([...mine.querySelectorAll(".ar-kv dt")].map((d) => d.textContent)).not.toContain("自动收录");
});
