import { failure, start, type TestOptions } from "@pol/app-kit/testing";
import type { TapeApi } from "@pol/app-kit/views/tape";
import { expect, test } from "vitest";
import { NO_STT } from "../src/deck.ts";
import * as tape from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const residents = ["did:zu:host", "did:zu:resident", "did:zu:other"];
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const event = (title: string, start: number, extra: object = {}) => ({
  title,
  start,
  end: start + 3_600_000,
  place: "广场",
  about: "",
  ...extra,
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function city(me: string, options: Pick<TestOptions, "resident" | "services" | "offline"> = {}) {
  const device = start(tape, { me, residents, now: NOW, ...options });
  // The host is a curator, so what they put on the calendar is on it.
  device.office("curator", [HOST]);
  device.seed(HOST, { type: "ev/event", key: "near", to: CITY, body: event("开幕夜", NOW + 600_000) });
  device.seed(HOST, { type: "ev/event", key: "far", to: CITY, body: event("闭幕", NOW + 86_400_000) });
  device.seed(HOST, { type: "ev/event", key: "off", to: CITY, body: event("取消了的", NOW, { cancelled: true }) });
  // Someone else's event that no one reviewed: not on the calendar yet.
  device.seed("did:zu:other", { type: "ev/event", key: "wait", to: CITY, body: event("待审的", NOW) });
  return device;
}

async function deck(device: ReturnType<typeof city>): Promise<TapeApi> {
  const shown = device.shown();
  expect(shown?.view).toBe("tape");
  // The records were put there behind the app's back: say so, as the kernel's store says when records arrive.
  device.online(true);
  await settle();
  return shown?.api as TapeApi;
}

test("a resident records an event: the take, its files, a mark, its transcript, and its end in the archive", async () => {
  const device = city("did:zu:resident");
  const api = await deck(device);
  expect(api.me).toBe("did:zu:resident");
  // Only events on the calendar, not cancelled, nearest first.
  expect(api.candidates().map((e) => e.title)).toEqual(["开幕夜", "闭幕"]);
  const e = api.candidates()[0];
  if (e === undefined) throw new Error("no event");
  expect(e).toMatchObject({ id: `${HOST}~near`, place: "广场", host: HOST, polis: CITY, state: "" });
  expect(api.storable(e)).toBe(true);
  expect(api.moderates(e)).toBe(false);
  expect(api.world().get(`${HOST}~off`)?.state).toBe("cancelled");
  expect(api.takes()).toEqual([]);

  const take = await api.begin(e.id, { mime: "audio/webm;codecs=opus" });
  expect(device.records("tape/take")[0]?.body).toEqual({ event: e.id, title: "开幕夜", start: NOW, mime: "audio/webm;codecs=opus" });
  expect(take).toBe(`did:zu:resident~${device.records("tape/take")[0]?.header.key}`);

  const sound = new Uint8Array([1, 2, 3, 4]);
  const cid = await api.part(take, { n: 0, t0: 0, dur: 300_000, mime: "audio/webm", lv: "0123x9" }, sound);
  // The bytes are kept on this device at once, and the record names them with a blob reference.
  expect(device.files.get(cid)).toMatchObject({ type: "audio/webm", state: "sent" });
  const part = device.records("tape/part")[0]?.body as Record<string, unknown>;
  expect(part).toMatchObject({ take, n: 0, file: cid, size: 4, t0: 0, dur: 300_000, mime: "audio/webm", lv: "01239" });
  expect(part.blob).toMatchObject({ $type: "blob", mime: "audio/webm", size: 4 });
  expect(String((part.blob as { ref: unknown }).ref)).toBe(cid);
  expect(api.sent(take)).toBe(300_000);
  // A photo: kept here too, and put into the archive with the event.
  const photo = await api.photo(take, { bytes: new Uint8Array([9, 9]), type: "image/jpeg", w: 640, h: 480, title: "现场 · 0:42" });
  const [pic] = device.records("arc/file");
  expect(pic?.body).toMatchObject({
    kind: "image",
    title: "现场 · 0:42",
    w: 640,
    h: 480,
    event: e.id,
    file: { type: "image/jpeg", size: 2 },
  });
  expect(photo).toBe(`did:zu:resident~${pic?.header.key}`);
  // The city runs no speech-to-text here: it is off, and asking says so.
  expect(api.sttOn(e)).toBe(false);
  await expect(api.transcribe(take, 0)).rejects.toThrow(NO_STT);

  await api.mark(take, 65_000.4);
  expect(device.records("tape/mark")[0]?.body).toEqual({ take, at: 65_000 });

  device.tick(300_000);
  const block = await api.end(take, 300_000);
  const ended = device.records("tape/take")[0]?.body as { start: number; end: number };
  expect(ended.end - ended.start).toBe(300_000);
  const [note] = device.records("arc/item");
  expect(note?.body).toMatchObject({ kind: "note", title: "录音 · 开幕夜", event: e.id, tags: ["录制"] });
  expect(String(note?.body?.text)).toContain("01:05 重点");
  expect(block).toBe(`did:zu:resident~tape-${device.records("tape/take")[0]?.header.key}`);

  // The list of takes: its event, its length from its files, none left to reach the city, its archive item.
  expect(api.takes()).toEqual([{ id: take, event: e.id, at: NOW, dur: 300_000, left: 0, block, pending: false }]);
});

test("the city's speech-to-text service writes a part down: handed its file, asked again until done", async () => {
  let asked = 0;
  const device = city("did:zu:resident", {
    services: {
      stt: async (call, input) => {
        if (call === "start") return { job: "j1" };
        if (input.job !== "j1") throw failure("gone");
        asked += 1;
        if (asked < 2) return { done: false };
        return {
          done: true,
          text: "大家好。欢迎",
          tokens: [
            { text: "大家", start: 1000, end: 1400, speaker: "1" },
            { text: "好。", start: 1400, end: 1800, speaker: "1" },
            { text: "欢迎", start: 5000, end: 5600, speaker: "2" },
          ],
        };
      },
    },
  });
  const api = await deck(device);
  const e = api.candidates()[0];
  if (e === undefined) throw new Error("no event");
  expect(api.sttOn(e)).toBe(true);
  expect(api.translates()).toBe(false);
  const take = await api.begin(e.id, { mime: "audio/webm" });
  const cid = await api.part(take, { n: 2, t0: 600_000, dur: 300_000, mime: "audio/webm", lv: "" }, new Uint8Array([5, 6]));

  const job = await api.transcribe(take, 2);
  expect(job).toBe("j1");
  const start = device.calls[0];
  expect(start).toMatchObject({ service: "stt", call: "start", input: { mime: "audio/webm" } });
  expect(String(start?.input.ref)).toBe(cid);
  // Not done yet: nothing is written, and the page asks again.
  expect(await api.heard(take, 2, job)).toEqual({ done: false, segs: [] });
  expect(device.records("tape/text")).toEqual([]);
  const done = await api.heard(take, 2, job);
  // Times are put on the take's clock; speakers are told apart within the part only.
  const segs = [
    { t: 601_000, d: 800, sp: "3-1", text: "大家好。" },
    { t: 605_000, d: 600, sp: "3-2", text: "欢迎" },
  ];
  expect(done).toEqual({ done: true, segs });
  expect(device.records("tape/text").map((r) => r.body)).toEqual([{ take, segs }]);
  // Asked once more, the same record is written in the same place.
  await api.heard(take, 2, job);
  expect(device.records("tape/text")).toHaveLength(1);

  // The host saying no comes back as the service's failure, for the page to show.
  device.serve("stt", async () => {
    throw failure("full");
  });
  await expect(api.transcribe(take, 2)).rejects.toMatchObject({ word: "full" });
  // The city turns the service off: transcription is off again.
  device.serve("stt", undefined);
  expect(api.sttOn(e)).toBe(false);
});

test("with no way to the city a part is still kept and recorded; it is left to send, and transcription waits", async () => {
  const device = city("did:zu:resident", { services: { stt: async () => ({ job: "j" }) } });
  const api = await deck(device);
  const e = api.candidates()[0];
  if (e === undefined) throw new Error("no event");
  device.online(false);
  const take = await api.begin(e.id, { mime: "audio/webm" });
  const cid = await api.part(take, { n: 0, t0: 0, dur: 300_000, mime: "audio/webm", lv: "1" }, new Uint8Array([7]));
  expect(device.files.get(cid)?.state).toBe("pending");
  expect(api.takes()[0]?.left).toBe(1);
  expect(api.sent(take)).toBe(0);
  await expect(api.transcribe(take, 0)).rejects.toMatchObject({ word: "offline" });
  device.online(true);
  await settle();
  expect(api.takes()[0]?.left).toBe(0);
  expect(api.sent(take)).toBe(300_000);
});

test("the host records their own event before it is reviewed; someone who is not a resident records only their own", async () => {
  const device = city("did:zu:other", { resident: false });
  const api = await deck(device);
  // Their own event, waiting for review, is theirs to record; the host's events are not.
  expect(api.candidates().map((e) => e.title)).toEqual(["待审的"]);
  const theirs = api.world().get("did:zu:other~wait");
  if (theirs === undefined) throw new Error("no event");
  expect(api.moderates(theirs)).toBe(true);
  expect(api.storable(theirs)).toBe(false);
  // Refused in the action itself, not only left out of the list.
  await expect(api.begin(`${HOST}~near`, { mime: "" })).rejects.toThrow("你不能为这场活动录音");
  await expect(api.begin(`${HOST}~off`, { mime: "" })).rejects.toThrow("你不能为这场活动录音");
  expect(device.records("tape/take")).toEqual([]);
});

test("records of someone else's take are refused", async () => {
  const device = city("did:zu:resident");
  device.seed("did:zu:other", {
    type: "tape/take",
    key: "t1",
    to: CITY,
    body: { event: `${HOST}~near`, title: "开幕夜", start: NOW },
  });
  const api = await deck(device);
  await expect(api.mark("did:zu:other~t1", 1000)).rejects.toThrow("这段录音不是你录制的");
  await expect(api.end("did:zu:other~t1", 1000)).rejects.toThrow("这段录音不是你录制的");
  expect(api.takes()).toEqual([]);
});

test("with no way to the city a take is still begun and marked, kept here until the city can be reached", async () => {
  const device = city("did:zu:resident");
  const api = await deck(device);
  device.online(false);
  const e = api.candidates()[0];
  if (e === undefined) throw new Error("no event");
  const take = await api.begin(e.id, { mime: "audio/mp4" });
  await api.mark(take, 1000);
  expect(device.records("tape/mark")[0]?.pending).toBe(true);
  expect(api.takes()[0]?.pending).toBe(true);
  device.online(true);
  await settle();
  expect(api.takes()[0]?.pending).toBe(false);
});

test("the caption language is kept on this device, and only a known one", async () => {
  const device = city("did:zu:resident");
  const api = await deck(device);
  expect(api.trTo()).toBe("");
  await api.setTr("ja");
  expect(api.trTo()).toBe("ja");
  expect([...device.kept.values()]).toEqual([{ lang: "ja" }]);
  await api.setTr("xx");
  expect(api.trTo()).toBe("");
});
