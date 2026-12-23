import { join } from "node:path";
import { ArchiveTranslations, Marks, readTranscript, readTranslation, Takes, transcriptBytes, translationBytes } from "@pol/app-kit/kinds";
import { describe, expect, test } from "vitest";
import { chatStep, cityArchiveWork } from "../src/billing.ts";
import { captionHash, translationRequest } from "../src/captions.ts";
import { VenueStore } from "../src/store.ts";
import { boardFixture } from "./board-fixture.ts";

describe("public replay caption work", () => {
  const reply = JSON.stringify({
    segs: [
      { t: 0, text: "River" },
      { t: 10000, text: "Blue" },
    ],
  });
  test("uses one source version for background and personal requests; verifies publication before reporting completion", async () => {
    const { board, m, h, offered, translateCalls } = await boardFixture(true);
    const port = board.translations;
    const item = await port.request(m.href, "th");
    if (!item) throw new Error("Missing public translation");
    expect(item).toMatchObject({ lang: "th", href: m.href, complete: false });
    expect(offered).toContainEqual(item);
    expect(translateCalls).toEqual([]);
    expect(await port.request(m.href, "invalid")).toBeUndefined();
    expect(await port.request(`/archive/c/room/b/${m.href.split("/").at(-1)}`, "th")).toEqual(item);
    expect(await port.step(item, [], () => true)).toMatchObject({ kind: "next", prompt: expect.stringContaining("river sensors") });
    expect(await port.step(item, [reply], () => false)).toEqual({ kind: "blocked" });
    expect(await port.step(item, [reply.replace("10000", "0")], () => true)).toEqual({ kind: "blocked" });
    expect(h.listCityRecords(ArchiveTranslations.type)).toHaveLength(0);
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "done" });
    expect(await port.request(m.href, "th")).toEqual({ ...item, complete: true });
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "done" });
    const rows = h.listCityRecords(ArchiveTranslations.type);
    expect(rows).toHaveLength(1);
    const bytes = await h.readBlob(String(rows[0]?.body.file));
    expect(bytes && readTranslation(bytes)).toMatchObject({
      lang: "th",
      segs: [
        { t: 0, text: "River", of: "The river sensors record hourly readings." },
        { t: 10000, text: "Blue" },
      ],
    });
    expect(translateCalls).toEqual([]);
  });
  test("blocks a removed source and keeps exclusive handoff during a workflow restart", async () => {
    const { board, m, h, release, translateCalls } = await boardFixture(true);
    const port = board.translations;
    const item = await port.request(m.href, "th");
    if (!item) throw new Error("Missing public translation");
    expect(port.current(item)).toBe(true);
    release?.();
    const reopened = new VenueStore(join(h.root.records.storage.root, "venue.sqlite"));
    expect(reopened.captionsManaged(h.cityDid)).toBe(true);
    reopened.close();
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "blocked" });
    await h.engine.flushTimers();
    const seen: string[] = [];
    let blocked = true;
    port.manage((item) => {
      seen.push(item.lang);
      return !blocked;
    });
    await h.engine.settled();
    expect(seen).toEqual(["en"]);
    blocked = false;
    port.refresh();
    await h.engine.settled();
    expect(translateCalls).toEqual([]);
    expect(seen).toContain("th");
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-recording`, { to: "mine" });
    expect(port.current(item)).toBe(false);
    expect(await port.request(m.href, "th")).toBeUndefined();
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "blocked" });
    expect(h.listCityRecords(ArchiveTranslations.type)).toHaveLength(0);
  });

  test("does not repeat a pending or settled legacy step and recovers a verified cached answer", async () => {
    const { board, m, h, data } = await boardFixture(true);
    const port = board.translations;
    const item = await port.request(m.href, "th");
    const tr = data.blobs[0];
    const segs = tr && readTranscript(tr.bytes)?.segs;
    if (!item || !segs) throw new Error("Missing public translation");
    const work = cityArchiveWork(h.engine.store, h.root.quota.city.ai, h.cityDid, `take-tr:${m.id}:${captionHash(segs)}:th`);
    if (!work) throw new Error("Missing ledger");
    const step = chatStep("translate", translationRequest(segs, "th"));
    const { ledger, task, payer, store } = work;
    ledger.reserve({ id: "old", task, payer, step, service: "venue", purpose: "translate", provider: "test", ceiling: 100 });
    expect(await port.step(item, [], () => true)).toEqual({ kind: "blocked" });
    ledger.settle("old", { source: "provider", cost: 50, receipt: "paid" });
    expect(await port.step(item, [], () => true)).toEqual({ kind: "blocked" });
    store.saveChatAnswer(task, step, reply);
    expect(await port.step(item, [], () => true)).toEqual({ kind: "done" });
    expect(ledger.history(payer, { task }).items).toHaveLength(1);
    expect(h.listCityRecords(ArchiveTranslations.type)).toHaveLength(1);
  });

  test("only prompts for missing lines and preserves manual work", async () => {
    const { board, m, h } = await boardFixture(true);
    const port = board.translations;
    const human = h.makeBlob(
      translationBytes({ lang: "th", segs: [{ t: 0, text: "Hand written", of: "The river sensors record hourly readings." }] }),
    );
    await h.deliver(h.speaker, ArchiveTranslations.type, "manual", {
      take: m.id,
      lang: "th",
      file: human.cid.toString(),
      size: human.bytes.length,
      blob: human.ref,
    });
    await human.upload();
    const item = await port.request(m.href, "th");
    if (!item) throw new Error("Missing public translation");
    const next = await port.step(item, [], () => true);
    if (next.kind !== "next") throw new Error("Missing batch");
    expect(next.prompt).toContain("blue curve");
    expect(next.prompt).not.toContain("river sensors");
    expect(await port.step(item, [JSON.stringify({ segs: [{ t: 10000, text: "Blue" }] })], () => true)).toEqual({ kind: "done" });
    const bytes = await h.readBlob(String(h.listCityRecords(ArchiveTranslations.type)[0]?.body.file));
    expect(bytes && readTranslation(bytes)).toMatchObject({ segs: [{ text: "Hand written" }, { text: "Blue" }] });
    await h.engine.settled();
  });

  test("derives Traditional Chinese without another model call, verifying both public tracks", async () => {
    const { board, m, h } = await boardFixture(true);
    const port = board.translations;
    const item = await port.request(m.href, "zh-Hant");
    if (!item) throw new Error("Missing public translation");
    expect(item.lang).toBe("zh-Hans");
    expect(await port.step(item, [reply.replace("River", "标签")], () => true)).toEqual({ kind: "done" });
    expect(await port.request(m.href, "zh-Hant")).toMatchObject({ complete: true, lang: "zh-Hant" });
    const rows = h.listCityRecords(ArchiveTranslations.type);
    expect(rows).toHaveLength(2);
    const bytes = await h.readBlob(String(rows.find((r) => r.body.lang === "zh-Hant")?.body.file));
    expect(bytes && readTranslation(bytes)?.segs[0]?.text).toBe("標籤");
  });

  test("rejects obsolete answers and consumes several ordered batches across a reconnect", async () => {
    const { board, m, h, data, release } = await boardFixture(true);
    const port = board.translations;
    const old = await port.request(m.href, "th");
    const pad =
      "Field measurements from the upstream hydrology station confirm steady afternoon flow across all four monitoring points along the valley floor and eastern tributary channels during the dry season survey window, with calibrated depth gauges logging hourly temperature, turbidity, conductivity, and dissolved oxygen observations for archival review and verification.";
    const segs = Array.from({ length: 14 }, (_, i) => ({ t: i * 1000, d: 1000, sp: "1", text: `Reading ${i}. ${pad}` }));
    const blob = h.makeBlob(transcriptBytes({ segs }));
    await h.deliver(h.speaker, Takes.type, "recording", {
      ...data.take,
      text: { file: blob.cid.toString(), size: blob.bytes.length, blob: blob.ref },
    });
    await blob.upload();
    const now = await port.request(m.href, "th");
    if (!old || !now) throw new Error("Missing public translation");
    expect(port.current(old)).toBe(false);
    expect(await port.step(old, [reply], () => true)).toEqual({ kind: "blocked" });
    const first = JSON.stringify({ segs: segs.slice(0, 10) });
    const last = JSON.stringify({ segs: segs.slice(10) });
    expect(await port.step(now, [first], () => true)).toMatchObject({ kind: "next", prompt: expect.stringContaining("Reading 10.") });
    release?.();
    port.manage(() => true);
    expect(await port.step(now, [last, first], () => true)).toEqual({ kind: "blocked" });
    expect(await port.step(now, [first, last], () => true)).toEqual({ kind: "done" });
    expect(h.listCityRecords(ArchiveTranslations.type)).toHaveLength(1);
    await h.engine.settled();
  });
});
