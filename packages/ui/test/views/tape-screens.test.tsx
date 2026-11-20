// @vitest-environment happy-dom
//
// 录制's screens as V0.2's view draws them, under the made-up data in
// market/tape/test/screens/data.ts: the HTML of each is kept in that folder
// in the form html.ts says (SCREENS=write writes it), so that the view
// rewritten after DeepSeek Harness can be held to the same HTML. The view is
// given what its page side (flows.js) hands it, with the recorder's state
// made up instead of recorded.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/tape/test/screens/data.ts";
import { kept } from "../../../../market/tape/test/screens/html.ts";
import { EMPTY_CITY, standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { TapeView } = (await import("../../src/views/tape/view.jsx")) as unknown as {
  TapeView: (props: { os: unknown; api: unknown; sub: string }) => React.ReactNode;
};
const { cityOff } = (await import("../../src/v02/lib/city-off.js")) as unknown as {
  cityOff: (os: unknown, id: string, what: string, runs: boolean) => { text: string; href: string } | null;
};

const DIR = join(import.meta.dirname, "../../../../market/tape/test/screens");

beforeEach(() => {
  vi.useFakeTimers({ now: data.NOW, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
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

/** An event in the shape V0.2's view reads (pol's events record no 下一环节 presses). */
const old = (e: data.Ev) => ({ ...e, steps: [], stateAt: 0 });

/** The page as V0.2's view draws it, over `shape`; what the test then does to it. */
async function screen(shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> {
  const member = shape.member ?? true;
  const os = standInOs({
    me: () => ({ id: data.ME, name: "" }),
    title: () => "录制",
    city: {
      now: () => ({ ...EMPTY_CITY, id: data.CITY, name: data.CITY_NAME, member, members: new Set(member ? [data.ME] : []) }),
      get: () => ({ ...EMPTY_CITY, id: data.CITY, name: data.CITY_NAME, member, members: new Set(member ? [data.ME] : []) }),
    },
  });
  const sttOn = (e: data.Ev | null): boolean => !!e && (shape.stt ?? false) && e.polis === data.CITY && member;
  const rec = shape.rec;
  const api = {
    me: data.ME,
    world: () => new Map(data.EVENTS.map((e) => [e.id, old(e)])),
    candidates: () => (shape.candidates ?? [data.OPEN, data.CLOSE]).map(old),
    takes: () => shape.takes ?? data.TAKES,
    start: async () => {},
    stop: async () => {},
    mark: async () => {},
    photo: async () => {},
    retrySTT: () => {},
    storable: (e: data.Ev | null) => !!e && e.polis === data.CITY && member,
    rec: () =>
      rec && {
        e: old(rec.e),
        started: rec.started,
        marks: rec.marks,
        sent: rec.sent,
        shown: rec.shown,
        partial: "",
        levels: rec.levels,
        stt: rec.stt,
        closing: rec.closing,
        photos: rec.photos,
        why: rec.why,
        whyHref: "",
        tr: "",
        trLines: [],
      },
    sttOn,
    translates: () => false,
    sttOff: (e: data.Ev | null) => (e?.polis && !sttOn(e) ? cityOff(os, e.polis, "stt", false) : null),
    moderates: () => shape.moderates ?? false,
    trTo: () => "",
    setTr: () => {},
    online: () => shape.online ?? true,
    onChange: () => () => {},
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<TapeView os={os} api={api} sub={shape.sub ?? ""} />));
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
  // A resident: the event under way, the red key, the city's line that it does not transcribe, the takes made.
  home: () => screen({}),
  // The city transcribes: where the sound goes, and no line.
  "home-stt": () => screen({ stt: true }),
  // The next event, picked by pressing the one shown.
  switched: () => screen({}, (box) => click(box, ".tp-ev")),
  // Come from an event's page: that event, and the way back to it.
  "from-event": () => screen({ sub: data.CLOSE.id }),
  // The person hosts the first event.
  hosting: () => screen({ candidates: [data.TALK, data.OPEN, data.CLOSE] }),
  // A visitor who records an event: kept on this device only, no city's line.
  visitor: () => screen({ member: false, candidates: [data.CLOSE] }),
  // Nothing to record, nothing recorded.
  empty: () => screen({ candidates: [], takes: [] }),
  // Recording, where the city does not transcribe: its line in place of the words.
  recording: () => screen({ rec: data.REC }),
  // Recording, transcribed: the words heard, the marks, the level, the photos, and the way to the live page.
  "recording-stt": () => screen({ stt: true, moderates: true, rec: busy }),
  // Recording, transcribed, nothing heard yet.
  "recording-quiet": () => screen({ stt: true, rec: { ...data.REC, stt: "on" } }),
  // Transcription stopped, offline: why, and 重试.
  "recording-failed": () => screen({ stt: true, online: false, rec: { ...busy, stt: "failed", why: "转写服务出错" } }),
  // Transcription waiting to go on: why, and no 重试.
  "recording-retry": () => screen({ stt: true, rec: { ...busy, stt: "retry", why: "转写服务繁忙，请稍后重试" } }),
  // Stopped, being saved: the keys wait.
  saving: () => screen({ stt: true, rec: { ...busy, stt: "failed", why: "转写服务出错", closing: true } }),
  // A visitor recording: kept on this device only, nothing said where the words go.
  "recording-visitor": () => screen({ member: false, rec: { ...data.REC, e: data.CLOSE } }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`录制's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
