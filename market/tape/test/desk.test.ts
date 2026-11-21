// 录制's model, driven as its interface plugin drives it: the desk read from
// the records on this device (the calendar, the person's takes), the same
// reference while nothing changed, and the actions the recorder records a
// take with. A take is one record and a few files (app-kit kinds/tape.ts):
// each action writes the take's record again.

import { readTranscript, type TakeBody } from "@pol/app-kit";
import { failure, start, type TestOptions } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { NO_STT } from "../src/desk.ts";
import * as tape from "../src/index.ts";
import type { TapeModel } from "../src/model.ts";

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

async function model(device: ReturnType<typeof city>): Promise<TapeModel> {
  const shown = device.model<TapeModel>("tape");
  await device.settle();
  // The office and the records were put there behind the app's back: say so, as the kernel's store says when records arrive.
  device.online(true);
  await device.settle();
  return shown;
}

test("a resident records an event: the take, its files, a mark, a photo, and its end in the archive", async () => {
  const device = city("did:zu:resident");
  const tapeModel = await model(device);
  const desk = () => tapeModel.sources.desk.getSnapshot();
  expect(desk()).toMatchObject({ me: "did:zu:resident", city: CITY, resident: true, stt: false });
  // Only events on the calendar, not cancelled.
  expect(desk().candidates.map((e) => e.title)).toEqual(["开幕夜", "闭幕"]);
  const e = desk().candidates.find((x) => x.title === "开幕夜");
  if (e === undefined) throw new Error("no event");
  expect(e).toMatchObject({ id: `${HOST}~near`, place: "广场", host: HOST, polis: CITY, state: "" });
  expect(desk().events.get(`${HOST}~off`)?.state).toBe("cancelled");
  expect(desk().takes).toEqual([]);

  const take = await tapeModel.begin(e.id, { mime: "audio/webm;codecs=opus" });
  expect(device.records("tape/take")[0]?.body).toEqual({ event: e.id, title: "开幕夜", start: NOW, mime: "audio/webm;codecs=opus" });
  expect(take).toBe(`did:zu:resident~${device.records("tape/take")[0]?.header.key}`);

  const sound = new Uint8Array([1, 2, 3, 4]);
  const cid = await tapeModel.part(take, { n: 0, t0: 0, dur: 300_000, mime: "audio/webm", lv: "0123x9" }, sound);
  // The bytes are kept on this device at once, and the take's record names them with a blob reference.
  expect(device.files.get(cid)).toMatchObject({ type: "audio/webm", state: "sent" });
  const body = (): TakeBody => device.records("tape/take")[0]?.body as unknown as TakeBody;
  expect(device.records("tape/take")).toHaveLength(1);
  const part = body().parts?.[0] as Record<string, unknown>;
  expect(part).toMatchObject({ n: 0, file: cid, size: 4, t0: 0, dur: 300_000, mime: "audio/webm", lv: "01239" });
  expect(part.blob).toMatchObject({ $type: "blob", mime: "audio/webm", size: 4 });
  expect(String((part.blob as { ref: unknown }).ref)).toBe(cid);
  expect(desk().takes[0]).toMatchObject({ id: take, sent: 300_000, left: 0 });
  // A photo: kept here too, and put into the archive with the event.
  const photo = await tapeModel.photo(take, { bytes: new Uint8Array([9, 9]), type: "image/jpeg", w: 640, h: 480, title: "现场 · 0:42" });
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
  expect(desk().stt).toBe(false);
  await expect(tapeModel.transcribe(take, 0)).rejects.toThrow(NO_STT);

  await tapeModel.mark(take, 65_000.4);
  expect(body().marks).toEqual([{ at: 65_000 }]);
  // Still one record: the take, written again.
  expect(device.records().filter((r) => r.header.type.startsWith("tape/"))).toHaveLength(1);

  device.tick(300_000);
  const block = await tapeModel.end(take, 300_000);
  const ended = device.records("tape/take")[0]?.body as { start: number; end: number };
  expect(ended.end - ended.start).toBe(300_000);
  const [note] = device.records("arc/item");
  expect(note?.body).toMatchObject({ kind: "note", title: "录音 · 开幕夜", event: e.id, tags: ["录制"] });
  expect(String(note?.body?.text)).toContain("01:05 重点");
  expect(block).toBe(`did:zu:resident~tape-${device.records("tape/take")[0]?.header.key}`);

  // The list of takes: its event, its length from its files, none left to reach the city, its archive item.
  expect(desk().takes).toEqual([{ id: take, event: e.id, at: NOW, dur: 300_000, left: 0, sent: 300_000, block, pending: false }]);
});

