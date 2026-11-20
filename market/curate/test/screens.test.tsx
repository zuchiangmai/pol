// @vitest-environment happy-dom
//
// 策展's page draws each screen as kept in screens/, under the made-up data in
// screens/data.ts given as its sources: the HTML of each page reads the same,
// letter for letter, as V0.2's view drew it before the rewrite (in the form
// screens/html.ts says), what it gives each of its four places included, and
// so do its fills on 活动's and 大使馆's pages. A sheet V0.2 made of HTML is
// now the parts library's Sheet, so of those the words and the buttons are
// held to. A change to how a screen looks shows here, and its kept HTML is
// changed with it, on purpose.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Drawn, draw, fill, type Setting } from "./face.tsx";
import * as data from "./screens/data.ts";
import { lines } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const DIR = join(import.meta.dirname, "screens");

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
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

/** The made-up city as the model hands it to `me`: a curator, or someone in no office. */
function setting(me: string, over: Partial<Setting> = {}): Setting {
  return {
    me,
    events: data.EVENTS,
    city: data.CITY_OF,
    office: me === data.ME ? "curator" : "",
    log: data.LOG,
    names: data.NAMES,
    now: data.AT,
    ...over,
  };
}

/** Draws 策展 (or one of its fills) at `sub`; `act` acts on it; answers the page's HTML, and the sheet open then. */
async function screen(
  sub: string,
  {
    view = "page",
    me = data.ME,
    act: doing,
    ...over
  }: Partial<Setting> & { view?: "page" | "links" | "today"; act?: (box: HTMLElement) => Promise<void> | void } = {},
): Promise<{ page: string; sheet: string }> {
  const s = setting(me, over);
  const drawn: Drawn = view === "page" ? await draw(sub, s) : await fill(view, sub, s);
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
const press = (text: string, where: string) => (box: ParentNode) => {
  const found = [...box.querySelectorAll(`${where} button, ${where} a`)].find((b) => b.textContent?.trim() === text);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing in ${where} says ${text}`);
  found.click();
};

const at = (...parts: string[]): string => [data.CITY, ...parts].join("/");
const id = (e: { readonly id: string }): string => e.id;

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
  opening: async () => (await screen(at("inbox"), { loaded: false, office: "", city: null })).page,
  "links-wait": async () => (await screen(id(data.READING), { view: "links" })).page,
  "links-on": async () => (await screen(id(data.MARKET), { view: "links" })).page,
  "links-back": async () => (await screen(id(data.JOG), { view: "links" })).page,
  "links-none": async () => (await screen(id(data.MARKET), { view: "links", me: data.BEN })).page,
  today: async () => (await screen(data.CITY, { view: "today" })).page,
  "today-none": async () => (await screen(data.CITY, { view: "today", me: data.BEN })).page,
};

/** The sheets V0.2 made of HTML (os.sheet): held to their words and buttons. */
const PAPERS: Readonly<Record<string, () => Promise<string>>> = {
  "sheet-decline": async () => (await screen(at("inbox", id(data.READING)), { act: press("驳回", ".cu-actions") })).sheet,
  "sheet-withdraw": async () => (await screen(at("calendar", id(data.MARKET)), { act: press("撤回", ".cu-actions") })).sheet,
  "sheet-trash": async () => (await screen(at("inbox", id(data.READING)), { act: press("删除", ".cu-actions") })).sheet,
  "sheet-trash-sola": async () => (await screen(at("calendar", id(data.SOLA)), { act: press("删除", ".cu-actions") })).sheet,
  "sheet-cities": async () => (await screen(at("inbox"), { act: click(".cu-rail .cu-switch") })).sheet,
  "sheet-hosts": async () => (await screen(at("inbox", id(data.READING)), { act: press("添加主办", ".cu-hosts") })).sheet,
  "sheet-map": async () => (await screen(at("places"), { act: press("地图", ".cu-pad") })).sheet,
};

const kept = (name: string): string => readFileSync(join(DIR, `${name}.html`), "utf8");
/** SCREENS=write keeps what is drawn now, for a screen whose look is changed on purpose. */
const keep = (name: string, html: string): void => {
  if (process.env.SCREENS === "write") writeFileSync(join(DIR, `${name}.html`), html);
};

for (const [name, drawIt] of Object.entries(PAGES)) {
  test(`策展's screen ${name} is as kept`, async () => {
    const html = await drawIt();
    keep(name, html);
    expect(html).toBe(kept(name));
  }, 30_000);
}

for (const [name, drawIt] of Object.entries(PAPERS)) {
  test(`策展's sheet ${name} says what it said, with the same buttons`, async () => {
    const html = await drawIt();
    expect(html).not.toBe("");
    expect(words(html)).toEqual(words(kept(name)));
  }, 30_000);
}
