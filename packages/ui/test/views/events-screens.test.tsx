// @vitest-environment happy-dom
//
// 活动's screens as V0.2's view draws them, under the made-up data in
// market/events/test/screens/data.ts: the HTML of each page is kept in that
// folder (SCREENS=write writes it), so that the view rewritten after
// DeepSeek Harness can be held to the same HTML. A sheet is kept as the HTML
// the sheet held once it was mounted (V0.2's os.sheet and its onMount, or the
// parts library's Sheet): of those, the rewritten view is held to the words
// and the buttons. React's ids (useId) are numbered in the order they appear.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EventsApi } from "@pol/app-kit/views/events";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/events/test/screens/data.ts";
import { shortName } from "../../src/os.ts";
import { EMPTY_CITY, standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/events/index.ts";
import type { ViewProps } from "../../src/views/types.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const DIR = join(import.meta.dirname, "../../../../market/events/test/screens");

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
  vi.spyOn(Math, "random").mockReturnValue(0.3);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

/** The app's side, kept in memory with the made-up data. */
function app(me: string, pref: Record<string, string> = {}): EventsApi {
  const world = new Map(data.EVENTS.map((e) => [e.id, e]));
  let kept = { when: "up", view: "list", f: "all", ...pref };
  const none = async (): Promise<never> => new Promise<never>(() => {});
  return {
    me,
    get pref() {
      return kept;
    },
    setPref(key, value) {
      kept = { ...kept, [key]: value };
    },
    world: () => world,
    gone: () => false,
    curates: () => false,
    online: () => true,
    onChange: () => () => {},
    load: () => {},
    look: () => {},
    reviewSeen: () => ({ since: 0, ids: {} }),
    joinSeen: () => ({ since: 0, ids: {} }),
    seeReview: () => {},
    hostPicks: (e) => [...new Set([...data.RESIDENTS, ...e.going.keys()])],
    walkIns: (e) => data.RESIDENTS.filter((who) => !e.people.has(who) && !e.hosts.includes(who)),
    refused: () => new Set(),
    coverOf: (e) => (e.cover !== "" && e.coverType !== "" ? { cid: e.cover, type: e.coverType } : e.src !== null && e.image !== "" ? { url: e.image } : null),
    waiting: () => 0,
    serves: () => false,
    create: none,
    copy: none,
    edit: none,
    state: none,
    setHosts: none,
    hostNow: async () => false,
    join: none,
    leave: none,
    decide: none,
    checkIn: none,
    checkInMany: none,
    undoCheck: none,
    uncheck: none,
    uncheckMany: none,
    review: none,
    ticket: async (e) => `os:ticket:${e.id}`,
    readTicket: none,
    uploadCover: none,
    covers: async () => [],
    medals: none,
    badge: none,
    linkCard: none,
    places: async () => [],
    importFrom: none,
    pushTo: none,
  };
}

const city = {
  ...EMPTY_CITY,
  id: data.CITY,
  name: data.CITY_NAME,
  members: new Set(data.RESIDENTS),
  count: data.RESIDENTS.length,
  member: true,
  visiting: false,
  role: "member" as const,
  visa: true,
};

/** Draws 活动 at `sub` for `me`; `act` acts on it; answers the page's HTML, and the last sheet's once it was mounted. */
async function screen(
  sub: string,
  { me = data.ME, pref = {}, act: doing }: { me?: string; pref?: Record<string, string>; act?: (box: HTMLElement) => Promise<void> | void } = {},
): Promise<{ page: string; sheet: string }> {
  const View = (await views.events?.load()) as unknown as FunctionComponent<ViewProps<EventsApi>>;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  let sheet: HTMLElement | undefined;
  const os = standInOs({
    title: () => "活动",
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
      now: () => city,
      get: () => city,
      all: () => new Map([[city.id, city]]),
      members: () => [...data.RESIDENTS],
      role: (who) => (city.members.has(who) ? "member" : ""),
    },
  });
  await act(async () => root.render(createElement(View, { os, api: app(me, pref), sub, renderSlot: () => null })));
  await settle();
  if (doing) {
    await act(async () => doing(box));
    await settle();
  }
  const page = lines(box.innerHTML);
  const shown = sheet ?? document.querySelector<HTMLElement>(".ui-sheet") ?? undefined;
  const held = shown ? lines(shown.outerHTML) : "";
  act(() => root.unmount());
  return { page, sheet: held };
}

