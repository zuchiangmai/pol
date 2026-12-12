import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CityServiceHub, defaultCityRoutes, KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { Config, fileAudio, soniox, sttMeter, sttProvider, type Transcriber, whisper } from "@pol/svc-stt";
import { Cid, RAW } from "@pol/zu";
import { createVolatile, updateVolatile } from "cordis";
import { expect, onTestFinished, test } from "vitest";

const city = "did:zu:cccccccccccccccccccccccc";
const payer = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const session = { asker: payer, to: city };

function wave(seconds = 1) {
  const dataBytes = Math.round(seconds * 16000);
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(dataBytes, 40);
  return bytes;
}

function fixture(amount = 1_000_000) {
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => ["resident"], aliases: () => new Map() },
  });
  const root = mkdtempSync(join(tmpdir(), "pol-stt-ledger-"));
  onTestFinished(() => {
    quota.ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const ai = quota.ai;
  if (!ai) throw new Error("Expected AI billing.");
  ai.configure({ by: city, key: payer, amount, revision: 0 });
  const config = Config({ microsPerSecond: 30 });
  const meter = quota.register(sttMeter(config)).meter;
  const calls: { url: string; held: number }[] = [];
  const answers: Response[] = [];
  const fetcher: typeof fetch = async (url, req) => {
    if (req?.method === "DELETE") return new Response(null, { status: 204 });
    calls.push({ url: String(url), held: ai.balance(payer).held });
    const next = answers.shift();
    if (!next) throw new Error("Interrupted");
    return next;
  };
  const sonioxDriver = soniox("https://api.soniox.com", "stt-async-v5", { waitMs: 1000, pollMs: 20, fetcher });
  const groq = whisper("Groq", "https://example.org", "whisper-large-v3-turbo", { waitMs: 1000, fetcher });
  const options = { config, meter, ledger: ai, keys: new KeyState("fixture"), open: async () => undefined, is: () => true };
  return { root, ai, meter, calls, answers, fetcher, sonioxDriver, groq, options };
}

test("Soniox reserves before upload and bills the reported recording, including trailing silence, once", async () => {
  const { ai, meter, calls, answers, sonioxDriver, options } = fixture();
  const p = sttProvider({ ...options, transcriber: sonioxDriver });
  answers.push(
    Response.json({ id: "file" }),
    Response.json({ id: "speech" }),
    Response.json({ status: "completed", audio_duration_ms: 1001 }),
    Response.json({ tokens: [{ text: "hello", start_ms: 0, end_ms: 100 }] }),
  );
  await p.call("start", { audio: wave(1.001), mime: "audio/wav" }, session);
  await p.idle();
  expect(calls.map((c) => c.held)).toEqual([60, 60, 60, 60]);
  expect(ai.history(payer).items).toMatchObject([{ service: "stt", source: "configured", cost: 60, units: 2, estimated: true }]);
  expect(meter.used(payer)).toBe(2);
});

test("a completed Soniox job is billed when reading the transcript fails, and post-submit 404s retain the hold", async () => {
  const { ai, calls, answers, sonioxDriver, options } = fixture();
  const p = sttProvider({ ...options, transcriber: sonioxDriver });
  answers.push(
    Response.json({ id: "file-1" }),
    Response.json({ id: "speech-1" }),
    Response.json({ status: "completed", audio_duration_ms: 953 }),
    Response.json({ error: "missing" }, { status: 404 }),
    Response.json({ id: "file-2" }),
    Response.json({ id: "speech-2" }),
    Response.json({ error: "missing" }, { status: 404 }),
  );
  for (let i = 0; i < 2; i++) {
    const { job } = await p.call("start", { audio: wave() }, session);
    await p.idle();
    if (typeof job !== "string") throw new Error("Missing transcription job.");
    expect(await p.call("get", { job }, session)).toMatchObject({ done: true, failed: expect.any(String) });
  }
  expect(calls).toHaveLength(7);
  expect(ai.balance(payer)).toMatchObject({ spent: 30, held: 0, pending: 30 });
  expect(ai.history(payer).items).toMatchObject([{ state: "pending" }, { failed: true, cost: 30 }]);
});

test("file-backed recordings are measured locally, a quote stays frozen and an over-budget next call never uploads", async () => {
  const { root, ai, options } = fixture(70);
  const bytes = wave(1.25);
  const ref = Cid.of(RAW, bytes);
  const path = join(root, "recording");
  writeFileSync(path, bytes);
  const opened: number[] = [];
  const sent: number[] = [];
  const transcriber: Transcriber = {
    provider: "Example",
    model: "speech",
    async transcribe(audio) {
      sent.push(ai.balance(payer).held);
      updateVolatile(options.config.microsPerSecond, createVolatile(70));
      expect(new Uint8Array(await new Response(audio.stream()).arrayBuffer())).toEqual(new Uint8Array(bytes));
      return [{ text: "ok", start: 0, end: 10 }];
    },
  };
  const p = sttProvider({
    ...options,
    transcriber,
    open: async () => {
      const file = await open(path, "r");
      opened.push(file.fd);
      const held = fileAudio({ size: bytes.length, file });
      return {
        ...held,
        close: async () => {
          await held.close();
          opened.pop();
        },
      };
    },
  });
  await p.call("start", { ref }, session);
  await p.idle();
  expect(sent).toEqual([60]);
  expect(ai.balance(payer)).toMatchObject({ spent: 60, available: 10 });
  await expect(p.call("start", { ref }, session)).rejects.toMatchObject({ word: "full" });
  expect(sent).toHaveLength(1);
  expect(opened).toHaveLength(0);
});

test("a speech request needs both a trusted bound and a price under a spending limit", async () => {
  const { ai, calls, groq, options } = fixture();
  const p = sttProvider({ ...options, transcriber: groq });
  await expect(p.call("start", { audio: new Uint8Array([1]) }, session)).rejects.toMatchObject({ word: "busy" });
  updateVolatile(options.config.microsPerSecond, createVolatile(0));
  await expect(p.call("start", { audio: wave() }, session)).rejects.toMatchObject({ word: "busy" });
  await expect(p.call("start", { audio: wave() }, { to: city })).rejects.toMatchObject({ word: "deny" });
  expect(ai.history(payer).items).toHaveLength(0);
  expect(calls).toHaveLength(0);
});

test("a short Groq recording reserves and bills its ten-second minimum, and a reported failed cost wins", async () => {
  const { ai, calls, answers, groq, options } = fixture(700);
  const p = sttProvider({ ...options, transcriber: groq });
  answers.push(Response.json({ duration: 0.3, text: "ok" }), Response.json({ usage: { cost_usd: 0.00005 } }, { status: 400 }));
  for (let i = 0; i < 2; i++) {
    await p.call("start", { audio: wave(0.3) }, session);
    await p.idle();
  }
  expect(calls.map((c) => c.held)).toEqual([300, 300]);
  expect(ai.balance(payer)).toMatchObject({ spent: 350, held: 0, pending: 0 });
  expect(ai.history(payer).items).toMatchObject([
    { failed: true, cost: 50 },
    { units: 10, cost: 300 },
  ]);
});

test("the routed speech provider retries explicit refusals only and records each dispatched candidate", async () => {
  const { root, ai, calls, answers, fetcher, options } = fixture();
  const hub = new CityServiceHub({ root, city, env: { GROQ_API_KEY: "fixture", OPENAI_API_KEY: "fixture" }, fetcher });
  hub.saveRoutes({ ...defaultCityRoutes(), stt: { provider: "groq", model: "whisper-large-v3-turbo" } });
  const p = sttProvider({ ...options, hub });
  answers.push(Response.json({ error: "try later" }, { status: 429 }), Response.json({ text: "ok", usage: { seconds: 1 } }));
  await p.call("start", { audio: wave() }, session);
  await p.idle();
  expect(calls.map((c) => c.held)).toEqual([300, 30]);
  const history = ai.history(payer).items;
  expect(history).toMatchObject([
    { reason: "fallback", cost: 30 },
    { state: "void", failed: true },
  ]);
  expect(history[0]?.group).toBe(history[1]?.group);
  await p.call("start", { audio: wave() }, session);
  await p.idle();
  expect(calls).toHaveLength(3);
  expect(ai.balance(payer)).toMatchObject({ spent: 30, pending: 300 });
});

test("a failed Soniox job reports its own charge and never submits a second job", async () => {
  const { root, ai, answers, calls, fetcher, options } = fixture();
  const hub = new CityServiceHub({ root, city, env: { SONIOX_API_KEY: "fixture", GROQ_API_KEY: "fixture" }, fetcher });
  const p = sttProvider({ ...options, hub });
  answers.push(
    Response.json({ id: "file" }),
    Response.json({ id: "speech" }),
    Response.json({ status: "failed", usage: { cost_usd: 0.00001 } }),
  );
  await p.call("start", { audio: wave() }, session);
  await p.idle();
  expect(ai.history(payer).items).toMatchObject([{ cost: 10, failed: true, source: "provider" }]);
  expect(calls).toHaveLength(3);
});

test("accepted Soniox work is never resubmitted when its completed transcript is gone", async () => {
  const { root, ai, answers, calls, fetcher, options } = fixture();
  const hub = new CityServiceHub({ root, city, env: { SONIOX_API_KEY: "fixture", GROQ_API_KEY: "fixture" }, fetcher });
  const p = sttProvider({ ...options, hub });
  answers.push(
    Response.json({ id: "file" }),
    Response.json({ id: "speech" }),
    Response.json({ status: "completed", audio_duration_ms: 1000 }),
    Response.json({ error: "missing" }, { status: 404 }),
  );
  await p.call("start", { audio: wave() }, session);
  await p.idle();
  expect(ai.history(payer).items).toMatchObject([{ cost: 30, failed: true }]);
  expect(calls).toHaveLength(4);
});

test("a daily limit stops the recording before it is sent, regardless of the monthly budget", async () => {
  const { ai, calls, groq, options, meter } = fixture();
  updateVolatile(options.config.secondsPerDay, createVolatile(8));
  const p = sttProvider({ ...options, transcriber: groq });
  await expect(p.call("start", { audio: wave() }, session)).rejects.toMatchObject({ word: "full" });
  expect(calls).toHaveLength(0);
  expect(ai.history(payer).items).toHaveLength(0);
  expect(meter.used(payer)).toBe(0);
});

test("an opaque Soniox recording holds the published maximum and an interrupted job never releases the hold", async () => {
  const { ai, meter, calls, answers, options, sonioxDriver } = fixture();
  updateVolatile(options.config.secondsPerDay, createVolatile(20_000));
  const p = sttProvider({ ...options, transcriber: sonioxDriver });
  answers.push(Response.json({ id: "file" }), Response.json({ id: "speech" }));
  await p.call("start", { audio: new Uint8Array([1]) }, session);
  await p.idle();
  expect(calls.map((c) => c.held)).toEqual([540_000, 540_000, 540_000]);
  expect(ai.balance(payer)).toMatchObject({ pending: 540_000, held: 0, spent: 0 });
  expect(meter.used(payer)).toBe(0);
});

test("transcript timestamps alone preserve an estimate and the original reservation until reconciliation", async () => {
  const { ai, answers, options, sonioxDriver } = fixture();
  updateVolatile(options.config.secondsPerDay, createVolatile(20_000));
  const p = sttProvider({ ...options, transcriber: sonioxDriver });
  answers.push(
    Response.json({ id: "file" }),
    Response.json({ id: "speech" }),
    Response.json({ status: "completed" }),
    Response.json({ tokens: [{ text: "hello", start_ms: 0, end_ms: 1001 }] }),
  );
  await p.call("start", { audio: new Uint8Array([1]) }, session);
  await p.idle();
  expect(ai.history(payer).items).toMatchObject([{ state: "pending", estimatedCost: 60, units: 2 }]);
  expect(ai.unresolved()).toMatchObject([{ receipt: "speech", ceiling: 540_000 }]);
  expect(ai.balance(payer)).toMatchObject({ pending: 540_000, held: 0, spent: 0 });
});
