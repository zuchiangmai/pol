// @vitest-environment happy-dom
//
// 现场's screens as V0.2's view draws them, under the made-up data in
// market/live/test/screens/data.ts: the HTML of each is kept in that folder
// in the form html.ts says (SCREENS=write writes it), so that the view
// rewritten after DeepSeek Harness can be held to the same HTML. Its page,
// the two boxes it fills on an event's page (events.says, events.live) and
// its line in 策展 (curate.review) as their HTML; the sheet it opens as its
// words and controls.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveEvent, LiveRoom, LiveState } from "@pol/app-kit/views/live";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/live/test/screens/data.ts";
import { kept, sheetOf } from "../../../../market/live/test/screens/html.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { LivePage, LiveSays, LiveRecap, LiveReview } = await import("../../src/views/live/page.jsx");

const DIR = join(import.meta.dirname, "../../../../market/live/test/screens");
const AFTER_END = 2 * 3_600_000;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

/** The room V0.2's view was handed, over the made-up data. */
function apiOf(shape: data.Shape = {}): LiveRoom {
  const me = shape.me ?? data.ME;
  const read = shape.read ?? true;
  const ai = shape.ai ?? true;
  const states = new Map<string, LiveState>();
  const stateOf = (e: LiveEvent): LiveState => {
    let s = states.get(e.id);
    if (!s) {
      s = data.stateOf(e, shape);
      states.set(e.id, s);
    }
    return s;
  };
  const open = (e: LiveEvent): boolean => e.state !== "cancelled" && data.NOW <= e.end + AFTER_END;
  const heard = (e: LiveEvent): string => (!ai || !open(e) ? "off" : (shape.heard ?? "idle"));
  const world = data.worldOf(shape);
  const none = async (): Promise<void> => {};
  return {
    me,
    world: () => world,
    stateOf,
    look: () => {},
    onChange: () => () => {},
    mine: (_e, id) => id !== "" && id === me,
    canSay: () => shape.resident ?? true,
    myAlias: () => me,
    online: () => !read,
    settled: () => read,
    placed: (e, s) => data.placedOf(e, s, shape),
    say: none,
    like: none,
    hide: none,
    restore: none,
    seed: none,
    collect: async () => 0,
    aiOn: () => ai,
    view: (e) => data.viewOf(e, shape),
    viewState: heard,
    pending: (e) => (heard(e) === "idle" ? (shape.pending ?? 0) : 0),
    viewOnce: (e) => ({ view: data.viewOf(e, shape) }),
    tick: () => "",
    ask: none,
    sttOn: () => false,
    onAir: () => false,
    captions: () => () => {},
  };
}

/** The shell's side, over the made-up data; the HTML of a sheet opened goes into `sheets`. */
function osOf(shape: data.Shape = {}, sheets: string[] = []) {
  const me = shape.me ?? data.ME;
  const resident = shape.resident ?? true;
  const city = { id: data.CITY.id, name: data.CITY.name, member: resident, members: new Set(resident ? [me] : []) };
  return standInOs({
    app: "live",
    me: () => ({ id: me, name: data.nameOf(me) }),
    name: (did, fallback) => fallback ?? data.nameOf(did),
    title: () => "现场",
    sheet: (html: string) => {
      sheets.push(html);
      return () => {};
    },
    city: {
      now: () => city as never,
      ready: () => true,
      get: (id) => (id === data.CITY.id ? (city as never) : null),
      can: () => shape.coordinator ?? false,
    },
  });
}

/** `C` with `props` over `shape`, and what is done to it then; its HTML, and the words and controls of a sheet it opened. */
async function draw(C: FunctionComponent<never>, props: Record<string, unknown>, shape: data.Shape = {}, then?: (box: HTMLElement) => void) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const sheets: string[] = [];
  await act(async () =>
    root.render(
      createElement(C as FunctionComponent<Record<string, unknown>>, { os: osOf(shape, sheets), api: apiOf(shape), renderSlot: () => null, ...props }),
    ),
  );
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  const out = { page: kept(box), sheet: "" };
  const last = sheets.at(-1);
  if (last !== undefined) {
    const sheet = document.createElement("div");
    sheet.innerHTML = last;
    out.sheet = sheetOf(sheet, ".ui-sheet-close");
  }
  act(() => root.unmount());
  return out;
}

const C = (c: unknown): FunctionComponent<never> => c as FunctionComponent<never>;
const click = (selector: string, text?: string) => (box: HTMLElement) => {
  const all = [...box.querySelectorAll<HTMLElement>(selector)];
  const hit = text === undefined ? all[0] : all.find((x) => x.textContent === text);
  if (!hit) throw new Error(`nothing ${selector} says ${text}`);
  hit.click();
};

const page = (sub: string, shape?: data.Shape, then?: (box: HTMLElement) => void) => async () => (await draw(C(LivePage), { sub }, shape, then)).page;
const says = (sub: string, shape?: data.Shape) => async () => (await draw(C(LiveSays), { sub }, shape)).page;
const recap = (sub: string, shape?: data.Shape) => async () => (await draw(C(LiveRecap), { sub }, shape)).page;
const review = (sub: string, shape?: data.Shape) => async () => (await draw(C(LiveReview), { sub, city: data.CITY.id }, shape)).page;
const collect = (shape?: data.Shape) => async () =>
  (await draw(C(LiveRecap), { sub: data.PAST.id }, { me: data.HOST, ...shape }, click("[data-collect]"))).sheet;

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
  test(`现场's screen ${name}`, async () => {
    const html = await drawn();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
