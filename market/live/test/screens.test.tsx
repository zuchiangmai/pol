// @vitest-environment happy-dom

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
const { LiveTools, LiveStrip, LiveNext, LiveRecap, LiveReview } = await import("../src/client/boxes.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => vi.setSystemTime(data.NOW));
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

async function draw(
  C: FunctionComponent<Record<string, unknown>>,
  sub: string,
  shape: data.Shape = {},
  then?: (box: HTMLElement) => void,
  owner: Record<string, unknown> = {},
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = { ...kit(), ...faceOf(liveOf(shape)), sub, ...owner, t: domain("live") };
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
const ownerOf = (sub: string, phase: string, surface: string, role: string) => ({
  key: { city: data.CITY.id, event: sub },
  phase,
  surface,
  role,
  from: `/events/${sub}/manage`,
});
const slot = (part: unknown, sub: string, phase: string, surface: string, role: string, shape?: data.Shape) => async () =>
  (await draw(C(part), sub, shape, undefined, ownerOf(sub, phase, surface, role))).page;
const tools = (shape?: data.Shape) => slot(LiveTools, data.SEEDED.id, "before", "settings", "host", shape);
const strip = (shape?: data.Shape) => slot(LiveStrip, data.TALK.id, "day", "live", "host", shape);
const next = (shape?: data.Shape) => slot(LiveNext, data.PAST.id, "after", "recap", "host", { me: data.HOST, ...shape });
const recap = (role: string, shape?: data.Shape) => slot(LiveRecap, data.PAST.id, "after", "public", role, shape);
const review = (sub: string, shape?: data.Shape) => async () => (await draw(C(LiveReview), sub, shape)).page;
const seal = (shape?: data.Shape) => async () =>
  (
    await draw(
      C(LiveNext),
      data.PAST.id,
      { me: data.HOST, ...shape },
      click("[data-collect]"),
      ownerOf(data.PAST.id, "after", "recap", "host"),
    )
  ).sheet;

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
  tools: tools(),
  strip: strip(),
  next: next(),
  "next-sealed": next({ sealed: "pending" }),
  recap: recap("attendee"),
  "recap-sealed": recap("visitor", { sealed: "kept" }),
  "recap-off": recap("visitor", { off: true, bare: true }),
  review: review(data.TALK.id),
  "review-bare": review(data.TALK.id, { bare: true }),
  "review-quiet": review(data.TALK.id, { quiet: true }),
  "seal-sheet": seal(),
  "seal-sheet-bare": seal({ ai: false, bare: true }),
};

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`现场's screen ${name} is as kept`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await drawn();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
