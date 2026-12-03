// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act, type FunctionComponent } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SolaBoard, SolaBoardRead, SolaStatus } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const { answered, draw, faceOf, settle, unmount } = await import("./screens/draw.tsx");
type Shape = import("./screens/draw.tsx").Shape;
const { EmbassyChannels } = await import("../src/client/embassy.tsx");
const { SolaPage } = await import("../src/client/page.tsx");
const { NewLine, PlaceVenue, ReviewRows, RowTag, TodayRows } = await import("../src/client/parts.tsx");
const { EventOut, EventPromote } = await import("../src/client/promote.tsx");
const { Section } = await import("../src/client/section.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const DIR = join(import.meta.dirname, "screens");
const kept = (name: string): string => readFileSync(join(DIR, `${name}.html`), "utf8");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  vi.stubGlobal("fetch", vi.fn(answered));
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const C = <P,>(c: FunctionComponent<P>): FunctionComponent<never> => c as unknown as FunctionComponent<never>;
const part = (c: FunctionComponent<never>, props: Record<string, unknown>, shape: Shape = {}) => draw(c, faceOf(shape), props);
const section = (place: string, item = "", shape: Shape = {}) =>
  part(C(Section), { sub: "sola", place, city: data.CITY.id, base: `/curate/${data.CITY.id}`, item }, shape);
const embassy = (shape: Shape = {}) => part(C(EmbassyChannels), { sub: data.CITY.id, city: data.CITY.id, base: "/embassy" }, shape);
const page = (board: SolaBoard) => draw(C(SolaPage), faceOf({}, board), { sub: "" });

const BOARD: SolaBoardRead = {
  group: "our-city",
  on: true,
  events: [
    { id: data.TALK, title: "夜谈", start: Date.UTC(2026, 10, 19, 11), tz: "Asia/Bangkok", send: true },
    { id: data.WALK, title: "城墙散步", start: Date.UTC(2026, 10, 20, 1), tz: "", send: false },
  ],
};
const failed: SolaStatus = {
  ...data.STATUS,
  events: { [data.TALK]: { state: "failed", at: data.NOW - 3_600_000, said: "venue is closed" } },
};
const sent: SolaStatus = {
  ...data.STATUS,
  events: { [data.TALK]: { state: "sent", id: "6", url: "https://sola.day/event/detail/6", at: data.NOW - 60_000 } },
};
const walletStatus: SolaStatus = {
  ...data.STATUS,
  account: { id: "9", name: "pol-7e5f4552", address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf" },
};

const html = (box: HTMLElement): string => lines(box.innerHTML);
const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  page: async () => html(await page({ may: true, served: true, read: BOARD })),
  "page-empty": async () => html(await page({ may: true, served: false, read: { group: "", on: false, events: [] } })),
  "page-reading": async () => html(await page({ may: true, served: true, read: null })),
  "page-out": async () => html(await page({ may: false, served: true, read: null })),
  "out-sent": async () => html(await part(C(EventOut), { sub: data.TALK }, { status: sent })),
  "out-none": async () => html(await part(C(EventOut), { sub: data.TALK })),
  "promote-queued": async () => html(await part(C(EventPromote), { sub: data.TALK, surface: "prepare" })),
  "promote-sent": async () => html(await part(C(EventPromote), { sub: data.TALK, surface: "prepare" }, { status: sent })),
  "promote-failed": async () => html(await part(C(EventPromote), { sub: data.TALK, surface: "prepare" }, { status: failed })),
  "promote-host-off": async () =>
    html(await part(C(EventPromote), { sub: data.TALK, surface: "prepare" }, { picks: { host: false, pending: true } })),
  "promote-space": async () =>
    html(
      await part(
        C(EventPromote),
        { sub: data.TALK, surface: "prepare" },
        { events: { [data.TALK]: { space: { name: "Hall A", standing: "wait", why: "" } } } },
      ),
    ),
  "promote-cohost": async () =>
    html(await part(C(EventPromote), { sub: data.TALK, surface: "prepare", role: "host" }, { me: data.BOB, status: sent })),
  "new-auto": async () => html(await part(C(NewLine), { sub: data.CITY.id, scope: "public", review: false })),
  "new-review": async () => html(await part(C(NewLine), { sub: data.CITY.id, scope: "public", review: true })),
  "new-private": async () => html(await part(C(NewLine), { sub: data.CITY.id, scope: "polis", review: true })),
  review: async () => html(await part(C(ReviewRows), { sub: data.TALK, city: data.CITY.id }, { picks: { venue: "v8", kind: "talk" } })),
  "review-failed": async () => html(await part(C(ReviewRows), { sub: data.WALK, city: data.CITY.id })),
  "review-host-off": async () => html(await part(C(ReviewRows), { sub: data.TALK, city: data.CITY.id }, { picks: { host: false } })),
  row: async () => html(await part(C(RowTag), { sub: data.PAST })),
  "row-failed": async () => html(await part(C(RowTag), { sub: data.WALK })),
  place: async () => html(await part(C(PlaceVenue), { sub: "Hall A", city: data.CITY.id })),
  "place-none": async () => html(await part(C(PlaceVenue), { sub: "城墙", city: data.CITY.id })),
  "today-failed": async () => html(await part(C(TodayRows), { sub: data.CITY.id })),
  "today-broken": async () => html(await part(C(TodayRows), { sub: data.CITY.id }, { status: { ...data.STATUS, broken: true } })),
  nav: async () => html(await section("nav")),
  tab: async () => html(await section("tab")),
  "pane-unbound": async () => html(await section("pane", "", { bound: false, follows: [], status: null })),
  "pane-curator": async () => html(await section("pane", "", { me: data.ADA, bound: false, follows: [], status: null })),
  "pane-sent": async () => html(await section("pane")),
  "pane-broken": async () => html(await section("pane", "", { status: { ...data.STATUS, broken: true } })),
  "pane-in": async () => html(await section("pane", "in")),
  "pane-who": async () => html(await section("pane", "who")),
  "pane-who-curator": async () => html(await section("pane", "who", { me: data.ADA })),
  "embassy-channels": async () => html(await embassy({ status: walletStatus })),
  "embassy-unbound": async () => html(await embassy({ bound: false, status: null })),
};

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`Social Layer's screen ${name} is as kept`, async () => {
    const got = await drawn();
    if (process.env.SCREENS === "write") writeFileSync(join(DIR, `${name}.html`), got);
    expect(got).toBe(kept(name));
  });
}

