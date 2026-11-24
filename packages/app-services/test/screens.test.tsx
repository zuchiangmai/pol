// @vitest-environment happy-dom
//
// 设置's 服务 section draws each screen as kept in screens/, under the
// made-up data in screens/data.ts given as a source: its row in the side
// list, the section in city-only and multi-source states, and the Sheets for
// importing .env and editing/deleting a key. A change to how a screen looks
// shows here, and its kept HTML is changed with it, on purpose.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Services } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ServicesSection } = await import("../src/client/section.tsx");

const normalize = (html: string): string =>
  `${html
    .replace(/\b(id|for|form|aria-controls|aria-labelledby|aria-describedby)="([^"]*(?:radix-|_r_|«)[^"]*)"/g, '$1="…"')
    .replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape extends Partial<Services> {
  readonly city?: boolean;
  readonly captureSheet?: boolean;
}

const setValue = (input: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

/** Draws the section where 设置 puts it (`owner`) over `shape`; each of `steps` acts on it in turn; answers the HTML. */
async function screen(owner: Record<string, string>, shape: Shape = {}, ...steps: ((box: HTMLElement) => void)[]): Promise<string> {
  const { rows = data.ROWS, cards = data.CARDS, loose = data.LOOSE } = shape;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf(
      shape.city === false
        ? { did: "", name: "", loaded: true, resident: false, roles: [] }
        : { did: data.CITY.did, name: data.CITY.name, loaded: true, resident: true, roles: [] },
    ),
  });
  await act(async () =>
    root.render(
      <ServicesSection
        {...kit}
        {...(owner as { section: string; place: string })}
        useServices={hookOf<Services>({ rows, cards, loose })}
        choose={async () => {}}
        setKey={async () => {}}
        deleteKey={async () => {}}
        importEnv={async () => data.TAKEN}
        t={domain("pol-services")}
      />,
    ),
  );
  for (const step of steps) await act(async () => step(box));
  const raw = shape.captureSheet ? (document.querySelector(".ui-sheet")?.outerHTML ?? "") : box.innerHTML;
  const html = normalize(raw);
  act(() => root.unmount());
  return html;
}

const NAV = { section: "data", place: "nav", home: "/settings/hall" };
const NAV_ON = { section: "services", place: "nav", home: "/settings/hall" };
const PANE = { section: "services", place: "pane", sub: "", home: "/settings/hall" };
const ELSEWHERE = { section: "data", place: "pane", sub: "", home: "/settings/hall" };

const click = (selector: string) => (box: HTMLElement) => (box.querySelector(selector) as HTMLElement).click();
const openKey = (name: string) => (box: HTMLElement) => {
  const key = [...box.querySelectorAll(".sv-key")].find((k) => k.querySelector("code")?.textContent === name);
  if (!key) throw new Error(`no key ${name}`);
  (key as HTMLElement).click();
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  "nav-missing": () => screen(NAV),
  "nav-on": () => screen(NAV_ON, { rows: data.ALL_WELL }),
  "nav-empty": () => screen(NAV, { rows: [] }),
  pane: () => screen(PANE),
  "pane-city-only": () => screen(PANE, { rows: data.CITY_ONLY_ROWS, cards: data.CITY_ONLY_CARDS, loose: [] }),
  "pane-empty": () => screen(PANE, { rows: [], cards: [], loose: [] }),
  "pane-no-city": () => screen(PANE, { city: false }),
  "pane-import": () => screen(PANE, { captureSheet: true }, click(".sv-action")),
  "pane-imported": () =>
    screen(
      PANE,
      {},
      click(".sv-action"),
      () => setValue(document.querySelector(".ui-sheet textarea") as HTMLTextAreaElement, data.DOTENV),
      () => (document.querySelector('.ui-sheet button[data-variant="primary"]') as HTMLElement).click(),
    ),
  "pane-secret": () => screen(PANE, { captureSheet: true }, openKey(data.OWN_KEY.name)),
  "pane-value": () => screen(PANE, { captureSheet: true }, openKey(data.MODEL.name)),
  elsewhere: () => screen(ELSEWHERE),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`服务's screen ${name} is as kept`, async () => {
    expect(await draw()).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}
