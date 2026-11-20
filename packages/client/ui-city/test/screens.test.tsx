// @vitest-environment happy-dom
//
// Each of the city's screens as its parts draw it, under the made-up data in
// screens/data.ts, read by the city's model from a made-up device: the word
// beside the city's mark, the line under a page's bar, the bar (city.bar),
// the desktop's city button (city.button), the city's sheet in each of its
// states, and a page still drawn by hand under V0.2's bar (chrome.ts, until
// the pages that use it are React). A change to how a screen looks shows
// here, and its kept HTML is changed with it, on purpose. The sheet is the
// parts library's Sheet: what Radix names it by (its ids) is left out.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import type { SyncStatus } from "@pol/device";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { h, pageOf, sigilOf, statusOf } from "../src/chrome.ts";
import { CityBar, CityButton } from "../src/client/bar.tsx";
import { Line, Word } from "../src/client/parts.tsx";
import { CitySheetView } from "../src/client/sheet.tsx";
import type { BarPicture, CitySheetUi } from "../src/model.ts";
import type { CityState } from "../src/state.ts";
import { type Device, device, draw, kit, markProps, modelOf, sheetProps, WORDS } from "./rig.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

const models: CityState[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(data.NOW);
});
afterEach(() => {
  for (const m of models.splice(0)) m.dispose();
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** The model over a made-up device; `quiet`: no other city has anything new. */
function model(over: Partial<Device> & { readonly quiet?: boolean } = {}): { model: CityState; device: Device } {
  const { quiet, ...rest } = over;
  const d = device(rest);
  if (quiet) d.places = d.places.map((p) => ({ ...p, fresh: false }));
  const m = modelOf(d);
  models.push(m);
  return { model: m, device: d };
}

/** The model once the device's status became `status` and records on their way had waited. */
function settled(status: SyncStatus, quiet = true): CityState {
  const { model: m, device: d } = model({ quiet });
  d.status = status;
  m.again();
  vi.advanceTimersByTime(1600);
  return m;
}

async function html(node: ReactNode, pick = (box: HTMLElement): Element => box.firstElementChild as Element): Promise<string> {
  const { box, off } = await draw(node);
  const out = lines(pick(box).outerHTML);
  off();
  return out;
}

const word = (status: SyncStatus, quiet = true): Promise<string> =>
  html(<Word word={settled(status, quiet).sources.mark.getSnapshot().word} words={WORDS} />);
const line = (status: SyncStatus): Promise<string> => html(<Line line={settled(status).sources.mark.getSnapshot().line} />);

function bar(title: string, picture: BarPicture, named: boolean, status: SyncStatus = data.UP): Promise<string> {
  const m = settled(status);
  const props = { ...kit(), ...markProps(m), title, picture, named } as unknown as Parameters<typeof CityBar>[0];
  return html(<CityBar {...props} />);
}

function desk(waits: boolean): Promise<string> {
  const { model: m, device: d } = model({ quiet: true, waits, status: data.DOWN });
  m.again();
  void d;
  const props = { ...kit(), ...markProps(m) } as unknown as Parameters<typeof CityButton>[0];
  return html(<CityButton {...props} />);
}

/** The sheet's HTML, with the ids Radix names its parts by left out. */
const sheetHtml = (): string =>
  lines((document.querySelector(".ui-sheet") as HTMLElement).outerHTML.replace(/ (id|aria-labelledby|aria-describedby)="[^"]*"/g, ""));

/** The sheet of `m` open, after `then`. */
async function sheet(m: CityState, then?: () => void | Promise<void>, typed = ""): Promise<string> {
  const store = cell<CitySheetUi>({ typed });
  const link = m.sources.mark.getSnapshot().word?.tone === "quiet" ? "down" : "up";
  const { off } = await draw(<CitySheetView {...sheetProps(m, store, link)} />);
  await act(async () => m.open());
  if (then) await act(async () => then());
  const out = sheetHtml();
  off();
  return out;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  "word-none": () => word(data.UP),
  "word-offline": () => word(data.DOWN),
  "word-sending": () => word(data.SENDING),
  "word-news": () => word(data.UP, false),
  "word-unregistered": () => word(data.UNREGISTERED),
  "line-none": () => line(data.UP),
  "line-first": () => line(data.FIRST),
  "line-sending": () => line(data.SENDING),
  "line-done": async () => {
    const { model: m, device: d } = model({ quiet: true, status: data.FIRST });
    d.status = data.UP;
    m.again();
    return html(<Line line={m.sources.mark.getSnapshot().line} />);
  },
  "line-offline": () => line(data.DOWN),
  "line-offline-never": () => line({ ...data.DOWN, syncedAt: undefined }),
  bar: () => bar("便条", { art: "tholos" }, true),
  "bar-unnamed": () => bar("工坊", { art: "stoa", ground: "kiln" }, false, data.DOWN),
  "bar-app": () => bar("布告栏", { app: { icon: "a-sheet", color: "clay" } }, false),
  page: async () => {
    const m = settled(data.FIRST);
    const status = statusOf(m.sources.mark, m.open, m.need, () => WORDS.os("有新消息"));
    const env = {
      backTitle: () => WORDS.os("返回桌面"),
      back: () => undefined,
      cityName: () => data.HERE.name,
      citySigil: (size: number) => sigilOf(data.HERE.did, size),
      status,
    };
    return lines(pageOf(env, "便条", "tholos", h("p", {}, "……")).outerHTML);
  },
  "desk-visitor": () => desk(false),
  "desk-waiting": () => desk(true),
  "sheet-visitor": () => sheet(model().model),
  "sheet-waiting": () => sheet(model({ waits: true, about: "" }).model),
  "sheet-coordinator": () =>
    sheet(model({ quiet: true, view: { me: data.ME, loaded: true, resident: true, roles: ["coordinator"] } }).model),
  "sheet-offline": () => sheet(model({ quiet: true, status: { ...data.DOWN, pending: 2 } }).model),
  "sheet-unregistered": () =>
    sheet(model({ quiet: true, view: { me: data.ME, loaded: true, resident: true, roles: [] }, status: data.UNREGISTERED }).model),
  "sheet-joining": () => {
    const { model: m } = model({ quiet: true, apply: () => new Promise<void>(() => undefined) });
    return sheet(m, () => void m.join());
  },
  "sheet-join-failed": () => {
    const { model: m } = model({
      quiet: true,
      apply: async () => {
        throw new Error("无法连接到本城。这一步需要联网。");
      },
    });
    return sheet(m, () => m.join());
  },
  "sheet-found": () => {
    const { model: m } = model({
      quiet: true,
      view: { me: data.ME, loaded: true, resident: true, roles: [] },
      search: async () => data.FOUND,
    });
    return sheet(
      m,
      async () => {
        m.look("zu");
        await vi.advanceTimersByTimeAsync(300);
      },
      "zu",
    );
  },
  "sheet-not-found": () => {
    const { model: m } = model({ quiet: true, view: { me: data.ME, loaded: true, resident: true, roles: [] }, search: async () => [] });
    return sheet(m, () => m.goTo("火星城"), "火星城");
  },
  "sheet-not-a-city": () => {
    const { model: m } = model({ quiet: true, view: { me: data.ME, loaded: true, resident: true, roles: [] } });
    return sheet(m, () => m.goTo("example.com"), "example.com");
  },
};

const kept = (name: string): string => join(import.meta.dirname, "screens", `${name}.html`);

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`the city's screen ${name} is as kept`, async () => {
    const out = await drawn();
    if (process.env.POL_SCREENS === "write") writeFileSync(kept(name), out);
    expect(out).toBe(readFileSync(kept(name), "utf8"));
  });
}
