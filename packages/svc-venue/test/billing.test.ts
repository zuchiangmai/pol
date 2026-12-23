import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CityServiceHub, defaultCityRoutes, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { venueWork } from "../src/billing.ts";
import { packTranslationBatches } from "../src/captions.ts";
import {
  createDefaultVenueComposer,
  createDefaultVenuePlanner,
  createSonioxVenueTranscriber,
  makeSyntheticOpusPacket,
  muxOggOpus,
  VenueStore,
} from "../src/index.ts";

const city = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const payer = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

function fixture(limit?: number) {
  const root = mkdtempSync(join(tmpdir(), "pol-venue-billing-"));
  const ledger = new QuotaLedger(join(root, "quota.db"));
  onTestFinished(() => {
    ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const ai = new Quota({ ledger, limits: memoryLimits(), ai: { city, aliases: () => new Map(), roles: () => [] } }).ai;
  if (!ai) throw new Error("Missing AI ledger");
  if (limit !== undefined) ai.configure({ by: city, key: payer, amount: limit, revision: 0 });
  const billing = { ledger: ai, payer, service: "venue", purpose: "transcribe", task: "session", step: "audio" };
  return { billing, ai, root };
}

function speech(limit: number | undefined, rate: number) {
  const { ai, billing } = fixture(limit);
  const audio = muxOggOpus({ packets: Array.from({ length: 60 }, (_, i) => makeSyntheticOpusPacket(i, 32)), preSkip: 0, serial: 41 });
  const held: number[] = [];
  const requests: string[] = [];
  const jobs: Response[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    held.push(ai.totals(payer).held);
    requests.push(`${init?.method ?? "GET"} ${path}`);
    if (init?.method === "DELETE") return Response.json({});
    if (path === "/v1/files") return Response.json({ id: "file" });
    const answer = jobs.shift();
    if (!answer) throw new Error("Interrupted");
    return answer;
  };
  const driver = createSonioxVenueTranscriber({
    base: "https://soniox.test",
    model: "stt-async-v5",
    getKey: () => "test",
    waitMs: 500,
    pollMs: 10,
    microsPerSecond: rate,
    fetcher,
  });
  const run = (authorized = true) => driver.transcribe(audio, "audio/ogg", ["en"], authorized ? { billing } : undefined);
  return { ai, run, jobs, held, requests };
}

test("one reserve covers upload through cleanup and rounds the whole recording once", async () => {
  const { ai, run, jobs, held, requests } = speech(100, 30);
  jobs.push(
    Response.json({ id: "job" }),
    Response.json({ status: "completed", audio_duration_ms: 1200 }),
    Response.json({ tokens: [{ text: "test", start_ms: 0, end_ms: 90 }] }),
  );
  await expect(run()).resolves.toEqual([{ text: "test", startMs: 0, endMs: 90 }]);
  expect(requests).toHaveLength(6);
  expect(new Set(held)).toEqual(new Set([60]));
  expect(ai.history(payer).items).toMatchObject([
    { service: "venue", purpose: "transcribe", state: "settled", source: "configured", cost: 60, units: 2 },
  ]);
  expect(ai.totals()).toEqual({ used: 60, spent: 60, pending: 0, held: 0 });
});

test("missing authority or a capped account without an affordable quote stops before file upload", async () => {
  for (const [limit, rate, authorized] of [
    [100, 0, true],
    [59, 30, true],
    [100, 30, false],
  ] as const) {
    const { run, requests, ai } = speech(limit, rate);
    await expect(run(authorized)).rejects.toThrow();
    expect(requests).toHaveLength(0);
    expect(ai.history(payer).items).toHaveLength(0);
  }
});

test("a paid failure settles provider usage and an accepted job without a receipt stays pending", async () => {
  const { ai, run, jobs } = speech(100, 30);
  jobs.push(Response.json({ error: { usage: { cost_usd: 0.000023 } } }, { status: 429 }));
  await expect(run()).rejects.toThrow();
  jobs.push(Response.json({ id: "accepted" }), Response.json({}, { status: 404 }));
  await expect(run()).rejects.toThrow();
  expect(ai.history(payer).items).toMatchObject([
    { state: "pending", ceiling: 60 },
    { state: "settled", source: "provider", cost: 23, failed: true },
  ]);
  expect(ai.totals()).toEqual({ used: 83, spent: 23, pending: 60, held: 0 });
});

test("an accepted job's duration is not a receipt while it is queued or processing", async () => {
  const { ai, run, jobs } = speech(100, 30);
  jobs.push(
    Response.json({ id: "job", status: "queued", audio_duration_ms: 1200 }),
    Response.json({ status: "processing", audio_duration_ms: 1200 }),
    Response.json({ status: "failed", audio_duration_ms: 1200 }),
  );
  await expect(run()).rejects.toThrow();
  expect(ai.history(payer).items).toMatchObject([{ state: "pending", ceiling: 60 }]);
  expect(ai.totals()).toEqual({ used: 60, spent: 0, pending: 60, held: 0 });
});

test("an unpriced service still records actual receipts and flags unknown charges without a cap", async () => {
  const { ai, run, jobs } = speech(undefined, 0);
  jobs.push(
    Response.json({ id: "priced" }),
    Response.json({ status: "completed", audio_duration_ms: 1200 }),
    Response.json({ tokens: [], usage: { cost: 0.000042 } }),
    Response.json({ id: "unpriced" }),
    Response.json({ status: "completed", audio_duration_ms: 1200 }),
    Response.json({ tokens: [] }),
  );
  await run();
  await run();
  expect(ai.history(payer).items).toMatchObject([{ state: "pending" }, { state: "settled", source: "provider", cost: 42, units: 2 }]);
});

function venueChatFixture(amount = 1_000_000) {
  const { root, ai } = fixture(amount);
  const db = join(root, "venue.sqlite");
  const ref = "recording";
  const store = new VenueStore(db);
  store.upsertReel({
    reelRef: ref,
    byDid: city,
    reelKey: "audio",
    recordCid: "cid",
    billingCity: city,
    payer,
    spaceRef: "hall",
    spaceName: "Hall",
    startMs: 0,
    endMs: 180000,
    state: "sealed",
    parts: [],
    blobsReady: true,
    updatedAtMs: 0,
  });
  onTestFinished(() => store.close());
  const work = venueWork(store, ai, city, [ref]);
  if (!work) throw new Error("Missing venue billing account");
  const requests: string[] = [];
  const holds: number[] = [];
  const responses: Response[] = [];
  const hub = new CityServiceHub({
    root,
    city,
    env: { DEEPSEEK_API_KEY: "test", OPENROUTER_API_KEY: "test" },
    async fetcher(input, init) {
      if (!String(input).includes("chat/completions")) return Response.json({});
      requests.push(String(init?.body));
      holds.push(ai.totals().held);
      const next = responses.shift();
      if (!next) throw new Error("Interrupted");
      return next;
    },
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: { main: { provider: "deepseek", model: "deepseek-flash" }, fallbacks: [] },
  });
  function restart() {
    store.close();
    const reopened = new VenueStore(db);
    onTestFinished(() => reopened.close());
    const restored = venueWork(reopened, ai, city, [ref]);
    if (!restored) throw new Error("Missing persisted billing account");
    return restored;
  }
  function success(id: string, answer: unknown = {}) {
    responses.push(
      Response.json({
        id,
        choices: [{ message: { content: JSON.stringify(answer) } }],
        usage: { prompt_tokens: 8, completion_tokens: 4, cost_usd: 0.000012, cost: 0.000012 },
      }),
    );
  }
  const planner = createDefaultVenuePlanner(hub);
  const composer = createDefaultVenueComposer(hub);
  return { ai, hub, work, requests, holds, responses, success, restart, planner, composer };
}

const transcript = [{ t: 0, d: 180000, sp: "1", text: "Private sample" }];

test("every planner, translation batch, slide and note request reserves through the router exactly once", async () => {
  const { ai, work, requests, holds, success, planner, composer } = venueChatFixture();
  const lines = Array.from({ length: 60 }, (_, i) => ({
    t: i * 1000,
    d: 900,
    sp: "1",
    text: `Private sample ${i} covering community planning notes for session room.`,
  }));
  const batches = packTranslationBatches(lines);
  expect(batches).toHaveLength(2);
  success("request-0");
  success("request-1");
  for (const [idx, batch] of batches.entries()) {
    success(`request-${idx + 2}`, { segs: batch.map((s) => ({ t: s.t, text: `Exemple ${s.t}` })) });
  }
  success("request-4");
  success("request-5");
  success("request-6");
  const session = {
    work,
    spaceRef: "space",
    spaceName: "Hall",
    events: [],
    utterances: [
      {
        id: 1,
        reelRef: "recording",
        spaceRef: "space",
        wallStartMs: 0,
        wallEndMs: 180000,
        speaker: "1",
        lang: "en",
        text: "Private sample",
      },
    ],
  };
  const photos = [
    {
      itemRef: "photo",
      by: "author",
      at: 0,
      title: "A slide",
      about: "A diagram",
      cid: "photo",
      mime: "image/jpeg",
      size: 32,
      width: 10,
      height: 10,
    },
  ];
  await planner.judgeBreak({ ...session, nowMs: 190000 });
  await planner.planAlignment(session);
  await composer.translate(lines, "fr", { work });
  const flips = await composer.alignSlides(photos, transcript, 180000, 0, work);
  await composer.composeDeckArticle(photos, flips, transcript, { work });
  await composer.composeLongNote({ work, title: "Session", spaceName: "Hall", segs: transcript });
  expect(requests).toHaveLength(7);
  expect(holds.every((n) => n > 0)).toBe(true);
  expect(requests.join("")).not.toMatch(/billing|ledger|did:zu/);
  const { items } = ai.history(payer);
  expect(items.map((item) => item.purpose).sort()).toEqual([
    "align_events",
    "align_slides",
    "deck_article",
    "judge_break",
    "summary",
    "translate",
    "translate",
  ]);
  expect(new Set(items.map((item) => item.step)).size).toBe(7);
  expect(new Set(items.map((item) => item.task))).toEqual(new Set([work.task]));
  expect(JSON.stringify(items)).not.toContain("Private sample");
  expect(ai.totals()).toEqual({ used: 84, spent: 84, pending: 0, held: 0 });
});

test("an exhausted payer or missing provenance leaves the deterministic fallback offline", async () => {
  const { work, requests, composer } = venueChatFixture(0);
  await composer.translate(transcript, "fr", { work });
  await composer.translate(transcript, "fr");
  expect(requests).toHaveLength(0);
});

test("a capped account cannot send an unpriced chat until a fallback rate is available", async () => {
  const { ai, composer, hub, requests, success, work } = venueChatFixture();
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: { provider: "openrouter", model: "example/unpriced" }, fallbacks: [] } });
  await composer.translate(transcript, "fr", { work });
  expect(requests).toHaveLength(0);
  success("priced");
  await composer.translate(transcript, "fr", { work: { ...work, microsPerMillionTokens: 100_000 } });
  expect(requests).toHaveLength(1);
  expect(ai.history(payer).items).toMatchObject([{ state: "settled", cost: 12 }]);
});

