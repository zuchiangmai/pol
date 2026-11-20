// @vitest-environment happy-dom
//
// 档案馆's screens as V0.2's view draws them, under the made-up data in
// market/archive/test/screens/data.ts: the HTML of each is kept in that
// folder (SCREENS=write writes it), so that the view rewritten after DeepSeek
// Harness can be held to the same HTML. The five sheets made of HTML (新建专题,
// 添加到…, 删除, 纪要, 海报) are kept as their box holds them once opened, and
// the add sheet as the page draws it.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ArcBlock, ArcChan, ArcDest, ArchiveApi, ArcWorld } from "@pol/app-kit/views/archive";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/archive/test/screens/data.ts";
import type { OsCity, ViewOs } from "../../src/os.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { views } = await import("../../src/views/archive/index.ts");

const DIR = join(import.meta.dirname, "../../../../market/archive/test/screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

let root: Root | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  // A canvas that draws nothing: the poster's sheet draws on one.
  const context = new Proxy({}, { get: (_, key) => (key === "measureText" ? () => ({ width: 10 }) : () => undefined) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

interface Shape {
  /** Who is looking. */
  readonly me?: string;
  readonly pref?: Record<string, unknown>;
  /** No material at all. */
  readonly empty?: boolean;
}

function world({ empty = false }: Shape): ArcWorld {
  const blocks = empty ? [] : data.BLOCKS;
  const chans = data.CHANS.map((c): ArcChan => (empty ? { ...c, list: [] } : c));
  return {
    chans: new Map(chans.map((c) => [c.id, c])),
    blocks: new Map(blocks.map((b) => [b.id, b])),
    conns: new Map(),
    comments: empty ? new Map() : data.COMMENTS,
    cities: new Map([[data.CITY.id, { id: data.CITY.id, name: data.CITY.name, members: new Set(data.RESIDENTS), coordinators: new Set() }]]),
    events: new Map(data.EVENTS.map((e) => [e.id, e])),
  };
}

/** The api 档案馆 hands its view, over the made-up world; who may do what is as data.ts says. */
function apiOf(shape: Shape): ArchiveApi {
  const w = world(shape);
  const may = (b: ArcBlock | undefined) => (b ? data.MAY[b.id] : undefined);
  const dests = (_w: ArcWorld, keep = ""): ArcDest[] =>
    [...w.chans.values()]
      .filter((c) => data.MAY_CHAN[c.id]?.add || c.id === keep)
      .map((c) => ({
        id: c.id,
        kind: c.kind === "event" ? ("event" as const) : ("topic" as const),
        title: c.title,
        ...(c.ev ? { start: c.ev.start, tz: c.ev.tz } : {}),
        files: !!data.MAY_CHAN[c.id]?.file,
      }));
  return {
    me: shape.me ?? data.ME,
    pref: shape.pref ?? {},
    setPref: () => {},
    world: () => w,
    here: () => ({ id: data.CITY.id, name: data.CITY.name, member: true, steward: false }),
    load: () => {},
    watch: () => () => {},
    canAdd: (c) => !!data.MAY_CHAN[c.id]?.add,
    canAddSome: () => true,
    canTalk: (_w, b) => !!may(b)?.talk,
    seen: (_w, b) => !!may(b)?.see,
    canMark: (_w, b, what = "open") => !!may(b)?.[what],
    canShare: (_w, b) => !!may(b)?.share,
    canFile: (chan) => !!data.MAY_CHAN[chan]?.file,
    localOnly: () => false,
    dests,
    have: () => [],
    people: () => [...data.RESIDENTS],
    peopleOf: () => [...data.RESIDENTS],
    aiPolicy: () => ({ on: false, vision: false }),
    tidyOn: () => false,
    tapeOf: (take) => (take === data.TAPE.id ? data.TAPE : null),
    decksOf: () => [],
    flipFor: () => null,
    versionsOf: () => [],
    canDeck: () => false,
    newChannel: async () => data.TOPIC,
    addItem: async () => "9".repeat(64),
    connect: async () => {},
    edit: async () => {},
    setStatus: async () => {},
    comment: async () => {},
    mark: async () => {},
    fillCard: async () => {},
    canCard: () => false,
    card: async () => null,
    readFile: async () => undefined,
    design: async () => ({}),
    saveFlip: async () => {},
  };
}

/** The sheets made of HTML opened while drawing: the box each was opened in, as it holds it once its mount has run. */
const sheets: HTMLElement[] = [];

function osOf(): ViewOs {
  const city = {
    id: data.CITY.id,
    name: data.CITY.name,
    member: true,
    steward: false,
    members: new Set(data.RESIDENTS),
  } as unknown as OsCity;
  return standInOs({
    app: "archive",
    me: () => ({ id: data.ME, name: data.NAMES[data.ME] ?? "" }),
    name: (did) => data.nameOf(did),
    title: () => "档案馆",
    file: async (cid) => ({ url: `blob:${cid}`, release: () => {} }),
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
    city: { now: () => city, ready: () => true, get: () => city, list: () => [city] },
  });
}

async function page(sub: string, shape: Shape = {}, then?: (box: HTMLElement) => void | Promise<void>): Promise<HTMLElement> {
  const Page = (await views.archive?.load()) as unknown as (props: object) => null;
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root?.render(createElement(Page, { os: osOf(), api: apiOf(shape), sub, renderSlot: () => null })));
  // The pictures come from os.file, a little later.
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  return box;
}

async function materials(sub: string, shape: Shape = {}): Promise<HTMLElement> {
  const Materials = (await views["archive.materials"]?.load()) as unknown as (props: object) => null;
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root?.render(createElement(Materials, { os: osOf(), api: apiOf(shape), sub, renderSlot: () => null })));
  await settle();
  return box;
}

/** Lets what the page does a little later (a redraw on a change, os.file, a module loaded) be done. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
};
const click = (box: ParentNode, selector: string): void => (box.querySelector(selector) as HTMLElement).click();
const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const pageHtml = (box: HTMLElement): string => lines(box.innerHTML);
const lastSheet = (): string => lines((sheets[sheets.length - 1] as HTMLElement).innerHTML);
const addSheet = (): string => lines((document.querySelector(".ui-sheet") as HTMLElement).outerHTML);

const ev = `c/${data.EVENT}`;
const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  home: async () => pageHtml(await page("")),
  "home-empty": async () => pageHtml(await page("", { empty: true })),
  "home-search": async () => pageHtml(await page("", {}, (box) => type(box.querySelector(".ar-search input") as HTMLInputElement, "身份"))),
  event: async () => pageHtml(await page(ev)),
  "event-picking": async () =>
    pageHtml(
      await page(ev, {}, async (box) => {
        click(box, ".ar-ev-act button[aria-pressed]");
        await act(async () => {});
        click(box, `button.ar-pick[data-block="${data.PHOTO}"]`);
      }),
    ),
  topic: async () => pageHtml(await page(`c/${data.TOPIC}`)),
  "topic-other": async () => pageHtml(await page(`c/${data.TOPIC}`, { me: data.ADA })),
  "event-gone": async () => pageHtml(await page(`c/${"9".repeat(64)}`)),
  "block-text": async () => pageHtml(await page(`${ev}/b/${data.TEXT}`)),
  "block-link": async () => pageHtml(await page(`${ev}/b/${data.LINK}`)),
  "block-photo": async () => pageHtml(await page(`b/${data.PHOTO}`)),
  "block-doc": async () => pageHtml(await page(`${ev}/b/${data.DOC}`)),
  "block-audio": async () => pageHtml(await page(`${ev}/b/${data.AUDIO}`)),
  "block-minutes": async () => pageHtml(await page(`${ev}/b/${data.MINUTES}`)),
  "block-private": async () => pageHtml(await page(`c/${data.TOPIC}/b/${data.NOTE}`)),
  "block-kept": async () => pageHtml(await page(`c/${data.TOPIC}/b/${data.KEPT}`)),
  "block-gone": async () => pageHtml(await page(`b/${"9".repeat(64)}`)),
  person: async () => pageHtml(await page(`u/${data.ME}`)),
  "person-blocks": async () => pageHtml(await page(`u/${data.ADA}`, { pref: { person: "blocks" } })),
  materials: async () => pageHtml(await materials(data.EVENTS[0]?.ref ?? "")),
  "materials-none": async () => pageHtml(await materials(data.EVENTS[1]?.ref ?? "")),
  "add-sheet": async () => {
    await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"));
    return addSheet();
  },
  "add-sheet-tray": async () => {
    await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"));
    await act(async () => {
      const input = document.querySelector(".aa-in") as HTMLTextAreaElement;
      type(input, "开幕夜的流程");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    return addSheet();
  },
  "channel-sheet": async () => {
    await page(`u/${data.ME}`, {}, (box) => click(box, ".ar-new"));
    return lastSheet();
  },
  "connect-sheet": async () => {
    await page(`${ev}/b/${data.LINK}`, {}, (box) => click(box, ".ar-btns .btn"));
    return lastSheet();
  },
  "drop-sheet": async () => {
    await page(`${ev}/b/${data.TEXT}`, {}, (box) => click(box, ".ar-drop"));
    return lastSheet();
  },
  "minutes-sheet": async () => {
    await page(ev, {}, async (box) => {
      click(box, ".ar-ev-act button[aria-pressed]");
      await act(async () => {});
      click(box, `button.ar-pick[data-block="${data.TEXT}"]`);
      await act(async () => {});
      click(box, ".ar-selbar .ar-selgo:nth-of-type(2)");
    });
    return lastSheet();
  },
  "poster-sheet": async () => {
    await page(ev, {}, async (box) => {
      click(box, ".ar-ev-act button[aria-pressed]");
      await act(async () => {});
      click(box, `button.ar-pick[data-block="${data.PHOTO}"]`);
      await act(async () => {});
      click(box, `button.ar-pick[data-block="${data.LINK}"]`);
      await act(async () => {});
      click(box, ".ar-selbar .ar-selgo");
    });
    await settle();
    return lastSheet();
  },
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`档案馆's screen ${name}`, async () => {
    sheets.length = 0;
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
