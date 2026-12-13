import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artMeter, artProvider, Config, type Illustrator, openrouter } from "@pol/svc-art";
import {
  CityServiceHub,
  callOpenAiCompatible,
  defaultCityRoutes,
  drawCityImage,
  KeyState,
  memoryLimits,
  Quota,
  QuotaLedger,
} from "@pol/svc-kit";
import { Config as SpeechConfig, sttMeter, sttProvider, whisper } from "@pol/svc-stt";
import { Cid, RAW } from "@pol/zu";
import { createVolatile, updateVolatile } from "cordis";
import { expect, onTestFinished, test } from "vitest";

const city = "did:zu:cccccccccccccccccccccccc";
const payer = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const holder = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const session = { asker: payer, holder, to: city };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const image = { b64_json: png.toString("base64") };
const keep = async (picture: { bytes: Uint8Array }) => Cid.of(RAW, picture.bytes);

function fixture(amount?: number) {
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => ["resident"], aliases: () => new Map() },
  });
  onTestFinished(() => quota.ledger.close());
  const ai = quota.ai;
  if (!ai) throw new Error("Expected an AI ledger.");
  if (amount !== undefined) ai.configure({ by: city, key: payer, amount, revision: 0 });
  const responses: Response[] = [];
  const sent: { url: string; body: string; held: number }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    sent.push({ url: String(input), body: String(init?.body), held: ai.balance(payer).held });
    const next = responses.shift();
    if (!next) throw new Error("Interrupted");
    return next;
  };
  const config = Config({ microsPerImage: 400, perDay: 4 });
  const meter = quota.register(artMeter(config)).meter;
  const options = { city, config, meter, keys: new KeyState("fixture"), ledger: ai, is: () => true, keep };
  const illustrator = openrouter("https://example.org", "sample", { maxBytes: 1024, resolution: "1K", timeoutMs: 1000, fetcher });
  const art = artProvider({ ...options, illustrator });
  return { art, ai, quota, meter, options, illustrator, responses, sent, fetcher };
}

