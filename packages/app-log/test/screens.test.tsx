// @vitest-environment happy-dom
//
// 日志's page draws each screen as kept in screens/, under the made-up data
// in screens/data.ts given as sources: a change to how a screen looks shows
// here, and its kept HTML is changed with it, on purpose (SCREENS=write
// writes it). The sheets are the parts library's Sheet (its frame, its
// title): of them, the words and the buttons are held to what is kept.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { click, draw, lines, sheet, textOf, type } = await import("./draw.tsx");

const DIR = join(import.meta.dirname, "screens");
const kept = (name: string): string => readFileSync(join(DIR, `${name}.html`), "utf8");

afterEach(() => document.body.replaceChildren());

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  list: async () => lines((await draw(data.RECORDS)).box.innerHTML),
  empty: async () => lines((await draw([])).box.innerHTML),
  // The kinds filter the list: 布告栏's two notices and the pin of the app named 布告栏.
  filtered: async () => {
    const { box } = await draw(data.RECORDS);
    await click([...box.querySelectorAll(".lg-type")].find((b) => b.textContent === "布告栏3"));
    return lines(box.innerHTML);
  },
  // A record opened: what it follows (one held, one not), whom it is to, its data.
  record: async () => lines((await draw(data.RECORDS, data.cid(6))).box.innerHTML),
  // A removal not sent yet, following a record held.
  removal: async () => lines((await draw(data.RECORDS, data.cid(2))).box.innerHTML),
  // One the host refused: its word for why.
  refused: async () => lines((await draw(data.RECORDS, data.cid(4))).box.innerHTML),
  missing: async () => lines((await draw(data.RECORDS, data.cid(9))).box.innerHTML),
};

for (const [name, screen] of Object.entries(SCREENS)) {
  test(`日志's screen ${name} is as kept`, async () => {
    const html = await screen();
    if (process.env.SCREENS === "write" || process.env.POL_SCREENS === "write") writeFileSync(join(DIR, `${name}.html`), html);
    expect(html).toBe(kept(name));
  });
}

test("导出与导入 opens the menu, with the words and buttons kept", async () => {
  const { box } = await draw(data.RECORDS);
  await click(box.querySelector(".lg-more"));
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("记录");
  expect([...sheet().querySelectorAll("li > button")].map((b) => b.textContent)).toEqual([
    "导出本人签名的记录",
    "导出全部",
    "粘贴导入",
    "当面发送",
    "当面接收",
  ]);
  expect(sheet().querySelector('label.lg-menu-item input[type="file"]')?.getAttribute("accept")).toBe(".json,application/json");
  expect(textOf(sheet().innerHTML)).toBe(textOf(kept("menu-sheet")));
});

test("粘贴导入 opens its sheet, with the words and buttons kept", async () => {
  const { box } = await draw(data.RECORDS);
  await click(box.querySelector(".lg-more"));
  await click(sheet().querySelector('[data-m="paste"]'));
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("粘贴导入");
  expect(sheet().querySelector("textarea.ui-field-box")?.getAttribute("aria-label")).toBe("记录");
  expect([...sheet().querySelectorAll(".lg-sheet-acts button")].map((b) => [b.getAttribute("data-variant"), b.textContent])).toEqual([
    ["primary", "导入"],
    ["ghost", "取消"],
  ]);
  expect(textOf(sheet().innerHTML)).toBe(textOf(kept("paste-sheet")));
});

test("重新逐条验证 says what it found and lists what did not pass on a sheet, as kept", async () => {
  const { box, asked, said } = await draw(data.RECORDS);
  await click(box.querySelector(".lg-check"));
  expect(asked).toContain("check");
  expect(said).toEqual([["1 条未通过验证 · 1 条现在读不到钥匙，没有验完", true]]);
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("1 条未通过验证");
  expect(textOf(sheet().innerHTML)).toBe(textOf(kept("failed-sheet")));
  await click(sheet().querySelector("[data-close]"));
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("a file pasted is read; what was kept is said, and what was not is listed on a sheet, as kept", async () => {
  const { box, asked, said } = await draw(data.RECORDS);
  await click(box.querySelector(".lg-more"));
  await click(sheet().querySelector('[data-m="paste"]'));
  await type(sheet().querySelector("textarea") as HTMLTextAreaElement, '{"format":"pol/records"}');
  await click(sheet().querySelector("[data-yes]"));
  expect(asked).toContain('import {"format":"pol/records"}');
  expect(said).toEqual([["已接收 1 条 · 已存在 2 · 拒收 2", true]]);
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("拒收 2");
  expect(textOf(sheet().innerHTML)).toBe(textOf(kept("refused-sheet")));
});

test("in a frame the export is shown on a sheet to copy, as kept", async () => {
  const { box, asked } = await draw(data.RECORDS, "", { framed: true });
  await click(box.querySelector(".lg-more"));
  await click(sheet().querySelector('[data-m="all"]'));
  expect(asked).toContain("export all 全部记录.json");
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("全部记录.json");
  expect(sheet().querySelector("pre.lg-dump")?.textContent).toBe(data.FILE);
  expect(textOf(sheet().innerHTML)).toBe(textOf(kept("export-sheet")));
});