const click = (selector: string) => (box: ParentNode) => {
  const found = box.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing is ${selector}`);
  found.click();
};
const press = (text: string, where: () => ParentNode) => () => {
  const found = [...where().querySelectorAll("button, a")].find((b) => b.textContent?.trim() === text);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing says ${text}`);
  found.click();
};

const PAGES: Readonly<Record<string, () => Promise<string>>> = {
  calendar: async () => (await screen("")).page,
  "calendar-compact": async () => (await screen("", { pref: { view: "compact" } })).page,
  "calendar-past": async () => (await screen("", { act: press("往期", () => document) })).page,
  mine: async () => (await screen("", { pref: { tab: "mine" } })).page,
  "mine-past": async () => (await screen("", { pref: { tab: "mine", when: "past" } })).page,
  guest: async () => (await screen("", { me: "" })).page,
  peek: async () => (await screen(`peek/${data.TEA}`)).page,
  public: async () => (await screen(data.RUN)).page,
  "public-going": async () => (await screen(data.TEA)).page,
  "public-host": async () => (await screen(data.READING)).page,
  "public-archived": async () => (await screen(data.ARCHIVED)).page,
  "public-sola": async () => (await screen(data.SOLA)).page,
  "public-live": async () => (await screen(data.LIVE)).page,
  "public-guest": async () => (await screen(data.RUN, { me: "" })).page,
  missing: async () => (await screen("did:zu:nobody~nothing")).page,
  new: async () => (await screen("new")).page,
  copy: async () => (await screen(`new/copy/${data.READING}`)).page,
  edit: async () => (await screen(`${data.READING}/edit`)).page,
  manage: async () => (await screen(`${data.READING}/manage`)).page,
  "manage-day": async () => (await screen(`${data.OPEN}/manage`)).page,
  "manage-after": async () => (await screen(`${data.MARKET}/manage`)).page,
  "manage-rejected": async () => (await screen(`${data.SHARE}/manage`)).page,
  "manage-guests": async () => (await screen(`${data.READING}/manage/guests`)).page,
  "manage-guests-pending": async () => (await screen(`${data.READING}/manage/guests/pending`)).page,
  "manage-registration": async () => (await screen(`${data.READING}/manage/registration`)).page,
  "manage-more": async () => (await screen(`${data.READING}/manage/more`)).page,
  checkin: async () => (await screen(`${data.OPEN}/checkin`, { pref: { cam: "off" } })).page,
  ticket: async () => (await screen(`${data.TEA}/ticket`)).page,
};

const SHEETS: Readonly<Record<string, () => Promise<string>>> = {
  "sheet-invite": async () => (await screen(data.RUN, { act: click('.ev-appbar [aria-label="邀请"]') })).sheet,
  "sheet-scan": async () => (await screen("", { act: click('.ev-appbar [aria-label="扫码"]') })).sheet,
  "sheet-map": async () => (await screen(data.RUN, { act: click(".ev-map") })).sheet,
  "sheet-cover": async () => (await screen(`${data.READING}/edit`, { act: press("上传图片", () => document) })).sheet,
  "sheet-style": async () => (await screen(`${data.READING}/edit`, { act: press("换样式", () => document) })).sheet,
  "sheet-medal": async () => (await screen(`${data.READING}/edit`, { act: click(".ev-check li:first-child button") })).sheet,
  "sheet-crew": async () => (await screen(`${data.READING}/edit`, { act: click(".ev-check li:last-child button") })).sheet,
  "sheet-speaker": async () => (await screen(`${data.READING}/edit`, { act: click(".ev-ag li:last-child .ev-ag-m button") })).sheet,
  "sheet-going": async () => (await screen(`${data.READING}/manage/guests`, { act: press("直接加人", () => document) })).sheet,
  "sheet-hosts": async () => (await screen(`${data.READING}/manage`, { act: press("添加主办", () => document) })).sheet,
  "sheet-new-cover": async () => (await screen("new", { act: press("上传图片", () => document) })).sheet,
  "sheet-new-style": async () => (await screen("new", { act: press("换样式", () => document) })).sheet,
  "sheet-about": async () => (await screen("new", { act: click(".ev-srow-about") })).sheet,
  "sheet-ticket": async () => (await screen(`${data.TEA}/ticket`)).sheet,
};

for (const [name, draw] of Object.entries({ ...PAGES, ...SHEETS })) {
  test(`活动's screen ${name}`, async () => {
    const html = await draw();
    expect(html).not.toBe("");
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  }, 30_000);
}
