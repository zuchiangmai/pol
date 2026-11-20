// @vitest-environment happy-dom
//
// The workshop's screens as kept in screens/, each drawn under the made-up
// data in screens/data.ts (read through the stand-in ctx of screens/fake.ts):
// a change to how a screen looks shows here, and its kept HTML is changed
// with it, on purpose.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CityAppsApi } from "@pol/app-kit/views/city-apps";
import { renderView, type View } from "@pol/device";
import { act, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";
import { type Fake, fake, type Shape } from "./screens/fake.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

vi.mock("@pol/device", async (importOriginal) => {
  const real = await importOriginal<typeof import("@pol/device")>();
  return {
    ...real,
    readCity: async (store: { town(did: string): unknown }, did: string) => store.town(did),
    marketOf: (_city: string, records: { market: unknown }) => records.market,
  };
});
vi.mock("@pol/app-kit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@pol/app-kit")>();
  return { ...real, readSite: async (store: { site(did: string): unknown }, _city: string, did: string) => store.site(did) };
});

const workshop = await import("../src/index.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** Lets the reads the page started finish. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

interface Page {
  readonly box: HTMLElement;
  readonly fake: Fake;
  /** Draws the page again at the same address. */
  draw(): void;
  click(selector: string, has?: string): void;
  type(selector: string, text: string): void;
}

async function open(shape: Shape, path: string): Promise<Page> {
  const f = fake(shape);
  workshop.apply(f.ctx, f.config);
  const box = document.createElement("div");
  document.body.append(box);
  const page: Page = {
    box,
    fake: f,
    draw() {
      const draw = f.drawn.get("workshop.page");
      const view = draw?.({ path, from: undefined, go: () => {}, back: () => {} }) as View;
      box.replaceChildren(renderView(view, document, (err) => console.error(err)));
    },
    click(selector, has = "") {
      const el = [...box.querySelectorAll<HTMLElement>(selector)].find((e) => (e.textContent ?? "").includes(has));
      if (!el) throw new Error(`nothing at ${selector} with ${has}: ${box.innerHTML}`);
      el.click();
      page.draw();
    },
    type(selector, text) {
      const el = box.querySelector<HTMLInputElement>(selector);
      if (!el) throw new Error(`no field at ${selector}`);
      el.value = text;
      el.dispatchEvent(new Event("input"));
      page.draw();
    },
  };
  // Drawn, read, drawn again: the names on residents' cards are read once a page asks for them.
  for (let i = 0; i < 3; i++) {
    page.draw();
    await settle();
  }
  page.draw();
  return page;
}

async function screen(shape: Shape, path: string, then?: (page: Page) => Promise<void> | void): Promise<string> {
  const page = await open(shape, path);
  if (then) {
    await then(page);
    await settle();
    page.draw();
  }
  const html = lines(page.box.innerHTML);
  page.fake.dispose();
  return html;
}

/** 大使馆's 本城的应用, the list the workshop puts into embassy.apps. */
async function cityApps(shape: Shape): Promise<string> {
  const page = await open(shape, "");
  const { views } = await import("../../ui/src/views/city-apps/index.ts");
  const List = (await views["city-apps.list"]?.load()) as unknown as FunctionComponent<{ api: CityAppsApi }>;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<List api={page.fake.shown.get("city-apps.list") as CityAppsApi} />));
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  page.fake.dispose();
  return html;
}

const aide = `app/${data.AIDE.id}`;

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  browse: () => screen({}, ""),
  "browse-empty": () => screen({ market: data.EMPTY_MARKET, apps: [] }, ""),
  "browse-not-found": () => screen({}, "", (p) => p.type(".search input", "没有这个")),
  "browse-reading": () => screen({ loading: true }, ""),
  "browse-error": () => screen({ error: "读不到本城的应用" }, ""),
  "browse-coordinator": () => screen({ coordinator: true }, ""),
  "no-city": () => screen({ city: "" }, ""),
  switcher: () => screen({}, "", (p) => p.click(".bar .acts .btn", data.LABEL)),
  visiting: () =>
    screen({}, "", async (p) => {
      p.click(".bar .acts .btn", data.LABEL);
      p.type(".pop .field input", data.OTHER);
      p.click(".pop .btn", "前往");
      await settle();
    }),
  app: () => screen({}, aide),
  "app-not-installed": () => screen({ apps: data.APPS.filter((a) => a.id !== data.NOTES.id) }, `app/${data.NOTES.id}`),
  "app-cannot": () => screen({}, `app/${data.MINUTES.id}`),
  "app-grants": () => screen({}, `app/${data.MEMO_APP.id}`),
  "app-grants-open": () => screen({}, `app/${data.MEMO_APP.id}`, (p) => p.click(".r.sum")),
  "app-coordinator": () => screen({ coordinator: true }, `app/${data.MEMO_APP.id}`),
  "app-shipped": () => screen({}, "events"),
  "app-for-coordinators": () => screen({ coordinator: true }, `app/${data.EMBASSY.id}`),
  nowhere: () => screen({}, "app/nothing"),
  "nowhere-reading": () => screen({ loading: true }, "app/nothing"),
  installed: () => screen({}, "installed"),
  "installed-system": () => screen({}, "installed", (p) => p.click(".item.fold")),
  "installed-empty": () => screen({ apps: [] }, "installed"),
  part: () => screen({}, "installed/app-workshop"),
  "part-stopped": () => screen({}, "installed/upgrade"),
  "city-apps": () => cityApps({}),
  "city-apps-coordinator": () => cityApps({ coordinator: true }),
  "city-apps-empty": () => cityApps({ market: data.EMPTY_MARKET }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the workshop's screen ${name} is as kept`, async () => {
    const file = join(import.meta.dirname, "screens", `${name}.html`);
    const html = await draw();
    if (!existsSync(file)) writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
