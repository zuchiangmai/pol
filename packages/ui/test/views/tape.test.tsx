// @vitest-environment happy-dom
//
// 录制's view: V0.2's recorder, drawn as the shell draws an app's page
// (the view folder's own entry, given an `os`, the app's `api` and `sub`),
// with the page's microphone and recorder stood in for. How the shell finds
// and mounts a view is tested in ui.test.tsx.

import type { TapeApi, TapeEvent, TapePart, TapeTake } from "@pol/app-kit/views/tape";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { OsCityWindow, ViewOs } from "../../src/os.ts";
import { views } from "../../src/views/tape/index.ts";

// The words are V0.2's, read in their source language (see ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const NOW = Date.now();

let root: Root | undefined;
const said: string[] = [];

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  said.length = 0;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** The shell's side, as far as this view asks: the app's name, the city it is in, a line at the foot of the page. */
function shell(): ViewOs {
  const quiet = (): (() => void) => () => {};
  const city = {
    now: () => null,
    list: () => [],
    go: () => {},
    ready: () => true,
    watch: quiet,
    on: quiet,
    get: () => null,
    role: () => "",
    can: () => false,
    members: () => [],
    count: () => 0,
    seats: () => [],
    all: () => new Map(),
    programs: () => [],
    host: () => null,
    tag: () => "",
    key: () => null,
    keyNow: async () => null,
    recheck: async () => null,
    differ: () => {},
  } satisfies OsCityWindow;
  return {
    app: "tape",
    manifest: { id: "tape", name: "tape", reads: [], frame: "own" },
    me: () => ({ id: "did:zu:me", name: "" }),
    name: (did) => did,
    who: (did) => did,
    seat: () => null,
    file: async () => undefined,
    title: () => "录制",
    toast: (text) => void said.push(text),
    go: () => {},
    sheet: () => () => {},
    onBatch: quiet,
    versionOf: () => 0,
    city,
    circle: { on: quiet },
  };
}

/** Draws the app's page at `sub`, as the shell would, and gives the box it is drawn in. */
async function mount(api: TapeApi, sub = ""): Promise<HTMLElement> {
  const entry = views.tape;
  if (entry === undefined) throw new Error("no tape view");
  const View = await entry.load();
  const box = document.createElement("div");
  document.body.append(box);
  const made = createRoot(box);
  root = made;
  await act(async () => made.render(createElement(View, { os: shell(), api: api as never, sub, renderSlot: () => null })));
  return box;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const event = (key: string, title: string, start: number): TapeEvent => ({
  id: `${HOST}~${key}`,
  title,
  start,
  end: start + 3_600_000,
  place: "广场",
  tz: "UTC",
  host: HOST,
  hosts: [HOST],
  crew: [],
  mods: [],
  agenda: [],
  steps: [],
  state: "",
  stateAt: 0,
  polis: CITY,
});

/** What 录制 would hand over, kept in memory; it notes what the view asked it to do. */
function deck() {
  const listeners = new Set<() => void>();
  const events = [event("near", "开幕夜", NOW - 60_000), event("far", "闭幕", NOW + 86_400_000)];
  let takes: TapeTake[] = [{ id: "did:zu:me~old", event: `${HOST}~far`, at: Date.UTC(2026, 10, 17), dur: 125_000, left: 2, block: "", pending: false }];
  const did: string[] = [];
  const parts: TapePart[] = [];
  const say = (): void => {
    for (const listener of listeners) listener();
  };
  const api: TapeApi = {
    me: "did:zu:me",
    world: () => new Map(events.map((e) => [e.id, e])),
    candidates: () => events,
    // How many files have not reached the city is read when asked: a file may be recorded after its take ends.
    takes: () => takes.map((t) => (t.id === "did:zu:me~new" ? { ...t, left: parts.length } : t)),
    storable: () => true,
    moderates: () => false,
    sttOn: () => false,
    trTo: () => "",
    setTr: async () => {},
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async begin(id, take) {
      did.push(`begin ${id} ${take.mime}`);
      return "did:zu:me~new";
    },
    async part(take, part) {
      did.push(`part ${take} ${part.n}`);
      parts.push(part);
    },
    async keep() {
      did.push("keep");
      throw new Error("files are not carried yet");
    },
    async mark(take) {
      did.push(`mark ${take}`);
    },
    async text() {},
    async transcribe() {
      throw new Error("speech-to-text is not carried yet");
    },
    async photo() {
      throw new Error("files are not carried yet");
    },
    async end(take, dur) {
      did.push(`end ${take}`);
      takes = [{ id: take, event: `${HOST}~near`, at: NOW, dur, left: 0, block: "did:zu:me~tape-new", pending: true }, ...takes];
      say();
      return "did:zu:me~tape-new";
    },
  };
  return { api, did, parts };
}

/** A microphone and a recorder that hand over one chunk of sound when stopped. */
function microphone(): void {
  const track = { stop: vi.fn() };
  vi.stubGlobal("AudioContext", undefined);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track] }) },
  });
  class Recorder extends EventTarget {
    static isTypeSupported = (type: string): boolean => type === "audio/webm;codecs=opus";
    state = "inactive";
    ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    start(): void {
      this.state = "recording";
    }
    stop(): void {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["sound"], { type: "audio/webm" }) });
      // Dispatching calls `onstop` too, as a browser's recorder does.
      this.dispatchEvent(new Event("stop"));
    }
  }
  vi.stubGlobal("MediaRecorder", Recorder);
}

