import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { createSonioxVenueTranscriber, makeSyntheticOpusPacket, muxOggOpus } from "../src/index.ts";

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
