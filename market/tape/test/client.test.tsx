// @vitest-environment happy-dom
//
// 录制's interface plugin (client/index.ts). On dsh's registry the plugin
// comes up with the app's model, draws the page in `main` under the layout's
// frame, and goes with the app, taking the page off. The red key records
// through the model with the microphone stood in for; leaving the page ends a
// take still running and keeps it. With no network the page opens on the
// app's own model, records, and says what has not reached the city.

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as tape from "../src/index.ts";
import type { TapeDesk, TapeModel, TapeTake } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;

beforeEach(() => {
  // The sample events run around data.NOW (which one is on now); the clock stands there, and nothing else is faked.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  // A microphone, and a recorder that hands over one chunk of sound when stopped.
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
});

afterEach(async () => {
  vi.useRealTimers();
  await root?.fiber.dispose();
  root = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** A model as 录制 hands it over, kept in memory; it notes what it was asked to do. */
function modelOf() {
  const did: string[] = [];
  const desk = cell<TapeDesk>({
    me: data.ME,
    city: data.CITY,
    resident: true,
    stt: false,
    events: new Map(data.EVENTS.map((e) => [e.id, e])),
    candidates: [data.OPEN, data.CLOSE],
    takes: [],
  });
  const take = (over: Partial<TapeTake>): TapeTake => ({
    id: data.TAKE,
    event: data.OPEN.id,
    at: Date.now(),
    dur: 0,
    left: 0,
    sent: 0,
    block: "",
    pending: true,
    ...over,
  });
  const model: TapeModel = {
    sources: { desk },
    begin: async (id, t) => {
      did.push(`begin ${id} ${t.mime}`);
      desk.set({ ...desk.getSnapshot(), takes: [take({})] });
      return data.TAKE;
    },
    part: async (id, part, bytes) => {
      did.push(`part ${id} ${part.n} ${bytes.length}`);
      desk.set({ ...desk.getSnapshot(), takes: [take({ left: 1 })] });
      return "bafkreifile";
    },
    mark: async (id) => void did.push(`mark ${id}`),
    transcribe: async () => "job",
    heard: async () => ({ done: true, segs: [] }),
    photo: async () => "",
    end: async (id) => {
      did.push(`end ${id}`);
      desk.set({ ...desk.getSnapshot(), takes: [take({ left: 1, block: `${data.ME}~tape-t9` })] });
      return `${data.ME}~tape-t9`;
    },
  };
  return { model, did };
}

/** The page's layer (in `city`, when given), the app handing `m` through the door, and the plugin. */
async function up(m: TapeModel, held?: { readonly did: string; readonly city: unknown }) {
  root = new Context();
  root.provide("keys", { did: () => data.ME });
  if (held) root.provide("city", held.city);
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, held ? { city: held.did, label: data.CITY_NAME } : {});
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("tape")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("tape", m) }, "tape"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("tape")).toBe(true));
  const { box } = frame;
  frame.open("tape");
  await vi.waitFor(() => expect(box.querySelector(".tp-home")).not.toBeNull(), { timeout: 5000 });
  return { app, box, frame };
}

const press = async (box: HTMLElement, selector: string): Promise<void> => {
  const found = box.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`nothing to press: ${selector}`);
  await act(async () => found.click());
};

test("the plugin comes up with the app's model, draws the page in main, and goes with the app", async () => {
  const { model } = modelOf();
  const { app, box, frame } = await up(model);
  // Beside the shell's own pages (shell.*), the app's page under its name.
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["tape"]);
  expect(box.querySelector(".v2bar h1")?.textContent).toBe("tape");
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("开幕夜");
  await press(box, ".tp-ev");
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("闭幕");
  frame.open("elsewhere");
  await vi.waitFor(() => expect(box.querySelector(".tp")).toBeNull());
  frame.open("tape");
  await vi.waitFor(() => expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("闭幕"));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".tp")).toBeNull());
  expect(root?.ui.has("tape")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "tape")).toBe(false);
});

test("the red key records the event through the model: a take, a mark, its file, and its end", async () => {
  const { model, did } = modelOf();
  const { box } = await up(model);

  await press(box, ".tp-rec");
  await vi.waitFor(() => expect(box.querySelector(".tp-live")).not.toBeNull());
  expect(did).toEqual([`begin ${data.OPEN.id} audio/webm;codecs=opus`]);
  expect(box.querySelector(".tp-chip.rec")?.textContent).toBe("录制中");
  expect(box.querySelector(".tp-clock")?.textContent).toMatch(/^00:00:0\d$/);

  await press(box, '.tp-round[aria-label="标记重点"]');
  await vi.waitFor(() => expect(box.querySelector('.tp-round[aria-label="标记重点"]')?.lastElementChild?.textContent).toBe("1"));
  expect(did).toContain(`mark ${data.TAKE}`);

  await press(box, ".tp-rec.stop");
  await vi.waitFor(() => expect(box.querySelector(".tp-home")).not.toBeNull());
  // The take is ended; its file, with its bytes, is handed to the model, which keeps it here until the city has it.
  expect(did).toContain(`part ${data.TAKE} 0 5`);
  expect(did).toContain(`end ${data.TAKE}`);
  await vi.waitFor(() => expect(box.querySelector(".tp-take .tp-chip")?.textContent).toBe("1 段未上传"));
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("已添加至本场活动"));
});

test("leaving the page while recording ends the take and keeps it", async () => {
  const { model, did } = modelOf();
  const { box, frame } = await up(model);
  await press(box, ".tp-rec");
  await vi.waitFor(() => expect(box.querySelector(".tp-live")).not.toBeNull());

  frame.open("elsewhere");
  await vi.waitFor(() => expect(did).toContain(`end ${data.TAKE}`));
  expect(did).toContain(`part ${data.TAKE} 0 5`);
  frame.open("tape");
  await vi.waitFor(() => expect(box.querySelector(".tp-home")).not.toBeNull());
});

test("with no network, the page opens on the app's own model, records, and says what has not reached the city", async () => {
  const device = start(tape, { me: data.ME, residents: [data.ME, data.HOST], offline: true, now: data.NOW });
  // The person's own event, kept on this device: theirs to record whether or not it is on the calendar yet.
  device.seed(data.ME, {
    type: "ev/event",
    key: "open",
    to: data.CITY,
    body: { title: "开幕夜", start: data.NOW - 1_800_000, end: data.NOW + 5_400_000, place: "广场", about: "" },
  });
  const model = device.model<TapeModel>("tape");
  await device.settle();
  const { box } = await up(model, { did: data.CITY, city: device.ctx.city });
  await vi.waitFor(() => expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("开幕夜"));

  await press(box, ".tp-rec");
  await vi.waitFor(() => expect(box.querySelector(".tp-live")).not.toBeNull());
  await press(box, '.tp-round[aria-label="标记重点"]');
  await press(box, ".tp-rec.stop");
  await vi.waitFor(() => expect(box.querySelector(".tp-home")).not.toBeNull());
  await device.settle();
  // Written on this device first: the take with its mark and its file in it, and its note in the archive, none sent yet.
  expect(device.records("tape/take").map((r) => r.pending)).toEqual([true]);
  expect((device.records("tape/take")[0]?.body as { marks?: unknown[] } | undefined)?.marks).toHaveLength(1);
  expect(device.records("arc/item").map((r) => r.pending)).toEqual([true]);
  await vi.waitFor(() => expect(box.querySelector(".tp-take .tp-chip.warn")?.textContent).toBe("1 段未上传"));
});