test("the recorder draws the event to record, the red key and the takes already made", async () => {
  const box = await mount(deck().api);
  await drawn(box, ".tp-home");
  expect(box.querySelector(".tp-top h1")?.textContent).toBe("录制");
  // The nearest event, under way, with the person's part in it, and a way to switch to the next.
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("开幕夜");
  expect(box.querySelector(".tp-ev-t span")?.textContent).toContain("广场 · 居民");
  expect(box.querySelector(".tp-ev .tp-chip.live")?.textContent).toBe("进行中");
  expect(box.querySelector(".tp-more")?.textContent).toBe("切换活动");
  expect(box.querySelector(".tp-for")?.textContent).toBe("开幕夜");
  expect(box.querySelector(".tp-to")?.textContent).toBe("录音保存至城的服务器");
  // The take already made: its event, its length, and the files that have not reached the city.
  expect(box.querySelector(".tp-takes h4")?.textContent).toBe("已录制");
  expect(box.querySelector(".tp-take-t b")?.textContent).toBe("闭幕");
  expect(box.querySelector(".tp-take-t span")?.textContent).toContain("2:05");
  expect(box.querySelector(".tp-take .tp-chip.warn")?.textContent).toBe("2 段未上传");

  (box.querySelector(".tp-ev") as HTMLElement).click();
  await settle();
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("闭幕");
});

test("coming from an event, the recorder starts on that event", async () => {
  const box = await mount(deck().api, `${HOST}~far`);
  await drawn(box, ".tp-home");
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("闭幕");
  expect(box.querySelector("a.tp-home-b")?.getAttribute("href")).toBe(`/events/${HOST}~far`);
});

test("the red key records the event through the app: a take, a mark, its file, and its end", async () => {
  microphone();
  const { api, did } = deck();
  const box = await mount(api);
  await drawn(box, ".tp-home");

  (box.querySelector(".tp-rec") as HTMLElement).click();
  await drawn(box, ".tp-live");
  expect(did).toEqual([`begin ${HOST}~near audio/webm;codecs=opus`]);
  expect(box.querySelector(".tp-chip.rec")?.textContent).toBe("录制中");
  expect(box.querySelector(".tp-clock")?.textContent).toMatch(/^00:00:0\d$/);

  (box.querySelector('.tp-round[aria-label="标记重点"]') as HTMLElement).click();
  await settle();
  expect(did).toContain("mark did:zu:me~new");
  expect(box.querySelector('.tp-round[aria-label="标记重点"]')?.lastElementChild?.textContent).toBe("1");

  (box.querySelector(".tp-rec.stop") as HTMLElement).click();
  await drawn(box, ".tp-home");
  await vi.waitFor(() => expect(did).toContain("keep"));
  // The take is ended; its file is recorded and handed to the city, which cannot keep it yet: it stays 未上传.
  expect(did).toContain("end did:zu:me~new");
  expect(did.indexOf("part did:zu:me~new 0")).toBeLessThan(did.indexOf("keep"));
  await vi.waitFor(() => expect(box.querySelector(".tp-take .tp-chip")?.textContent).toBe("1 段未上传"));
  expect(said).toEqual(["已添加至本场活动"]);
});
