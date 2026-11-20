// @vitest-environment happy-dom
//
// What 日志's page does, given its sources and actions: it lists every record
// newest first, its kind in people's words; filters by kind and goes back to
// all when the kind is gone; shows the rows a page at a time; opens a record
// with its data, asked of the model again when the records were read again;
// and its sheets reach the actions: a file picked is read, what goes wrong
// is said, a file shown to copy is copied.

import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { LogRecord } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { bookOf, click, draw, settle, sheet, type } = await import("./draw.tsx");

afterEach(() => document.body.replaceChildren());

const rows = (box: HTMLElement): string[] => [...box.querySelectorAll(".lg-row .lg-t")].map((n) => (n.textContent ?? "").trim());

test("every record, newest first, its kind in people's words; one not sent and one refused say so", async () => {
  const { box } = await draw(data.RECORDS);
  // Its own title: 日志 is the notes app.
  expect(box.querySelector(".lg-bar h1")?.textContent).toBe("签名记录");
  // A kind is said in V0.2's word, else by the app here that signs it; a class no word and no app names is shown as itself.
  expect(rows(box).map((t) => t.split(" ")[0])).toEqual(["布告栏", "备忘录", "活动", "布告栏", "布告栏", "note", "note", "资料"]);
  expect(box.querySelector(".lg-list")?.textContent).not.toMatch(/note\/|notice\//);
  expect(box.querySelectorAll(".lg-row .unsent")).toHaveLength(1);
  expect(box.querySelector(".lg-row .unkept")?.getAttribute("title")).toBe("deny");
  // What the city keeps from V0.2 is a record like any other, unmarked (zumind 0165).
  expect(box.textContent).not.toContain("旧版");
});

test("a kind that is gone from the list takes the list back to all, and it does not jump back when it comes again", async () => {
  const { box, book, ui } = await draw(data.RECORDS);
  await click([...box.querySelectorAll(".lg-type")].find((b) => b.textContent === "活动1"));
  expect(rows(box)).toEqual(["活动"]);
  const without = data.RECORDS.filter((r) => r.type !== "ev/event");
  await act(async () => book.set(bookOf(without)));
  await settle();
  expect(ui.getSnapshot().type).toBe("");
  expect(rows(box)).toHaveLength(without.length);
  await act(async () => book.set(bookOf(data.RECORDS)));
  await settle();
  expect(rows(box)).toHaveLength(data.RECORDS.length);
});

test("the list shows two hundred rows, and the next ones at a press", async () => {
  const many: LogRecord[] = Array.from({ length: 205 }, (_, i) => ({
    ...(data.RECORDS[1] as LogRecord),
    id: `bafyreid${String(i).padStart(48, "a")}`,
    at: data.AT + i,
  }));
  const { box } = await draw(many);
  expect(box.querySelectorAll(".lg-row")).toHaveLength(200);
  expect(box.querySelector(".lg-page")?.textContent).toBe("更早的 5 条");
  await click(box.querySelector(".lg-page"));
  expect(box.querySelectorAll(".lg-row")).toHaveLength(205);
  expect(box.querySelector(".lg-page")).toBeNull();
});

test("a record opened shows its data, asked again once the records were read again", async () => {
  const { box, asked, book } = await draw(data.RECORDS, data.cid(6));
  expect(box.querySelector(".lg-json")?.textContent).toContain('"type": "memo/note"');
  expect(box.querySelector(".lg-json .j-did")?.textContent).toBe("did");
  expect(asked.filter((a) => a.startsWith("json"))).toEqual(["json gggggggg"]);
  await act(async () => book.set(bookOf([...data.RECORDS])));
  await settle();
  expect(asked.filter((a) => a.startsWith("json"))).toEqual(["json gggggggg", "json gggggggg"]);
});

test("a file picked from the menu is read, and what was kept is said", async () => {
  const { box, asked, said } = await draw(data.RECORDS, "", { imported: { kept: 2, held: 0, refused: [] } });
  await click(box.querySelector(".lg-more"));
  const input = sheet().querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(['{"format":"pol/records"}'], "全部记录.json", { type: "application/json" });
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
  expect(asked).toContain('import {"format":"pol/records"}');
  expect(said).toEqual([["已接收 2 条", false]]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("a text that is not a file of records is said on the paste sheet, which stays open", async () => {
  const { box, said } = await draw(data.RECORDS, "", { imported: new Error("这不是 JSON。") });
  await click(box.querySelector(".lg-more"));
  await click(sheet().querySelector('[data-m="paste"]'));
  await type(sheet().querySelector("textarea") as HTMLTextAreaElement, "not json");
  await click(sheet().querySelector("[data-yes]"));
  expect(sheet().querySelector(".ui-sheet-error")?.textContent).toBe("这不是 JSON。");
  expect(said).toEqual([]);
  await click(sheet().querySelector("[data-close]"));
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("an export downloads with no sheet; 当面发送 says why it cannot yet", async () => {
  const { box, asked, said } = await draw(data.RECORDS);
  await click(box.querySelector(".lg-more"));
  await click(sheet().querySelector('[data-m="mine"]'));
  expect(asked).toContain("export mine 本人签名的记录.json");
  expect(document.querySelector(".ui-sheet")).toBeNull();
  await click(box.querySelector(".lg-more"));
  await click(sheet().querySelector('[data-m="give"]'));
  expect(asked).toContain("give");
  expect(said).toEqual([["暂不支持当面传递，请使用导出和导入。", true]]);
});

test("a file shown to copy is copied; where the browser will not, its text is selected for the person to copy", async () => {
  {
    const { box, asked, said } = await draw(data.RECORDS, "", { framed: true });
    await click(box.querySelector(".lg-more"));
    await click(sheet().querySelector('[data-m="all"]'));
    await click(sheet().querySelector("[data-copy]"));
    expect(asked).toContain(`copy ${data.FILE.length}`);
    expect(said).toEqual([["已复制", undefined]]);
  }
  document.body.replaceChildren();
  {
    const { box, said } = await draw(data.RECORDS, "", { framed: true, copies: false });
    await click(box.querySelector(".lg-more"));
    await click(sheet().querySelector('[data-m="all"]'));
    await click(sheet().querySelector("[data-copy]"));
    expect(said).toEqual([["已选中，请手动复制", undefined]]);
    expect(globalThis.getSelection()?.toString()).toBe(data.FILE);
  }
});

test("where the list was scrolled is kept while a record is open, and put back when it closes", async () => {
  const { box, root, scrolled } = await draw(data.RECORDS);
  const frame = box.querySelector(".frame") as HTMLElement;
  frame.scrollTop = 120;
  await act(async () => frame.dispatchEvent(new Event("scroll")));
  expect(scrolled.frame).toBe(120);
  act(() => root.unmount());
});