function wav() {
  const dataBytes = 16002;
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

test("one authenticated requester pays once across a picture, an agent translation and direct audio", async () => {
  const { art, ai, quota, meter, responses, sent, fetcher } = fixture(1000);
  responses.push(Response.json({ id: "draw-1", data: [image], usage: { cost: 0.00025 } }));
  await art.call("start", { prompt: "private text", payer: holder }, session);
  await art.idle();
  expect(sent.map((s) => s.held)).toEqual([400]);
  expect(meter.used(payer)).toBe(1);
  expect(ai.balance(payer)).toMatchObject({ spent: 250, available: 750 });
  responses.push(
    Response.json({
      id: "translation-1",
      choices: [{ message: { content: "translated" } }],
      usage: { cost_usd: 0.00002, prompt_tokens: 5, completion_tokens: 3 },
    }),
  );
  const answer = await callOpenAiCompatible({
    req: {
      billing: { ledger: ai, payer, service: "agent", purpose: "translate", microsPerMillionTokens: 100_000 },
      messages: [{ role: "user", content: "translate" }],
      maxTokens: 8,
    },
    model: "translation",
    baseUrl: "https://example.org",
    providerLabel: "fixture",
    fetcher,
    timeoutMs: 1000,
    key: "fixture",
  });
  expect(answer.text).toBe("translated");
  const config = SpeechConfig({ microsPerSecond: 90 });
  const speech = quota.register(sttMeter(config)).meter;
  const stt = sttProvider({
    config,
    ledger: ai,
    meter: speech,
    is: () => true,
    keys: new KeyState("fixture"),
    open: async () => undefined,
    transcriber: whisper("OpenAI", "https://example.org", "whisper-1", { waitMs: 1000, fetcher }),
  });
  responses.push(Response.json({ segments: [{ text: "ok", start: 0, end: 0.12 }], usage: { seconds: 1.001, type: "duration" } }));
  await stt.call("start", { audio: wav(), mime: "audio/wav" }, session);
  await stt.idle();
  expect(sent.map((s) => s.held)).toEqual([400, expect.any(Number), 180]);
  expect(sent[1]?.held).toBeGreaterThan(0);
  expect(speech.used(payer)).toBe(2);
  expect(ai.balance(payer)).toMatchObject({ spent: 450, held: 0, pending: 0, available: 550 });
  expect(ai.totals()).toMatchObject({ spent: 450 });
  expect(ai.totals(holder).spent).toBe(0);
  expect(quota.overview().meters.find((m) => m.key === "stt.audio")?.monthMicros).toBe(0);
  expect(ai.history(payer).items).toMatchObject([
    { service: "stt", units: 2, source: "configured", cost: 180 },
    { service: "agent", cost: 20 },
    { service: "art", units: 1, source: "provider", cost: 250 },
  ]);
  expect(JSON.stringify(ai.history(payer))).not.toContain("private text");
});

test("a round reserves only the next picture and releases unused image slots on a budget stop", async () => {
  const { art, ai, meter, responses, sent } = fixture(700);
  responses.push(Response.json({ data: [image] }));
  const { job } = await art.call("start", { prompt: "draw", n: 4 }, session);
  await art.idle();
  if (typeof job !== "string") throw new Error("Missing art job.");
  expect(await art.call("get", { job }, session)).toMatchObject({ drawn: 1, done: true, failed: expect.stringMatching(/budget/) });
  expect(sent).toHaveLength(1);
  expect(ai.balance(payer)).toMatchObject({ spent: 400, available: 300, held: 0 });
  expect(meter.used(payer)).toBe(1);
  await expect(art.call("start", { prompt: "draw" }, session)).rejects.toMatchObject({ word: "full" });
  expect(meter.used(payer)).toBe(1);
  expect(sent).toHaveLength(1);
});

test("a refusal is released, a billed error or unusable image is charged, and an interrupted result stays pending", async () => {
  const { art, ai, meter, responses, sent } = fixture(2000);
  responses.push(
    Response.json({ error: "try later" }, { status: 429 }),
    Response.json({ usage: { cost: 0.00005 }, id: "provider-2" }, { status: 400 }),
    Response.json({ usage: { cost: 0.00007 }, data: [], id: "provider-3" }),
  );
  for (let i = 0; i < 4; i++) {
    await art.call("start", { prompt: "draw" }, session);
    await art.idle();
  }
  expect(sent.map((s) => s.held)).toEqual([400, 400, 400, 400]);
  expect(ai.balance(payer)).toMatchObject({ spent: 120, held: 0, pending: 400, available: 1480 });
  expect(ai.history(payer).items).toMatchObject([
    { state: "pending" },
    { cost: 70, source: "provider", failed: true },
    { cost: 50, source: "provider", failed: true },
    { cost: 0, state: "void", failed: true },
  ]);
  expect(meter.used(payer)).toBe(0);
});

test.each(["default", "total"])("no image dispatch without a quote under a %s rule, or without authentication", async (key) => {
  const { art, ai, sent, meter, options } = fixture();
  ai.configure({ by: city, key, amount: 500, revision: 0 });
  updateVolatile(options.config.microsPerImage, createVolatile(0));
  await expect(art.call("start", { prompt: "draw" }, session)).rejects.toMatchObject({ word: "busy" });
  await expect(art.call("start", { prompt: "draw" }, { to: city })).rejects.toMatchObject({ word: "deny" });
  expect(sent).toHaveLength(0);
  expect(ai.history(payer).items).toHaveLength(0);
  expect(meter.used(payer)).toBe(0);
});

test("a price change affects the next image and never changes an in-flight cost", async () => {
  const { ai, options } = fixture(600);
  const held: number[] = [];
  const illustrator: Illustrator = {
    provider: "Custom",
    model: "sample",
    async draw() {
      held.push(ai.balance(payer).held);
      updateVolatile(options.config.microsPerImage, createVolatile(200));
      return { bytes: png, mime: "image/png" };
    },
  };
  const p = artProvider({ ...options, illustrator });
  await p.call("start", { prompt: "draw", n: 2 }, session);
  await p.idle();
  expect(held).toEqual([400, 200]);
  expect(ai.balance(payer)).toMatchObject({ spent: 600, held: 0, available: 0 });
});

test("a real hub uses a priced Sunburst default, groups fallback attempts, and charges the GPT image token receipt", async () => {
  const { ai, options, fetcher, responses, sent } = fixture(150_000);
  const root = mkdtempSync(join(tmpdir(), "pol-media-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const hub = new CityServiceHub({ root, city, env: { OPENROUTER_API_KEY: "fixture", OPENAI_API_KEY: "fixture" }, fetcher });
  hub.saveRoutes(defaultCityRoutes());
  updateVolatile(options.config.microsPerImage, createVolatile(0));
  const p = artProvider({ ...options, hub });
  responses.push(Response.json({ data: [image], usage: { cost: 0.039 } }));
  await p.call("start", { prompt: "draw" }, session);
  await p.idle();
  expect(sent[0]?.held).toBeGreaterThanOrEqual(52_680);
  expect(sent[0]?.held).toBeLessThan(60_000);
  expect(JSON.parse(sent[0]?.body ?? "")).toMatchObject({ model: "openai/gpt-image-2.5-sunburst", size: "1024x1024", quality: "high" });
  updateVolatile(options.config.microsPerImage, createVolatile(50_000));
  responses.push(
    Response.json({ error: "try later" }, { status: 429 }),
    Response.json({ data: [image], usage: { input_tokens: 10, output_tokens: 1000 } }),
  );
  await p.call("start", { prompt: "draw" }, session);
  await p.idle();
  expect(sent).toHaveLength(3);
  expect(sent[2]?.url).toBe("https://api.openai.com/v1/images/generations");
  expect(sent[2]?.body).toContain("gpt-image-2.5-sunburst");
  expect(sent[2]?.body).not.toContain("response_format");
  expect(ai.balance(payer)).toMatchObject({ spent: 69_050, pending: 0 });
  const attempts = ai.history(payer).items;
  expect(attempts).toMatchObject([
    { cost: 30_050, source: "catalog", input: 10, output: 1000, reason: "fallback" },
    { cost: 0, state: "void" },
    { cost: 39_000, units: 1 },
  ]);
  expect(attempts[0]?.group).toBe(attempts[1]?.group);
});

function imageHub() {
  const { ai, fetcher, sent, responses } = fixture(1_000_000);
  const root = mkdtempSync(join(tmpdir(), "pol-sunburst-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const hub = new CityServiceHub({ root, city, env: { OPENROUTER_API_KEY: "fixture", OPENAI_API_KEY: "fixture" }, fetcher });
  const draw = (aspect = "16:9", resolution = "1K") =>
    drawCityImage({
      hub,
      request: { prompt: "Illustrate a garden", aspect, user: "anonymous" },
      timeoutMs: 1000,
      resolution,
      billing: { ledger: ai, payer, service: "agent", purpose: "image", task: "garden" },
    });
  return { ai, sent, hub, responses, draw };
}

test.each(["openai", "openrouter"])("a capped %s drawing keeps the chosen model and aspect, and bills token details", async (provider) => {
  const { hub, draw, ai, sent, responses } = imageHub();
  const model = provider === "openai" ? "gpt-image-2.5-sunburst" : "openai/gpt-image-2.5-sunburst";
  hub.saveRoutes({ ...defaultCityRoutes(), art: { provider, model } });
  responses.push(
    Response.json({
      data: [image],
      usage: {
        input_tokens: 15,
        input_tokens_details: { text_tokens: 10, image_tokens: 5 },
        output_tokens: 1012,
        output_tokens_details: { text_tokens: 12, image_tokens: 1000 },
      },
    }),
  );
  await draw();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.held).toBeGreaterThanOrEqual(32_340);
  const body = JSON.parse(sent[0]?.body ?? "");
  expect(body).toMatchObject({ model, n: 1, quality: "high", size: "1536x864" });
  expect(body.resolution).toBeUndefined();
  expect(body.aspect_ratio).toBeUndefined();
  if (provider === "openrouter") expect(body.response_format).toBe("b64_json");
  else expect(body.safety_identifier).toBe("anonymous");
  expect(ai.balance(payer)).toMatchObject({ held: 0, spent: 30_090, pending: 0 });
  expect(ai.history(payer).items).toMatchObject([
    { task: "garden", purpose: "image", input: 15, output: 1012, source: "catalog", cost: 30_090 },
  ]);
});

test("all supported aspect ratios reach Sunburst as valid pixels at every city resolution", async () => {
  const { hub, sent, responses } = imageHub();
  hub.saveRoutes(defaultCityRoutes());
  for (const resolution of ["512", "768", "1K", "1.5K", "2K"]) {
    for (const aspect of ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"]) {
      responses.push(Response.json({ data: [image] }));
      await drawCityImage({ hub, resolution, request: { prompt: "A tree", aspect, user: "a" }, timeoutMs: 1000 });
      const { size } = JSON.parse(sent.at(-1)?.body ?? "");
      const [w, h] = size.split("x").map(Number);
      expect((w % 16) + (h % 16)).toBe(0);
      expect(Math.max(w, h)).toBeLessThanOrEqual(3840);
      expect(w * h).toBeGreaterThanOrEqual(655_360);
      expect(w * h).toBeLessThanOrEqual(8_294_400);
      const [a = 0, b = 0] = aspect.split(":").map(Number);
      expect(w * b).toBe(h * a);
    }
  }
});

test("a missing price for a saved image route cannot dispatch a different paid model", async () => {
  const { hub, ai, sent, draw } = imageHub();
  hub.saveRoutes({ ...defaultCityRoutes(), art: { provider: "openrouter", model: "custom/image" } });
  await expect(draw()).rejects.toMatchObject({ word: "busy" });
  expect(sent).toHaveLength(0);
  expect(ai.history(payer).items).toHaveLength(0);
});

test("a provider charge on rejection stops image failover and wins over a token estimate", async () => {
  const { ai, sent, responses, draw } = imageHub();
  responses.push(Response.json({ error: { usage: { cost: 0.04, input_tokens: 3, output_tokens: 4 } } }, { status: 429 }));
  await expect(draw()).rejects.toMatchObject({ status: 429 });
  expect(sent).toHaveLength(1);
  expect(ai.history(payer).items).toMatchObject([{ cost: 40_000, source: "provider", failed: true }]);
});

test("private art requests cannot fall through to a route without the selected data policy", async () => {
  const { hub, ai, sent, responses, draw } = imageHub();
  hub.saveRoutes({ ...defaultCityRoutes(), art: { provider: "openrouter", model: "openai/gpt-image-2.5-sunburst", zdr: true } });
  responses.push(Response.json({ error: "busy" }, { status: 429 }));
  await expect(draw()).rejects.toMatchObject({ status: 429 });
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]?.body ?? "")).toMatchObject({ provider: { zdr: true, data_collection: "deny" } });
  expect(ai.balance(payer)).toMatchObject({ held: 0, spent: 0, pending: 0 });
});

test("saved Gemini drawings retain their own pricing and request format", async () => {
  const { hub, ai, sent, responses, draw } = imageHub();
  const model = "google/gemini-2.5-flash-image";
  hub.saveRoutes({ ...defaultCityRoutes(), art: { provider: "openrouter", model } });
  responses.push(Response.json({ data: [image], usage: { cost: 0.039 } }));
  await draw("1:1");
  expect(sent[0]?.held).toBe(58_661);
  expect(JSON.parse(sent[0]?.body ?? "")).toMatchObject({ model, aspect_ratio: "1:1", resolution: "1K" });
  expect(ai.balance(payer)).toMatchObject({ spent: 39_000, held: 0 });
});

test("unknown image charges stay provisional without a ceiling and a storage failure cannot erase a paid picture", async () => {
  const { art, ai, meter, options, illustrator, responses } = fixture();
  updateVolatile(options.config.microsPerImage, createVolatile(0));
  responses.push(Response.json({ data: [image] }), Response.json({ id: "stored", data: [image], usage: { cost: 0.02 } }));
  await art.call("start", { prompt: "draw" }, session);
  await art.idle();
  const p = artProvider({
    ...options,
    illustrator,
    keep: async () => {
      throw new Error("Storage unavailable");
    },
  });
  await p.call("start", { prompt: "draw" }, session);
  await p.idle();
  expect(ai.history(payer).items).toMatchObject([{ state: "settled", cost: 20_000 }, { state: "pending" }]);
  expect(meter.used(payer)).toBe(1);
});

test("a configured image rate cannot undercut a larger known supplier ceiling", async () => {
  const { ai, options, fetcher, sent } = fixture(50_000);
  const root = mkdtempSync(join(tmpdir(), "pol-image-limit-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const hub = new CityServiceHub({ root, city, env: { OPENROUTER_API_KEY: "fixture" }, fetcher });
  const p = artProvider({ ...options, hub });
  await expect(p.call("start", { prompt: "draw" }, session)).rejects.toMatchObject({ word: "full" });
  expect(sent).toHaveLength(0);
  expect(ai.history(payer).items).toHaveLength(0);
});
