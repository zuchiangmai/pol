import { readTranscript, transcriptBytes } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import { readCaptions } from "../src/captions.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { type ArchiveDriver, driveArchive } from "./cmd-driver.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ALICE = "did:zu:alice";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 11, 2, 12, 0);
const EVENT = idOf(`${HOST}~ev1`);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x10]);
const TOKENS = [
  { text: "Hello", start: 0, end: 400, speaker: "1" },
  { text: " world.", start: 400, end: 900, speaker: "1" },
  { text: " Next", start: 2000, end: 2400, speaker: "2" },
  { text: " one.", start: 2400, end: 2900, speaker: "2" },
];

interface Stt {
  readonly fake: FakeService;
  readonly started: Record<string, unknown>[];
  finish(): void;
}

function stt(hold = false): Stt {
  const started: Record<string, unknown>[] = [];
  let finish = (): void => {};
  const done = hold ? new Promise<void>((ok) => (finish = ok)) : Promise.resolve();
  const fake: FakeService = async (call, input) => {
    if (call === "start") {
      started.push(input);
      return { job: `job-${started.length}` };
    }
    if (call === "get") {
      await done;
      return { done: true, text: "Hello world. Next one.", tokens: TOKENS };
    }
    return {};
  };
  return { fake, started, finish: () => finish() };
}

