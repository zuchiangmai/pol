import { Materials, readTranscript, readTranslation, Takes } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { blobRef } from "@pol/zu";
import { expect, test } from "vitest";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";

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
  const reads: string[] = [];
  device.ctx.files.read = async (cid: string) => {
    reads.push(cid);
    return files.get(cid)?.slice() ?? read(cid);
  };
  const api = driveArchive(device.model<ArchiveModel>("archive"));
  const settle = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };
  return { device, api, settle, reads };
}

test("ZuTalk's take and note have the shapes the archive reads, and its files read as a transcript and a translation", () => {
  expect(Takes.fits(take)).toBe(true);
  expect(Materials.fits(note)).toBe(true);
  expect(readTranscript(transcript)?.segs.map((s) => s.text)).toEqual(["Hello", "Thanks"]);
  expect(readTranslation(thai)?.segs.map((s) => s.text)).toEqual(["สวัสดี", "ขอบคุณ"]);
});

test("a standalone tape/take handed in from ZuTalk lands on its event's page without a companion arc/item", async () => {
  const { device, api, settle } = open();
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, at: now - 50_000, body: take });
  const world = await settle();

  const ref = `${ADA}~${KEY}`;
  const tape = world.tapes.get(ref);
  expect(tape?.event).toBe(EVENT_REF);
  expect(tape?.parts.map((p) => [p.n, p.t0, p.dur, p.mime])).toEqual([
    [0, 0, 300_000, "audio/wav"],
    [1, 300_000, 4000, "audio/wav"],
  ]);

  const blockId = idOf(`${ADA}~tape-${KEY}`);
  const block = world.blocks.get(blockId);
  expect(block?.kind).toBe("audio");
  expect(block?.title).toBe("Quarterly review");
  expect(block?.take).toBe(tape?.id);
  expect(block?.dur).toBe(tape?.dur);
  expect(world.chans.get(idOf(EVENT_REF))?.list.filter((c) => c.block === block?.id)).toHaveLength(1);

  await api.loadTapes?.([ref]);
  const loaded = api.sources.archive.getSnapshot().tapes.get(ref);
  expect(loaded?.segs.map((s) => s.text)).toEqual(["Hello", "Thanks"]);
  expect(loaded?.langs.get("th")?.get(1000)?.text).toBe("ขอบคุณ");

  await api.edit("b", blockId, "title", "Q4 Review");
  const renamed = await settle();
  expect(renamed.blocks.get(blockId)?.title).toBe("Q4 Review");
});

test("a legacy tape/take paired with an explicit arc/item renders once with no duplicate block", async () => {
  const { device, api, settle } = open();
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, at: now - 50_000, body: take });
  device.seed(ADA, { type: "arc/item", key: `tape-${KEY}`, to: CITY, at: now - 49_999, body: note });
  const world = await settle();

  const ref = `${ADA}~${KEY}`;
  const tape = world.tapes.get(ref);
  const block = world.blocks.get(idOf(`${ADA}~tape-${KEY}`));
  expect(block?.kind).toBe("audio");
  expect(block?.title).toBe("录音 · Quarterly review");
  expect(block?.take).toBe(tape?.id);
  expect(world.chans.get(idOf(EVENT_REF))?.list.filter((c) => c.block === block?.id)).toHaveLength(1);

  await api.loadTapes?.([ref]);
  const loaded = api.sources.archive.getSnapshot().tapes.get(ref);
  expect(loaded?.segs.map((s) => s.text)).toEqual(["Hello", "Thanks"]);
});

test("a transcript range includes lines starting inside the requested interval only", async ({ onTestFinished }) => {
  const { device, api, reads } = open();
  onTestFinished(() => device.dispose());
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, at: now - 50_000, body: take });
  const ref = `${ADA}~tape-${KEY}`;
  const index = await api.commands.index.run({ kind: "audio" });
  if (!index.ok || !index.data.items[0]) throw new Error("Missing recording");
  const { version } = index.data.items[0];
  const first = await api.commands.readRange.run({ ref, version, fromMs: 0, toMs: 1_000 });
  expect(first).toMatchObject({ ok: true, data: { fromMs: 0, toMs: 1_000, content: expect.stringContaining("Hello") } });
  expect(JSON.stringify(first)).not.toContain("Thanks");
  expect(reads).toEqual([text.cid]);
  const second = await api.commands.readRange.run({ ref, version, fromMs: 1_000, lang: "th" });
  expect(second).toMatchObject({ ok: true, data: { content: expect.stringContaining("ขอบคุณ") } });
  expect(JSON.stringify(second)).not.toContain("สวัสดี");
  expect(await api.commands.readRange.run({ ref, version, fromMs: 20_000 })).toMatchObject({ ok: false, error: { code: "not_found" } });
});

