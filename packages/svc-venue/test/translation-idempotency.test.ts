import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArchiveTranslations,
  cleanManuscript,
  DEFAULT_EDITION_LANGS,
  DeckArticles,
  fromUtf8,
  type Manuscript,
  readTranslation,
  Takes,
  type TranscriptSeg,
  transcriptBytes,
  utf8,
} from "@pol/app-kit/kinds";
import { CityServiceHub, defaultCityRoutes, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { cityArchiveWork } from "../src/billing.ts";
import {
  packTranslationBatches,
  TRANSLATION_BATCH_MAX_CHARS,
  TRANSLATION_BATCH_MAX_ITEMS,
  TRANSLATION_MAX_TOKENS,
} from "../src/captions.ts";
import { createDefaultVenueComposer, VenueStore } from "../src/index.ts";
import { boardFixture, setupHarness } from "./board-fixture.ts";

const CITY_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

function createHubFixture(handler: (body: Record<string, unknown>, reqIndex: number) => Response) {
  const root = mkdtempSync(join(tmpdir(), "pol-venue-idempotent-"));
  const dbPath = join(root, "venue.sqlite");
  const ledger = new QuotaLedger(join(root, "quota.db"));
  const ai = new Quota({
    ledger,
    limits: memoryLimits(),
    ai: { city: CITY_DID, aliases: () => new Map(), roles: () => [] },
  }).ai;
  if (!ai) throw new Error("Missing AI ledger");
  let store = new VenueStore(dbPath);
  const openStores: VenueStore[] = [store];
  onTestFinished(() => {
    for (const s of openStores) s.close();
    ledger.close();
    rmSync(root, { recursive: true, force: true });
  });

  const bodies: Record<string, unknown>[] = [];
  const hub = new CityServiceHub({
    root,
    city: CITY_DID,
    env: { DEEPSEEK_API_KEY: "test" },
    async fetcher(input, init) {
      if (!String(input).includes("chat/completions")) return Response.json({});
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const idx = bodies.length;
      bodies.push(parsed);
      return handler(parsed, idx);
    },
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: { main: { provider: "deepseek", model: "deepseek-flash" }, fallbacks: [] },
  });

  const composer = createDefaultVenueComposer(hub);
  const work = (scope: string) => {
    const w = cityArchiveWork(store, ai, CITY_DID, scope);
    if (!w) throw new Error("Missing work");
    return w;
  };
  const restart = () => {
    store.close();
    store = new VenueStore(dbPath);
    openStores.push(store);
    return store;
  };
  return { root, dbPath, ai, hub, composer, bodies, work, restart, getStore: () => store };
}

function extractPromptSegs(body: Record<string, unknown>): { t: number; text: string }[] {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const user = messages.find((m): m is { role: string; content: string } => typeof m === "object" && m !== null && m.role === "user");
  if (!user) return [];
  const marker = "\nSegments:\n";
  const idx = user.content.indexOf(marker);
  if (idx < 0) return [];
  return JSON.parse(user.content.slice(idx + marker.length)) as { t: number; text: string }[];
}

function chatOk(id: string, segs: readonly { t: number; text: string }[], prefix = "TR"): Response {
  return Response.json({
    id,
    choices: [{ message: { content: JSON.stringify({ segs: segs.map((s) => ({ t: s.t, text: `${prefix}: ${s.text}` })) }) } }],
    usage: { prompt_tokens: 20, completion_tokens: 20, cost_usd: 0.00001 },
  });
}

describe("venue archive translation idempotency, pre-flight validation, and char-budget batching", () => {
  test("duplicate tape/take records sharing an identical transcript trigger 0 LLM calls on the 2nd take and publish complete arc/tr", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const trBytes = transcriptBytes({
      segs: [
        { t: 1_000, d: 3_000, sp: "1", text: "Welcome to Chiang Mai." },
        { t: 5_000, d: 4_000, sp: "1", text: "Today we review community infrastructure." },
        { t: 10_000, d: 3_000, sp: "1", text: "Thank you for joining." },
      ],
    });
    const trBlob = h.makeBlob(trBytes);

    await h.deliver(h.speaker, Takes.type, "tk-dup-a", {
      event: `${h.coordinator.did}~ev-dup`,
      title: "Recording · Duplicate Take Test",
      start: 1_000_000,
      end: 1_030_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    await trBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    const firstRef = `${h.speaker.did}~tk-dup-a`;
    const firstTrs = h.listCityRecords(ArchiveTranslations.type).filter((r) => r.body.take === firstRef);
    expect(firstTrs).toHaveLength(DEFAULT_EDITION_LANGS.length);
    expect(translateCalls.length).toBeGreaterThan(0);

    translateCalls.length = 0;

    await h.deliver(h.coordinator, Takes.type, "tk-dup-b", {
      event: `${h.coordinator.did}~ev-dup`,
      title: "Recording · Duplicate Take Test",
      start: 1_000_000,
      end: 1_030_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(translateCalls).toEqual([]);

    const secondRef = `${h.coordinator.did}~tk-dup-b`;
    const secondTrs = h.listCityRecords(ArchiveTranslations.type).filter((r) => r.body.take === secondRef);
    expect(secondTrs).toHaveLength(DEFAULT_EDITION_LANGS.length);
    const frRec = secondTrs.find((r) => r.body.lang === "fr");
    const frBytes = frRec ? await h.readBlob(String(frRec.body.file)) : undefined;
    expect(frBytes && readTranslation(frBytes)?.segs).toHaveLength(3);
  });

  test("crash/restart mid-translation and take-gap insertion reuse already-translated segments with 0 LLM calls", async () => {
    let failSecondBatch = true;
    const requestedPerRun: number[][] = [];
    const fx = createHubFixture((body, idx) => {
      const segs = extractPromptSegs(body);
      requestedPerRun.push(segs.map((s) => s.t));
      if (failSecondBatch && idx === 1) {
        return Response.json({ error: { message: "simulated crash" } }, { status: 500 });
      }
      return chatOk(`req-${idx}`, segs, "FR");
    });

    const baseSegs: TranscriptSeg[] = Array.from({ length: 140 }, (_, i) => ({
      t: i < 120 ? i * 1_000 : 200_000 + (i - 120) * 1_000,
      d: 900,
      sp: "1",
      text: `Unique spoken sentence number ${i} about decentralized cities.`,
    }));

    const partial = await fx.composer.translate(baseSegs, "fr", { work: fx.work("take-tr:hash-v1:fr") });
    expect(partial).toEqual([]);
    const batch1Times = new Set(requestedPerRun[0] ?? []);
    expect(batch1Times.size).toBeGreaterThan(0);

    fx.restart();
    failSecondBatch = false;
    requestedPerRun.length = 0;

    const withGapSegs: TranscriptSeg[] = [
      ...baseSegs.slice(0, 120),
      { t: 150_000, d: 2_000, sp: "1", text: "Recovered gap sentence one." },
      { t: 155_000, d: 2_000, sp: "1", text: "Recovered gap sentence two." },
      ...baseSegs.slice(120),
    ];

    const recovered = await fx.composer.translate(withGapSegs, "fr", { work: fx.work("take-tr:hash-v2:fr") });
    expect(recovered).toHaveLength(withGapSegs.length);

    const reRequestedTimes = requestedPerRun.flat();
    for (const t of batch1Times) {
      expect(reRequestedTimes).not.toContain(t);
    }
    expect(reRequestedTimes).toContain(150_000);
    expect(reRequestedTimes).toContain(155_000);
  });

  test("source transcript with d <= 0 cues is normalized and saved across all 14 languages without discarding spent tokens", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const trBytes = transcriptBytes({
      segs: [
        { t: 1_000, d: 3_000, sp: "1", text: "Opening keynote on AI for Women." },
        { t: 5_000, d: 0, sp: "1", text: "First zero duration cue." },
        { t: 6_200, d: 2_800, sp: "1", text: "Continuing the panel discussion." },
        { t: 10_000, d: 0, sp: "1", text: "Final zero duration cue." },
      ],
    });
    const trBlob = h.makeBlob(trBytes);

    await h.deliver(h.speaker, Takes.type, "tk-zero-dur", {
      event: `${h.coordinator.did}~ev-zero-dur`,
      title: "Recording · AI for Women",
      start: 2_000_000,
      end: 2_060_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    await trBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    const takeRef = `${h.speaker.did}~tk-zero-dur`;
    const cityTrs = h.listCityRecords(ArchiveTranslations.type).filter((r) => r.body.take === takeRef);
    expect(cityTrs).toHaveLength(DEFAULT_EDITION_LANGS.length);
    for (const rec of cityTrs) {
      const bytes = await h.readBlob(String(rec.body.file));
      expect(bytes && readTranslation(bytes)?.segs).toHaveLength(4);
    }

    const fx = createHubFixture((body, idx) => chatOk(`invalid-${idx}`, extractPromptSegs(body)));
    const invalidResult = await fx.composer.translate([{ t: 0, d: 0, sp: "1", text: "Should not burn tokens" }], "fr", {
      work: fx.work("take-tr:invalid:fr"),
    });
    expect(invalidResult).toEqual([]);
    expect(fx.bodies).toHaveLength(0);
  });

  test("char-budget batching packs 300 short workout cues into <= 3 batches, caps long paragraphs, and bisects on cut: true", async () => {
    const shortFx = createHubFixture((body, idx) => chatOk(`short-${idx}`, extractPromptSegs(body), "TH"));
    const workoutCues: TranscriptSeg[] = Array.from({ length: 300 }, (_, i) => ({
      t: i * 1_000,
      d: 800,
      sp: "1",
      text: `Up ${i}.`,
    }));
    const shortBatches = packTranslationBatches(workoutCues);
    expect(shortBatches.length).toBeLessThanOrEqual(3);
    expect(shortBatches.every((b) => b.length <= TRANSLATION_BATCH_MAX_ITEMS)).toBe(true);

    const shortOut = await shortFx.composer.translate(workoutCues, "th", { work: shortFx.work("take-tr:workout:th") });
    expect(shortOut).toHaveLength(300);
    expect(shortFx.bodies.length).toBeLessThanOrEqual(3);
    for (const body of shortFx.bodies) {
      expect(body.max_tokens).toBe(TRANSLATION_MAX_TOKENS);
    }

    const repeatFx = createHubFixture((body, idx) => chatOk(`repeat-${idx}`, extractPromptSegs(body), "TH"));
    const repeatedCues: TranscriptSeg[] = Array.from({ length: 300 }, (_, i) => ({
      t: i * 1_000,
      d: 800,
      sp: "1",
      text: "Up.",
    }));
    const repeatedOut = await repeatFx.composer.translate(repeatedCues, "th", { work: repeatFx.work("take-tr:repeat:th") });
    expect(repeatedOut).toHaveLength(300);
    expect(repeatFx.bodies).toHaveLength(1);
    expect(extractPromptSegs(repeatFx.bodies[0] ?? {})).toHaveLength(2);

    const longFx = createHubFixture((body, idx) => chatOk(`long-${idx}`, extractPromptSegs(body), "DE"));
    const longParas: TranscriptSeg[] = Array.from({ length: 10 }, (_, i) => ({
      t: i * 10_000,
      d: 9_000,
      sp: "1",
      text: `Paragraph ${i}: ${"detailed discussion ".repeat(75).trim()}`,
    }));
    const longOut = await longFx.composer.translate(longParas, "de", { work: longFx.work("take-tr:long:de") });
    expect(longOut).toHaveLength(10);
    expect(longFx.bodies.length).toBeGreaterThanOrEqual(4);
    for (const body of longFx.bodies) {
      const batch = extractPromptSegs(body);
      expect(JSON.stringify(batch).length).toBeLessThanOrEqual(TRANSLATION_BATCH_MAX_CHARS);
    }

    const cutFx = createHubFixture((body, idx) => {
      const segs = extractPromptSegs(body);
      if (segs.length > 2) {
        return Response.json({
          id: `cut-${idx}`,
          choices: [{ message: { content: JSON.stringify({ segs: segs.slice(0, 1) }) }, finish_reason: "length" }],
          usage: { prompt_tokens: 40, completion_tokens: 40, cost_usd: 0.00002 },
        });
      }
      return chatOk(`half-${idx}`, segs, "JA");
    });
    const denseCues: TranscriptSeg[] = Array.from({ length: 4 }, (_, i) => ({
      t: i * 1_000,
      d: 900,
      sp: "1",
      text: `Dense statement ${i} requiring verbose translation.`,
    }));
    const bisected = await cutFx.composer.translate(denseCues, "ja", { work: cutFx.work("take-tr:bisect:ja") });
    expect(bisected).toHaveLength(4);
    expect(bisected.map((s) => s.text)).toEqual(denseCues.map((s) => `JA: ${s.text}`));
    expect(cutFx.bodies).toHaveLength(3);

    cutFx.restart();
    const cached = await cutFx.composer.translate(denseCues, "ja", { work: cutFx.work("take-tr:bisect:ja") });
    expect(cached).toEqual(bisected);
    expect(cutFx.bodies).toHaveLength(3);
  });

  test("editing 1 paragraph of a multi-paragraph Recap re-translates ONLY the edited paragraph", async () => {
    const translateCalls: string[] = [];
    const seenByLang = new Map<string, string[]>();
    const h = await setupHarness({
      translateCalls,
      onTranslate(segs, targetLang) {
        const list = seenByLang.get(targetLang) ?? [];
        for (const s of segs) list.push(s.text);
        seenByLang.set(targetLang, list);
      },
    });

    const makeRecap = (p2: string): Manuscript => ({
      title: "City Governance Recap",
      lead: "Summary of the community roundtable.",
      sections: [
        {
          slide: 1,
          t: 1_000,
          title: "Key Findings",
          paragraphs: [
            { t: 1_000, text: "Paragraph zero stayed unchanged." },
            { t: 2_000, text: "Paragraph one stayed unchanged." },
            { t: 3_000, text: p2 },
            { t: 4_000, text: "Paragraph three stayed unchanged." },
          ],
        },
      ],
    });

    const v1Bytes = utf8(JSON.stringify({ lang: "en", ...makeRecap("Paragraph two original version.") }));
    const v1Blob = h.makeBlob(v1Bytes);
    await h.deliver(h.coordinator, DeckArticles.type, "recap-edit:en", {
      kind: "recap",
      work: "gov-recap",
      title: "City Governance Recap",
      event: `${h.coordinator.did}~ev-recap-edit`,
      lang: "en",
      file: v1Blob.cid.toString(),
      size: v1Bytes.byteLength,
      blob: v1Blob.ref,
    });
    await v1Blob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(seenByLang.get("fr")).toHaveLength(7);

    seenByLang.clear();
    translateCalls.length = 0;

    const editedText = "Paragraph two revised with new turnout numbers.";
    const v2Bytes = utf8(JSON.stringify({ lang: "en", ...makeRecap(editedText) }));
    const v2Blob = h.makeBlob(v2Bytes);
    await h.deliver(h.coordinator, DeckArticles.type, "recap-edit:en", {
      kind: "recap",
      work: "gov-recap",
      title: "City Governance Recap",
      event: `${h.coordinator.did}~ev-recap-edit`,
      lang: "en",
      file: v2Blob.cid.toString(),
      size: v2Bytes.byteLength,
      blob: v2Blob.ref,
    });
    await v2Blob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(seenByLang.get("fr")).toEqual([editedText]);
    expect(seenByLang.get("zh-Hans")).toEqual([editedText]);

    const frRec = h.listCityRecords(DeckArticles.type).find((r) => r.body.lang === "fr");
    const frBytes = frRec ? await h.readBlob(String(frRec.body.file)) : undefined;
    const frMs = frBytes ? cleanManuscript(JSON.parse(fromUtf8(frBytes) ?? "{}")) : undefined;
    expect(frMs?.sections[0]?.paragraphs.map((p) => p.text)).toEqual([
      "[fr] Paragraph zero stayed unchanged.",
      "[fr] Paragraph one stayed unchanged.",
      `[fr] ${editedText}`,
      "[fr] Paragraph three stayed unchanged.",
    ]);
  });

  test("repeated reconcileArchiveEditions on already-complete items is a strict no-op with 0 LLM calls and 0 saveArchiveEdition writes", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const trBytes = transcriptBytes({
      segs: [
        { t: 1_000, d: 3_000, sp: "1", text: "First line." },
        { t: 5_000, d: 3_000, sp: "1", text: "Second line." },
      ],
    });
    const trBlob = h.makeBlob(trBytes);
    await h.deliver(h.speaker, Takes.type, "tk-noop", {
      event: `${h.coordinator.did}~ev-noop`,
      title: "Recording · No-Op Reconcile",
      start: 3_000_000,
      end: 3_030_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    await trBlob.upload();

    const recapBytes = utf8(
      JSON.stringify({
        lang: "en",
        title: "No-Op Recap",
        lead: "Short lead.",
        sections: [{ slide: 1, t: 1_000, title: "Part 1", paragraphs: [{ t: 1_000, text: "Stable paragraph." }] }],
      }),
    );
    const recapBlob = h.makeBlob(recapBytes);
    await h.deliver(h.coordinator, DeckArticles.type, "recap-noop:en", {
      kind: "recap",
      work: "noop-recap",
      title: "No-Op Recap",
      event: `${h.coordinator.did}~ev-noop`,
      lang: "en",
      file: recapBlob.cid.toString(),
      size: recapBytes.byteLength,
      blob: recapBlob.ref,
    });
    await recapBlob.upload();

    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    translateCalls.length = 0;
    const saveSpy = vi.spyOn(h.engine.store, "saveArchiveEdition");

    h.engine.onBlobStored(trBlob.cid);
    await h.engine.settled();
    h.engine.onBlobStored(recapBlob.cid);
    await h.engine.settled();

    expect(translateCalls).toEqual([]);
    expect(saveSpy).toHaveBeenCalledTimes(0);
  });

  test("managed CaptionOffice reuses venue_translations across duplicate takes with 0 prompts and packs short cues by char budget", async () => {
    const { board, m, h, data } = await boardFixture(true);
    const port = board.translations;
    const item = await port.request(m.href, "th");
    if (!item) throw new Error("Missing public translation");
    const reply = JSON.stringify({
      segs: [
        { t: 0, text: "แม่น้ำ" },
        { t: 10_000, text: "สีฟ้า" },
      ],
    });
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "done" });

    await h.deliver(h.coordinator, Takes.type, "recording-dup", {
      ...data.take,
      title: "Recording · River readings copy",
    });
    await h.engine.settled();
    const dupRow = (await board.scan(0)).find((r) => r.id === `${h.coordinator.did}~recording-dup`);
    if (!dupRow) throw new Error("Missing duplicate take");
    const dupItem = await port.request(dupRow.href, "th");
    if (!dupItem) throw new Error("Missing duplicate translation item");
    expect(await port.step(dupItem, [], () => true)).toEqual({ kind: "done" });

    const workoutSegs: TranscriptSeg[] = Array.from({ length: 150 }, (_, i) => ({
      t: i * 1_000,
      d: 900,
      sp: "1",
      text: `Move ${i}.`,
    }));
    const workoutBlob = h.makeBlob(transcriptBytes({ segs: workoutSegs }));
    await h.deliver(h.speaker, Takes.type, "workout", {
      ...data.take,
      title: "Recording · Workout",
      text: { file: workoutBlob.cid.toString(), size: workoutBlob.bytes.length, blob: workoutBlob.ref },
    });
    await workoutBlob.upload();
    await h.engine.settled();
    const workoutRow = (await board.scan(0)).find((r) => r.id === `${h.speaker.did}~workout`);
    if (!workoutRow) throw new Error("Missing workout take");
    const workoutItem = await port.request(workoutRow.href, "fr");
    if (!workoutItem) throw new Error("Missing workout translation item");
    const step1 = await port.step(workoutItem, [], () => true);
    expect(step1.kind).toBe("next");
    if (step1.kind !== "next") throw new Error("Expected next step");
    expect(step1.prompt.length).toBeLessThanOrEqual(8_000);
    expect(step1.prompt).toContain("Move 119.");
    expect(step1.prompt).not.toContain("Move 120.");
  });
});
