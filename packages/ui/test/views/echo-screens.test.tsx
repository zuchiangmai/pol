// @vitest-environment happy-dom
//
// 回声's screens as V0.2's view draws them, under the made-up data in
// market/echo/test/screens/data.ts: the HTML of each is kept in that folder
// in the form html.ts says (SCREENS=write writes it), so that the view
// rewritten after DeepSeek Harness can be held to the same HTML. A sheet is
// kept as its words and controls; its block on an event's page as its HTML.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EchoApi, EchoEvent } from "@pol/app-kit/views/echo";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/echo/test/screens/data.ts";
import { kept, sheetOf } from "../../../../market/echo/test/screens/html.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { EchoPage } = await import("../../src/views/echo/flows.jsx");
const { EchoEvent: Block } = await import("../../src/views/echo/slot.jsx");

const DIR = join(import.meta.dirname, "../../../../market/echo/test/screens");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => vi.setSystemTime(data.NOW));
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

/** The api V0.2's view was handed, over the made-up data. */
function apiOf(shape: data.Shape, look: "wall" | "table" = "wall"): EchoApi {
  const s = data.echoOf(shape);
  const fails = async (): Promise<never> => {
    throw new Error("no echo service");
  };
  const find = (id: string): EchoEvent | null => (s.events.find((e) => e.id === id) ?? (id === data.ELSEWHERE.id ? data.ELSEWHERE : null)) as EchoEvent | null;
  return {
    me: data.ME,
    pref: { view: look, intro: false },
    setPref: () => {},
    here: () => s.city,
    steward: (city) => s.steward && city === s.city?.id,
    eventsIn: (city) => (city === s.city?.id ? s.events : []) as readonly EchoEvent[],
    model: (e) => (s.theatres.get(e.id) ?? data.theatreOf(e as data.Ev, false)) as never,
    by7: (m) => (m as unknown as { s7: never }).s7,
    arch: () => s.archive,
    dayOf: () => 0,
    city: () => s.service as never,
    event: (id) => (s.details.get(id) ?? null) as never,
    job: (id) => (s.jobs.get(id) ?? null) as never,
    find,
    loadCity: async () => {},
    loadEvent: async () => {},
    listen: fails,
    stop: fails,
    verdict: fails,
    suggest: fails,
    aiOn: () => false,
    addLink: fails,
    canHear: () => true,
    coverOf: (e) => s.covers.get(e.id) ?? null,
    note: async () => {},
    setCat: async () => {},
    saveSettings: fails,
    keep: async () => {},
    onChange: () => () => {},
  };
}

const os = () =>
  standInOs({
    title: () => "回声",
    name: data.nameOf,
    file: async (cid) => ({ url: `blob:${cid}`, release: () => {} }),
  });

/** The page at `sub` over `shape`, and what is done to it then; its HTML, and the sheet over it when one is open. */
async function draw(sub: string, shape: data.Shape = {}, look?: "wall" | "table", then?: (box: HTMLElement) => void) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(createElement(EchoPage, { os: os(), api: apiOf(shape, look), sub, renderSlot: () => null })));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  const sheet = box.querySelector(".ec-sheet");
  const out = { page: kept(box), sheet: sheet ? sheetOf(sheet, ".ec-x") : "" };
  act(() => root.unmount());
  return out;
}

async function block(sub: string, shape: data.Shape = {}): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(createElement(Block, { os: os(), api: apiOf(shape), sub, renderSlot: () => null })));
  await settle();
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const tab = (name: string) => (box: HTMLElement) =>
  ([...box.querySelectorAll(".ec-sheet .ec-seg button")].find((b) => b.textContent?.startsWith(name)) as HTMLElement).click();

const page = (sub: string, shape?: data.Shape, look?: "wall" | "table") => async () => (await draw(sub, shape, look)).page;
const sheet = (sub: string, shape?: data.Shape, then?: (box: HTMLElement) => void) => async () => (await draw(sub, shape, "wall", then)).sheet;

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
  "event-elsewhere": page(`e/${data.ELSEWHERE.id}`),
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
  test(`回声's screen ${name}`, async () => {
    const html = await drawn();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
