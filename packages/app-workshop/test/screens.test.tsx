// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { PanelInfo } from "@pol/ui-layout";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkshopModel } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { type Fake, fake, type Shape } from "./screens/fake.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

vi.mock("@pol/contract/city", async (importOriginal) => {
  const real = await importOriginal<typeof import("@pol/contract/city")>();
  return {
    ...real,
    readCity: async (store: { town(did: string): unknown }, did: string) => store.town(did),
    readCityLocal: async (store: { town(did: string): unknown }, did: string) => store.town(did),
  };
});
vi.mock("@pol/contract/market", async (importOriginal) => {
  const real = await importOriginal<typeof import("@pol/contract/market")>();
  return {
    ...real,
    marketOf: (_city: string, records: { market: unknown }) => records.market,
  };
});
vi.mock("@pol/app-kit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@pol/app-kit")>();
  return { ...real, readSite: async (store: { site(did: string): unknown }, _city: string, did: string) => store.site(did) };
});

const { workshopOf } = await import("../src/workshop.ts");
const { WorkshopPage } = await import("../src/client/page.tsx");
const { CityApps } = await import("../src/client/city-apps.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const at = (path: string): PanelInfo => ({
  activePanelId: "workshop",
  app: null,
  rest: path,
  missing: null,
  path: path === "" ? "/workshop" : `/workshop/${path}`,
  search: "",
  hash: "",
  from: undefined,
  move: 1,
  moved: false,
  y: 0,
});

interface Page {
  readonly box: HTMLElement;
  readonly fake: Fake;
  readonly model: WorkshopModel;
  close(): void;
  click(selector: string, has?: string): Promise<void>;
  type(selector: string, text: string): Promise<void>;
}

const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

async function open(shape: Shape, path: string, draw: (model: WorkshopModel) => ReactNode = page(path)): Promise<Page> {
  const f = fake(shape);
  const model = workshopOf(f.ctx, f.config);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(draw(model)));
  await act(async () => {
    void model.open();
    await settle();
  });
  const p: Page = {
    box,
    fake: f,
    model,
    close() {
      act(() => root.unmount());
      f.dispose();
    },
    async click(selector, has = "") {
      const el = [...document.body.querySelectorAll<HTMLElement>(selector)].find((e) => (e.textContent ?? "").includes(has));
      if (!el) throw new Error(`nothing at ${selector} with ${has}: ${document.body.innerHTML}`);
      await act(async () => {
        el.click();
        await settle();
      });
    },
    async type(selector, text) {
      const el = document.body.querySelector<HTMLInputElement>(selector);
      if (!el) throw new Error(`no field at ${selector}`);
      await act(async () => {
        setValue?.call(el, text);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
  };
  return p;
}

const page =
  (path: string) =>
  (model: WorkshopModel): ReactNode => (
    <WorkshopPage
      {...standardKit()}
      sub=""
      useAt={hookOf(cell(at(path)))}
      useCities={hookOf(model.sources.cities)}
      useMarket={hookOf(model.sources.market)}
      useDevice={hookOf(model.sources.device)}
      say={domain}
      t={domain("pol-workshop")}
      move={() => {}}
      select={() => {}}
      useKeys={hookOf(cell({ n: 0, key: "" as const }))}
      visit={async (city) => {
        await model.commands.visit.run({ city });
      }}
      install={async (app) => {
        await model.commands.install.run({ app });
      }}
      uninstall={async (app) => {
        await model.commands.remove.run({ app });
      }}
      setEnabled={async (app, on) => {
        await (on ? model.commands.enable.run({ app }) : model.commands.disable.run({ app }));
      }}
      update={async (app) => {
        await model.commands.update.run({ app });
      }}
    />
  );

async function screen(shape: Shape, path: string, then?: (page: Page) => Promise<void> | void): Promise<string> {
  const p = await open(shape, path);
  if (then) {
    await then(p);
    await act(settle);
  }
  const over = [...document.body.children].filter((e) => e !== p.box).map((e) => e.outerHTML);
  const html = lines([p.box.innerHTML, ...over].join("").replace(/radix-_r_[0-9a-z]+_/g, "radix-id"));
  p.close();
  return html;
}

async function cityApps(shape: Shape): Promise<string> {
  const p = await open(shape, "", (model) => (
    <CityApps
      sub="apps"
      useCity={standardKit().useCity}
      useMarket={hookOf(model.sources.market)}
      say={domain}
      setDefault={async (app, on) => {
        await model.commands.setDefault.run({ app, on });
      }}
      setDesk={async (app, on) => {
        await model.commands.setDesk.run({ app, on });
      }}
      setDown={async (app, on) => {
        await model.commands.setDown.run({ app, on });
      }}
      t={domain("pol-embassy")}
    />
  ));
  const html = lines(p.box.innerHTML);
  p.close();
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
      await p.click(".bar .acts .btn", data.LABEL);
      await p.type(".pop .field input", data.OTHER);
      await p.click(".pop .btn", "前往");
    }),
  app: () => screen({}, aide),
  "app-not-installed": () => screen({ apps: data.APPS.filter((a) => a.id !== data.NOTES.id) }, `app/${data.NOTES.id}`),
  "app-cannot": () => screen({}, `app/${data.MINUTES.id}`),
  "app-grants": () => screen({}, `app/${data.MEMO_APP.id}`),
  "app-coordinator": () => screen({ coordinator: true }, `app/${data.MEMO_APP.id}`),
  "app-shipped": () => screen({}, "events"),
  "app-for-coordinators": () => screen({ coordinator: true }, `app/${data.EMBASSY.id}`),
  nowhere: () => screen({}, "app/nothing"),
  "nowhere-reading": () => screen({ loading: true }, "app/nothing"),
  installed: () => screen({}, "installed"),
  "installed-empty": () => screen({ apps: [] }, "installed"),
  system: () => screen({}, "system"),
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
    if (process.env.POL_KEEP_SCREENS === "1") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