test("a charged failure and fallback share one step, and a restart reuses the translation until the input changes", async () => {
  const { ai, hub, work, requests, responses, success, restart, composer } = venueChatFixture();
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6" }],
    },
  });
  responses.push(
    Response.json(
      { id: "paid-failure", error: { message: "busy" }, usage: { cost_usd: 0.000023, prompt_tokens: 8, completion_tokens: 2 } },
      { status: 503 },
    ),
  );
  success("translated", { segs: [{ t: 0, text: "Bonjour" }] });
  const first = await composer.translate(transcript, "fr", { work });
  expect(first[0]?.text).toBe("Bonjour");
  const restored = restart();
  await expect(composer.translate(transcript, "fr", { work: restored })).resolves.toEqual(first);
  expect(requests).toHaveLength(2);
  const { items } = ai.history(payer);
  expect(items).toMatchObject([
    { reason: "fallback", cost: 12 },
    { reason: "initial", cost: 23, failed: true },
  ]);
  expect(items[0]?.step).toBe(items[1]?.step);
  expect(items[0]?.group).toBe(items[1]?.group);
  success("translated-again", { segs: [{ t: 0, text: "Salut" }] });
  const updated = await composer.translate(transcript, "fr", { terms: ["new term"], work: restored });
  expect(updated[0]?.text).toBe("Salut");
  expect(ai.totals().spent).toBe(47);
});

