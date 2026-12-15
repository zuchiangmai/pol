// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { framed, viewport } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import * as desk from "@pol/ui-desk/client";
import * as theme from "@pol/ui-theme";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as cards from "../src/client/index.ts";
import { mountPages } from "./navigation.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

let root: Context | undefined;
beforeEach(() => viewport("phone"));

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
  readonly placed?: boolean;
}

const PLACED = [
  { id: "events/next", label: "接下来", widget: { shape: "large", page: "events", what: () => "全城接下来的活动" } },
  { id: "bulletin/latest", label: "最新公告", widget: { shape: "medium", page: "city", what: () => "最新一条和还有几条" } },
] as const;

async function screen({ me = true, apps = data.APPS, resident = true, roles = ["coordinator"], widgets = false, placed = false }: Shape) {
  const did = me ? data.ME : undefined;
  root = new Context();
  await root.use(ViewService, { open: ["home.apps"] });
  await root.use(renderer);
  await root.use(locale);
  await root.use(theme);
  root.provide("apps");
  root.set("apps", { list: () => apps, installed: (id: string) => apps.find((a) => a.id === id), arrangement: () => undefined });
  root.provide("keys");
  root.set("keys", { did: () => did });
  root.provide("city");
  root.set("city", { now: () => ({ did: data.CITY, loaded: true, me: did, resident: me && resident, roles: me ? roles : [] }) });
  for (const [appName, sig] of data.SIGNALS) {
    root.provide(`model.${appName}`);
    root.set(`model.${appName}`, { sources: {}, tile: cell(sig) });
  }
  const frame = await framed(root, { city: data.CITY, label: data.CITY_NAME });
  mountPages(root);
  if (widgets) {
    for (const widget of data.WIDGETS) {
      await root.use({
        name: widget.plugin,
        inject: ["views"],
        apply: (c: Context) => void c.views.register("home.apps", () => widget.tree),
      });
    }
  }
  if (placed) {
    await root.use({
      name: "placed",
      inject: ["slots"],
      apply: (c: Context) => {
        for (const { id, label, widget } of PLACED) {
          c.slots.inject("desk.widget", () =>
            c.slots.register({ name: "desk.widget", id, label, order: 0, inject: () => ({ widget }) }, () => <b>{label}</b>),
          );
        }
      },
    });
  }
  await root.use(desk);
  await root.use(cards);
  root.layout.go("/");
  const page = (): HTMLElement | null => frame.box.querySelector('.pol-page > [data-slot="main"]');
  await vi.waitFor(() => expect(page()?.querySelector("#desk .pages")).not.toBeNull(), { timeout: 5000 });
  expect(page()?.querySelector(".me-slot button.city-search")).not.toBeNull();
  expect(page()?.querySelector(".me-slot button:not(.city-search)")).toBeNull();
  return lines((page() as HTMLElement).innerHTML);
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  desk: () => screen({ placed: true }),
  visiting: () => screen({ resident: false, roles: [] }),
  "no-apps": () => screen({ apps: [] }),
  widgets: () => screen({ apps: data.APPS.slice(0, 1), widgets: true }),
  visitor: () => screen({ me: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the desktop's screen ${name} is as kept`, async () => {
    const html = await draw();
    const kept = join(import.meta.dirname, "screens", `${name}.html`);
    if (process.env.SCREENS === "write" || process.env.POL_SCREENS === "write") writeFileSync(kept, html);
    expect(html).toBe(readFileSync(kept, "utf8"));
  });
}
