// @vitest-environment happy-dom
//
// 设置's 服务 section as the view that came with pol draws it into
// hall.section, under the made-up data in
// packages/app-services/test/screens/data.ts: the HTML of each screen is kept
// in that folder (SCREENS=write writes it), so that the section rewritten
// after DeepSeek Harness can be held to the same HTML. Its row in the side
// list, the section itself, and the section with ⋯ open, a key being
// changed, and a .env imported.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServicesApi } from "@pol/app-kit/views/services";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../app-services/test/screens/data.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ServicesSection } = await import("../../src/views/services/view.tsx");

const DIR = join(import.meta.dirname, "../../../app-services/test/screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape {
  readonly rows?: ReturnType<ServicesApi["list"]>;
  readonly cards?: ReturnType<ServicesApi["cards"]>;
  readonly loose?: ReturnType<ServicesApi["loose"]>;
  readonly city?: boolean;
}

function api({ rows = data.ROWS, cards = data.CARDS, loose = data.LOOSE }: Shape): ServicesApi {
  return {
    list: () => rows,
    choose: () => {},
    cards: () => cards,
    loose: () => loose,
    setKey: () => {},
    importEnv: () => data.TAKEN,
    watch: () => () => {},
  };
}

const setValue = (input: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

/** Draws the section where 设置 puts it (`owner`) over `shape`; each of `steps` acts on it in turn; answers the box's HTML. */
async function screen(owner: Record<string, string>, shape: Shape = {}, ...steps: ((box: HTMLElement) => void)[]): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const os = standInOs({ city: { now: () => (shape.city === false ? null : ({ name: data.CITY.name } as never)) } });
  await act(async () => root.render(<ServicesSection os={os} api={api(shape)} {...owner} />));
  for (const step of steps) await act(async () => step(box));
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const NAV = { section: "data", place: "nav", home: "/settings/hall" };
const NAV_ON = { section: "services", place: "nav", home: "/settings/hall" };
const PANE = { section: "services", place: "pane", sub: "", home: "/settings/hall" };
const ELSEWHERE = { section: "data", place: "pane", sub: "", home: "/settings/hall" };

const click = (selector: string) => (box: HTMLElement) => (box.querySelector(selector) as HTMLElement).click();
/** Presses 更改 on the key named `name`. */
const change = (name: string) => (box: HTMLElement) => {
  const key = [...box.querySelectorAll(".sv-key")].find((k) => k.querySelector("code")?.textContent === name);
  if (!key) throw new Error(`no key ${name}`);
  (key.querySelector("button") as HTMLElement).click();
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  "nav-missing": () => screen(NAV),
  "nav-on": () => screen(NAV_ON, { rows: data.ALL_WELL }),
  "nav-empty": () => screen(NAV, { rows: [] }),
  pane: () => screen(PANE),
  "pane-empty": () => screen(PANE, { rows: [], cards: [], loose: [] }),
  "pane-no-city": () => screen(PANE, { city: false }),
  "pane-import": () => screen(PANE, {}, click(".sv-more")),
  "pane-imported": () =>
    screen(
      PANE,
      {},
      click(".sv-more"),
      (box) => setValue(box.querySelector(".sv-import textarea") as HTMLTextAreaElement, data.DOTENV),
      click(".sv-import .btn"),
    ),
  "pane-secret": () => screen(PANE, {}, change(data.OWN_KEY.name)),
  "pane-value": () => screen(PANE, {}, change(data.MODEL.name)),
  elsewhere: () => screen(ELSEWHERE),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`服务's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
