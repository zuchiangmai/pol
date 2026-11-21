// @vitest-environment happy-dom
//
// The desktop draws each screen as kept in screens/, under the made-up data in
// screens/data.ts: its interface plugin on dsh's renderer under the layout's
// frame, the apps and the city as the kernel's services would hold them, the
// standard kit's me, apps, link and tiles as sources. The city's button is
// ui-city's Component Factory, drawn by the city's row the layout's frame
// starts. The card about the recovery key is ui-identity's, over the page, and
// not the desktop's any more. A change to how a screen looks shows here, and
// its kept HTML is changed with it, on purpose.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type Source } from "@pol/app-kit";
import { ViewService } from "@pol/device";
import type { AppEntry, LinkNow, TileNow } from "@pol/ui";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { framed } from "@pol/ui-layout/testing";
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
  /** The person on this device; none with no identity here. */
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
  // The standard kit's me, apps, link and tiles, as the React layer would give them.
  const tiles = new Map<string, Source<TileNow | undefined>>();
  root.slots.provideRoot({
    hooks: {
      me: cell({ did }),
      apps: cell<readonly AppEntry[]>(apps.map(({ id, name, title, publisher, enabled }) => ({ id, name, title, publisher, enabled }))),
      link: cell<LinkNow>("up"),
    },
    keyedHooks: {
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
  // ui-identity's row, whose 登录 the visitor's desktop leads to: only what the desktop asks of it.
  root.provide("uiIdentity");
  root.set("uiIdentity", { openMe: () => {}, login: () => {} });
  await root.plugin(desk);
  root.layout.go("/");
  const page = (): HTMLElement | null => frame.box.querySelector('.pol-page > [data-slot="main"]');
  await vi.waitFor(() => expect(page()?.querySelector("#desk .grid")).not.toBeNull(), { timeout: 5000 });
  return lines((page() as HTMLElement).innerHTML);
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  // A coordinator who lives here: every tile, the counts and dots.
  desk: () => screen({}),
  // Someone with an identity who does not live here: 参观 beside the city, no tile for the people who run it.
  visiting: () => screen({ resident: false, roles: [] }),
  // Nothing installed: the passport and 添加应用.
  "no-apps": () => screen({ apps: [] }),
  // What apps published by others draw into home.apps, under the tiles.
  widgets: () => screen({ apps: data.APPS.slice(0, 1), widgets: true }),
  // No identity here: the visitor's desktop, with 登录 at the top's end.
  visitor: () => screen({ me: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the desktop's screen ${name} is as kept`, async () => {
    expect(await draw()).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}
