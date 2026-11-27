// @vitest-environment happy-dom
//
// 录制's page draws each screen as kept in screens/, under the made-up data in
// screens/data.ts: the page given the model's desk as the app's model makes
// it, the recorder's take as its plugin holds it, the standard kit's city and
// apps, and driven as a person would. A change to how a screen looks shows
// here, and its kept HTML is changed with it, on purpose.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { TapeProps } from "../src/client/page.tsx";
import type { Rec } from "../src/client/recorder.ts";
import type { TapeDesk, TapeEvent } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { kept } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { TapePage } = await import("../src/client/page.tsx");
const { tapeStore } = await import("../src/client/store.ts");

const keptAs = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

afterEach(() => {
  document.body.replaceChildren();
});

interface Shape {
  /** The person lives in the city; otherwise they visit it. */
  readonly member?: boolean;
  /** The city runs speech-to-text. */
  readonly stt?: boolean;
  readonly candidates?: readonly data.Ev[];
  readonly takes?: readonly data.Take[];
  readonly rec?: data.Rec;
  readonly moderates?: boolean;
  readonly online?: boolean;
  readonly sub?: string;
}

/** The page over `shape`, as its registration draws it; what the test then does to it. */
async function screen(shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> {
  const member = shape.member ?? true;
  const rec = shape.rec;
  // A moderator of the event under way runs its live page.
  const events = data.EVENTS.map((e): TapeEvent => (shape.moderates && e.id === rec?.e.id ? { ...e, mods: [data.ME] } : e));
  const desk: TapeDesk = {
    me: data.ME,
    city: data.CITY,
    resident: member,
    stt: shape.stt ?? false,
    events: new Map(events.map((e) => [e.id, e])),
    // The model lists them in the calendar's order; the page puts them in its own.
    candidates: [...(shape.candidates ?? [data.OPEN, data.CLOSE])].reverse(),
    takes: rec
      ? [{ id: rec.take, event: rec.e.id, at: rec.started, dur: 0, left: 0, sent: rec.sent, block: "", pending: true }]
      : (shape.takes ?? data.TAKES),
  };
  const now: Rec | null = rec ? { ...rec, closing: rec.closing } : null;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useMe: hookOf({ did: data.ME }),
    useCity: hookOf({ did: data.CITY, name: data.CITY_NAME, loaded: true, resident: member, roles: [] }),
    useApps: hookOf([{ id: "t", name: "tape", title: "录制", publisher: "pol", enabled: true }]),
  });
  const store = tapeStore().create();
  const props = {
    ...kit,
    sub: shape.sub ?? "",
    useDesk: hookOf(desk),
    useRec: hookOf(now),
    useClock: hookOf(data.NOW),
    useOnline: hookOf(shape.online ?? true),
    useStore: hookOf(store),
    actions: store.actions,
    start: async () => {},
    stop: async () => {},
    mark: async () => {},
    photo: async () => {},
    retry: () => {},
    t: domain("tape"),
  } as unknown as TapeProps;
  await act(async () => root.render(<TapePage {...props} />));
  if (then) await then(box);
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const click = async (box: HTMLElement, selector: string): Promise<void> => {
  const found = box.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`nothing to click: ${selector}`);
  await act(async () => found.click());
};

/** A take of 开幕夜 under way: marked twice, its first file at the city, words heard, two photos. */
const busy: data.Rec = { ...data.REC, marks: 2, sent: 300_000, shown: data.SEGS, levels: data.LEVELS, stt: "on", photos: data.PHOTOS };

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  home: () => screen({}),
  "home-stt": () => screen({ stt: true }),
  switched: () => screen({}, (box) => click(box, ".tp-ev")),
  "from-event": () => screen({ sub: data.CLOSE.id }),
  hosting: () => screen({ candidates: [data.TALK, data.OPEN, data.CLOSE] }),
  visitor: () => screen({ member: false, candidates: [data.NIGHT] }),
  empty: () => screen({ candidates: [], takes: [] }),
  recording: () => screen({ rec: data.REC }),
  "recording-stt": () => screen({ stt: true, moderates: true, rec: busy }),
  "recording-quiet": () => screen({ stt: true, rec: { ...data.REC, stt: "on" } }),
  "recording-failed": () => screen({ stt: true, online: false, rec: { ...busy, stt: "failed", why: "转写服务出错" } }),
  "recording-retry": () => screen({ stt: true, rec: { ...busy, stt: "retry", why: "转写服务繁忙，请稍后重试" } }),
  saving: () => screen({ stt: true, rec: { ...busy, stt: "failed", why: "转写服务出错", closing: true } }),
  "recording-visitor": () => screen({ member: false, rec: { ...data.REC, e: data.NIGHT } }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`录制's screen ${name} draws as kept`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(keptAs(name));
  });
}
