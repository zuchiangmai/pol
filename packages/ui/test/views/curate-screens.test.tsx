// @vitest-environment happy-dom
//
// 策展's screens as V0.2's view draws them, under the made-up data in
// market/curate/test/screens/data.ts: the HTML of each page is kept in that
// folder (SCREENS=write writes it), so that the view rewritten after
// DeepSeek Harness can be held to the same HTML. A sheet is kept as the HTML
// the sheet held once it was mounted (V0.2's os.sheet and its onMount): of
// those, the rewritten view is held to the words and the buttons. What other
// apps put into 策展's places is drawn as a mark naming the place and what
// 策展 gives it there. React's ids (useId) are numbered in the order they
// appear.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CurateDesk, CurateEvent } from "@pol/app-kit/views/curate";
import { act, createElement, type FunctionComponent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/curate/test/screens/data.ts";
import { shortName } from "../../src/os.ts";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/curate/index.ts";
import type { ViewProps } from "../../src/views/types.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const DIR = join(import.meta.dirname, "../../../../market/curate/test/screens");

/** One tag a line, React's ids numbered by first appearance: the same tree reads the same whatever was drawn before. */
function lines(html: string): string {
  const ids = new Map<string, string>();
  const named = html.replace(/«r[0-9a-z]+»|_r_[0-9a-z]+_/g, (id) => {
    let n = ids.get(id);
    if (n === undefined) {
      n = `«id${ids.size}»`;
      ids.set(id, n);
    }
    return n;
  });
  return `${named.replace(/></g, ">\n<")}\n`;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: data.AT });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

interface Setting {
  readonly me?: string;
  readonly settled?: boolean;
  readonly online?: boolean;
}

/** The app's side, kept in memory with the made-up data; it signs nothing. */
function desk({ me = data.ME, settled = true, online = true }: Setting): CurateDesk {
  const world = new Map(data.EVENTS.map((e) => [e.id, e]));
  const reviews = me === data.ME;
  const none = async (): Promise<never> => new Promise<never>(() => {});
  return {
    me,
    load: () => {},
    settled: () => settled,
    mine: () => (settled && reviews ? [data.CITY_OF] : []),
    reviews: (c) => c !== null && reviews,
    world: () => world,
    cityEvents: (_c, w = world) => [...w.values()].filter((e) => e.trash === null && e.scope !== "link"),
    binned: (_c, w = world) => [...w.values()].filter((e) => e.trash !== null).sort((a, b) => (b.trash?.at ?? 0) - (a.trash?.at ?? 0)),
    pass: none,
    decline: none,
    bin: none,
    laterInSeries: () => [],
    setHosts: none,
    addPlace: none,
    removePlace: none,
    logOf: () => [...data.LOG],
    online: () => online,
    onChange: () => () => {},
    pick: () => (settled && reviews ? data.CITY_OF : null),
    follow: () => {},
    coverOf: data.coverOf,
  };
}

/** What another app puts into one of 策展's places: a mark naming the place and what 策展 gives it there. */
const renderSlot = (name: string, owner?: object): ReactNode => createElement("i", { className: "slot", "data-slot": name }, JSON.stringify(owner));

/** Draws the view `name` of 策展's folder at `sub`; `act` acts on it; answers its HTML, and the last sheet's once it was mounted. */
async function screen(
  sub: string,
  { view = "curate", act: doing, ...setting }: Setting & { view?: string; act?: (box: HTMLElement) => Promise<void> | void } = {},
): Promise<{ page: string; sheet: string }> {
  const View = (await views[view]?.load()) as unknown as FunctionComponent<ViewProps<CurateDesk>>;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  let sheet: HTMLElement | undefined;
  const me = setting.me ?? data.ME;
  const os = standInOs({
    title: () => "策展",
    me: () => ({ id: me, name: data.NAMES[me] ?? "" }),
    name: (did, fallback) => data.NAMES[did] ?? fallback ?? shortName(did),
    sheet: (html, onMount) => {
      const wrap = document.createElement("div");
      wrap.className = "sheet-wrap";
      wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
      document.body.append(wrap);
      sheet = wrap;
      onMount?.(wrap.firstElementChild as HTMLElement, () => {});
      return () => {};
    },
    city: {
      ready: () => true,
      members: () => [...data.RESIDENTS],
      role: (who) => (who === data.ME ? "curator" : data.RESIDENTS.includes(who) ? "member" : ""),
    },
  });
  await act(async () => root.render(createElement(View, { os, api: desk(setting), sub, renderSlot })));
  await settle();
  if (doing) {
    await act(async () => doing(box));
    await settle();
  }
  const page = lines(box.innerHTML);
  const held = sheet ? lines(sheet.outerHTML) : "";
  act(() => root.unmount());
  return { page, sheet: held };
}

