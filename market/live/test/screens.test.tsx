// @vitest-environment happy-dom
//
// 现场's page, its two boxes on an event's page (events.says, events.live) and
// its line in 策展 (curate.review) draw each screen as kept in screens/, under
// the made-up data in screens/data.ts given as sources, in the form html.ts
// says: a change to how a screen looks shows here, and its kept HTML is
// changed with it, on purpose. The 收入档案馆 sheet is the parts library's
// Sheet (its frame, its title, its close button): of it, the words and the
// controls are held to what is kept.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";
import { faceOf, kit, liveOf } from "./screens/face.ts";
import { kept, sheetOf } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { LivePage } = await import("../src/client/page.tsx");
const { LiveSays, LiveRecap, LiveReview } = await import("../src/client/boxes.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => vi.setSystemTime(data.NOW));
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

/** `C` at `sub` over `shape`, and what is done to it then; its HTML, and the sheet over it when one is open. */
async function draw(C: FunctionComponent<Record<string, unknown>>, sub: string, shape: data.Shape = {}, then?: (box: HTMLElement) => void) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = { ...kit(), ...faceOf(liveOf(shape)), sub, t: domain("live") };
  await act(async () => root.render(createElement(C, props)));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  const sheet = document.body.querySelector(".ui-sheet");
  const out = { page: kept(box), sheet: sheet ? sheetOf(sheet, ".ui-sheet-close") : "" };
  act(() => root.unmount());
  return out;
}

const click = (selector: string) => (box: HTMLElement) => {
  const hit = box.querySelector<HTMLElement>(selector);
  if (!hit) throw new Error(`nothing is ${selector}`);
  hit.click();
};

const C = (c: unknown): FunctionComponent<Record<string, unknown>> => c as FunctionComponent<Record<string, unknown>>;
const page = (sub: string, shape?: data.Shape, then?: (box: HTMLElement) => void) => async () =>
  (await draw(C(LivePage), sub, shape, then)).page;
const says = (sub: string, shape?: data.Shape) => async () => (await draw(C(LiveSays), sub, shape)).page;
const recap = (sub: string, shape?: data.Shape) => async () => (await draw(C(LiveRecap), sub, shape)).page;
const review = (sub: string, shape?: data.Shape) => async () => (await draw(C(LiveReview), sub, shape)).page;
const collect = (shape?: data.Shape) => async () =>
  (await draw(C(LiveRecap), data.PAST.id, { me: data.HOST, ...shape }, click("[data-collect]"))).sheet;

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  list: page(""),
  "list-empty": page("", { none: true }),
  "list-loading": page("", { read: false }),
  "list-visitor": page("", { resident: false }),
  write: page(data.TALK.id),
  "write-host": page(data.TALK.id, { me: data.HOST }),
  "write-host-peek": page(data.TALK.id, { me: data.HOST }, click(".lv-hid button")),
  "write-visitor": page(data.TALK.id, { resident: false, bare: true }),
  "write-ended": page(data.PAST.id),
  "write-empty": page(data.TALK.id, { quiet: true }),
  all: page(`${data.TALK.id}/all`),
  "all-open": page(`${data.TALK.id}/all`, {}, click(".lv-views .lv-hd")),
  "all-busy": page(`${data.TALK.id}/all`, { heard: "busy" }),
  "all-pending": page(`${data.TALK.id}/all`, { pending: 2 }),
  "all-off": page(`${data.TALK.id}/all`, { ai: false, bare: true }),
  "all-off-coordinator": page(`${data.TALK.id}/all`, { heard: "off", bare: true, coordinator: true }),
  "all-off-visitor": page(`${data.TALK.id}/all`, { ai: false, bare: true, resident: false }),
  "all-past": page(`${data.PAST.id}/all`),
  "unknown-reading": page("did:zu:nobody~none", { read: false }),
  unknown: page("did:zu:nobody~none"),
  says: says(data.SEEDED.id),
  "says-visitor": says(data.SEEDED.id, { me: data.ADA }),
  "says-over": says(data.PAST.id, { me: data.HOST }),
  recap: recap(data.PAST.id, { me: data.HOST }),
  "recap-resident": recap(data.PAST.id),
  "recap-bare": recap(data.PAST.id, { bare: true }),
  "recap-before": recap(data.TALK.id),
  review: review(data.TALK.id),
  "review-bare": review(data.TALK.id, { bare: true }),
  "review-quiet": review(data.TALK.id, { quiet: true }),
  "collect-sheet": collect(),
  "collect-sheet-bare": collect({ bare: true }),
};

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`现场's screen ${name} is as kept`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await drawn();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
