// @vitest-environment happy-dom
//
// 水钟's screens as V0.2's view draws them, under the made-up data in
// market/clock/test/screens/data.ts: the HTML of each is kept in that folder
// (SCREENS=write writes it), so that the view rewritten after DeepSeek Harness
// can be held to the same HTML. The two sheets (清空 asks first; an export in
// a framed page is shown to copy) are kept as the HTML handed to V0.2's sheet.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClockEntry, ClockLog } from "@pol/app-kit/views/clock";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/clock/test/screens/data.ts";
import { standInOs } from "../../src/testing.ts";
import { summarize } from "../../src/v02/lib/perf.js";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { ClockPage } = await import("../../src/views/clock/flows.js");

const DIR = join(import.meta.dirname, "../../../../market/clock/test/screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const [first, second, third] = data.OPENINGS.map((raw) => summarize(raw) as ClockEntry);
const [early, late] = data.PROBES as unknown as ClockEntry[];
const ALL = [first, second, early, third, late] as ClockEntry[];

function log(list: readonly ClockEntry[]): ClockLog {
  return { list: () => list, has: () => true, subscribe: () => () => {}, add: async () => false, clear: async () => {} };
}

/** Draws the clock over `list`; `then` acts on it; answers the box's HTML, and the HTML handed to a sheet if one opened. */
async function screen(list: readonly ClockEntry[], then?: (box: HTMLElement) => void): Promise<{ page: string; sheet: string }> {
  let sheet = "";
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const os = standInOs({
    title: () => "水钟",
    sheet: (html) => {
      sheet = html;
      return () => {};
    },
  });
  await act(async () => root.render(<ClockPage os={os} api={log(list)} sub="" renderSlot={() => null} />));
  if (then) await act(async () => then(box));
  const page = lines(box.innerHTML);
  act(() => root.unmount());
  return { page, sheet: lines(sheet) };
}

const click = (selector: string) => (box: HTMLElement) => (box.querySelector(selector) as HTMLElement).click();

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  empty: async () => (await screen([])).page,
  one: async () => (await screen([third] as ClockEntry[])).page,
  full: async () => (await screen(ALL)).page,
  // A network test under way: the button says so and waits. (The page's fetch never answers here.)
  probing: async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    return (await screen(ALL, click(".ck-probe"))).page;
  },
  "clear-sheet": async () => (await screen(ALL, click(".ck-data .danger"))).sheet,
  // A page in a frame may not download: the export is shown on a sheet to copy.
  "export-sheet": async () => {
    vi.stubGlobal("top", {});
    vi.useFakeTimers({ toFake: ["Date"], now: data.AT + 120_000 });
    try {
      return (await screen([third] as ClockEntry[], click(".ck-data .link"))).sheet;
    } finally {
      vi.useRealTimers();
    }
  },
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`水钟's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
