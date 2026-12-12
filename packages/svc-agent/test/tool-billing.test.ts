import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CityServiceHub, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { Cid, RAW } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { createBuiltinTools, type ToolRunContext } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const person = "did:zu:pppppppppppppppppppppppp";

function recording() {
  const b = Buffer.alloc(44 + 32000);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(b.length - 44, 40);
  return b;
}

function fixture(amount: number, env: Record<string, string>, fetcher: typeof fetch) {
  const root = mkdtempSync(join(tmpdir(), "pol-tool-costs-"));
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  onTestFinished(() => {
    quota.ledger.close();
    rmSync(root, { force: true, recursive: true });
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("missing account");
  ledger.configure({ key: person, amount, by: city, revision: 0 });
  const jobId = "image-job";
  const hub = new CityServiceHub({ root, city, env, fetcher });
  const attachments = new HostAttachmentStore(root);
  attachments.stageFiles(jobId, [{ path: "inputs/song.wav", bytes: recording() }]);
  const tools = createBuiltinTools({
    getSandbox: () => undefined,
    sandboxTimeoutMs: 5000,
    hub,
    attachments,
    keepBlob: (bytes) => ({ cid: Cid.of(RAW, bytes).toString(), size: bytes.length }),
  });
  const ctx: ToolRunContext = {
    city,
    asker: person,
    owner: city,
    signal: new AbortController().signal,
    jobId,
    billing: { ledger, payer: person, task: "message-1", step: "2", service: "agent", purpose: "tool" },
  };
  function execute(name: string, input: Record<string, unknown>, overrides: Partial<ToolRunContext> = {}) {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error("tool missing");
    return tool.execute({ ...input, payer: city, billing: null }, { ...ctx, ...overrides });
  }
  return { ledger, execute };
}
const audio = { path: "inputs/song.wav" };
test("agent image generation uses city routes and charges the signed requester for a fallback", async () => {
  const calls: string[] = [];
  const { execute, ledger } = fixture(100_000, { OPENROUTER_API_KEY: "test", OPENAI_API_KEY: "test" }, async (url, init) => {
    calls.push(String(url));
    expect(String(init?.body)).not.toContain(person);
    if (calls.length === 1) return Response.json({ error: { message: "try later" } }, { status: 429 });
    return Response.json({
      id: "image-1",
      usage: { cost: 0.012345 },
      data: [{ b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1Pe" }],
    });
  });
  ledger.bindPrice("image", () => 40_000);
  const answer = await execute("draw_illustration", { prompt: "A moss garden" });
  expect(answer).toMatchObject({ mime: "image/png" });
  expect(JSON.stringify(answer)).not.toContain("ledger");
  expect(calls).toHaveLength(2);
  const rows = ledger.history(person).items;
  expect(rows).toMatchObject([
    { task: "message-1", step: "2", purpose: "image", reason: "fallback", cost: 12345 },
    { purpose: "image", cost: 0 },
  ]);
  expect(rows[0]?.group).toBe(rows[1]?.group);
  expect(ledger.totals(city).used).toBe(0);
  expect(ledger.totals(person).spent).toBe(12345);
});
test("subtitles do not call a service and exhausted accounts cannot submit recordings or paid web searches", async () => {
  let calls = 0;
  const { execute, ledger } = fixture(0, { GROQ_API_KEY: "test", BRAVE_API_KEY: "test" }, async () => {
    calls++;
    return Response.json({ text: "speaker" });
  });
  await expect(execute("transcribe_audio", { transcriptText: "A clip." })).resolves.toMatchObject({ text: "A clip." });
  await expect(execute("transcribe_audio", audio)).rejects.toThrow();
  await expect(execute("web_search", { query: "water" })).rejects.toThrow();
  expect(calls).toBe(0);
  expect(ledger.history(person).items).toHaveLength(0);
});
test("a rejected transcription can fall back, but acknowledged work is never silently uploaded again", async () => {
  const hits: string[] = [];
  let accepted = false;
  const { execute, ledger } = fixture(500_000, { SONIOX_API_KEY: "test", GROQ_API_KEY: "test" }, async (url, init) => {
    const p = String(url);
    if (init?.method === "DELETE") return Response.json({});
    hits.push(p);
    if (p.endsWith("/files")) return Response.json({ id: "file-test" });
    if (p.includes("groq.com")) return Response.json({ text: "Groq text", duration: 2 });
    if (p.endsWith("/transcriptions")) return accepted ? Response.json({ id: "soniox-1" }) : Response.json({}, { status: 429 });
    return Response.json({}, { status: 404 });
  });
  ledger.bindPrice("transcription", () => 28);
  await expect(execute("transcribe_audio", audio)).resolves.toMatchObject({ source: "groq" });
  expect(ledger.history(person).items).toMatchObject([{ purpose: "transcription", units: 10, cost: 280, reason: "fallback" }, { cost: 0 }]);
  accepted = true;
  await expect(execute("transcribe_audio", audio)).rejects.toThrow();
  expect(hits.filter((h) => h.includes("groq.com"))).toHaveLength(1);
  expect(ledger.totals(person)).toMatchObject({ spent: 280, held: 0, pending: 56 });
});
test("web charges use the live discovery schedule, count each attempt, and stop on an unknown price", async () => {
  let calls = 0;
  const { execute, ledger } = fixture(2000, { BRAVE_API_KEY: "test", TAVILY_API_KEY: "test" }, async (url) => {
    calls++;
    return String(url).includes("brave")
      ? Response.json({}, { status: 429 })
      : Response.json({ results: [{ url: "https://example.org", title: "Water", content: "Ocean" }] });
  });
  const search = () => execute("web_search", { query: "water" });
  await expect(search()).rejects.toThrow();
  expect(calls).toBe(0);
  const unbind = ledger.bindPrice("search", (id) => (id === "tavily" ? 400 : 300));
  await expect(search()).resolves.toMatchObject({ provider: "tavily" });
  expect(calls).toBe(2);
  expect(ledger.history(person).items).toMatchObject([{ purpose: "search", cost: 400, reason: "fallback" }, { cost: 0 }]);
  unbind();
  await expect(search()).rejects.toThrow();
  expect(calls).toBe(2);
  expect(ledger.totals(city).used).toBe(0);
});
