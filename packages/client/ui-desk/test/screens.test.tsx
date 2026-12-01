// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type Source } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import type { AppEntry, LinkNow, TileNow } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as desk from "../src/client/index.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

interface Shape {
  readonly me?: boolean;
  readonly apps?: readonly data.DeskApp[];
  readonly resident?: boolean;
  readonly roles?: readonly string[];
  readonly widgets?: boolean;
}

async function screen({ me = true, apps = data.APPS, resident = true, roles = ["coordinator"], widgets = false }: Shape) {
  const did = me ? data.ME : undefined;
  root = new Context();
  await root.plugin(ViewService, { open: ["home.apps"] });
  await root.plugin(renderer);
  await root.plugin(locale);
  root.provide("apps");
  root.set("apps", { list: () => apps, installed: (id: string) => apps.find((a) => a.id === id) });
  root.provide("keys");
  root.set("keys", { did: () => did });
  root.provide("city");
  root.set("city", { now: () => ({ did: data.CITY, loaded: true, me: did, resident: me && resident, roles: me ? roles : [] }) });
  const tiles = new Map<string, Source<TileNow | undefined>>();
  root.slots.provideRoot({
    hooks: {
      me: cell({ did }),
      apps: cell<readonly AppEntry[]>(apps.map(({ id, name, title, publisher, enabled }) => ({ id, name, title, publisher, enabled }))),
      link: cell<LinkNow>("up"),
    },
    keyedHooks: {
      avatar: () => cell(undefined),
      file: () => cell(undefined),
      tile: (name: string) => {
        if (!tiles.has(name)) tiles.set(name, cell(data.SIGNALS.get(name)));
        return tiles.get(name);
      },
    },
  });
  const frame = await framed(root, { city: data.CITY, label: data.CITY_NAME });
  if (widgets) {
    for (const widget of data.WIDGETS) {
      await root.plugin({
        name: widget.plugin,
        inject: ["views"],
        apply: (c: Context) => void c.views.register("home.apps", () => widget.tree),
      });
    }
  }
  root.provide("uiIdentity");
  root.set("uiIdentity", { openMe: () => {}, login: () => {} });
  await root.plugin(desk);
  root.layout.go("/");
  const page = (): HTMLElement | null => frame.box.querySelector('.pol-page > [data-slot="main"]');
  await vi.waitFor(() => expect(page()?.querySelector("#desk .grid")).not.toBeNull(), { timeout: 5000 });
  return lines((page() as HTMLElement).innerHTML);
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  desk: () => screen({}),
  visiting: () => screen({ resident: false, roles: [] }),
  "no-apps": () => screen({ apps: [] }),
  widgets: () => screen({ apps: data.APPS.slice(0, 1), widgets: true }),
  visitor: () => screen({ me: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the desktop's screen ${name} is as kept`, async () => {
    expect(await draw()).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}
