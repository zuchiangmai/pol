// @vitest-environment happy-dom
//
// 水钟's page draws each screen as kept in screens/, under the made-up data
// in screens/data.ts given as sources: a change to how a screen looks shows
// here, and its kept HTML is changed with it, on purpose. The two sheets are
// the parts library's Sheet (its frame, its title): of them, the words and the
// buttons are held to what is kept.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ClockEntry } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { ClockPage } = await import("../src/client/page.tsx");
const { csvOf } = await import("../src/client/measure.ts");
const { summarize } = await import("../src/client/perf.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const kept = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

afterEach(() => document.body.replaceChildren());

const [first, second, third] = data.OPENINGS.map((raw) => summarize(raw as never) as unknown as ClockEntry);
const [early, late] = data.PROBES as unknown as ClockEntry[];
const ALL = [first, second, early, third, late] as ClockEntry[];

/** The page over `list`, as its registration would draw it; the actions are made-up, and say what they were asked. */
async function draw(list: readonly ClockEntry[], { probing = false, framed = false, fails = false } = {}) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const asked: string[] = [];
  const t = domain("clock");
  const said: [string, boolean | undefined][] = [];
  await act(async () =>
    root.render(
      <ClockPage
        {...standardKit({
          useApps: hookOf([{ id: "c", name: "clock", title: "水钟", publisher: "pol", enabled: true }]),
          toast: (text, bad) => void said.push([text, bad]),
        })}
        sub=""
        useLog={hookOf(cell(list))}
        useProbing={hookOf(probing)}
        probe={async () => {
          asked.push("probe");
          if (fails) throw new TypeError("Failed to fetch");
        }}
        exportJson={() => (framed ? { name: "sibian-clock-202611180402.json", text: JSON.stringify(list, null, 1) } : undefined)}
        exportCsv={() => (framed ? { name: "sibian-clock-202611180402.csv", text: csvOf(list) } : undefined)}
        copy={async () => true}
        clear={async () => void asked.push("clear")}
        t={(s, v) => t(s, v)}
      />,
    ),
  );
  return { box, asked, said, root };
}

const page = async (name: string, list: readonly ClockEntry[], options?: { probing?: boolean }): Promise<string> => {
  const { box, root } = await draw(list, options);
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  if (process.env.POL_SCREENS === "write") writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), html);
  return html;
};

test("水钟's screen empty is as kept", async () => {
  expect(await page("empty", [])).toBe(kept("empty"));
});

test("水钟's screen one is as kept", async () => {
  expect(await page("one", [third as ClockEntry])).toBe(kept("one"));
});

test("水钟's screen full is as kept", async () => {
  expect(await page("full", ALL)).toBe(kept("full"));
});

test("水钟's screen probing is as kept", async () => {
  expect(await page("probing", ALL, { probing: true })).toBe(kept("probing"));
});

/** The text of a sheet: the words and the buttons, in order. */
const textOf = (html: string): string => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return (box.textContent ?? "").replace(/\s+/g, "");
};

test("清空 asks on a sheet, with the words and buttons kept, and clears only on 清空", async () => {
  const { box, asked } = await draw(ALL);
  await act(async () => (box.querySelector(".ck-data .danger") as HTMLElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("清空本机记录？");
  expect(sheet.querySelector(".ui-sheet-description")?.textContent).toBe("删除后无法恢复");
  expect([...sheet.querySelectorAll(".ck-sheet-acts button")].map((b) => [b.getAttribute("data-variant"), b.textContent])).toEqual([
    ["danger", "清空"],
    ["ghost", "取消"],
  ]);
  expect(textOf(sheet.innerHTML)).toBe(textOf(kept("clear-sheet")));
  expect(asked).toEqual([]);
  await act(async () => (sheet.querySelector("[data-yes]") as HTMLElement).click());
  expect(asked).toEqual(["clear"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("in a frame the export is shown on a sheet to copy", async () => {
  const { box } = await draw([third as ClockEntry], { framed: true });
  await act(async () => (box.querySelector(".ck-data .link") as HTMLElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("sibian-clock-202611180402.json");
  expect(sheet.querySelector("pre.ck-dump")?.textContent).toBe(JSON.stringify([third], null, 1));
  expect(textOf(sheet.innerHTML)).toBe(textOf(kept("export-sheet")));
});

test("测试网络 reaches the plugin's probe; one that fails is said at the foot of the page", async () => {
  const { box, asked, said } = await draw(ALL, { fails: true });
  await act(async () => (box.querySelector(".ck-probe") as HTMLElement).click());
  expect(asked).toEqual(["probe"]);
  expect(said).toEqual([["测试失败：Failed to fetch", true]]);
});
