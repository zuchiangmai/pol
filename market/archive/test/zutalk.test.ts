import { Materials, readTranscript, readTranslation, Takes } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { blobRef } from "@pol/zu";
import { expect, test } from "vitest";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const COORD = "did:zu:coord";
const now = Date.UTC(2026, 10, 27, 12, 0);
const KEY = "ffffffffffffffffffffffffffffffff";
const EVENT_REF = `${HOST}~e1`;

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const transcript = utf8('{"segs":[{"t":0,"d":900,"sp":"1","text":"Hello"},{"t":1000,"d":900,"sp":"1","text":"Thanks"}]}');
const thai = utf8('{"lang":"th","segs":[{"t":0,"text":"สวัสดี"},{"t":1000,"text":"ขอบคุณ"}]}');
const audio = [new Uint8Array([82, 73, 70, 70, 0, 1]), new Uint8Array([82, 73, 70, 70, 0, 2])];

const fileOf = (bytes: Uint8Array, mime: string) => {
  const blob = blobRef(bytes, mime);
  return { cid: String(blob.ref), blob };
};
const parts = audio.map((bytes, n) => {
  const { cid, blob } = fileOf(bytes, "audio/wav");
  const t0 = n * 300_000;
  return { blob, dur: n === 0 ? 300_000 : 4000, file: cid, lv: "", mime: "audio/wav", n, size: bytes.length, t0 };
});
const text = fileOf(transcript, "application/json");
const th = fileOf(thai, "application/json");

const take = {
  end: now - 60_000 + 304_000,
  event: EVENT_REF,
  mime: "audio/wav",
  parts,
  speakers: [{ name: "Chair", sp: "1" }],
  start: now - 60_000,
  text: { blob: text.blob, file: text.cid, size: transcript.length },
  title: "Quarterly review",
  translations: [{ blob: th.blob, file: th.cid, lang: "th", size: thai.length }],
};
const note = { event: EVENT_REF, kind: "note", tags: ["录制"], text: "时长 05:04", title: "录音 · Quarterly review" };

function open() {
  const device = start(archive, { me: ADA, residents: [HOST, ADA, COORD], now });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "e1",
    to: CITY,
    at: now - 100_000_000,
    body: { title: "Quarterly review", start: now - 86_400_000, end: now - 80_000_000, place: "Hall", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: EVENT_REF, to: CITY, at: now - 99_000_000, body: { ok: true } });
  const files = new Map([
    [text.cid, transcript],
    [th.cid, thai],
  ]);
  const read = device.ctx.files.read;
  device.ctx.files.read = async (cid: string) => files.get(cid)?.slice() ?? read(cid);
  const api = device.model<ArchiveModel>("archive");
  const settle = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };
  return { device, api, settle };
}

test("ZuTalk's take and note have the shapes the archive reads, and its files read as a transcript and a translation", () => {
  expect(Takes.fits(take)).toBe(true);
  expect(Materials.fits(note)).toBe(true);
  expect(readTranscript(transcript)?.segs.map((s) => s.text)).toEqual(["Hello", "Thanks"]);
  expect(readTranslation(thai)?.segs.map((s) => s.text)).toEqual(["สวัสดี", "ขอบคุณ"]);
});

test("a recording handed in from ZuTalk is on its event's page in the archive and plays with its parts and sentences", async () => {
  const { device, api, settle } = open();
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, at: now - 50_000, body: take });
  device.seed(ADA, { type: "arc/item", key: `tape-${KEY}`, to: CITY, at: now - 49_999, body: note });
  const world = await settle();

  const ref = `${ADA}~${KEY}`;
  const tape = world.tapes.get(ref);
  expect(tape?.event).toBe(EVENT_REF);
  expect(tape?.parts.map((p) => [p.n, p.t0, p.dur, p.mime])).toEqual([
    [0, 0, 300_000, "audio/wav"],
    [1, 300_000, 4000, "audio/wav"],
  ]);

  const block = world.blocks.get(idOf(`${ADA}~tape-${KEY}`));
  expect(block?.kind).toBe("audio");
  expect(block?.take).toBe(tape?.id);
  expect(block?.dur).toBe(tape?.dur);
  expect(world.chans.get(idOf(EVENT_REF))?.list.some((c) => c.block === block?.id)).toBe(true);

  await api.loadTapes?.([ref]);
  const loaded = api.sources.archive.getSnapshot().tapes.get(ref);
  expect(loaded?.segs.map((s) => s.text)).toEqual(["Hello", "Thanks"]);
});
