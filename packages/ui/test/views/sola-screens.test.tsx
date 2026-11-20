// @vitest-environment happy-dom
//
// Social Layer's screens as V0.2's views draw them, under the made-up data in
// market/sola/test/screens/data.ts: the HTML of each is kept in that folder
// (SCREENS=write writes it), so that the views rewritten after DeepSeek
// Harness can be held to the same HTML. The app's own page; its parts in
// 活动's page of an event, 活动's sheet for a new one, 策展's opened event,
// row, usual places and its Social Layer section (nav, tab, and the pane's
// three tabs), and 大使馆's today; and the eight sheets made of HTML, kept as
// their box holds them once opened. Social Layer's public interface is
// answered from the same data.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SolaApi, SolaBoard, SolaBoardRead, SolaPicks, SolaStatus } from "@pol/app-kit/views/sola";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/sola/test/screens/data.ts";
import type { ViewOs } from "../../src/os.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { views } = await import("../../src/views/sola/index.ts");

const DIR = join(import.meta.dirname, "../../../../market/sola/test/screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

let roots: Root[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const got = data.answer(String(url).replace("https://api.sola.day/api/v1", ""));
      return got === undefined
        ? new Response("{}", { status: 500 })
        : new Response(JSON.stringify(got), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
});
afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

interface Shape {
  readonly me?: string;
  readonly bound?: boolean;
  readonly status?: SolaStatus | null;
  readonly picks?: Partial<SolaPicks>;
}

/** The api Social Layer hands its parts, over the made-up data. */
function apiOf(shape: Shape = {}): SolaApi {
  const me = shape.me ?? data.ME;
  const world = new Map(data.EVENTS.map((e) => [e.id, e]));
  const reviewers = new Set<string>(data.REVIEWERS);
  const status = shape.status === undefined ? data.STATUS : shape.status;
  const none = async (): Promise<void> => {};
  return {
    me,
    world: () => world,
    bind: (cid) => (shape.bound === false || cid !== data.CITY.id ? null : data.BIND),
    rule: () => data.RULE,
    picks: () => ({ host: null, city: null, venue: null, kind: null, ...shape.picks }),
    reviews: (cid, who = me) => cid === data.CITY.id && reviewers.has(who),
    manages: (cid, who = me) => cid === data.CITY.id && who === data.ME,
    follows: () => data.FOLLOWS,
    skips: () => data.SKIPS,
    autos: () => data.AUTOS,
    binned: () => new Map(),
    accounts: () => data.ACCOUNTS,
    status: () => status,
    autoCovers: (cid, e) => {
      const g = e.src?.gid ? data.AUTOS.get(e.src.gid) : undefined;
      return !!g?.auto && g.auto.key === cid;
    },
    isHost: (e, who) => who !== "" && (who === e.host || (e.src !== null && reviewers.has(who))),
    placeKey: (p) => p.trim().toLowerCase(),
    online: () => true,
    served: () => true,
    onChange: () => () => {},
    refresh: () => {},
    setRule: none,
    pick: async () => true,
    bindGroup: none,
    unbindGroup: none,
    follow: none,
    unfollow: none,
    skip: none,
    take: async () => true,
    follow2: none,
    autoOff: none,
    linkAccount: none,
    unlinkAccount: none,
    restore: none,
    requestCode: none,
    login: async () => ({ account: { id: "9", name: "city-account" } }),
    logout: none,
    retry: none,
    pull: async () => [],
    autoOn: none,
  };
}

/** The sheets made of HTML opened while drawing: the box each was opened in, as it holds it once its mount has run. */
const sheets: HTMLElement[] = [];

function osOf(me = data.ME): ViewOs {
  const city = { id: data.CITY.id, name: data.CITY.name };
  return standInOs({
    app: "sola",
    me: () => ({ id: me, name: data.NAMES[me] ?? "" }),
    name: (did) => data.nameOf(did),
    title: () => "Social Layer",
    sheet: (html, mount) => {
      const box = document.createElement("div");
      box.className = "sheet-box";
      box.innerHTML = html;
      document.body.append(box);
      sheets.push(box);
      const off = mount?.(box, () => box.remove());
      return () => {
        if (typeof off === "function") off();
        box.remove();
      };
    },
    city: {
      now: () => city as never,
      get: () => city as never,
      members: () => [...data.RESIDENTS],
    },
  });
}

/** Lets what a part does a little later (a redraw, a read of Social Layer, a module loaded) be done. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
};

async function draw(view: string, props: Record<string, unknown>, then?: (box: HTMLElement) => void | Promise<void>): Promise<HTMLElement> {
  const C = (await views[view]?.load()) as unknown as FunctionComponent<Record<string, unknown>>;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(createElement(C, { renderSlot: () => null, ...props })));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  return box;
}

const part = (view: string, props: Record<string, unknown>, shape: Shape = {}, then?: (box: HTMLElement) => void | Promise<void>) =>
  draw(view, { os: osOf(shape.me), api: apiOf(shape), ...props }, then);

const section = (place: string, item = "", shape: Shape = {}, then?: (box: HTMLElement) => void | Promise<void>) =>
  part("sola.section", { sub: "sola", place, city: data.CITY.id, base: `/curate/${data.CITY.id}`, item }, shape, then);

/** The app's own page, handed a board over the made-up data. */
function boardOf(read: SolaBoardRead | null, may = true, served = true): SolaBoard {
  return {
    may: () => may,
    served: () => served,
    read: () => read,
    load: () => {},
    watch: () => () => {},
    save: async () => {},
    pick: async () => {},
  };
}
const BOARD: SolaBoardRead = {
  group: "our-city",
  on: true,
  events: [
    { id: data.TALK, title: "夜谈", start: Date.UTC(2026, 10, 19, 11), tz: "Asia/Bangkok", send: true },
    { id: data.WALK, title: "城墙散步", start: Date.UTC(2026, 10, 20, 1), tz: "", send: false },
  ],
};
const page = (board: SolaBoard) => draw("sola", { os: osOf(), api: board, sub: "" });

const click = (box: ParentNode, selector: string, text?: string): void => {
  const all = [...box.querySelectorAll<HTMLElement>(selector)];
  const hit = text === undefined ? all[0] : all.find((x) => x.textContent === text);
  if (!hit) throw new Error(`nothing ${selector} says ${text}`);
  hit.click();
};
const type = (input: HTMLInputElement, text: string): void => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const html = (box: HTMLElement): string => lines(box.innerHTML);
const lastSheet = (): string => lines((sheets[sheets.length - 1] as HTMLElement).innerHTML);

const failed: SolaStatus = { ...data.STATUS, events: { [data.TALK]: { state: "failed", at: data.NOW - 3_600_000, said: "venue is closed" } } };
const sent: SolaStatus = {
  ...data.STATUS,
  events: { [data.TALK]: { state: "sent", id: "6", url: "https://sola.day/event/detail/6", at: data.NOW - 60_000 } },
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  page: async () => html(await page(boardOf(BOARD))),
  "page-empty": async () => html(await page(boardOf({ group: "", on: false, events: [] }, true, false))),
  "page-reading": async () => html(await page(boardOf(null))),
  "page-out": async () => html(await page(boardOf(null, false))),
  "out-queued": async () => html(await part("sola.out", { sub: data.TALK })),
  "out-sent": async () => html(await part("sola.out", { sub: data.TALK }, { status: sent })),
  "out-failed": async () => html(await part("sola.out", { sub: data.TALK }, { status: failed })),
  "out-host-off": async () => html(await part("sola.out", { sub: data.TALK }, { picks: { host: false } })),
  "out-visitor": async () => html(await part("sola.out", { sub: data.TALK }, { me: data.BOB, status: sent })),
  "out-none": async () => html(await part("sola.out", { sub: data.TALK }, { bound: false })),
  "new-auto": async () => html(await part("sola.new", { sub: data.CITY.id, scope: "public", review: false })),
  "new-review": async () => html(await part("sola.new", { sub: data.CITY.id, scope: "public", review: true })),
  "new-private": async () => html(await part("sola.new", { sub: data.CITY.id, scope: "polis", review: true })),
  review: async () => html(await part("sola.review", { sub: data.TALK, city: data.CITY.id }, { picks: { venue: "v8", kind: "talk" } })),
  "review-failed": async () => html(await part("sola.review", { sub: data.WALK, city: data.CITY.id })),
  "review-host-off": async () => html(await part("sola.review", { sub: data.TALK, city: data.CITY.id }, { picks: { host: false } })),
  row: async () => html(await part("sola.row", { sub: data.PAST })),
  "row-failed": async () => html(await part("sola.row", { sub: data.WALK })),
  place: async () => html(await part("sola.place", { sub: "Hall A", city: data.CITY.id })),
  "place-none": async () => html(await part("sola.place", { sub: "城墙", city: data.CITY.id })),
  "today-failed": async () => html(await part("sola.today", { sub: data.CITY.id })),
  "today-broken": async () => html(await part("sola.today", { sub: data.CITY.id }, { status: { ...data.STATUS, broken: true } })),
  nav: async () => html(await section("nav")),
  tab: async () => html(await section("tab")),
  "pane-unbound": async () => html(await section("pane", "", { bound: false, status: null })),
  "pane-held": async () => html(await section("pane", "", { bound: false })),
  "pane-curator": async () => html(await section("pane", "", { me: data.ADA, bound: false, status: null })),
  "pane-sent": async () => html(await section("pane")),
  "pane-broken": async () => html(await section("pane", "", { status: { ...data.STATUS, broken: true } })),
  "pane-in": async () => html(await section("pane", "in")),
  "pane-who": async () => html(await section("pane", "who")),
  "pane-who-curator": async () => html(await section("pane", "who", { me: data.ADA })),
};

const SHEETS: Readonly<Record<string, () => Promise<void>>> = {
  "connect-sheet": async () => {
    await section("pane", "", { bound: false, status: null }, (box) => click(box, ".sl-coord button", "连接"));
  },
  "code-sheet": async () => {
    await section("pane", "", { bound: false, status: null }, (box) => click(box, ".sl-coord button", "连接"));
    const box = sheets[sheets.length - 1] as HTMLElement;
    type(box.querySelector("[data-email]") as HTMLInputElement, "city@example.org");
    await act(async () => click(box, "[data-yes]"));
    await settle();
  },
  "group-sheet": async () => {
    await section("pane", "", {}, (box) => click(box, ".sl-coord button", "更换组"));
  },
  "group-sheet-search": async () => {
    await section("pane", "", {}, (box) => click(box, ".sl-coord button", "更换组"));
    const box = sheets[sheets.length - 1] as HTMLElement;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    type(box.querySelector("[data-q]") as HTMLInputElement, "our");
    vi.advanceTimersByTime(300);
    vi.useFakeTimers({ toFake: ["Date"] });
    await settle();
  },
  "unbind-sheet": async () => {
    await section("pane", "", {}, (box) => click(box, ".sl-coord button", "断开"));
  },
  "follow-sheet": async () => {
    await section("pane", "in", {}, (box) => click(box, ".sl-pull h3 button", "订阅"));
  },
  "resident-sheet": async () => {
    await section("pane", "who", {}, (box) => click(box, ".sl-accts button", "对应居民"));
  },
  "auto-sheet": async () => {
    await section("pane", "in", {}, (box) => click(box, ".sl-follow:nth-of-type(2) .sl-switch"));
  },
  "auto-sheet-on": async () => {
    await section("pane", "in", {}, (box) => click(box, ".sl-follow:nth-of-type(1) button", "设置"));
  },
  "stop-sheet": async () => {
    await section("pane", "in", {}, (box) => click(box, ".sl-follow:nth-of-type(1) .sl-switch"));
  },
};

const keep = (name: string, got: string): void => {
  const file = join(DIR, `${name}.html`);
  if (process.env.SCREENS === "write") writeFileSync(file, got);
  expect(got).toBe(readFileSync(file, "utf8"));
};

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`Social Layer's screen ${name}`, async () => keep(name, await drawn()));
}

for (const [name, open] of Object.entries(SHEETS)) {
  test(`Social Layer's sheet ${name}`, async () => {
    sheets.length = 0;
    await open();
    keep(name, lastSheet());
  });
}
