// @vitest-environment happy-dom
//
// 水钟's page draws each screen as V0.2's view drew it: the HTML kept in
// screens/ was taken from that view under the made-up data in screens/data.ts
// (before it was rewritten), and the page, given the same data as sources,
// draws the same HTML. The two sheets were V0.2's HTML handed to its sheet;
// they are the parts library's Sheet now (its frame, its title), with V0.2's
// words, buttons and classes inside: those are held to what V0.2 said.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { hookOf, standardKit } from "@pol/ui/testing";
import { domain } from "@pol/ui/words";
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
const { csvOf } = await import("../src/client/index.ts");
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

const page = async (list: readonly ClockEntry[], options?: { probing?: boolean }): Promise<string> => {
  const { box, root } = await draw(list, options);
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
};

test("水钟's screen empty is V0.2's", async () => {
  expect(await page([])).toBe(kept("empty"));
});

test("水钟's screen one is V0.2's", async () => {
  expect(await page([third as ClockEntry])).toBe(kept("one"));
});

test("水钟's screen full is V0.2's", async () => {
  expect(await page(ALL)).toBe(kept("full"));
});

test("水钟's screen probing is V0.2's", async () => {
  expect(await page(ALL, { probing: true })).toBe(kept("probing"));
});

/** The text of what V0.2 handed its sheet, and of the sheet now: the words and the buttons, in order. */
const textOf = (html: string): string => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return (box.textContent ?? "").replace(/\s+/g, "");
};

test("清空 asks on a sheet, with V0.2's words and buttons, and clears only on 清空", async () => {
  const { box, asked } = await draw(ALL);
  await act(async () => (box.querySelector(".ck-data .danger") as HTMLElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("清空本机记录？");
  expect(sheet.querySelector(".ui-sheet-description")?.textContent).toBe("删除后无法恢复");
  expect([...sheet.querySelectorAll(".links button")].map((b) => [b.className, b.textContent])).toEqual([
    ["btn danger", "清空"],
    ["link", "取消"],
  ]);
  expect(textOf(sheet.innerHTML)).toBe(textOf(kept("clear-sheet")));
  expect(asked).toEqual([]);
  await act(async () => (sheet.querySelector("[data-yes]") as HTMLElement).click());
  expect(asked).toEqual(["clear"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("in a frame the export is shown on a sheet to copy, as V0.2 showed it", async () => {
  const { box } = await draw([third as ClockEntry], { framed: true });
  await act(async () => (box.querySelector(".ck-data .link") as HTMLElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("sibian-clock-202611180402.json");
  expect(sheet.querySelector("pre.dump")?.textContent).toBe(JSON.stringify([third], null, 1));
  expect(textOf(sheet.innerHTML)).toBe(textOf(kept("export-sheet")));
});

test("测试网络 reaches the plugin's probe; one that fails is said at the foot of the page", async () => {
  const { box, asked, said } = await draw(ALL, { fails: true });
  await act(async () => (box.querySelector(".ck-probe") as HTMLElement).click());
  expect(asked).toEqual(["probe"]);
  expect(said).toEqual([["测试失败：Failed to fetch", true]]);
});
