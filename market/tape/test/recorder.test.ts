// @vitest-environment happy-dom
//
// 录制's recorder (client/recorder.ts), on the page's side, with the
// microphone, the recorder and the clock stood in for: a take is cut into
// five-minute files handed to the model, each transcribed where the city
// transcribes and its words shown; a part the host does not hold yet is
// handed again later, and a failure stops transcription until 重试; the page
// going ends a take still running and asks nothing more.

import { cell } from "@pol/app-kit";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { recorderOf } from "../src/client/recorder.ts";
import type { TapeDesk, TapeHeard, TapeModel } from "../src/model.ts";
import * as data from "./screens/data.ts";

const PART = 5 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers({ now: data.NOW });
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A model as 录制 hands it over, kept in memory; it notes what the recorder asked it to do, and hears as told. */
function modelOf(stt: boolean, heard: (n: number) => Promise<TapeHeard> = async () => ({ done: true, segs: [] })) {
  const did: string[] = [];
  const desk = cell<TapeDesk>({
    me: data.ME,
    city: data.CITY,
    resident: true,
    stt,
    events: new Map(data.EVENTS.map((e) => [e.id, e])),
    candidates: [data.OPEN, data.CLOSE],
    takes: [],
  });
  let transcribe: (n: number) => Promise<string> = async () => "job";
  const model: Pick<TapeModel, "begin" | "part" | "mark" | "transcribe" | "heard" | "photo" | "end"> = {
    begin: async (id, take) => {
      did.push(`begin ${id} ${take.mime}`);
      return data.TAKE;
    },
    part: async (take, part, bytes) => {
      did.push(`part ${take} ${part.n} ${part.t0} ${bytes.length}`);
      return "bafkreifile";
    },
    mark: async (take, t) => void did.push(`mark ${take} ${t}`),
    transcribe: async (take, n) => {
      did.push(`transcribe ${take} ${n}`);
      return transcribe(n);
    },
    heard: async (take, n, job) => {
      did.push(`heard ${take} ${n} ${job}`);
      return heard(n);
    },
    photo: async () => "",
    end: async (take, dur) => {
      did.push(`end ${take} ${dur}`);
      return `${data.ME}~tape-t9`;
    },
  };
  const said: string[] = [];
  const recorder = recorderOf({
    model,
    desk,
    say: (text, bad) => void said.push(bad ? `! ${text}` : text),
    t: (s, values) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(values?.[k] ?? "")),
  });
  return {
    recorder,
    did,
    said,
    setTranscribe: (f: typeof transcribe): void => {
      transcribe = f;
    },
  };
}

test("a take is cut into five-minute files, each handed to the model and, where the city transcribes, its words shown", async () => {
  const words = [{ t: 1000, d: 500, sp: "1-1", text: "大家好" }];
  const { recorder, did, said } = modelOf(true, async () => ({ done: true, segs: words }));
  // The page looks at it.
  const off = recorder.rec.subscribe(() => {});
  await recorder.start(data.OPEN);
  expect(did).toEqual([`begin ${data.OPEN.id} audio/webm;codecs=opus`]);
  expect(recorder.rec.getSnapshot()).toMatchObject({ take: data.TAKE, started: data.NOW, marks: 0, stt: "on", closing: false });

  await vi.advanceTimersByTimeAsync(65_000);
  await recorder.mark();
  expect(did).toContain(`mark ${data.TAKE} 65000`);
  expect(recorder.rec.getSnapshot()?.marks).toBe(1);

  // Five minutes in: the first file is handed over, transcribed, and its words are shown.
  await vi.advanceTimersByTimeAsync(PART - 65_000);
  expect(did).toContain(`part ${data.TAKE} 0 0 5`);
  expect(did).toContain(`transcribe ${data.TAKE} 0`);
  expect(did).toContain(`heard ${data.TAKE} 0 job`);
  expect(recorder.rec.getSnapshot()?.shown).toEqual(words);

  await recorder.stop();
  expect(did).toContain(`part ${data.TAKE} 1 ${PART} 5`);
  expect(did).toContain(`end ${data.TAKE} ${PART}`);
  expect(recorder.rec.getSnapshot()).toBeNull();
  expect(said).toEqual(["已添加至本场活动"]);
  off();
});

test("a part the host does not hold yet is handed again later; a failure stops transcription until 重试", async () => {
  const { recorder, did, setTranscribe } = modelOf(true, async () => ({ done: false, segs: [] }));
  const off = recorder.rec.subscribe(() => {});
  let tries = 0;
  setTranscribe(async () => {
    tries += 1;
    if (tries === 1) throw Object.assign(new Error("gone"), { word: "gone" });
    if (tries === 2) throw Object.assign(new Error("转写服务繁忙，请稍后重试"), { word: "busy", step: "wait" });
    if (tries === 3) throw new Error("本城的转写额度已用完");
    return "job";
  });
  await recorder.start(data.OPEN);
  await vi.advanceTimersByTimeAsync(PART);
  // Not held yet: waited for quietly, then handed again; busy: said, and waited for.
  expect(tries).toBe(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(tries).toBe(2);
  expect(recorder.rec.getSnapshot()).toMatchObject({ stt: "retry", why: "转写服务繁忙，请稍后重试" });
  // Something a person must see to: stopped, saying why.
  await vi.advanceTimersByTimeAsync(5000);
  expect(tries).toBe(3);
  expect(recorder.rec.getSnapshot()).toMatchObject({ stt: "failed", why: "本城的转写额度已用完" });
  // 重试: the part is handed again, and asked after every few seconds until done.
  recorder.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(tries).toBe(4);
  expect(recorder.rec.getSnapshot()).toMatchObject({ stt: "on", why: "" });
  const asked = did.filter((x) => x.startsWith("heard")).length;
  await vi.advanceTimersByTimeAsync(3000);
  expect(did.filter((x) => x.startsWith("heard")).length).toBe(asked + 1);

  // The page goes: the take is ended and kept, and nothing more is asked.
  off();
  await vi.advanceTimersByTimeAsync(0);
  expect(did).toContain(`end ${data.TAKE} ${PART + 10_000}`);
  expect(recorder.rec.getSnapshot()).toBeNull();
  const after = did.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(did.length).toBe(after);
});

test("where the city does not transcribe, nothing is handed to it; the clock moves every second while recording, every minute otherwise", async () => {
  const { recorder, did } = modelOf(false);
  const times: number[] = [];
  const offClock = recorder.clock.subscribe(() => times.push(recorder.clock.getSnapshot()));
  const off = recorder.rec.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(60_000);
  expect(times).toEqual([data.NOW + 60_000]);
  await recorder.start(data.OPEN);
  expect(recorder.rec.getSnapshot()?.stt).toBe("");
  times.length = 0;
  await vi.advanceTimersByTimeAsync(3000);
  expect(times.slice(-3)).toEqual([data.NOW + 61_000, data.NOW + 62_000, data.NOW + 63_000]);
  await vi.advanceTimersByTimeAsync(PART);
  expect(did.some((x) => x.startsWith("transcribe"))).toBe(false);
  await recorder.stop();
  off();
  offClock();
});

test("a browser with no recorder says so, and nothing is begun", async () => {
  vi.stubGlobal("MediaRecorder", undefined);
  const { recorder, did } = modelOf(false);
  await expect(recorder.start(data.OPEN)).rejects.toThrow("此浏览器不支持录音");
  expect(did).toEqual([]);
  expect(recorder.rec.getSnapshot()).toBeNull();
});
