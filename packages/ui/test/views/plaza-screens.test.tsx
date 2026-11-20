// @vitest-environment happy-dom
//
// 广场's screens as V0.2's wall draws them, under the made-up data in
// market/plaza/test/screens/data.ts: the HTML of each is kept in that folder
// in the form html.ts says (SCREENS=write writes it), so that the page
// rewritten after DeepSeek Harness can be held to the same HTML.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Band, PlazaApi, PlazaState, Soon } from "@pol/app-kit/views/plaza";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/plaza/test/screens/data.ts";
import { kept } from "../../../../market/plaza/test/screens/html.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PlazaView } = await import("../../src/views/plaza/view.tsx");

const DIR = join(import.meta.dirname, "../../../../market/plaza/test/screens");
const HOUR = 3_600_000;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let width: PropertyDescriptor | undefined;
beforeEach(() => {
  vi.setSystemTime(data.NOW);
  width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
});
afterEach(() => {
  vi.useRealTimers();
  if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

/** Where an event stands at `now`, as the app said it (V0.2's phase). */
function phaseOf(e: data.Ev, now: number): string {
  if (e.state === "cancelled") return "cancelled";
  if (e.state === "ended") return "ended";
  if (e.state === "live") return now > e.end + 12 * HOUR ? "past" : "live";
  if (now > e.end) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}

interface Shape {
  /** How wide the page is. */
  readonly width?: number;
  readonly city?: boolean;
  readonly ready?: boolean;
  readonly empty?: boolean;
  /** A curator or a coordinator: they choose what is presented. */
  readonly mine?: boolean;
  /** A coordinator: they also have the city's residents. */
  readonly coordinator?: boolean;
  readonly sub?: string;
}

function stateOf({ city = true, empty = false, mine = false }: Shape): PlazaState {
  const soon: Soon[] = data.COMING.filter((e) => e.end >= data.NOW && e.start <= data.NOW + 21 * 24 * HOUR).map((e) => ({
    id: e.id,
    title: e.title,
    start: e.start,
    tz: e.tz,
    place: e.place,
    phase: phaseOf(e, data.NOW),
    href: e.href,
  }));
  const bands: Band[] = data.BANDS.map((b) => ({
    id: b.id,
    title: b.title,
    start: b.start,
    end: b.end,
    tz: b.tz,
    place: b.place,
    phase: phaseOf(b, data.NOW),
    count: b.count,
    mats: b.mats.map((m) => ({ ...m, done: false })),
    href: b.href,
  }));
  return {
    city: city ? data.CITY : null,
    soon: empty ? [] : soon,
    bands: empty ? [] : bands,
    marks: new Map(empty ? [] : data.BANDS.map((b) => [b.id, b.shown])),
    mine,
  };
}

async function screen(shape: Shape): Promise<string> {
  const w = shape.width ?? data.WIDE;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => w });
  const state = stateOf(shape);
  const api: PlazaApi = {
    me: data.ME,
    view: () => state,
    show: async () => true,
    open: () => () => undefined,
    watch: () => () => undefined,
  };
  const os = standInOs({
    app: "plaza",
    title: () => "广场",
    me: () => ({ id: data.ME, name: "" }),
    file: async (cid) => ({ url: data.fileUrl(cid), release: () => {} }),
    city: { ready: () => shape.ready ?? true, can: (what) => (shape.coordinator ?? false) && what === "manage" },
  });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<PlazaView os={os} api={api} sub={shape.sub ?? ""} />));
  await settle();
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  wide: () => screen({}),
  phone: () => screen({ width: data.PHONE }),
  unmeasured: () => screen({ width: 0 }),
  curator: () => screen({ mine: true }),
  coordinator: () => screen({ mine: true, coordinator: true }),
  pick: () => screen({ mine: true, sub: "pick" }),
  "pick-empty": () => screen({ mine: true, sub: "pick", empty: true }),
  empty: () => screen({ empty: true }),
  "no-city": () => screen({ city: false, empty: true }),
  reading: () => screen({ city: false, empty: true, ready: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`广场's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