test("reading again reads this device alone; a desk that did not change is the same desk, and a part that did not change the same part", async () => {
  const device = city("did:zu:resident");
  // The first reading, as the app came up, asked the host for the city's chain; from here on none asks.
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const settled = vi.spyOn(device.ctx.city, "settled");
  const tapeModel = await model(device);
  const first = tapeModel.sources.desk.getSnapshot();
  let changes = 0;
  tapeModel.sources.desk.subscribe(() => changes++);

  // The records changed behind the desk: read again, from here, and nothing on it changed.
  device.online(true);
  await device.settle();
  expect(tapeModel.sources.desk.getSnapshot()).toBe(first);
  expect(changes).toBe(0);
  expect(refresh).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalled();

  const near = first.candidates.find((e) => e.title === "开幕夜");
  if (near === undefined) throw new Error("no event");
  await tapeModel.begin(near.id, { mime: "" });
  const next = tapeModel.sources.desk.getSnapshot();
  expect(next).not.toBe(first);
  expect(next.takes).not.toBe(first.takes);
  expect(next.events).toBe(first.events);
  expect(next.candidates).toBe(first.candidates);
  expect(refresh).not.toHaveBeenCalled();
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
  const tapeModel = await model(device);
  expect(tapeModel.sources.desk.getSnapshot().stt).toBe(true);
  const e = tapeModel.sources.desk.getSnapshot().candidates[0];
  if (e === undefined) throw new Error("no event");
  const take = await tapeModel.begin(e.id, { mime: "audio/webm" });
  const cid = await tapeModel.part(take, { n: 2, t0: 600_000, dur: 300_000, mime: "audio/webm", lv: "" }, new Uint8Array([5, 6]));

  const job = await tapeModel.transcribe(take, 2);
  expect(job).toBe("j1");
  const begun = device.calls[0];
  expect(begun).toMatchObject({ service: "stt", call: "start", input: { mime: "audio/webm" } });
  expect(String(begun?.input.ref)).toBe(cid);
  // Not done yet: nothing is written, and the recorder asks again.
  expect(await tapeModel.heard(take, 2, job)).toEqual({ done: false, segs: [] });
  expect(device.records("tape/take")[0]?.body?.text).toBeUndefined();
  const done = await tapeModel.heard(take, 2, job);
  // Times are put on the take's clock; speakers are told apart within the part only.
  const segs = [
    { t: 601_000, d: 800, sp: "3-1", text: "大家好。" },
    { t: 605_000, d: 600, sp: "3-2", text: "欢迎" },
  ];
  expect(done).toEqual({ done: true, segs });
  // The part's sentences are in the take's transcript, a file its record names.
  const text = () => (device.records("tape/take")[0]?.body as unknown as TakeBody | undefined)?.text;
  const file = text()?.file as string;
  expect(device.files.get(file)).toMatchObject({ type: "application/json" });
  expect(readTranscript(device.files.get(file)?.bytes ?? new Uint8Array())).toEqual({ segs });
  // Asked once more, the same transcript: the same file.
  await tapeModel.heard(take, 2, job);
  expect(text()?.file).toBe(file);
  expect(device.records().filter((r) => r.header.type.startsWith("tape/"))).toHaveLength(1);

  // The host saying no comes back as the service's failure, for the page to show.
  device.serve("stt", async () => {
    throw failure("full");
  });
  await expect(tapeModel.transcribe(take, 2)).rejects.toMatchObject({ word: "full" });
  // The city turns the service off: asking says so, and the desk says so once it is read again.
  device.serve("stt", undefined);
  await expect(tapeModel.transcribe(take, 2)).rejects.toThrow(NO_STT);
  await tapeModel.mark(take, 1000);
  expect(tapeModel.sources.desk.getSnapshot().stt).toBe(false);
});

test("with no way to the city a part is still kept and recorded; it is left to send, and transcription waits", async () => {
  const device = city("did:zu:resident", { services: { stt: async () => ({ job: "j" }) } });
  const tapeModel = await model(device);
  const desk = () => tapeModel.sources.desk.getSnapshot();
  const e = desk().candidates[0];
  if (e === undefined) throw new Error("no event");
  device.online(false);
  const take = await tapeModel.begin(e.id, { mime: "audio/webm" });
  const cid = await tapeModel.part(take, { n: 0, t0: 0, dur: 300_000, mime: "audio/webm", lv: "1" }, new Uint8Array([7]));
  expect(device.files.get(cid)?.state).toBe("pending");
  expect(desk().takes[0]).toMatchObject({ left: 1, sent: 0 });
  await expect(tapeModel.transcribe(take, 0)).rejects.toMatchObject({ word: "offline" });
  device.online(true);
  await device.settle();
  expect(desk().takes[0]).toMatchObject({ left: 0, sent: 300_000 });
});

test("the host records their own event before it is reviewed; someone who is not a resident records only their own", async () => {
  const device = city("did:zu:other", { resident: false });
  const tapeModel = await model(device);
  const desk = tapeModel.sources.desk.getSnapshot();
  // Their own event, waiting for review, is theirs to record; the host's events are not.
  expect(desk.candidates.map((e) => e.title)).toEqual(["待审的"]);
  expect(desk.resident).toBe(false);
  expect(desk.events.get("did:zu:other~wait")?.hosts).toEqual(["did:zu:other"]);
  // Refused in the action itself, not only left out of the list.
  await expect(tapeModel.begin(`${HOST}~near`, { mime: "" })).rejects.toThrow("你不能为这场活动录音");
  await expect(tapeModel.begin(`${HOST}~off`, { mime: "" })).rejects.toThrow("你不能为这场活动录音");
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
  const tapeModel = await model(device);
  await expect(tapeModel.mark("did:zu:other~t1", 1000)).rejects.toThrow("这段录音不是你录制的");
  await expect(tapeModel.end("did:zu:other~t1", 1000)).rejects.toThrow("这段录音不是你录制的");
  expect(tapeModel.sources.desk.getSnapshot().takes).toEqual([]);
});

test("with no way to the city a take is still begun and marked, kept here until the city can be reached", async () => {
  const device = city("did:zu:resident");
  const tapeModel = await model(device);
  device.online(false);
  const e = tapeModel.sources.desk.getSnapshot().candidates[0];
  if (e === undefined) throw new Error("no event");
  const take = await tapeModel.begin(e.id, { mime: "audio/mp4" });
  await tapeModel.mark(take, 1000);
  expect(device.records("tape/take")[0]?.body?.marks).toEqual([{ at: 1000 }]);
  expect(device.records("tape/take")[0]?.pending).toBe(true);
  expect(tapeModel.sources.desk.getSnapshot().takes[0]?.pending).toBe(true);
  device.online(true);
  await device.settle();
  expect(tapeModel.sources.desk.getSnapshot().takes[0]?.pending).toBe(false);
});
