// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { roomFrom } from "../src/live.ts";
import type { Live, Thought } from "../src/model.ts";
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

type Step = (box: HTMLElement) => void | Promise<void>;

async function draw(
  C: FunctionComponent<Record<string, unknown>>,
  sub: string,
  shape: data.Shape = {},
  then: Step | readonly Step[] = [],
  owner: Record<string, unknown> = {},
  over: Record<string, unknown> = {},
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const face = faceOf(liveOf(shape));
  if (shape.tab) face.actions.setTab(sub.split("/")[0] ?? "", shape.tab);
  const props = { ...kit(), ...face, sub, ...owner, t: domain("live"), ...over };
  await act(async () => root.render(createElement(C, props)));
  await settle();
  for (const step of typeof then === "function" ? [then] : then) {
    await act(async () => step(box));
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
const page =
  (sub: string, shape?: data.Shape, ...then: Step[]) =>
  async () =>
    (await draw(C(LivePage), sub, shape, then)).page;
const ownerOf = (sub: string, phase: string, surface: string, role: string) => ({
  key: { city: data.CITY.id, event: sub },
  phase,
  surface,
  role,
  from: `/events/${sub}/manage`,
});
const slot = (part: unknown, sub: string, phase: string, surface: string, role: string, shape?: data.Shape) => async () =>
  (await draw(C(part), sub, shape, [], ownerOf(sub, phase, surface, role))).page;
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

const fresh = async (): Promise<string> => {
  const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        seen.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  const base = liveOf();
  const roomWith = (extra: readonly Thought[]): Live => {
    const rooms = new Map(base.rooms);
    const view = data.viewOf(data.TALK);
    rooms.set(data.TALK.id, roomFrom(data.TALK, [...data.thoughtsOf(data.TALK), ...extra], view, data.ME, "idle", 0));
    return { ...base, rooms };
  };
  const live = cell<Live>(roomWith([]));
  try {
    return (
      await draw(
        C(LivePage),
        `${data.TALK.id}/all`,
        {},
        [
          () => {
            for (const f of seen) f([{ isIntersecting: false }]);
          },
          () => live.set(roomWith(data.LATE)),
        ],
        {},
        { useLive: hookOf(live) },
      )
    ).page;
  } finally {
    vi.unstubAllGlobals();
  }
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  list: page(""),
  "list-empty": page("", { none: true }),
  "list-loading": page("", { read: false }),
  "list-visitor": page("", { resident: false }),
  all: page(`${data.TALK.id}/all`, { tab: "views" }),
  "views-bubbles": page(`${data.TALK.id}/all`, { rich: "all", tab: "views" }),
  "views-wall": page(`${data.TALK.id}/all`, { rich: "all", tab: "views" }, click(".lv-seg button:last-child")),
  "views-wall-host": page(`${data.TALK.id}/all`, { rich: "all", tab: "views", me: data.HOST }, click(".lv-seg button:last-child")),
  "views-detail": page(`${data.TALK.id}/all`, { rich: "all", tab: "views" }, click("button.lv-bub")),
  "views-rest": page(`${data.TALK.id}/all`, { rich: "all", tab: "views" }, click(".lv-rchip:last-child")),
  "views-consensus": page(`${data.TALK.id}/all`, { rich: "one", tab: "views" }),
  "views-empty": page(`${data.TALK.id}/all`, { quiet: true, tab: "views" }),
  "all-busy": page(`${data.TALK.id}/all`, { heard: "busy", tab: "views" }),
  "all-collecting": page(`${data.TALK.id}/all`, { bare: true, tab: "views" }),
  "all-pending": page(`${data.TALK.id}/all`, { pending: 2, tab: "views" }),
  "all-off": page(`${data.TALK.id}/all`, { ai: false, bare: true, tab: "views" }),
  "all-off-coordinator": page(`${data.TALK.id}/all`, { heard: "off", bare: true, coordinator: true, tab: "views" }),
  "all-off-visitor": page(`${data.TALK.id}/all`, { ai: false, bare: true, resident: false, tab: "views" }),
  "all-past": page(`${data.PAST.id}/all`, { tab: "views" }),
  "all-flow": page(`${data.TALK.id}/all`),
  "all-flow-new": fresh,
  "all-flow-replies": page(`${data.TALK.id}/all`, { replies: true }),
  "all-flow-reply": page(`${data.TALK.id}/all`, { replies: true }, click(".lv-stream .lv-differ")),
  "all-flow-bare": page(`${data.TALK.id}/all`, { ai: false, bare: true }),
  "all-flow-visitor": page(`${data.TALK.id}/all`, { me: data.DAN, resident: false }),
  "all-flow-past": page(`${data.PAST.id}/all`),
  "all-flow-empty": page(`${data.TALK.id}/all`, { quiet: true }),
  "all-flow-reading": page(`${data.TALK.id}/all`, { quiet: true, syncing: true }),
  "all-flow-host": page(data.TALK.id, { me: data.HOST }),
  "all-flow-mine": page(data.TALK.id, {}, click(".lv-shows button:nth-child(2)")),
  "all-flow-hidden": page(data.TALK.id, { me: data.HOST }, click(".lv-shows button:last-child")),
  "all-flow-marked": page(data.TALK.id, { me: data.HOST, marked: true }),
  "all-flow-marked-guest": page(data.TALK.id, { marked: true }),
  "all-marked": page(`${data.TALK.id}/all`, { marked: true, tab: "views" }),
  "all-flow-early": page(data.SEEDED.id),
  "all-flow-primer": page(data.TALK.id, { newcomer: true }),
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