test("a lost answer blocks duplicate work across restarts while an explicit refusal can retry", async () => {
  const { ai, work, requests, responses, success, restart, composer } = venueChatFixture();
  responses.push(Response.json({ error: { message: "slow down" } }, { status: 429 }));
  await composer.translate(transcript, "it", { work });
  success("translated", { segs: [{ t: 0, text: "Ciao" }] });
  await composer.translate(transcript, "it", { work });
  await composer.translate(transcript, "ja", { work });
  await composer.translate(transcript, "ja", { work: restart() });
  expect(requests).toHaveLength(3);
  expect(ai.history(payer).items).toMatchObject([
    { state: "pending" },
    { state: "settled", reason: "retry", cost: 12 },
    { state: "void", cost: 0 },
  ]);
});

test("a truncated translation cannot be cached or delivered even when it contains valid JSON", async () => {
  const { ai, composer, work, responses, restart, requests } = venueChatFixture();
  responses.push(
    Response.json({
      id: "cut-1",
      choices: [{ message: { content: JSON.stringify({ segs: [{ t: 0, text: "Partial translation" }] }) }, finish_reason: "length" }],
      usage: { prompt_tokens: 12, completion_tokens: 6, cost_usd: 0.000021 },
    }),
  );
  const reply = await composer.translate(transcript, "ja", { work });
  expect(reply).toEqual([]);
  const [row] = ai.history(payer).items;
  expect(row).toMatchObject({ cost: 21, failed: true });
  expect(work.store.getChatAnswer(work.task, row?.step ?? "")).toBeUndefined();
  const next = await composer.translate(transcript, "ja", { work: restart() });
  expect(next).toEqual([]);
  expect(requests).toHaveLength(1);
});