const click = (selector: string) => (box: ParentNode) => {
  const found = box.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing is ${selector}`);
  found.click();
};
const press = (text: string, where: string) => (box: ParentNode) => {
  const found = [...box.querySelectorAll(`${where} button, ${where} a`)].find((b) => b.textContent?.trim() === text);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing in ${where} says ${text}`);
  found.click();
};

const at = (...parts: string[]): string => [data.CITY, ...parts].join("/");
const id = (e: CurateEvent): string => e.id;

const PAGES: Readonly<Record<string, () => Promise<string>>> = {
  home: async () => (await screen("")).page,
  inbox: async () => (await screen(at("inbox"))).page,
  "inbox-item": async () => (await screen(at("inbox", id(data.READING)))).page,
  "inbox-picked": async () => (await screen(at("inbox"), { act: click(".cu-lhead input") })).page,
  "inbox-offline": async () => (await screen(at("inbox"), { online: false })).page,
  returned: async () => (await screen(at("returned"))).page,
  "returned-item": async () => (await screen(at("returned", id(data.SHOW)))).page,
  "returned-why": async () => (await screen(at("returned", id(data.JOG)))).page,
  passed: async () => (await screen(at("passed"))).page,
  calendar: async () => (await screen(at("calendar"))).page,
  "calendar-past": async () => (await screen(at("calendar"), { act: click(".cu-seg button:last-child") })).page,
  "calendar-item": async () => (await screen(at("calendar", id(data.MARKET)))).page,
  "calendar-past-item": async () => (await screen(at("calendar", id(data.TALK)))).page,
  "calendar-sola": async () => (await screen(at("calendar", id(data.SOLA)))).page,
  "calendar-archived": async () => (await screen(at("calendar", id(data.ARCHIVED)))).page,
  places: async () => (await screen(at("places"))).page,
  log: async () => (await screen(at("log"))).page,
  trash: async () => (await screen(at("trash"))).page,
  "trash-item": async () => (await screen(at("trash", id(data.GONE)))).page,
  section: async () => (await screen(at("sola", id(data.SOLA)))).page,
  "no-office": async () => (await screen(at("inbox"), { me: data.BEN })).page,
  opening: async () => (await screen(at("inbox"), { settled: false })).page,
  "links-wait": async () => (await screen(id(data.READING), { view: "curate.links" })).page,
  "links-on": async () => (await screen(id(data.MARKET), { view: "curate.links" })).page,
  "links-back": async () => (await screen(id(data.JOG), { view: "curate.links" })).page,
  "links-none": async () => (await screen(id(data.MARKET), { view: "curate.links", me: data.BEN })).page,
  today: async () => (await screen(data.CITY, { view: "curate.today" })).page,
  "today-none": async () => (await screen(data.CITY, { view: "curate.today", me: data.BEN })).page,
};

const SHEETS: Readonly<Record<string, () => Promise<string>>> = {
  "sheet-decline": async () => (await screen(at("inbox", id(data.READING)), { act: press("驳回", ".cu-actions") })).sheet,
  "sheet-withdraw": async () => (await screen(at("calendar", id(data.MARKET)), { act: press("撤回", ".cu-actions") })).sheet,
  "sheet-trash": async () => (await screen(at("inbox", id(data.READING)), { act: press("删除", ".cu-actions") })).sheet,
  "sheet-trash-sola": async () => (await screen(at("calendar", id(data.SOLA)), { act: press("删除", ".cu-actions") })).sheet,
  "sheet-cities": async () => (await screen(at("inbox"), { act: click(".cu-rail .cu-switch") })).sheet,
  "sheet-hosts": async () => (await screen(at("inbox", id(data.READING)), { act: press("添加主办", ".cu-hosts") })).sheet,
  "sheet-map": async () => (await screen(at("places"), { act: press("地图", ".cu-pad") })).sheet,
};

for (const [name, draw] of Object.entries({ ...PAGES, ...SHEETS })) {
  test(`策展's screen ${name}`, async () => {
    const html = await draw();
    expect(html).not.toBe("");
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  }, 30_000);
}
