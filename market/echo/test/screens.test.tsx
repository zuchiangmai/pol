// @vitest-environment happy-dom
//
// 回声's page and its block on an event's page draw each screen as kept in
// screens/, under the made-up data in screens/data.ts given as sources, in
// the form html.ts says: a change to how a screen looks shows here, and its
// kept HTML is changed with it, on purpose. The sheets are the parts
// library's Sheet (its frame, its title, its close button): of them, the
// words and the controls are held to what is kept.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EchoPref } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { echoOf, faceOf, kit } from "./screens/face.ts";
import { kept, sheetOf } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { EchoPage } = await import("../src/client/page.tsx");
const { EchoBlock } = await import("../src/client/block.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => vi.setSystemTime(data.NOW));
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

/** The page at `sub` over `shape`, and what is done to it then; its HTML, and the sheet over it when one is open. */
async function draw(
  sub: string,
  shape: data.Shape & { readonly elsewhere?: boolean } = {},
  look: EchoPref["view"] = "wall",
  then?: () => void,
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = { ...kit(), ...faceOf(echoOf(shape), look), sub, t: domain("echo") };
  await act(async () => root.render(createElement(EchoPage, props as never)));
  await settle();
  if (then) {
    await act(async () => then());
    await settle();
  }
  const sheet = document.body.querySelector(".ui-sheet");
  const out = { page: kept(box), sheet: sheet ? sheetOf(sheet, ".ui-sheet-close") : "" };
  act(() => root.unmount());
  return out;
}

async function block(sub: string, shape: data.Shape = {}): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = { ...kit(), useEcho: hookOf(cell(echoOf(shape))), sub, t: domain("echo") };
  await act(async () => root.render(createElement(EchoBlock, props as never)));
  await settle();
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const tab = (name: string) => (): void =>
  ([...document.body.querySelectorAll(".ui-sheet .ec-seg button")].find((b) => b.textContent?.startsWith(name)) as HTMLElement).click();

const page = (sub: string, shape?: data.Shape & { readonly elsewhere?: boolean }, look?: EchoPref["view"]) => async (): Promise<string> =>
  (await draw(sub, shape, look)).page;
const sheet = (sub: string, shape?: data.Shape, then?: () => void) => async (): Promise<string> =>
  (await draw(sub, shape, "wall", then)).sheet;

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  wall: page(""),
  table: page("", {}, "table"),
  bare: page("", { bare: true }),
  "bare-table": page("", { bare: true }, "table"),
  none: page("", { empty: true }),
  "no-city": page("", { noCity: true }),
  resident: page("", { resident: true }),
  event: page(`e/${data.TALK.id}`),
  "event-listening": page(`e/${data.TALK.id}`, { listening: true }),
  "event-bare": page(`e/${data.TALK.id}`, { bare: true }),
  "event-cover": page(`e/${data.SALON.id}`, { bare: true }),
  "event-link": page(`e/${data.FAIR.id}`),
  "event-peer": page(`e/${data.MEETUP.id}`),
  "event-unknown": page("e/did:zu:nobody~none"),
  "event-elsewhere": page(`e/${data.ELSEWHERE.id}`, { elsewhere: true }),
  "listen-sheet": sheet(`e/${data.TALK.id}/listen`),
  "listen-sheet-bare": sheet(`e/${data.SALON.id}/listen`, { bare: true }),
  "check-sheet": sheet(`e/${data.TALK.id}/check`),
  "check-sheet-excluded": sheet(`e/${data.TALK.id}/check`, {}, tab("已排除")),
  "check-sheet-spot": sheet(`e/${data.TALK.id}/check`, {}, tab("抽查")),
  "check-sheet-bare": sheet(`e/${data.SALON.id}/check`, { bare: true }),
  "share-sheet": sheet(`e/${data.TALK.id}/share`),
  "settings-sheet": sheet("settings"),
  "settings-sheet-bare": sheet("settings", { bare: true }),
  block: () => block(data.TALK.id),
  "block-bare": () => block(data.SALON.id, { bare: true }),
  "block-resident": () => block(data.TALK.id, { resident: true }),
};

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`回声's screen ${name} is as kept`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await drawn();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