test("article translation keeps emphasis instructions out of transcript requests", async () => {
  const { work, requests, success, composer } = venueChatFixture();
  const lines = [{ t: 0, d: 1000, sp: "1", text: "**Only** here." }];
  const text = "**仅在**这里。";
  success("article", { segs: [{ t: 0, text }] });
  success("captions", { segs: [{ t: 0, text: "仅在这里。" }] });
  expect(await composer.translate(lines, "zh-Hans", { work, article: true })).toMatchObject([{ t: 0, text }]);
  await composer.translate(lines, "zh-Hans", { work });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toContain("**bold**");
  expect(requests[1]).not.toContain("**bold**");
});

test("a batch answered in Chinese is split and asked again and never delivered as another language", async () => {
  const { work, requests, success, composer } = venueChatFixture();
  const lines = Array.from({ length: 12 }, (_, t) => ({ t, d: 1000, sp: "1", text: `第${t}句说明剂量与深度的关系` }));
  const answer = (from: number, to: number, text: (t: number) => string) => ({
    segs: lines.slice(from, to).map(({ t }) => ({ t, text: text(t) })),
  });
  const german = (t: number) => `Satz ${t} erklärt die Dosis`;
  const copied = (t: number) => lines[t]?.text ?? "";
  success("copied", answer(0, 12, copied));
  success("first-half", answer(0, 6, german));
  success("second-half", answer(6, 12, german));
  const reply = await composer.translate(lines, "de", { work, article: true });
  expect(reply.map((row) => row.text)).toEqual(lines.map(({ t }) => german(t)));
  expect(requests).toHaveLength(3);
  expect(requests[0]).toContain("Target language: German (de)");

  success("copied-again", answer(0, 12, copied));
  for (const [i, [from, to]] of (
    [
      [0, 6],
      [0, 3],
      [0, 1],
      [0, 1],
      [1, 3],
      [1, 2],
      [1, 2],
      [2, 3],
      [2, 3],
    ] as const
  ).entries())
    success(`copied-${i}`, answer(from, to, copied));
  expect(await composer.translate(lines, "ru", { work, article: true })).toEqual([]);
  expect(await composer.translate(lines, "ru", { work, article: true })).toEqual([]);
  expect(requests).toHaveLength(13);
});

test("an article line copied back on its own is asked for once more in other words", async () => {
  const { work, requests, success, composer, restart } = venueChatFixture();
  const lines = [{ t: 0, d: 1000, sp: "1", text: "第一句说明剂量与深度的关系" }];
  success("copied", { segs: [{ t: 0, text: lines[0]?.text }] });
  success("translated", { segs: [{ t: 0, text: "Der erste Satz erklärt die Dosis" }] });
  expect(await composer.translate(lines, "de", { work, article: true })).toMatchObject([{ text: "Der erste Satz erklärt die Dosis" }]);
  expect(requests).toHaveLength(2);
  expect(requests[0]).not.toContain("is not in German (de) yet");
  expect(requests[1]).toContain("is not in German (de) yet");
  expect(await composer.translate(lines, "de", { work: restart(), article: true })).toHaveLength(1);
  expect(requests).toHaveLength(2);
});

test("an article whose request was cut off by a restart is asked for in smaller parts", async () => {
  const { work, requests, success, composer, restart } = venueChatFixture();
  const lines = [0, 1].map((t) => ({ t, d: 1000, sp: "1", text: `第${t}句说明剂量与深度的关系` }));
  expect(await composer.translate(lines, "de", { work, article: true })).toEqual([]);
  expect(requests).toHaveLength(1);
  success("first", { segs: [{ t: 0, text: "Der erste Satz" }] });
  expect(await composer.translate(lines, "de", { work: restart(), article: true })).toEqual([]);
  expect(requests).toHaveLength(3);
  success("second", { segs: [{ t: 1, text: "Der zweite Satz" }] });
  expect(await composer.translate(lines, "de", { work: restart(), article: true })).toMatchObject([
    { text: "Der erste Satz" },
    { text: "Der zweite Satz" },
  ]);
  expect(requests).toHaveLength(4);
});

test("a Simplified Chinese answer written in Traditional characters is delivered in Simplified", async () => {
  const { work, requests, success, composer } = venueChatFixture();
  success("traditional", { segs: [{ t: 0, text: "將紅光劑量精準投遞" }] });
  expect(await composer.translate(transcript, "zh-Hans", { work })).toMatchObject([{ t: 0, text: "将红光剂量精准投递" }]);
  expect(requests).toHaveLength(1);
});