test("a public deck cannot reveal a private recording through a range, export, or search", async ({ onTestFinished }) => {
  const { device, api, reads } = open();
  onTestFinished(() => device.dispose());
  const takeRef = `${COORD}~${KEY}`;
  const deck = `${ADA}~deck`;
  device.seed(COORD, { type: "tape/take", key: KEY, to: CITY, body: take });
  device.seed(COORD, { type: "arc/item", key: `tape-${KEY}`, to: CITY, body: { ...note, private: true } });
  device.seed(ADA, { type: "arc/deck", key: "deck", to: CITY, body: { title: "Slides", pages: 1, files: [], take: takeRef } });
  expect(await api.commands.index.run({})).toMatchObject({ ok: true, data: { count: 1, items: [{ ref: deck }] } });
  expect(await api.commands.readRange.run({ ref: deck, part: "transcript" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await api.commands.search.run({ query: "Hello", quick: true })).toMatchObject({
    ok: true,
    data: { lines: [], incomplete: false },
  });
  await device.settle();
  expect(reads).toEqual([]);
  await api.loadTapes([takeRef]);
  expect(await api.commands.exportTranscript.run({ id: takeRef })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await api.commands.search.run({ query: "Hello" })).toMatchObject({ ok: true, data: { lines: [] } });
});

test("quick search returns titles while a transcript is pending and publishes the lines when it arrives", async ({ onTestFinished }) => {
  const { device, api, reads, settle } = open();
  onTestFinished(() => device.dispose());
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, body: take });
  await settle();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(release);
  const read = device.ctx.files.read;
  device.ctx.files.read = async (cid) => {
    const bytes = read(cid);
    if (cid === text.cid) await gate;
    return bytes;
  };
  const source = api.sources.archive;
  const snapshots: Archive[] = [];
  onTestFinished(source.subscribe(() => snapshots.push(source.getSnapshot())));
  const first = api.commands.search.run({ query: "review", quick: true });
  await device.settle();
  expect(await Promise.race([first, "pending"])).toMatchObject({
    ok: true,
    data: { items: [{ title: take.title }], lines: [], incomplete: true },
  });
  expect(source.getSnapshot().loadingTranscripts).toBe(true);
  expect(await api.commands.search.run({ query: "Hello", quick: true })).toMatchObject({ ok: true, data: { lines: [] } });
  expect(reads).toEqual([text.cid]);
  release();
  await device.settle();
  expect(snapshots.at(-1)?.loadingTranscripts).toBeFalsy();
  expect(snapshots.at(-1)?.tapes.get(`${ADA}~${KEY}`)?.segs).toHaveLength(2);
  expect(await api.commands.search.run({ query: "Hello", quick: true })).toMatchObject({
    ok: true,
    data: { lines: [{ text: "Hello" }], incomplete: false },
  });
  expect(reads).toEqual([text.cid]);
});

test("audio readRange without part, show, and search hydrate the recording transcript automatically", async ({ onTestFinished }) => {
  const { device, api } = open();
  onTestFinished(() => device.dispose());
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, at: now - 50_000, body: take });
  const ref = `${ADA}~tape-${KEY}`;
  const index = await api.commands.index.run({ kind: "audio" });
  if (!index.ok || !index.data.items[0]) throw new Error("Missing recording");
  const { version } = index.data.items[0];
  const ranged = await api.commands.readRange.run({ ref, version });
  expect(ranged).toMatchObject({
    ok: true,
    data: { part: "transcript", content: expect.stringContaining("Hello") },
  });
  expect(ranged.ok && ranged.data.content).toContain("Thanks");
  const fresh = open();
  onTestFinished(() => fresh.device.dispose());
  fresh.device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, at: now - 50_000, body: take });
  const shown = await fresh.api.commands.show.run({ id: ref });
  expect(shown).toMatchObject({ ok: true, data: { entity: "block", tapeSegments: 2 } });
  const searched = open();
  onTestFinished(() => searched.device.dispose());
  searched.device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, at: now - 50_000, body: take });
  const hits = await searched.api.commands.search.run({ query: "Thanks" });
  expect(hits).toMatchObject({
    ok: true,
    data: { lines: [{ text: "Thanks", t: 1000, ref, version, href: expect.stringMatching(/\?t=1$/) }] },
  });
  if (!hits.ok || !hits.data.lines[0]) throw new Error("Missing transcript hit");
  const line = hits.data.lines[0];
  const range = await searched.api.commands.readRange.run({ ref: line.ref, version: line.version, fromMs: line.t });
  expect(range).toMatchObject({ ok: true, data: { content: expect.stringContaining("Thanks") } });
  expect(JSON.stringify(range)).not.toContain("Hello");
});

test("a recording merged into a Replay returns a single time link in global search", async ({ onTestFinished }) => {
  const { device, api } = open();
  onTestFinished(() => device.dispose());
  const ref = `${CITY}~slides`;
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, body: take });
  device.seed(CITY, {
    type: "arc/deck",
    key: "slides",
    to: CITY,
    body: { title: "Review", pages: 1, event: EVENT_REF, files: [], take: `${ADA}~${KEY}` },
  });
  const hits = await api.commands.search.run({ query: "Thanks" });
  expect(hits).toMatchObject({ ok: true, data: { lines: [{ ref, t: 1000, href: expect.stringMatching(/\?t=1$/) }] } });
});

test("search follows one cursor across material hits and recording lines of different lengths", async ({ onTestFinished }) => {
  const { device, api } = open();
  onTestFinished(() => device.dispose());
  device.seed(ADA, { type: "tape/take", key: KEY, to: CITY, body: take });
  device.seed(ADA, { type: "arc/item", key: "hi", to: CITY, body: { kind: "note", title: "Hello", text: "Hello" } });
  const first = await api.commands.search.run({ query: "h", limit: 1 });
  expect(first).toMatchObject({ ok: true, data: { items: [{ title: "Hello" }], lines: [{ t: 0 }], nextCursor: "1", hasMore: true } });
  expect(await api.commands.search.run({ query: "h", limit: 1, cursor: "1" })).toMatchObject({
    ok: true,
    data: { items: [], lines: [{ t: 1000 }], hasMore: false },
  });
});
