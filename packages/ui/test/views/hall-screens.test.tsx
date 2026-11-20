// @vitest-environment happy-dom
//
// 设置's screens as V0.2's view draws them in its box in `main`, under the
// made-up device in packages/app-hall/test/screens/data.ts: the HTML of each
// is kept in that folder in the form html.ts says (SCREENS=write writes it),
// so that the page rewritten after DeepSeek Harness can be held to the same
// HTML. The one sheet (从城的服务器找回) is kept as its words and buttons.
// The languages and how far each is translated are the made-up ones, not the
// packs of this build, so a new sentence in a pack changes no screen.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HallApi, HallCity } from "@pol/app-kit/views/hall";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../app-hall/test/screens/data.ts";
import { kept, textOf } from "../../../app-hall/test/screens/html.ts";
import type { SheetMount } from "../../src/os.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../src/v02/l10n/pick.js", async (original) => {
  const made = await import("../../../app-hall/test/screens/data.ts");
  return { ...(await original<object>()), langChoices: () => made.CHOICES };
});
vi.mock("../../src/v02/l10n/coverage.js", async (original) => {
  const made = await import("../../../app-hall/test/screens/data.ts");
  return { ...(await original<object>()), coverage: async () => made.COVERAGE };
});

const { views } = await import("../../src/views/hall/index.ts");

const DIR = join(import.meta.dirname, "../../../app-hall/test/screens");

let mounted: Root | undefined;
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

interface Shape {
  readonly sub?: string;
  readonly me?: boolean;
  readonly settled?: boolean;
  readonly sent?: boolean;
  readonly space?: boolean;
  readonly signed?: boolean;
  readonly cities?: readonly HallCity[];
}

const sheets: HTMLElement[] = [];

/** V0.2's view of 设置 over the made-up device, at `sub`, in V0.2's box as `main` holds it. */
async function open({ sub = "", me = true, settled = true, sent = false, space = true, signed = true, cities = data.CITIES }: Shape = {}) {
  const api: HallApi = {
    me: () => (me ? data.ME : ""),
    city: () => data.CITY,
    space: async () => (space ? data.SPACE : undefined),
    signed: (n) => (signed ? data.SIGNED.slice(0, n) : []),
    apps: () => data.APPS,
    host: () => data.HOST,
    settled: () => settled,
    data: () => (settled ? (sent ? data.SENT : data.DATA) : { records: 0, mine: 0, pending: 0, refused: 0 }),
    files: async () => (sent ? { kept: 3, pending: 0 } : data.FILES),
    recover: async () => ({ before: 12, after: 15 }),
    cities: () => cities,
    quiet: () => {},
    forgetCity: () => true,
    leave: async () => {},
    watch: () => () => {},
  };
  const os = standInOs({
    me: () => (me ? { id: data.ME, name: data.ME_NAME } : { id: "", name: "" }),
    sheet(html: string, onMount?: SheetMount) {
      const wrap = document.createElement("div");
      wrap.className = "sheet-wrap";
      wrap.innerHTML = `<div class="sheet" role="dialog">${html}</div>`;
      document.body.append(wrap);
      sheets.push(wrap);
      onMount?.(wrap.firstElementChild as HTMLElement, () => wrap.remove());
      return () => wrap.remove();
    },
  });
  const view = await views.hall?.load();
  if (!view) throw new Error("no hall view");
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  const page = createElement(view as never, { os, api, sub, renderSlot: () => null });
  await act(async () => mounted?.render(createElement("div", { className: "ui-root v02" }, page)));
  await settle();
  return box;
}

const press = async (box: Element, find: (b: HTMLElement) => boolean): Promise<void> => {
  const button = [...box.querySelectorAll<HTMLElement>("button")].find(find);
  if (!button) throw new Error("no such button");
  await act(async () => button.click());
  await settle();
};

const SCREENS: Readonly<Record<string, () => Promise<Element>>> = {
  side: () => open(),
  "no-one": () => open({ me: false }),
  "me-key": () => open({ sub: "me/key" }),
  services: () => open({ sub: "services" }),
  lang: () => open({ sub: "lang" }),
  "lang-open": async () => {
    const box = await open({ sub: "lang" });
    await press(box, (b) => b.querySelector('b[lang="ja"]') !== null);
    return box;
  },
  data: () => open({ sub: "data" }),
  "data-counting": () => open({ sub: "data", settled: false }),
  "data-sent": () => open({ sub: "data", sent: true, space: false, signed: false }),
  apps: () => open({ sub: "apps" }),
  cities: () => open({ sub: "cities" }),
  "cities-none": () => open({ sub: "cities", cities: [] }),
  city: () => open({ sub: "cities/did%3Azu%3Achiangmai" }),
  "city-sure": async () => {
    const box = await open({ sub: "cities/did%3Azu%3Achiangmai" });
    await press(box, (b) => b.classList.contains("bad"));
    return box;
  },
  "city-last": async () => {
    const box = await open({ sub: "cities/did%3Azu%3Apai" });
    await press(box, (b) => b.classList.contains("bad"));
    return box;
  },
  "city-counting": () => open({ sub: "cities/did%3Azu%3Achiangmai", settled: false }),
  "city-visited": () => open({ sub: "cities/did%3Azu%3Adali" }),
  "city-waiting": () => open({ sub: "cities/did%3Azu%3Alanna" }),
  "city-own": () => open({ sub: "cities/did%3Azu%3Azutest" }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`设置's screen ${name}`, async () => {
    const html = kept(await draw());
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}

test("设置's sheet 从城的服务器找回 says its words and buttons", async () => {
  const box = await open({ sub: "data" });
  await press(box, (b) => b.textContent === "找回 ›");
  const sheet = sheets.at(-1) as HTMLElement;
  const text = `${textOf(sheet)}\n`;
  const file = join(DIR, "recover.txt");
  if (process.env.SCREENS === "write") writeFileSync(file, text);
  expect(text).toBe(readFileSync(file, "utf8"));
});