function open(options: { me?: string; services?: Record<string, FakeService> } = {}) {
  const device = start(archive, {
    me: options.me ?? ALICE,
    residents: [HOST, ALICE, COORD],
    now: NOW,
    ...(options.services ? { services: options.services } : {}),
  });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: NOW - 100_000_000,
    body: {
      title: "Pain, Posture and the Nervous System",
      about: "",
      start: NOW - 3_600_000,
      end: NOW,
      place: "4Seas",
      tz: "Asia/Bangkok",
    },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~ev1`, to: CITY, at: NOW - 99_000_000, body: { ok: true } });
  const api = driveArchive(device.model<ArchiveModel>("archive"));
  const read = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };
  return { device, api, read };
}

async function until(read: () => Promise<Archive>, ok: (w: Archive) => boolean): Promise<Archive> {
  let w = await read();
  for (let i = 0; i < 50 && !ok(w); i++) w = await read();
  return w;
}

async function deckWithAudio(api: ArchiveDriver, read: () => Promise<Archive>): Promise<string> {
  await read();
  const deckId = await api.addDeck(EVENT, {
    title: "Pain, Posture and the Nervous System",
    bytes: PDF,
    type: "application/pdf",
    name: "talk.pdf",
    pages: 15,
    audio: { bytes: MP3, mime: "audio/mpeg", dur: 3_133_000, name: "talk.mp3" },
  });
  const take = (await read()).blocks.get(deckId ?? "")?.take;
  if (!take) throw new Error("expected the deck's take");
  return take;
}

describe("a recording's transcript: the city's transcription and captions files", () => {
  test("a slide transcript made from a local audio file is transcribed by the city and keeps the transcript on its take", async () => {
    const s = stt();
    const { device, api, read } = open({ services: { stt: s.fake } });
    const take = await deckWithAudio(api, read);
    const w = await until(read, (x) => x.tapes.get(take)?.text === true);
    expect(s.started).toHaveLength(1);
    expect(s.started[0]?.mime).toBe("audio/mpeg");
    const tp = w.tapes.get(take);
    expect(tp?.text).toBe(true);
    expect(tp?.segs).toEqual([
      { t: 0, d: 900, sp: "1", text: "Hello world." },
      { t: 2000, d: 900, sp: "2", text: "Next one." },
    ]);
    expect(w.stt).toBeUndefined();
    const [held] = device.records("tape/take");
    expect(held?.header.key).toBe(take.slice(ALICE.length + 1));
    const body = held?.body as { text?: { file: string }; parts?: unknown[] } | undefined;
    expect(body?.parts).toHaveLength(1);
    const bytes = device.files.get(body?.text?.file ?? "")?.bytes;
    expect(bytes && readTranscript(bytes)?.segs).toHaveLength(2);
    await expect(api.transcribeTake?.(take)).rejects.toThrow("This recording already has a transcript.");
  });

  test("only the take's recorder transcribes or imports, and only where the city transcribes", async () => {
    const s = stt();
    const { device, api, read } = open({ services: { stt: s.fake } });
    const take = await deckWithAudio(api, read);
    await until(read, (x) => x.tapes.get(take)?.text === true);
    device.as(COORD, ["coordinator"], true);
    await read();
    await expect(api.importTranscript?.(take, "1\n00:00:01,000 --> 00:00:02,000\nHi\n")).rejects.toThrow("You don’t have permission.");
    device.as(ALICE);
    device.serve("stt", undefined);
    device.seed(ALICE, {
      type: "tape/take",
      key: "bare",
      to: CITY,
      at: NOW - 10_000,
      body: { event: `${HOST}~ev1`, title: "Bare", start: NOW - 20_000, end: NOW - 10_000 },
    });
    const w = await read();
    expect(w.transcribe).toBeUndefined();
    await expect(api.transcribeTake?.(`${ALICE}~bare`)).rejects.toThrow("Transcription isn’t turned on in this city.");
    device.as(COORD, ["coordinator"], true);
    await read();
    await expect(api.transcribeTake?.(`${ALICE}~bare`)).rejects.toThrow("You don’t have permission.");
  });

  test("a transcription the page left goes on when it opens again, from the job the city already has", async () => {
    const first = stt(true);
    const one = open({ services: { stt: first.fake } });
    const take = await deckWithAudio(one.api, one.read);
    for (let i = 0; i < 20 && first.started.length === 0; i++) await one.device.settle();
    expect(first.started).toHaveLength(1);
    expect((await one.read()).stt?.get(take)).toBe("");
    one.device.dispose();
    const jobs = [...one.device.kept].filter(([path]) => path.startsWith("arc/pref\u0000stt"));
    expect(jobs.map(([, v]) => v)).toEqual([{ stt: [{ take, n: 0, job: "job-1" }] }]);

    const again = stt();
    const two = open({ services: { stt: again.fake } });
    for (const [path, value] of jobs) two.device.kept.set(path, value);
    for (const r of one.device.records()) {
      const h = r.header;
      if ((h.type === "tape/take" || h.type === "arc/deck") && r.body)
        two.device.seed(h.by, { type: h.type, key: h.key, ...(h.to ? { to: h.to } : {}), at: Number(h.at), body: r.body });
    }
    for (const [cid, f] of one.device.files) two.device.files.set(cid, f);
    const w = await until(two.read, (x) => x.tapes.get(take)?.text === true);
    expect(again.started).toHaveLength(0);
    expect(w.tapes.get(take)?.segs.map((x) => x.text)).toEqual(["Hello world.", "Next one."]);
    expect([...two.device.kept].find(([path]) => path === "arc/pref\u0000stt")?.[1]).toEqual({ stt: [] });
  });

  test("an SRT file replaces a take's transcript, naming its speakers", async () => {
    const { device, api, read } = open();
    const old = transcriptBytes({ segs: [{ t: 0, d: 1000, sp: "1", text: "old" }] });
    const kept = await device.ctx.files.put(old, "application/json");
    device.seed(ALICE, {
      type: "tape/take",
      key: "t1",
      to: CITY,
      at: NOW - 10_000,
      body: {
        event: `${HOST}~ev1`,
        title: "Talk",
        start: NOW - 20_000,
        end: NOW - 10_000,
        text: { file: kept.cid, size: old.length, blob: kept.ref },
      },
    });
    await read();
    const srt = [
      "1",
      "00:00:01,500 --> 00:00:04,000",
      "Dr. Kim L: Pain is a signal.",
      "",
      "2",
      "00:00:04,000 --> 00:00:06,250",
      "It is not damage.",
      "",
      "3",
      "00:01:00,000 --> 00:01:02,000",
      "Guest: <i>A question?</i>",
      "",
    ].join("\r\n");
    expect(await api.importTranscript?.(`${ALICE}~t1`, srt)).toBe(3);
    await api.loadTapes?.([`${ALICE}~t1`]);
    const tp = (await read()).tapes.get(`${ALICE}~t1`);
    expect(tp?.segs).toEqual([
      { t: 1500, d: 2500, sp: "1", text: "Pain is a signal." },
      { t: 4000, d: 2250, sp: "1", text: "It is not damage." },
      { t: 60_000, d: 2000, sp: "2", text: "A question?" },
    ]);
    expect(tp?.names.get("1")).toBe("Dr. Kim L");
    expect(tp?.names.get("2")).toBe("Guest");
    await expect(api.importTranscript?.(`${ALICE}~t1`, "just words")).rejects.toThrow(
      "This file has no timed captions. Choose an SRT or WebVTT file.",
    );
  });
});

test("WebVTT cues read with voice tags, hour-less times, notes skipped, and no names when none are given", () => {
  const vtt = [
    "WEBVTT",
    "",
    "NOTE made by hand",
    "",
    "intro",
    "00:05.000 --> 00:07.500 align:start",
    "<v Dr. Kim L>Welcome &amp; thanks.</v>",
    "",
    "00:08.000 --> 00:09.000",
    "Sit tall.",
  ].join("\n");
  expect(readCaptions(vtt)).toEqual({
    segs: [
      { t: 5000, d: 2500, sp: "1", text: "Welcome & thanks." },
      { t: 8000, d: 1000, sp: "1", text: "Sit tall." },
    ],
    speakers: [{ sp: "1", name: "Dr. Kim L" }],
  });
  expect(readCaptions("00:00:01.000 --> 00:00:02.000\nWell, to sum up: rest.")).toEqual({
    segs: [{ t: 1000, d: 1000, sp: "", text: "Well, to sum up: rest." }],
    speakers: [],
  });
  expect(readCaptions("00:00:01.000 --> 00:00:02.000\nPlain words.")?.speakers).toEqual([]);
  expect(readCaptions("WEBVTT\n\nnothing timed")).toBeUndefined();
});
