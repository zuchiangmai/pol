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
  manuscriptTranslationFields,
  readTranslation,
  Takes,
  type TranscriptSeg,
  transcriptBytes,
  utf8,
} from "@pol/app-kit/kinds";
import { CityServiceHub, defaultCityRoutes, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { reconcileArchiveEditions, selectRecords } from "../src/archive-editions.ts";
import { chatStep, cityArchiveWork } from "../src/billing.ts";
import {
  articleLineHashes,
  captionHash,
  captionSegmentHashes,
  packTranslationBatches,
  TRANSLATION_BATCH_MAX_CHARS,
  TRANSLATION_BATCH_MAX_ITEMS,
  TRANSLATION_MAX_TOKENS,
  translationRequest,
} from "../src/captions.ts";
import { createDefaultVenueComposer, VenueStore } from "../src/index.ts";
import { CAPTION_OFFICE_BATCH_MAX_CHARS, CAPTION_OFFICE_BATCH_MAX_ITEMS } from "../src/translations.ts";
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
    expect(step1.prompt).toContain("Move 59.");
    expect(step1.prompt).not.toContain("Move 60.");
  });

  test("cold-DB Pass 1 backfills newer city arc/tr before older V0.2 duplicate take translates, triggering 0 LLM calls", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const trBytes = transcriptBytes({
      segs: [
        { t: 1_000, d: 3_000, sp: "1", text: "Cold database backfill opening." },
        { t: 5_000, d: 3_000, sp: "1", text: "Shared transcript line two." },
        { t: 9_000, d: 3_000, sp: "1", text: "Shared transcript line three." },
      ],
    });
    const trBlob = h.makeBlob(trBytes);
    const nowMs = Math.trunc(h.root.records.storage.now());
    await h.deliver(
      h.coordinator,
      Takes.type,
      "city-newer-take",
      {
        event: `${h.coordinator.did}~ev-cold-order`,
        title: "Recording · Cold Backfill Order",
        start: 1_000_000,
        end: 1_030_000,
        text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
      },
      nowMs - 5_000,
    );
    await trBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    const newerRef = `${h.coordinator.did}~city-newer-take`;
    expect(h.listCityRecords(ArchiveTranslations.type).filter((r) => r.body.take === newerRef)).toHaveLength(DEFAULT_EDITION_LANGS.length);

    h.engine.dispose();
    await h.deliver(
      h.speaker,
      Takes.type,
      "v02-older-take",
      {
        event: `${h.coordinator.did}~ev-cold-order`,
        title: "Recording · Cold Backfill Order",
        start: 1_000_000,
        end: 1_030_000,
        text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
      },
      nowMs - 50_000,
    );

    const orderedTakes = selectRecords(h.root.records.storage, h.cityDid, Takes.type, Takes.fits);
    expect(orderedTakes.map((t) => t.key)).toEqual(["v02-older-take", "city-newer-take"]);

    const coldDir = mkdtempSync(join(tmpdir(), "pol-venue-cold-order-"));
    const coldStore = new VenueStore(join(coldDir, "venue.sqlite"));
    onTestFinished(() => {
      coldStore.close();
      rmSync(coldDir, { recursive: true, force: true });
    });

    const coldTranslateCalls: string[] = [];
    await reconcileArchiveEditions({
      storage: h.root.records.storage,
      store: coldStore,
      made: h.root.records.madeBlobs("venue-cold-order"),
      cityDid: h.cityDid,
      officeDids: new Set([h.cityDid, h.coordinator.did]),
      langs: [...DEFAULT_EDITION_LANGS],
      canTranslateEditions: true,
      venueEventPublic: () => true,
      ledger: h.root.quota.city.ai,
      microsPerMillionTokens: 0,
      transcriber: {
        async transcribe() {
          return [];
        },
      },
      composer: {
        async translate(segs, lang) {
          coldTranslateCalls.push(lang);
          return segs.map((s) => ({ t: s.t, text: `[${lang}] ${s.text}`, of: s.text }));
        },
        async alignSlides() {
          return [];
        },
        async composeDeckArticle() {
          return [];
        },
        async composeLongNote(input) {
          return { lead: input.title, text: input.title };
        },
      },
      readBlobBytes: h.readBlob,
      putCityRecord: (type, key, body) => h.root.cities.put(type, key, body),
      now: () => h.root.records.storage.now(),
    });
    await h.root.cities.settled();

    expect(coldTranslateCalls).toEqual([]);
    const olderRef = `${h.speaker.did}~v02-older-take`;
    expect(h.listCityRecords(ArchiveTranslations.type).filter((r) => r.body.take === olderRef)).toHaveLength(DEFAULT_EDITION_LANGS.length);
  });

  test("firstHash collision on shared opening cue does not skip backfilling unique cues or Recap fields when subtitle is absent", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const talkASegs: TranscriptSeg[] = [
      { t: 1_000, d: 2_000, sp: "1", text: "Hello." },
      { t: 4_000, d: 2_000, sp: "1", text: "Unique talk A second sentence." },
    ];
    const talkBSegs: TranscriptSeg[] = [
      { t: 1_000, d: 2_000, sp: "1", text: "Hello." },
      { t: 4_000, d: 2_000, sp: "1", text: "Unique talk B second sentence." },
      { t: 8_000, d: 2_000, sp: "1", text: "Unique talk B third sentence." },
    ];
    const blobA = h.makeBlob(transcriptBytes({ segs: talkASegs }));
    const blobB = h.makeBlob(transcriptBytes({ segs: talkBSegs }));

    const nowMs = Math.trunc(h.root.records.storage.now());
    await h.deliver(
      h.coordinator,
      Takes.type,
      "talk-a",
      {
        event: `${h.coordinator.did}~ev-fh-a`,
        title: "Recording · Talk A",
        start: 1_000_000,
        end: 1_020_000,
        text: { file: blobA.cid.toString(), size: blobA.bytes.length, blob: blobA.ref },
      },
      nowMs - 10_000,
    );
    await h.deliver(
      h.coordinator,
      Takes.type,
      "talk-b",
      {
        event: `${h.coordinator.did}~ev-fh-b`,
        title: "Recording · Talk B",
        start: 2_000_000,
        end: 2_020_000,
        text: { file: blobB.cid.toString(), size: blobB.bytes.length, blob: blobB.ref },
      },
      nowMs - 5_000,
    );
    await blobA.upload();
    await blobB.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    h.engine.dispose();
    await h.deliver(
      h.speaker,
      Takes.type,
      "talk-b-dup",
      {
        event: `${h.coordinator.did}~ev-fh-b`,
        title: "Recording · Talk B Copy",
        start: 2_000_000,
        end: 2_020_000,
        text: { file: blobB.cid.toString(), size: blobB.bytes.length, blob: blobB.ref },
      },
      nowMs - 40_000,
    );

    const coldDir = mkdtempSync(join(tmpdir(), "pol-venue-firsthash-"));
    const coldStore = new VenueStore(join(coldDir, "venue.sqlite"));
    onTestFinished(() => {
      coldStore.close();
      rmSync(coldDir, { recursive: true, force: true });
    });

    const talkAHashes = captionSegmentHashes(talkASegs);
    const firstHash = talkAHashes.get(1_000);
    if (!firstHash) throw new Error("Missing firstHash");
    for (const lang of DEFAULT_EDITION_LANGS) {
      if (lang === "zh-Hant") continue;
      coldStore.saveTranslations(h.cityDid, "caption", lang, [{ sourceHash: firstHash, translated: `[${lang}] Hello.` }], nowMs);
    }

    const coldCalls: string[] = [];
    await reconcileArchiveEditions({
      storage: h.root.records.storage,
      store: coldStore,
      made: h.root.records.madeBlobs("venue-fh"),
      cityDid: h.cityDid,
      officeDids: new Set([h.cityDid, h.coordinator.did]),
      langs: [...DEFAULT_EDITION_LANGS],
      canTranslateEditions: true,
      venueEventPublic: () => true,
      ledger: h.root.quota.city.ai,
      microsPerMillionTokens: 0,
      transcriber: {
        async transcribe() {
          return [];
        },
      },
      composer: {
        async translate(segs, lang) {
          coldCalls.push(lang);
          return segs.map((s) => ({ t: s.t, text: `[${lang}] ${s.text}`, of: s.text }));
        },
        async alignSlides() {
          return [];
        },
        async composeDeckArticle() {
          return [];
        },
        async composeLongNote(input) {
          return { lead: input.title, text: input.title };
        },
      },
      readBlobBytes: h.readBlob,
      putCityRecord: (type, key, body) => h.root.cities.put(type, key, body),
      now: () => h.root.records.storage.now(),
    });
    await h.root.cities.settled();

    expect(coldCalls).toEqual([]);
    const dupRef = `${h.speaker.did}~talk-b-dup`;
    expect(h.listCityRecords(ArchiveTranslations.type).filter((r) => r.body.take === dupRef)).toHaveLength(DEFAULT_EDITION_LANGS.length);

    const srcRecap: Manuscript = {
      title: "Shared Recap Title",
      subtitle: "Optional subtitle omitted in old edition",
      lead: "Lead paragraph for structural match.",
      sections: [
        {
          slide: 1,
          t: 1_000,
          title: "Section One",
          paragraphs: [{ t: 1_000, text: "Structured paragraph body." }],
        },
      ],
    };
    const oldFrRecap: Manuscript = {
      title: "[fr] Shared Recap Title",
      lead: "[fr] Lead paragraph for structural match.",
      sections: [
        {
          slide: 1,
          t: 1_000,
          title: "[fr] Section One",
          paragraphs: [{ t: 1_000, text: "[fr] Structured paragraph body." }],
        },
      ],
    };
    const srcRecapBlob = h.makeBlob(utf8(JSON.stringify({ lang: "en", ...srcRecap })));
    const frRecapBlob = h.makeBlob(utf8(JSON.stringify({ lang: "fr", ...oldFrRecap })));
    await h.deliver(
      h.coordinator,
      DeckArticles.type,
      "struct-recap:en",
      {
        kind: "recap",
        work: "struct-recap",
        title: srcRecap.title ?? "",
        event: `${h.coordinator.did}~ev-struct`,
        lang: "en",
        file: srcRecapBlob.cid.toString(),
        size: srcRecapBlob.bytes.length,
        blob: srcRecapBlob.ref,
      },
      nowMs - 3_000,
    );
    await srcRecapBlob.upload();
    await h.root.cities.put(DeckArticles.type, "struct-recap:fr", {
      kind: "recap",
      work: "struct-recap",
      title: oldFrRecap.title ?? "",
      event: `${h.coordinator.did}~ev-struct`,
      lang: "fr",
      file: frRecapBlob.cid.toString(),
      size: frRecapBlob.bytes.length,
      blob: frRecapBlob.ref,
    });
    await h.root.cities.settled();
    await frRecapBlob.upload();

    const recapFields = manuscriptTranslationFields(srcRecap);
    const recapLineHashes = articleLineHashes(recapFields.lines);
    const titleHash = recapLineHashes.get(0);
    if (!titleHash) throw new Error("Missing titleHash");
    coldStore.saveTranslations(h.cityDid, "article", "fr", [{ sourceHash: titleHash, translated: "[fr] Shared Recap Title" }], nowMs);

    const seenRecapTexts: string[] = [];
    await reconcileArchiveEditions({
      storage: h.root.records.storage,
      store: coldStore,
      made: h.root.records.madeBlobs("venue-struct"),
      cityDid: h.cityDid,
      officeDids: new Set([h.cityDid, h.coordinator.did]),
      langs: ["fr"],
      canTranslateEditions: true,
      venueEventPublic: () => true,
      ledger: h.root.quota.city.ai,
      microsPerMillionTokens: 0,
      transcriber: {
        async transcribe() {
          return [];
        },
      },
      composer: {
        async translate(segs, lang) {
          for (const s of segs) seenRecapTexts.push(s.text);
          return segs.map((s) => ({ t: s.t, text: `[${lang}] ${s.text}`, of: s.text }));
        },
        async alignSlides() {
          return [];
        },
        async composeDeckArticle() {
          return [];
        },
        async composeLongNote(input) {
          return { lead: input.title, text: input.title };
        },
      },
      readBlobBytes: h.readBlob,
      putCityRecord: (type, key, body) => h.root.cities.put(type, key, body),
      now: () => h.root.records.storage.now(),
    });
    await h.root.cities.settled();

    expect(seenRecapTexts).toEqual(["Optional subtitle omitted in old edition"]);
  });

  test("crash/restart after cut: true settles ai_calls on 4-cue batch bisects via venue_split_steps without venueAttempt deadlock", async () => {
    let allowHalves = false;
    const seenBatchSizes: number[] = [];
    const fx = createHubFixture((body, idx) => {
      const segs = extractPromptSegs(body);
      seenBatchSizes.push(segs.length);
      if (segs.length > 2) {
        return Response.json({
          id: `cut-${idx}`,
          choices: [{ message: { content: JSON.stringify({ segs: segs.slice(0, 1) }) }, finish_reason: "length" }],
          usage: { prompt_tokens: 40, completion_tokens: 40, cost_usd: 0.00002 },
        });
      }
      if (!allowHalves) {
        return Response.json({ error: { message: "rate limited before half finishes" } }, { status: 429 });
      }
      return chatOk(`half-${idx}`, segs, "JA");
    });

    const cues: TranscriptSeg[] = Array.from({ length: 4 }, (_, i) => ({
      t: i * 1_000,
      d: 900,
      sp: "1",
      text: `Crash-safe bisection statement ${i}.`,
    }));

    const run1 = await fx.composer.translate(cues, "ja", { work: fx.work("take-tr:cut-crash:ja") });
    expect(run1).toEqual([]);
    expect(seenBatchSizes).toEqual([4, 2]);

    fx.restart();
    allowHalves = true;
    seenBatchSizes.length = 0;

    const run2 = await fx.composer.translate(cues, "ja", { work: fx.work("take-tr:cut-crash:ja") });
    expect(run2).toHaveLength(4);
    expect(run2.map((s) => s.text)).toEqual(cues.map((s) => `JA: ${s.text}`));
    expect(seenBatchSizes).toEqual([2, 2]);
  });

  test("cut: false malformed/partial LLM response on a 4-cue batch bisects and recovers even across a crash", async () => {
    let allowNext = true;
    const seenBatchSizes: number[] = [];
    const fx = createHubFixture((body, idx) => {
      const segs = extractPromptSegs(body);
      seenBatchSizes.push(segs.length);
      if (segs.length > 2) {
        allowNext = false;
        return Response.json({
          id: `malformed-${idx}`,
          choices: [{ message: { content: JSON.stringify({ segs: segs.slice(0, 1) }) } }],
          usage: { prompt_tokens: 20, completion_tokens: 10, cost_usd: 0.00001 },
        });
      }
      return chatOk(`ok-${idx}`, segs, "ES");
    });

    const cues: TranscriptSeg[] = Array.from({ length: 4 }, (_, i) => ({
      t: i * 1_000,
      d: 900,
      sp: "1",
      text: `Malformed recovery line ${i}.`,
    }));

    expect(
      await fx.composer.translate(cues, "es", {
        work: fx.work("take-tr:malformed:es"),
        allowed: () => allowNext,
      }),
    ).toEqual([]);
    expect(seenBatchSizes).toEqual([4]);

    fx.restart();
    allowNext = true;
    seenBatchSizes.length = 0;

    const recovered = await fx.composer.translate(cues, "es", {
      work: fx.work("take-tr:malformed:es"),
      allowed: () => allowNext,
    });
    expect(recovered).toHaveLength(4);
    expect(recovered.map((s) => s.text)).toEqual(cues.map((s) => `ES: ${s.text}`));
    expect(seenBatchSizes).toEqual([2, 2]);
  });

  test("Recap over-limit subtitle never poisons venue_translations and cold-DB Recap edit reuses unchanged paragraphs", async () => {
    const overLimitText = "X".repeat(175);
    let returnOverLimitOnSingle = true;
    const fx = createHubFixture((body, idx) => {
      const segs = extractPromptSegs(body);
      return Response.json({
        id: `recap-${idx}`,
        choices: [
          {
            message: {
              content: JSON.stringify({
                segs: segs.map((s) => ({
                  t: s.t,
                  text: s.t === 1 && (segs.length > 1 || returnOverLimitOnSingle) ? overLimitText : `FR: ${s.text}`,
                })),
              }),
            },
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 20, cost_usd: 0.00001 },
      });
    });

    const lines: TranscriptSeg[] = [
      { t: 0, d: 1000, sp: "1", text: "Recap Title" },
      { t: 1, d: 1000, sp: "1", text: "Recap Subtitle" },
      { t: 2, d: 1000, sp: "1", text: "Recap Body Paragraph." },
    ];
    const hashes = articleLineHashes(lines);
    const limits = new Map<number, number>([
      [0, 200],
      [1, 160],
      [2, 4000],
    ]);

    const first = await fx.composer.translate(lines, "fr", { work: fx.work("recap-tr:v1:fr"), article: true, hashes, limits });
    expect(first.map((r) => r.t)).toEqual([0, 2]);
    const subHash = hashes.get(1);
    if (!subHash) throw new Error("Missing subtitle hash");
    expect(fx.getStore().getTranslations(CITY_DID, "article", "fr", [subHash]).size).toBe(0);

    fx.getStore().saveTranslations(CITY_DID, "article", "fr", [{ sourceHash: subHash, translated: overLimitText }], 1);
    returnOverLimitOnSingle = false;
    const callsBeforeRetry = fx.bodies.length;
    const recovered = await fx.composer.translate(lines, "fr", { work: fx.work("recap-tr:v2:fr"), article: true, hashes, limits });
    expect(recovered).toHaveLength(3);
    expect(recovered.find((r) => r.t === 1)?.text).toBe("FR: Recap Subtitle");
    expect(fx.bodies.length - callsBeforeRetry).toBe(1);

    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });
    const makeRecap = (p1: string): Manuscript => ({
      title: "Cold Edit Recap",
      subtitle: "Concise subtitle",
      lead: "Recap lead paragraph.",
      sections: [
        {
          slide: 1,
          t: 1_000,
          title: "Section One",
          paragraphs: [
            { t: 1_000, text: "Unchanged paragraph zero." },
            { t: 2_000, text: p1 },
            { t: 3_000, text: "Unchanged paragraph two." },
          ],
        },
      ],
    });
    const v1Blob = h.makeBlob(utf8(JSON.stringify({ lang: "en", ...makeRecap("Original paragraph one.") })));
    await h.deliver(h.coordinator, DeckArticles.type, "cold-edit:en", {
      kind: "recap",
      work: "cold-edit",
      title: "Cold Edit Recap",
      event: `${h.coordinator.did}~ev-cold-edit`,
      lang: "en",
      file: v1Blob.cid.toString(),
      size: v1Blob.bytes.length,
      blob: v1Blob.ref,
    });
    await v1Blob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    h.engine.dispose();
    const revisedText = "Edited paragraph one on cold DB.";
    const v2Blob = h.makeBlob(utf8(JSON.stringify({ lang: "en", ...makeRecap(revisedText) })));
    await h.deliver(h.coordinator, DeckArticles.type, "cold-edit:en", {
      kind: "recap",
      work: "cold-edit",
      title: "Cold Edit Recap",
      event: `${h.coordinator.did}~ev-cold-edit`,
      lang: "en",
      file: v2Blob.cid.toString(),
      size: v2Blob.bytes.length,
      blob: v2Blob.ref,
    });
    await v2Blob.upload();

    const coldDir = mkdtempSync(join(tmpdir(), "pol-venue-cold-recap-"));
    const coldStore = new VenueStore(join(coldDir, "venue.sqlite"));
    onTestFinished(() => {
      coldStore.close();
      rmSync(coldDir, { recursive: true, force: true });
    });

    const translatedTexts: string[] = [];
    await reconcileArchiveEditions({
      storage: h.root.records.storage,
      store: coldStore,
      made: h.root.records.madeBlobs("venue-cold-recap"),
      cityDid: h.cityDid,
      officeDids: new Set([h.cityDid, h.coordinator.did]),
      langs: ["fr"],
      canTranslateEditions: true,
      venueEventPublic: () => true,
      ledger: h.root.quota.city.ai,
      microsPerMillionTokens: 0,
      transcriber: {
        async transcribe() {
          return [];
        },
      },
      composer: {
        async translate(segs, lang) {
          for (const s of segs) translatedTexts.push(s.text);
          return segs.map((s) => ({ t: s.t, text: `[${lang}] ${s.text}`, of: s.text }));
        },
        async alignSlides() {
          return [];
        },
        async composeDeckArticle() {
          return [];
        },
        async composeLongNote(input) {
          return { lead: input.title, text: input.title };
        },
      },
      readBlobBytes: h.readBlob,
      putCityRecord: (type, key, body) => h.root.cities.put(type, key, body),
      now: () => h.root.records.storage.now(),
    });
    await h.root.cities.settled();

    expect(translatedTexts).toEqual([revisedText]);
  });

  test("CaptionOffice enforces 1800-char / 60-item cap, stays stable under concurrent venue_translations writes, and recovers legacy 3000-tok steps", async () => {
    expect(CAPTION_OFFICE_BATCH_MAX_CHARS).toBe(1_800);
    expect(CAPTION_OFFICE_BATCH_MAX_ITEMS).toBe(60);

    const { board, m, h, data } = await boardFixture(true);
    const port = board.translations;
    const pad = "Hydrology sensor monitoring notes recorded across every valley station during the afternoon.";
    const longSegs: TranscriptSeg[] = Array.from({ length: 24 }, (_, i) => ({
      t: i * 1_000,
      d: 900,
      sp: "1",
      text: `Entry ${i}: ${pad}`,
    }));
    const longBlob = h.makeBlob(transcriptBytes({ segs: longSegs }));
    await h.deliver(h.speaker, Takes.type, "concurrent-talk", {
      ...data.take,
      title: "Recording · Concurrent Cache Stability",
      text: { file: longBlob.cid.toString(), size: longBlob.bytes.length, blob: longBlob.ref },
    });
    await longBlob.upload();
    await h.engine.settled();

    const row = (await board.scan(0)).find((r) => r.id === `${h.speaker.did}~concurrent-talk`);
    if (!row) throw new Error("Missing concurrent talk");
    const item = await port.request(row.href, "fr");
    if (!item) throw new Error("Missing translation item");

    const expectedBatches = packTranslationBatches(longSegs, {
      maxChars: CAPTION_OFFICE_BATCH_MAX_CHARS,
      maxItems: CAPTION_OFFICE_BATCH_MAX_ITEMS,
    });
    expect(expectedBatches.length).toBeGreaterThanOrEqual(2);
    for (const batch of expectedBatches) {
      expect(batch.length).toBeLessThanOrEqual(CAPTION_OFFICE_BATCH_MAX_ITEMS);
      expect(JSON.stringify(batch.map(({ t, text }) => ({ t, text }))).length).toBeLessThanOrEqual(CAPTION_OFFICE_BATCH_MAX_CHARS);
    }

    const step0 = await port.step(item, [], () => true);
    expect(step0.kind).toBe("next");

    const segHashes = captionSegmentHashes(longSegs);
    const concurrentEntries = longSegs.map((s) => ({
      sourceHash: segHashes.get(s.t) ?? "",
      translated: `CONCURRENT: ${s.text}`,
    }));
    h.engine.store.saveTranslations(h.cityDid, "caption", "fr", concurrentEntries, Date.now());

    const answers: string[] = [];
    for (let i = 0; i < expectedBatches.length; i++) {
      const batch = expectedBatches[i] ?? [];
      answers.push(JSON.stringify({ segs: batch.map((s) => ({ t: s.t, text: `BATCH${i}: ${s.text}` })) }));
      const decision = await port.step(item, answers, () => true);
      if (i < expectedBatches.length - 1) {
        expect(decision.kind).toBe("next");
      } else {
        expect(decision).toEqual({ kind: "done" });
      }
    }

    const legacySegs: TranscriptSeg[] = [
      { t: 0, d: 2_000, sp: "1", text: "Legacy batch line one." },
      { t: 2_000, d: 2_000, sp: "1", text: "Legacy batch line two." },
    ];
    const legacyBlob = h.makeBlob(transcriptBytes({ segs: legacySegs }));
    await h.deliver(h.speaker, Takes.type, "legacy-step-talk", {
      ...data.take,
      title: "Recording · Legacy 3000-tok Step",
      text: { file: legacyBlob.cid.toString(), size: legacyBlob.bytes.length, blob: legacyBlob.ref },
    });
    await legacyBlob.upload();
    await h.engine.settled();
    const legacyRow = (await board.scan(0)).find((r) => r.id === `${h.speaker.did}~legacy-step-talk`);
    if (!legacyRow) throw new Error("Missing legacy talk");
    const legacyItem = await port.request(legacyRow.href, "de");
    if (!legacyItem) throw new Error("Missing legacy item");
    const legacyWork = cityArchiveWork(
      h.engine.store,
      h.root.quota.city.ai,
      h.cityDid,
      `take-tr:${legacyRow.id}:${captionHash(legacySegs)}:de`,
    );
    if (!legacyWork) throw new Error("Missing legacy work");
    const legacyStep = chatStep("translate", { ...translationRequest(legacySegs, "de"), maxTokens: 3_000 });
    const splitStep = chatStep("translate", translationRequest(legacySegs, "de"));
    legacyWork.ledger.reserve({
      id: "split-parent",
      task: legacyWork.task,
      payer: legacyWork.payer,
      step: splitStep,
      service: "venue",
      purpose: "translate",
      provider: "test",
      ceiling: 100,
    });
    legacyWork.ledger.settle("split-parent", { source: "provider", cost: 10, receipt: "cut", failed: true });
    h.engine.store.markStepSplit(legacyWork.task, splitStep);
    legacyWork.ledger.reserve({
      id: "legacy-3000",
      task: legacyWork.task,
      payer: legacyWork.payer,
      step: legacyStep,
      service: "venue",
      purpose: "translate",
      provider: "test",
      ceiling: 100,
    });
    legacyWork.ledger.settle("legacy-3000", { source: "provider", cost: 20, receipt: "paid" });
    h.engine.store.saveChatAnswer(
      legacyWork.task,
      legacyStep,
      JSON.stringify({
        segs: [
          { t: 0, text: "DE: Legacy batch line one." },
          { t: 2_000, text: "DE: Legacy batch line two." },
        ],
      }),
    );
    expect(await port.step(legacyItem, [], () => true)).toEqual({ kind: "done" });
    expect(m.href).toContain("/archive/b/");
  });
});
