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
function shell(coordinator = false): ViewOs {
  const quiet = (): (() => void) => () => {};
  // A coordinator here lives in the city and manages it; otherwise no city is read.
  const here = coordinator ? { id: CITY, name: "本城", members: new Set(["did:zu:me"]) } : null;
  const city = {
    now: () => null,
    list: () => [],
    go: () => {},
    ready: () => true,
    watch: quiet,
    on: quiet,
    get: () => here as never,
    role: () => "",
    can: () => coordinator,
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
async function mount(api: TapeApi, sub = "", coordinator = false): Promise<HTMLElement> {
  const entry = views.tape;
  if (entry === undefined) throw new Error("no tape view");
  const View = await entry.load();
  const box = document.createElement("div");
  document.body.append(box);
  const made = createRoot(box);
  root = made;
  await act(async () => made.render(createElement(View, { os: shell(coordinator), api: api as never, sub, renderSlot: () => null })));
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
function deck(stt = false) {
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
    sttOn: () => stt,
    translates: () => false,
    sent: () => 0,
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
    async part(take, part, bytes) {
      did.push(`part ${take} ${part.n} ${bytes.length}`);
      parts.push(part);
      return "bafkreifile";
    },
    async mark(take) {
      did.push(`mark ${take}`);
    },
    async transcribe(take, n) {
      did.push(`transcribe ${take} ${n}`);
      return "job";
    },
    async heard(take, n, job) {
      did.push(`heard ${take} ${n} ${job}`);
      return { done: true, segs: [{ t: 0, d: 500, sp: "1-1", text: "大家好" }] };
    },
    async photo() {
      did.push("photo");
      return "did:zu:me~pic";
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

test("where the city does not transcribe, a coordinator reads the line alone: the host runs no service to set a key for", async () => {
  const box = await mount(deck().api, "", true);
  await drawn(box, ".tp-off");
  expect(box.querySelector(".tp-off")?.textContent).toBe("本城尚未启用转写");
  expect(box.querySelector(".tp-off a")).toBeNull();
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
  // The take is ended; its file, with its bytes, is handed to the app, which keeps it here until the city has it: 未上传.
  await vi.waitFor(() => expect(did).toContain("part did:zu:me~new 0 5"));
  expect(did).toContain("end did:zu:me~new");
  await vi.waitFor(() => expect(box.querySelector(".tp-take .tp-chip")?.textContent).toBe("1 段未上传"));
  expect(said).toEqual(["已添加至本场活动"]);
  // The city runs no speech-to-text here: nothing is handed to it.
  expect(did.some((x) => x.startsWith("transcribe"))).toBe(false);
});

test("where the city transcribes, each kept part is handed to it and asked after until done; nothing to translate", async () => {
  microphone();
  const { api, did } = deck(true);
  const box = await mount(api);
  await drawn(box, ".tp-home");
  expect(box.querySelector(".tp-tr")).toBeNull();
  expect(box.querySelector(".tp-to")?.textContent).toBe("声音将发送至 Soniox 转写 · 录音保存至城的服务器");
  (box.querySelector(".tp-rec") as HTMLElement).click();
  await drawn(box, ".tp-live");
  expect(box.querySelector(".tp-quiet")?.textContent).toBe("开始说话后显示文字");
  (box.querySelector(".tp-rec.stop") as HTMLElement).click();
  await vi.waitFor(() => expect(did).toContain("heard did:zu:me~new 0 job"));
  expect(did.indexOf("part did:zu:me~new 0 5")).toBeLessThan(did.indexOf("transcribe did:zu:me~new 0"));
});