const textOf = (markup: string): string => {
  const box = document.createElement("div");
  box.innerHTML = markup;
  return (box.textContent ?? "").replace(/\s+/g, "");
};
const buttonsOf = (markup: string): string[] => {
  const box = document.createElement("div");
  box.innerHTML = markup;
  return [...box.querySelectorAll("button")].map((b) => (b.textContent ?? "").replace(/\s+/g, "")).filter(Boolean);
};
const sheetHtml = (): string => (document.querySelector(".ui-sheet") as HTMLElement).outerHTML;
const click = async (box: ParentNode, selector: string, text?: string): Promise<void> => {
  const all = [...box.querySelectorAll<HTMLElement>(selector)];
  const hit = text === undefined ? all[0] : all.find((x) => x.textContent === text);
  if (!hit) throw new Error(`nothing ${selector} says ${text}`);
  await act(async () => hit.click());
  await settle();
};
const type = async (input: HTMLInputElement, text: string): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const SHEETS: Readonly<Record<string, () => Promise<void>>> = {
  "group-sheet": async () => {
    await click(await embassy(), "[data-sola-regroup]", "更换组");
  },
  "group-sheet-search": async () => {
    await click(await embassy(), "[data-sola-regroup]", "更换组");
    await type(document.querySelector(".ui-sheet input[type=search]") as HTMLInputElement, "our");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
    await settle();
  },
  "unbind-sheet": async () => {
    await click(await embassy(), "[data-sola-unbind]", "断开");
  },
  "follow-sheet": async () => {
    await click(await section("pane", "in"), ".sl-pull h3 button", "订阅");
  },
  "resident-sheet": async () => {
    await click(await section("pane", "who"), ".sl-accts button", "对应居民");
  },
  "auto-sheet": async () => {
    await click(await section("pane", "in"), ".sl-follow:nth-of-type(2) .sl-switch");
  },
  "auto-sheet-on": async () => {
    await click(await section("pane", "in"), ".sl-follow:nth-of-type(1) button", "设置");
  },
  "stop-sheet": async () => {
    await click(await section("pane", "in"), ".sl-follow:nth-of-type(1) .sl-switch");
  },
};

for (const [name, open] of Object.entries(SHEETS)) {
  test(`Social Layer's sheet ${name} says what was kept, with its buttons`, async () => {
    await open();
    const got = sheetHtml();
    const was = kept(name);
    expect(textOf(got)).toBe(textOf(was));
    expect(buttonsOf(got)).toEqual(buttonsOf(was));
  });
}
