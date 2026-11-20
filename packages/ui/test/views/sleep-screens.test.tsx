// @vitest-environment happy-dom
//
// 睡眠's screens as V0.2's view draws them, under the made-up data in
// market/sleep/test/screens/data.ts: the HTML of each is kept in that folder
// in the form html.ts says (SCREENS=write writes it), so that the view
// rewritten after DeepSeek Harness can be held to the same HTML.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SleepNight, SleepShare } from "@pol/app-kit/views/sleep";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/sleep/test/screens/data.ts";
import { kept } from "../../../../market/sleep/test/screens/html.ts";
import { EMPTY_CITY, standInOs } from "../../src/testing.ts";
import type { SleepViewApi } from "../../src/views/sleep/page.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { SleepView } = (await import("../../src/views/sleep/view.jsx")) as unknown as {
  SleepView: (props: { os: unknown; api: SleepViewApi; sub: string }) => React.ReactNode;
};

const DIR = join(import.meta.dirname, "../../../../market/sleep/test/screens");

beforeEach(() => {
  vi.useFakeTimers({ now: data.NOW, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

interface Shape {
  readonly loaded?: boolean;
  readonly broken?: boolean;
  readonly nights?: readonly data.Night[];
  readonly feed?: readonly data.Share[];
  readonly job?: { readonly p: number };
  /** The person lives in the city, visits it, or is in none. */
  readonly city?: "member" | "visitor" | "none";
  readonly sub?: string;
}

/** The page as V0.2's view draws it, over `shape`; what the test then does to it. */
async function screen(shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> {
  const nights = new Map((shape.nights ?? data.NIGHTS).map((n) => [n.day, n as SleepNight]));
  const feed = (shape.feed ?? data.FEED) as readonly SleepShare[];
  const api: SleepViewApi = {
    me: data.ME,
    nights: () => nights,
    loaded: () => shape.loaded ?? true,
    broken: () => shape.broken ?? false,
    meta: () => (nights.size ? data.META : null),
    job: () => shape.job ?? null,
    watch: () => () => {},
    feed: (city) => (city === data.CITY ? feed : []),
    keep: async () => 0,
    wipe: async () => {},
    share: async () => true,
    say: async () => true,
    off: async () => true,
    importFile: () => {},
  };
  const where = shape.city ?? "member";
  const city = where === "none" ? null : { ...EMPTY_CITY, id: data.CITY, name: data.CITY_NAME, member: where === "member" };
  const os = standInOs({
    me: () => ({ id: data.ME, name: "" }),
    title: () => "睡眠",
    name: data.nameOf,
    city: { now: () => city },
  });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<SleepView os={os} api={api} sub={shape.sub ?? ""} />));
  if (then) await then(box);
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const click = async (box: HTMLElement, selector: string, text?: string): Promise<void> => {
  const found = [...box.querySelectorAll<HTMLElement>(selector)].find((x) => text === undefined || x.textContent === text);
  if (!found) throw new Error(`nothing to click: ${selector} ${text ?? ""}`);
  await act(async () => found.click());
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  // What is kept on this device has not been read yet.
  loading: () => screen({ loaded: false }),
  // Nothing kept, nothing shared: one column.
  empty: () => screen({ nights: [], feed: [] }),
  // What was kept could not be opened.
  broken: () => screen({ broken: true, nights: [], feed: [] }),
  // The last night, its week, sharing it, the import, and the city's shares beside.
  full: () => screen({}),
  // A step back: the night before, with no stages, which the person shared.
  earlier: () => screen({}, (box) => click(box, ".sl-daynav button")),
  // A bar picked in the week: a night in light sleep throughout.
  picked: () => screen({}, (box) => click(box, ".sl-bar:not(:disabled)")),
  // The week to share instead of the night.
  week: () => screen({}, (box) => click(box, ".sl-seg button", "本周")),
  // An export being read.
  importing: () => screen({ job: { p: 0.42 } }),
  // 清除 asked once: the second asks again.
  armed: () => screen({}, (box) => click(box, ".sl-wipe button")),
  // A file dragged over the page.
  dragging: () =>
    screen({}, async (box) => {
      const frame = box.querySelector(".sl-frame") as HTMLElement;
      const over = new Event("dragover", { bubbles: true, cancelable: true });
      Object.defineProperty(over, "dataTransfer", { value: { types: ["Files"], files: [] } });
      await act(async () => void frame.dispatchEvent(over));
    }),
  // A visitor: no sharing, and the city says so.
  visitor: () => screen({ city: "visitor" }),
  // In no city.
  cityless: () => screen({ city: "none" }),
  // The city's tab.
  city: () => screen({ sub: "city" }),
  // 鲍勃's night, with the comments on it and a box to write one.
  detail: () => screen({ sub: `s/${data.BOB_SHARE}` }),
  // Cat's week, written on this device's side as not sent yet.
  "detail-week": () => screen({ sub: `s/${data.CAT_SHARE}` }),
  // The person's own share: it can be taken back.
  "detail-mine": () => screen({ sub: `s/${data.MY_SHARE}` }),
  // A visitor reads a share and writes nothing.
  "detail-visitor": () => screen({ sub: `s/${data.BOB_SHARE}`, city: "visitor" }),
  // A share that is no longer there.
  gone: () => screen({ sub: "s/did:zu:nobody~2026-11-01" }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`睡眠's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
