// @vitest-environment happy-dom
//
// The desktop's screens as the page draws them today (by hand, through the
// shell's transitional DomPage), under the made-up data in screens/data.ts,
// kept in screens/ before the desktop is rewritten after DeepSeek Harness, so
// the rewrite can be held to the same HTML. What the desktop draws is kept:
// the box DomPage gives it holds nothing else.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ViewService } from "@pol/device";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

/** How the person stands in the city, as the city's chain would say it once read. */
const standing = vi.hoisted(() => ({ resident: true, roles: ["coordinator"] as string[] }));
vi.mock("@pol/device", async (original) => ({
  ...(await original<typeof import("@pol/device")>()),
  readCity: async (_store: unknown, did: string) => ({
    did,
    chain: [],
    terms: [],
    state: {
      residents: new Set(standing.resident ? [data.ME] : []),
      roles: new Map([[data.ME, new Set(standing.roles)]]),
    },
  }),
}));

const desk = await import("../src/index.ts");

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
  /** The recovery key is not saved yet: ui-identity's card stands under the desktop. */
  readonly card?: boolean;
  readonly widgets?: boolean;
}

async function screen({ me = true, apps = data.APPS, resident = true, roles = ["coordinator"], card = false, widgets = false }: Shape) {
  standing.resident = resident;
  standing.roles = [...roles];
  root = new Context();
  await root.plugin(ViewService, { open: ["home.apps"] });
  await root.plugin(renderer);
  await root.plugin(locale);
  root.provide("apps");
  root.set("apps", { list: () => apps });
  root.provide("store");
  root.set("store", {});
  root.provide("ui");
  root.set("ui", { signals: () => data.SIGNALS, onSignals: () => () => {} });
  const frame = await framed(root, { city: data.CITY, label: data.CITY_NAME });
  root.provide("uiIdentity");
  root.set("uiIdentity", {
    load: async () => (me ? { did: data.ME, secret: new Uint8Array(32) } : undefined),
    // No identity V0.2 left here: nobody is taken to the upgrade's page.
    toUpgrade: async () => false,
    meSheet: () => {},
    saveRemind: () => {
      if (!card) return undefined;
      const box = document.createElement("div");
      box.innerHTML = data.SAVE_CARD;
      return box.firstElementChild;
    },
  });
  if (widgets) {
    for (const widget of data.WIDGETS) {
      await root.plugin({
        name: widget.plugin,
        inject: ["views"],
        apply: (c: Context) => void c.views.register("home.apps", () => widget.tree),
      });
    }
  }
  await root.plugin(desk);
  frame.open("shell.home");
  const page = (): HTMLElement | null => frame.box.querySelector(".pol-page .dom-page");
  await vi.waitFor(() => expect(page()?.querySelector("#desk")).not.toBeNull(), { timeout: 5000 });
  // The tiles for the people who run the city wait for the city to be read.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return lines((page() as HTMLElement).innerHTML);
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  // A coordinator who lives here: every tile, the counts and dots, the card until the key is saved.
  desk: () => screen({ card: true }),
  // Someone with an identity who does not live here: 参观 beside the city, no tile for the people who run it.
  visiting: () => screen({ resident: false, roles: [] }),
  // Nothing installed: the passport and 添加应用.
  "no-apps": () => screen({ apps: [] }),
  // What apps published by others draw into home.apps, under the tiles.
  widgets: () => screen({ apps: data.APPS.slice(0, 1), widgets: true }),
  // No identity here: the visitor's desktop (the welcome over it is ui-identity's).
  visitor: () => screen({ me: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the desktop's screen ${name} is as kept`, async () => {
    expect(await draw()).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}
