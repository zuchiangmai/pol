// @vitest-environment happy-dom
//
// 活动's page draws each screen as kept in screens/, under the made-up data in
// screens/data.ts given as its sources: the HTML of each page reads the same,
// letter for letter, as V0.2's view drew it before the rewrite. A sheet V0.2
// made of HTML is now the parts library's Sheet, so of those the words and
// the buttons are held to; a sheet that was the parts library's already is
// held to its HTML. A change to how a screen looks shows here, and its kept
// HTML is changed with it, on purpose.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lens } from "@pol/qr";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Drawn, draw } from "./face.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const DIR = join(import.meta.dirname, "screens");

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

/** What a sheet says: its words in order (not those of its drawings), and the words of its buttons. */
function words(html: string): { readonly words: string[]; readonly buttons: string[] } {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  for (const x of doc.querySelectorAll("svg, style, script")) x.remove();
  const out: string[] = [];
  const walk = (n: Node): void => {
    if (n.nodeType === 3) {
      const s = (n.textContent ?? "").trim();
      if (s !== "") out.push(s);
      return;
    }
    for (const c of n.childNodes) walk(c);
  };
  walk(doc.body);
  const buttons = [...doc.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim()).filter((s) => s !== "");
  return { words: out, buttons };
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

const CITY = {
  id: data.CITY,
  name: data.CITY_NAME,
  loaded: true,
  members: new Set(data.RESIDENTS),
  member: true,
  reviewer: false,
};

/** Draws 活动 at `sub` for `me`, in a city closed at `closed` when given; `act` acts on it; answers the page's HTML, and the sheet open then. */
async function screen(
  sub: string,
  {
    me = data.ME,
    pref = {},
    closed,
    act: doing,
  }: { me?: string; pref?: Record<string, string>; closed?: number; act?: (box: HTMLElement) => Promise<void> | void } = {},
): Promise<{ page: string; sheet: string }> {
  const shut =
    closed === undefined
      ? {}
      : { useCity: hookOf({ did: data.CITY, name: data.CITY_NAME, loaded: true, resident: true, roles: [], closed }) };
  // The viewfinder is V0.2's, drawn into the box the page gives it, as the interface plugin hands it (client/index.ts).
  const drawn: Drawn = await draw(sub, {
    me,
    events: data.EVENTS,
    city: CITY,
    pref,
    names: data.NAMES,
    now: data.AT,
    device: { lens },
    ...shut,
  });
  await settle();
  if (doing) {
    await act(async () => doing(drawn.box));
    await settle();
  }
  const page = lines(drawn.box.innerHTML);
  const shown = document.querySelector<HTMLElement>(".ui-sheet") ?? undefined;
  const held = shown ? lines(shown.outerHTML) : "";
  drawn.unmount();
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
  // The city closed the day before 茶会, which the person signed up for: not held, and no 取消报名 or 门票.
  "detail-closed": async () => (await screen(data.TEA, { closed: data.AT - 24 * 3_600_000 })).page,
};

/** The sheets V0.2 made of HTML (os.sheet): held to their words and buttons. */
const PAPERS: Readonly<Record<string, () => Promise<string>>> = {
  "sheet-invite": async () => (await screen(data.RUN, { act: click('.v2bar [aria-label="邀请"]') })).sheet,
  "sheet-scan": async () => (await screen("", { act: click('.v2bar [aria-label="扫码"]') })).sheet,
  "sheet-map": async () => (await screen(data.RUN, { act: click(".ev-map") })).sheet,
  "sheet-cover": async () => (await screen(`${data.READING}/edit`, { act: press("上传图片", () => document) })).sheet,
  "sheet-style": async () => (await screen(`${data.READING}/edit`, { act: press("换样式", () => document) })).sheet,
  "sheet-medal": async () => (await screen(`${data.READING}/edit`, { act: click(".ev-check li:first-child button") })).sheet,
  "sheet-crew": async () => (await screen(`${data.READING}/edit`, { act: click(".ev-check li:last-child button") })).sheet,
  "sheet-speaker": async () => (await screen(`${data.READING}/edit`, { act: click(".ev-ag li:last-child .ev-ag-m button") })).sheet,
  "sheet-going": async () => (await screen(`${data.READING}/manage/guests`, { act: press("直接加人", () => document) })).sheet,
  "sheet-hosts": async () => (await screen(`${data.READING}/manage`, { act: press("添加发起人", () => document) })).sheet,
};

/** The sheets that were the parts library's Sheet already: held to their HTML. */
const SHEETS: Readonly<Record<string, () => Promise<string>>> = {
  "sheet-about": async () => (await screen(`${data.READING}/edit`, { act: click(".ev-srow-about") })).sheet,
  "sheet-ticket": async () => (await screen(`${data.TEA}/ticket`)).sheet,
};

const kept = (name: string): string => readFileSync(join(DIR, `${name}.html`), "utf8");
/** SCREENS=write keeps what is drawn now, for a screen whose look is changed on purpose. */
const keep = (name: string, html: string): void => {
  if (process.env.SCREENS === "write") writeFileSync(join(DIR, `${name}.html`), html);
};

for (const [name, drawIt] of Object.entries({ ...PAGES, ...SHEETS })) {
  test(`活动's screen ${name} is as kept`, async () => {
    const html = await drawIt();
    expect(html).not.toBe("");
    keep(name, html);
    expect(html).toBe(kept(name));
  }, 30_000);
}

for (const [name, drawIt] of Object.entries(PAPERS)) {
  test(`活动's sheet ${name} says what it said, with the same buttons`, async () => {
    const html = await drawIt();
    expect(html).not.toBe("");
    keep(name, html);
    expect(words(html)).toEqual(words(kept(name)));
  }, 30_000);
}
