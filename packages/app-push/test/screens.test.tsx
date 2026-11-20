// @vitest-environment happy-dom
//
// 出品's page draws each screen as kept in screens/, under the made-up data in
// screens/data.ts: a change to how a screen looks shows here, and its kept
// HTML is changed with it, on purpose. These are the screens of the page as
// a data tree (push.page), kept before it is rewritten as React.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderView, type View, type ViewElement } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

/** What the made-up city says: whether the person lives in it, and the apps they published. */
const town = { resident: true, apps: data.APPS as readonly unknown[], fails: false };

vi.mock("@pol/device", async (original) => ({
  ...(await original<typeof import("@pol/device")>()),
  readCity: async () => {
    if (town.fails) throw new Error("the city's records could not be read");
    return { state: { residents: new Set(town.resident ? [data.ME] : []) } };
  },
  marketOf: () => ({ takenDown: new Set(), withdrawn: new Set() }),
  publishedBy: () => town.apps,
}));

const { apply } = await import("../src/index.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  vi.stubGlobal("location", { host: data.HOST, href: `https://${data.HOST}/push` });
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const at = String(url);
    if (at.endsWith("index.json")) return new Response(JSON.stringify([data.SHIPPED]));
    return new Response(data.ALMANAC);
  });
  town.resident = true;
  town.apps = data.APPS;
  town.fails = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

interface Page {
  draw(): View;
  /** Waits for what the page reads, and draws. */
  settle(): Promise<View>;
}

function start(city = data.CITY): Page {
  let page: (() => View) | undefined;
  const keys = { did: () => data.ME, describe: () => () => {} };
  const ctx = {
    effect: () => () => {},
    on: () => () => {},
    get: (name: string) => (name === "keys" ? keys : undefined),
    keys,
    views: {
      refresh: () => {},
      register: (_slot: string, draw: () => View) => {
        page = draw;
      },
    },
    projections: { define: () => () => {}, value: async () => [] },
    store: {
      query: async (q: { type: string }) => (q.type === "site/card" ? [{ header: { by: data.ME }, body: { name: data.MY_NAME } }] : []),
      write: async () => {},
    },
    services: { list: () => data.SERVICES },
  } as unknown as Context;
  apply(ctx, { city, label: "本城", refresh: 3_600_000, catalog: "/market/index.json" } as Parameters<typeof apply>[1]);
  const draw = (): View => (page as () => View)();
  return {
    draw,
    async settle() {
      draw();
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      return draw();
    },
  };
}

function html(view: View): string {
  const box = document.createElement("div");
  box.append(renderView(view, document));
  return lines(box.innerHTML);
}

// ---- pressing and typing in the tree ----

function elements(view: View, out: ViewElement[] = []): ViewElement[] {
  if (Array.isArray(view)) for (const child of view as readonly View[]) elements(child, out);
  else if (view !== null && typeof view === "object") {
    const element = view as ViewElement;
    out.push(element);
    elements(element.children as View, out);
  }
  return out;
}

function text(view: View): string {
  if (Array.isArray(view)) return (view as readonly View[]).map(text).join("");
  if (typeof view === "string" || typeof view === "number") return String(view);
  if (view !== null && typeof view === "object") return text((view as ViewElement).children as View);
  return "";
}

function click(view: View, label: string): void {
  const target = elements(view).find((e) => e.props.onClick && (text(e) === label || e.props.title === label));
  if (!target?.props.onClick) throw new Error(`nothing to click called ${label}: ${text(view)}`);
  target.props.onClick();
}

function pick(view: View, file: string, code: string): void {
  const input = elements(view).find((e) => e.props.type === "file");
  input?.props.onFile?.({ name: file, size: code.length, text: code });
}

function type(view: View, label: string, value: string): void {
  const field = elements(view).find((e) => e.props.class === "fld" && text(e.children[0] as View) === label);
  const input = field && elements(field.children as View).find((e) => e.tag === "input");
  if (!input?.props.onInput) throw new Error(`no field ${label}`);
  input.props.onInput(value);
}

const openApp = async (page: Page, name: string): Promise<View> => {
  const row = elements(await page.settle()).find((e) => e.props.class === "li" && text(e).includes(name));
  row?.props.onClick?.();
  return page.draw();
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  "no-city": async () => html(await start("").settle()),
  reading: async () => html(start().draw()),
  visitor: async () => {
    town.resident = false;
    return html(await start().settle());
  },
  "list-empty": async () => {
    town.apps = [];
    return html(await start().settle());
  },
  list: async () => html(await start().settle()),
  "read-failed": async () => {
    town.fails = true;
    return html(await start().settle());
  },
  "new-empty": async () => {
    const page = start();
    click(await page.settle(), "新应用");
    return html(page.draw());
  },
  "new-file": async () => {
    const page = start();
    click(await page.settle(), "新应用");
    pick(page.draw(), "minutes2-1.0.0.js", data.MINUTES);
    type(page.draw(), "名称", "会议纪要");
    type(page.draw(), "简介", "录音转写");
    return html(page.draw());
  },
  "new-not-an-app": async () => {
    const page = start();
    click(await page.settle(), "新应用");
    pick(page.draw(), "notes.zip", "PK\u0003\u0004 not a bundle");
    return html(page.draw());
  },
  "new-name-taken": async () => {
    const page = start();
    click(await page.settle(), "新应用");
    pick(page.draw(), "minutes-2.0.0.js", data.MINUTES);
    type(page.draw(), "名称", "会议纪要");
    type(page.draw(), "简介", "录".repeat(41));
    return html(page.draw());
  },
  "new-refused": async () => {
    const page = start();
    click(await page.settle(), "新应用");
    pick(page.draw(), "settings-1.0.0.js", data.MINUTES);
    type(page.draw(), "名称", "设置");
    click(page.draw(), "发布");
    return html(await page.settle());
  },
  app: async () => html(await openApp(start(), "minutes")),
  "app-more": async () => {
    const page = start();
    click(await openApp(page, "minutes"), "更多");
    return html(page.draw());
  },
  "app-withdrawn": async () => html(await openApp(start(), "tape")),
  "app-taken-down": async () => html(await openApp(start(), "quiz")),
  edit: async () => {
    const page = start();
    click(await openApp(page, "minutes"), "编辑");
    return html(page.draw());
  },
  "new-version": async () => {
    const page = start();
    click(await openApp(page, "minutes"), "发新版本");
    pick(page.draw(), "minutes-1.3.0.js", data.MINUTES_NEXT);
    type(page.draw(), "更新说明", "纪要可配图");
    return html(page.draw());
  },
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the screen ${name} is drawn as kept`, async () => {
    const kept = join(import.meta.dirname, "screens", `${name}.html`);
    const drawn = await draw();
    if (process.env.KEEP_SCREENS) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(kept, drawn);
    }
    expect(drawn).toBe(readFileSync(kept, "utf8"));
  });
}
