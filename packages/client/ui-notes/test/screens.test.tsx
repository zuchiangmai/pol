// @vitest-environment happy-dom
//
// Each screen of this row as the pages drawn by hand draw it, under the
// made-up data in screens/data.ts: 日志 with notes, with none, and with a
// note the city refused; an address nothing answers to; one of V0.2's; and
// one of V0.2's apps that is not here, while it may still come and once it
// will not. Kept before the pages are rewritten after DeepSeek Harness, so the
// rewrite is held to the same screens.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RecordClient } from "@pol/device";
import type { Page } from "@pol/ui/dom-page";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

const drawn = vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  return new Map<string, (page: Page) => void | Promise<void>>();
});

vi.mock("@pol/ui/dom-page", () => ({
  domPage: (_ctx: unknown, options: { key: string; draw: (page: Page) => void | Promise<void> }) => {
    drawn.set(options.key, options.draw);
    return { again: () => {} };
  },
}));

const { apply } = await import("../src/index.ts");
const { pageOf } = await import("@pol/ui-city/chrome");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** The word beside the city's mark and the line under the bar, as the city's status draws them with nothing to say. */
const status = {
  word: () => Object.assign(document.createElement("span"), { className: "city-word", hidden: true }),
  line: () => Object.assign(document.createElement("p"), { className: "city-line", hidden: true }),
  open: () => {},
  refresh: () => {},
};

interface Shape {
  readonly notes?: readonly data.Made[];
  readonly at?: Partial<PanelInfo>;
  /** Whether the V0.2 app may still come by itself. */
  readonly coming?: boolean;
}

const header = (n: data.Made) => ({ type: "pol/note", by: data.ME, to: data.CITY, key: n.key, at: String(n.at) });

/** The row started on a stand-in shell, and the page under `key` drawn into a box. */
async function screen(key: string, shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> {
  vi.useFakeTimers({ now: data.NOW, toFake: ["Date"] });
  drawn.clear();
  const notes = shape.notes ?? [];
  const store = {
    query: async () =>
      notes
        .filter((n) => !n.unkept)
        .map((n) => ({ header: header(n), body: n.text === undefined ? {} : { text: n.text }, pending: n.pending })),
    refused: () => notes.filter((n) => n.unkept).map((n) => ({ entry: { header: header(n), text: n.text } })),
    bodyOf: async (entry: { text?: string }) => (entry.text === undefined ? {} : { text: entry.text }),
    write: async () => {
      throw new Error(data.REFUSED);
    },
    watch: () => () => {},
  } as unknown as RecordClient;
  const info = { path: "/", missing: { kind: "none" }, from: undefined, ...shape.at } as PanelInfo;
  const env = {
    backTitle: () => "返回桌面",
    back: () => {},
    cityName: () => data.CITY_NAME,
    citySigil: () => document.createElement("b"),
    status,
  };
  const ctx = {
    layout: { page: () => () => {}, go: () => {}, panelInfo: { getSnapshot: () => info } },
    uiCity: { did: data.CITY, page: (title: string, art: "stele", ...children: Node[]) => pageOf(env, title, art, ...children) },
    uiIdentity: { load: async () => ({ did: data.ME }) },
    get: (name: string) => (name === "store" ? store : name === "apps" ? { list: () => [] } : undefined),
    on: () => () => {},
  };
  // Only a city default may still come by itself: one on a device that has taken none of the city's defaults yet.
  if (shape.coming === false)
    ctx.get = (name: string) => (name === "store" ? store : name === "apps" ? { list: () => [{ byDefault: true }] } : undefined);
  apply(ctx as unknown as Context);
  const box = document.createElement("div");
  document.body.append(box);
  const page: Page = {
    live: true,
    show: (...children) => box.replaceChildren(...children.filter((c): c is Node => Boolean(c))),
    hold: () => {},
    again: () => {},
  };
  await drawn.get(key)?.(page);
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (then) await then(box);
  return lines(box.innerHTML);
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  notes: () => screen("shell.notes", { notes: data.NOTES }),
  "notes-empty": () => screen("shell.notes", {}),
  "notes-refused": () =>
    screen("shell.notes", { notes: data.NOTES }, async (box) => {
      const area = box.querySelector("textarea") as HTMLTextAreaElement;
      area.value = "城不收";
      area.dispatchEvent(new Event("input"));
      (box.querySelector(".acts button") as HTMLButtonElement).click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      area.value = "";
    }),
  missing: () => screen("shell.missing", { at: { path: data.NOWHERE, missing: { kind: "none" } } }),
  gone: () => screen("shell.missing", { at: { path: "/invite/abc", missing: { kind: "gone" } } }),
  "app-opening": () => screen("shell.missing", { at: { path: `/${data.APP.name}`, missing: { kind: "app", ...data.APP } }, coming: true }),
  "app-missing": () => screen("shell.missing", { at: { path: `/${data.APP.name}`, missing: { kind: "app", ...data.APP } }, coming: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the screen ${name} is as kept`, async () => {
    const file = join(import.meta.dirname, "screens", `${name}.html`);
    const html = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
