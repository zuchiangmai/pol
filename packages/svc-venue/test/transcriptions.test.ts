import { join } from "node:path";
import { ArchiveTranslations, Events, Marks, readTranslation, Takes, transcriptBytes } from "@pol/app-kit/kinds";
import { describe, expect, test } from "vitest";
import { sha256Hex } from "../src/archive-editions.ts";
import { VenueStore } from "../src/store.ts";
import { setupHarness } from "./board-fixture.ts";

describe("public replay transcription work", () => {
  test("fills missing transcript gaps into city-signed arc/tr (lang='') chunked per part without touching author's take", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({
      translateCalls,
      sttTokens: [{ text: "Recovered speech inside missing window.", startMs: 10_000, endMs: 18_000, speaker: "1" }],
    });
    const board = h.root.venueBoard;
    const port = board.transcriptions;
    const offered: string[] = [];
    const release = port.manage((item) => {
      offered.push(`${item.href}:${item.lang}:${item.complete}`);
      return true;
    });
    port.enable();

    const start = Date.now() - 360_000;
    const eventRef = `${h.coordinator.did}~ev-gap`;
    await h.deliver(h.coordinator, Events.type, "ev-gap", {
      title: "Gap Talk",
      about: "",
      place: "Hall",
      start,
      end: start + 240_000,
      scope: "public",
    });

    const baseTr = h.makeBlob(
      transcriptBytes({
        segs: [
          { t: 1_000, d: 4_000, sp: "1", text: "Opening thesis from author." },
          { t: 220_000, d: 5_000, sp: "1", text: "Closing thesis from author." },
        ],
      }),
    );
    const part1 = h.makeBlob(new Uint8Array([1, 2, 3, 4, 5]), "audio/ogg");
    const part2 = h.makeBlob(new Uint8Array([6, 7, 8, 9, 10]), "audio/ogg");
    const takeRef = `${h.speaker.did}~tk-managed-gap`;
    await h.deliver(h.speaker, Takes.type, "tk-managed-gap", {
      event: eventRef,
      title: "Recording · Gap Talk",
      start,
      end: start + 240_000,
      mime: "audio/ogg",
      parts: [
        { n: 0, t0: 60_000, dur: 70_000, lv: "", mime: "audio/ogg", file: part1.cid.toString(), size: 5, blob: part1.ref },
        { n: 1, t0: 130_000, dur: 70_000, lv: "", mime: "audio/ogg", file: part2.cid.toString(), size: 5, blob: part2.ref },
      ],
      text: { file: baseTr.cid.toString(), size: baseTr.bytes.byteLength, blob: baseTr.ref },
    });
    await baseTr.upload();
    await part1.upload();
    await part2.upload();
    await h.engine.settled();
    await h.root.cities.settled();

    expect(h.sttCalls).toHaveLength(0);
    expect(offered.length).toBeGreaterThanOrEqual(1);
    expect(new Set(offered).size).toBe(1);
    const href = offered[0]?.split(":")[0] ?? "";
    expect(href).toMatch(/^\/archive\/b\//);

    const item = await port.request(href);
    if (!item) throw new Error("Missing transcription item");
    expect(item).toMatchObject({ href, lang: "auto", complete: false });
    expect(await port.request(href, "en")).toMatchObject({ href, lang: "en", complete: false });
    expect(await port.request(href, "invalid")).toBeUndefined();

    expect(await port.step(item, [], () => false)).toEqual({ kind: "blocked" });
    expect(await port.step(item, [], () => true, 0)).toEqual({ kind: "blocked" });
    expect(h.sttCalls).toHaveLength(0);

    const first = await port.step(item, [], () => true, 100_000);
    expect(first).toEqual({ kind: "progress", summary: "Transcribed part 1 of 2" });
    expect(h.sttCalls).toHaveLength(1);
    expect(h.listCityRecords(ArchiveTranslations.type).filter((r) => r.body.lang === "")).toHaveLength(0);

    expect(await port.step(item, [], () => false, 100_000)).toEqual({ kind: "blocked" });
    expect(h.sttCalls).toHaveLength(1);

    const second = await port.step(item, [], () => true, 100_000);
    expect(second).toEqual({ kind: "done" });
    expect(h.sttCalls).toHaveLength(2);
    expect(port.current(item)).toBe(true);
    expect(await port.request(href)).toEqual({ ...item, complete: true });

    const cityTrs = h.listCityRecords(ArchiveTranslations.type);
    const gapRec = cityTrs.find((r) => r.key === `${sha256Hex(takeRef).slice(0, 32)}-gap`);
    expect(gapRec?.body).toMatchObject({ take: takeRef, lang: "" });
    const patchBytes = gapRec ? await h.readBlob(String(gapRec.body.file)) : undefined;
    expect(patchBytes && readTranslation(patchBytes)).toEqual({
      lang: "",
      segs: [
        { t: 70_000, text: "Recovered speech inside missing window." },
        { t: 140_000, text: "Recovered speech inside missing window." },
      ],
    });
    expect(h.listCityRecords(Takes.type)).toHaveLength(0);

    expect(await port.step(item, [], () => true, 100_000)).toEqual({ kind: "done" });
    expect(h.sttCalls).toHaveLength(2);
    release();
  });

  test("persists transcriptsManaged handoff across restarts and fails closed when take becomes private", async () => {
    const h = await setupHarness({
      translateCalls: [],
      sttTokens: [{ text: "Private audio should not be published.", startMs: 5_000, endMs: 10_000, speaker: "1" }],
    });
    const port = h.root.venueBoard.transcriptions;
    const seen: string[] = [];
    let blocked = true;
    const release = port.manage((item) => {
      seen.push(item.href);
      return !blocked;
    });
    port.enable();

    const reopened = new VenueStore(join(h.root.records.storage.root, "venue.sqlite"));
    expect(reopened.transcriptsManaged(h.cityDid)).toBe(true);
    reopened.close();

    const start = Date.now() - 240_000;
    const eventRef = `${h.coordinator.did}~ev-priv`;
    await h.deliver(h.coordinator, Events.type, "ev-priv", {
      title: "Private Check",
      about: "",
      place: "Room",
      start,
      end: start + 120_000,
      scope: "public",
    });
    const audio = h.makeBlob(new Uint8Array([1, 2, 3, 4]), "audio/ogg");
    await h.deliver(h.speaker, Takes.type, "tk-priv", {
      event: eventRef,
      title: "Recording · Private Check",
      start,
      end: start + 120_000,
      mime: "audio/ogg",
      parts: [{ n: 0, t0: 0, dur: 120_000, lv: "", mime: "audio/ogg", file: audio.cid.toString(), size: 4, blob: audio.ref }],
    });
    await audio.upload();
    await h.engine.settled();
    expect(seen).toHaveLength(1);
    expect(h.sttCalls).toHaveLength(0);

    blocked = false;
    port.refresh();
    await h.engine.settled();
    expect(seen).toHaveLength(2);

    const href = seen[0] ?? "";
    const item = await port.request(href);
    if (!item) throw new Error("Missing transcription item");
    expect(port.current(item)).toBe(true);

    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-tk-priv`, { to: "mine" });
    expect(port.current(item)).toBe(false);
    expect(await port.request(href)).toBeUndefined();
    expect(await port.step(item, [], () => true)).toEqual({ kind: "blocked" });
    expect(h.listCityRecords(ArchiveTranslations.type)).toHaveLength(0);
    release();
  });
});
