// @vitest-environment happy-dom
//
// 护照's booklet as the view that came with pol draws it, under the made-up
// data in packages/app-passport/test/screens/data.ts: the HTML of each screen
// is kept in that folder (SCREENS=write writes it), so that the booklet
// rewritten after DeepSeek Harness can be held to the same HTML. A phone's
// width and a wide screen, a guest, a booklet with no city, a city visited;
// and the three things laid over it: the code 出示 shows, the 扫码 sheet and
// the person met.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Met, PassportApi, Took, VisaPage } from "@pol/app-kit/views/passport";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../app-passport/test/screens/data.ts";
import type { ViewOs } from "../../src/os.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PassportView } = await import("../../src/views/passport/view.tsx");

const DIR = join(import.meta.dirname, "../../../app-passport/test/screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape {
  readonly cities?: readonly VisaPage[];
  readonly guest?: boolean;
  readonly name?: string;
  readonly took?: Took;
}

function api({ cities = data.CITIES, guest = false, name = data.HOLDER.name, took }: Shape): PassportApi {
  return {
    holder: () => (guest ? { did: undefined, name: "" } : { did: data.HOLDER.did, name }),
    pages: () => cities,
    now: () => cities.filter((p) => p.kind === "past").length,
    turnTo: () => undefined,
    redoMs: 30_000,
    code: async () => data.CODE,
    claim: async () => {},
    ask: async () => {},
    take: async () => took ?? { kind: "no", why: "此码无效" },
    reload: async () => {},
    watch: () => () => {},
  };
}

interface Drawn {
  readonly box: HTMLElement;
  /** The sheets the view opened through `os.sheet`: their HTML, and what it does once it is on the page. */
  readonly sheets: { readonly html: string; readonly mount: (el: HTMLElement, close: () => void) => unknown }[];
  readonly unmount: () => void;
}

/** Draws the booklet over `shape`, on a wide screen when `wide`. happy-dom lays nothing out: the view's box is told how wide it is. */
async function draw(shape: Shape, wide = false): Promise<Drawn> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const sheets: Drawn["sheets"][number][] = [];
  const os = {
    sheet: (html: string, mount: Drawn["sheets"][number]["mount"]) => {
      sheets.push({ html, mount });
      return () => {};
    },
    toast: () => {},
    city: { now: () => null },
  } as unknown as ViewOs;
  if (wide) Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1440 });
  try {
    await act(async () => root.render(<PassportView os={os} api={api(shape)} sub="" renderSlot={() => null} />));
  } finally {
    if (wide) Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  }
  return { box, sheets, unmount: () => act(() => root.unmount()) };
}

/** The HTML of the whole booklet over `shape`. */
async function booklet(shape: Shape, wide = false): Promise<string> {
  const { box, unmount } = await draw(shape, wide);
  const html = lines(box.innerHTML);
  unmount();
  return html;
}

/** The flat front of each leaf (a phone's width: one page a leaf). */
const fronts = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>(".pf-leaf > .pf-ff > .pf-face")];

/** Presses 出示 on the page at `index` among the leaves' fronts, and answers the sheet laid over the booklet. */
async function code(index: number): Promise<string> {
  const { box, unmount } = await draw({});
  await act(async () => fronts(box)[index]?.querySelector("button")?.click());
  await vi.waitFor(() => expect(box.querySelector(".pf-qr svg")).not.toBeNull());
  const html = lines(box.querySelector(".pf-sheet")?.outerHTML ?? "");
  unmount();
  return html;
}

/** Presses 扫码 in the bar, and answers the sheet's HTML. */
async function scan(): Promise<string> {
  const { box, sheets, unmount } = await draw({});
  await act(async () => (box.querySelector(".pf-hd button") as HTMLElement).click());
  unmount();
  return lines(sheets[0]?.html ?? "");
}

/** A code scanned that is a person's: the person met, laid over the booklet. */
async function met(seen: Met): Promise<string> {
  const { box, sheets, unmount } = await draw({ took: { kind: "met", met: seen } });
  await act(async () => (box.querySelector(".pf-hd button") as HTMLElement).click());
  const sheet = sheets[0];
  if (!sheet) throw new Error("no 扫码 sheet");
  const el = document.createElement("div");
  el.innerHTML = sheet.html;
  document.body.append(el);
  const stop = sheet.mount(el, () => {});
  (el.querySelector("input") as HTMLInputElement).value = "pol:someone";
  await act(async () => (el.querySelector("[data-ok]") as HTMLElement).click());
  await vi.waitFor(() => expect(box.querySelector(".pf-met")).not.toBeNull());
  const html = lines(box.querySelector(".pf-sheet.pf-met")?.outerHTML ?? "");
  if (typeof stop === "function") stop();
  unmount();
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  booklet: () => booklet({}),
  guest: () => booklet({ guest: true, cities: data.GUEST }),
  empty: () => booklet({ cities: [], name: "" }),
  visiting: () => booklet({ cities: data.VISITING }),
  wide: () => booklet({}, true),
  "wide-one": () => booklet({ cities: [data.CITIES[1] as VisaPage] }, true),
  "code-sheet": () => code(3),
  "code-sheet-holder": () => code(1),
  "scan-sheet": () => scan(),
  "met-sheet": () => met({ ...data.MET, at: Date.now() }),
  "met-sheet-old": () =>
    met({
      who: data.MET_OLD.who,
      name: data.MET_OLD.name,
      city: data.MET_OLD.city,
      cityName: data.MET_OLD.cityName,
      standing: "unknown",
      at: Date.now() - data.MET_OLD.ago,
    }),
};

for (const [name, drawScreen] of Object.entries(SCREENS)) {
  test(`护照's screen ${name}`, async () => {
    const html = await drawScreen();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
