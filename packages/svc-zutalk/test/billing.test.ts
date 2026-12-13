import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { asObject, CityServiceHub, defaultCityRoutes, KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { Config, moneySource, zutalkLedger, zutalkProvider } from "../src/index.ts";
import { usageReview } from "../src/usage-review.ts";

const city = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const payer = "did:zu:residaaaaaaaaaaaaaaaaaaa";
const holder = "did:key:delegated";
const ctx = { asker: payer, to: city, holder };
const day = 86_400_000;
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pol-zutalk-billing-"));
  const storage = new Storage(root);
  let clock = Date.UTC(2026, 3, 30, 12);
  const now = () => clock;
  const db = new QuotaLedger(join(root, "quota.sqlite"));
  const quota = new Quota({
    ledger: db,
    limits: memoryLimits(),
    now,
    ai: { city, roles: () => ["resident"], aliases: () => new Map() },
  });
  const ai = quota.ai;
  if (!ai) throw new Error("missing AI ledger");
  cleanups.push(() => {
    db.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  const limit = (amount: number, key = payer) => ai.configure({ key, amount, by: city, revision: ai.revision() });
  const warnings: string[] = [];
  const start = (fetcher: typeof fetch, options: Record<string, unknown> = {}, shared = true, hub?: CityServiceHub) => {
    const config = Config({ sonioxBase: "https://speech.test", aiBase: "https://chat.test", ...options });
    const ledger = zutalkLedger(storage, city, config, now, (message) => warnings.push(message));
    const svc = zutalkProvider({
      city,
      config,
      storage,
      ledger,
      now,
      fetcher,
      ...(shared ? { budget: ai } : {}),
      ...(hub ? { hub } : {}),
      aiKeys: new KeyState("test-ai", now),
      sttKeys: new KeyState("test-stt", now),
      is: (who, role) => who === payer && role === "resident",
      maySignGrant: (by) => by === city,
      warn: (message) => warnings.push(message),
    });
    return {
      svc,
      ledger,
      money: moneySource(
        ledger,
        () => [],
        () => 3_600_000,
      ),
    };
  };
  return {
    ai,
    storage,
    root,
    quota,
    limit,
    now,
    start,
    warnings,
    tick(ms: number) {
      clock += ms;
    },
  };
}

function answer(text: string, cost: number, id: string, finish = "stop") {
  return Response.json({
    id,
    model: "deepseek-flash",
    usage: { prompt_tokens: 30, completion_tokens: 12, cost_usd: cost / 1e6 },
    choices: [{ finish_reason: finish, message: { content: text } }],
  });
}

test("titles share the caller's budget, keep service units and count each provider attempt once", async () => {
  const f = fixture();
  f.limit(40_000);
  const holds: number[] = [];
  const { svc, money } = f.start(async () => {
    holds.push(f.ai.balance(payer).held);
    if (holds.length === 1) return Response.json({ error: { message: "thinking unsupported" } }, { status: 400 });
    return answer('{"titles":["Recap"]}', 135, "reply");
  });
  const out = await svc.call("titles", { excerpt: "private transcript" }, ctx);
  expect(out.titles).toEqual(["Recap"]);
  expect(holds).toHaveLength(2);
  expect(holds.every((held) => held > 0)).toBe(true);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 135, held: 0, pending: 0 });
  expect(f.ai.balance(holder).used).toBe(0);
  const calls = f.ai.history(payer).items;
  expect(calls).toMatchObject([
    { purpose: "title", service: "zutalk", reason: "compatibility", source: "provider", cost: 135 },
    { state: "void", failed: true, reason: "initial" },
  ]);
  expect(calls[0]?.group).toBe(calls[1]?.group);
  expect(JSON.stringify(calls)).not.toContain("private transcript");
  expect((await svc.call("quota", {}, ctx)).left).toBe(39_865);
  expect(money.used(payer, f.now())).toBe(250);
  expect(money.spentMicros?.(payer, f.now())).toBe(0);
  expect(money.spentMicros?.(undefined, f.now())).toBe(0);
  f.quota.register({
    service: "zutalk",
    id: "money",
    unit: "usd-micros",
    label: "ZuTalk",
    window: "month",
    perPerson: 3_600_000,
    source: money,
  });
  expect(f.quota.overview().monthMicros).toBe(135);
  expect(f.quota.people().find((row) => row.did === payer)?.monthMicros).toBe(135);
});

test("other services, a city ceiling and the operator pause all stop new AI work before sending", async () => {
  const f = fixture();
  f.limit(45_000);
  f.ai.reserve({ id: "other", payer, provider: "other", service: "art", purpose: "image", ceiling: 45_000 });
  let sent = 0;
  const fetcher = async () => {
    sent++;
    return answer('{"titles":["Result"]}', 50, "unexpected");
  };
  const { svc } = f.start(fetcher);
  const title = () => svc.call("titles", { excerpt: "text" }, ctx);
  await expect(title()).rejects.toMatchObject({ word: "quota", message: /AI/ });
  f.ai.settle("other", { cost: 0, source: "waived" });
  f.limit(0, "total");
  await expect(title()).rejects.toMatchObject({ word: "quota", message: /AI/ });
  f.limit(45_000, "total");
  const paused = f.start(fetcher, { pauseBilling: true }).svc;
  expect(await paused.call("quota", {}, ctx)).toMatchObject({ aiReady: false, sttReady: false });
  await expect(paused.call("titles", { excerpt: "text" }, ctx)).rejects.toMatchObject({ word: "busy" });
  expect(sent).toBe(0);
  expect(f.ai.balance(payer).used).toBe(0);
});

test("translation retries from a truncated batch inherit the payer and keep every partial receipt", async () => {
  const f = fixture();
  f.limit(60_000);
  let request = 0;
  const { svc } = f.start(async () => {
    request++;
    if (request === 1) return answer('{"lines":[]}', 10, "cut", "length");
    return answer(JSON.stringify({ lines: [{ id: request, unclear: false, facts: [], to: { fr: "bonjour" } }] }), 20, `part${request}`);
  });
  await svc.call("translate", { into: ["fr"], lines: [2, 3].map((id) => ({ id, speaker: "", lang: "en", text: "hello" })) }, ctx);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 50, held: 0 });
  const rows = f.ai.history(payer).items;
  expect(rows).toMatchObject([
    { purpose: "translation", reason: "split", cost: 20 },
    { purpose: "translation", reason: "split", cost: 20 },
    { purpose: "translation", failed: true, cost: 10 },
  ]);
  expect(new Set(rows.map((r) => r.group)).size).toBe(1);
});

const mint = async () => Response.json({ api_key: "live" });

test("live keys are capped by shared funds before minting, including parallel requests", async () => {
  const f = fixture();
  f.limit(15_100);
  f.limit(15_000, "total");
  const windows: number[] = [];
  const holds: number[] = [];
  const { svc, money } = f.start(async (_, init) => {
    windows.push(Number(asObject(JSON.parse(String(init?.body)))?.max_session_duration_seconds));
    holds.push(f.ai.balance(payer).held);
    return mint();
  });
  const one = svc.call("live", { lanes: 2, count: 2 }, ctx);
  await expect(svc.call("live", { lanes: 1 }, ctx)).rejects.toMatchObject({ word: "quota", message: /AI/ });
  const live = await one;
  expect(windows).toEqual([150, 150]);
  expect(holds).toEqual([15_000, 15_000]);
  expect(live).toMatchObject({ sessionCapS: 150, left: 0 });
  const session = String(live.session);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 0, held: 15_000 });
  expect(await svc.call("settle", { session, usedSeconds: 12 }, ctx)).toMatchObject({ left: 14_400, alreadyClosed: false });
  expect(await svc.call("settle", { session, usedSeconds: 99 }, ctx)).toMatchObject({ alreadyClosed: true });
  expect(f.ai.balance(payer)).toMatchObject({ spent: 600, held: 0 });
  expect(money.spentMicros?.(payer, f.now())).toBe(0);
  expect(money.used(payer, f.now())).toBe(600);
  expect(f.ai.history(payer).items).toMatchObject([{ service: "zutalk", purpose: "live", units: 12, cost: 600 }]);
});

test("a failed mint voids the unissued window while an earlier one remains payable", async () => {
  const f = fixture();
  f.limit(100_000);
  let fail = true;
  const { svc } = f.start(async () => (fail ? Response.json({}, { status: 503 }) : mint()));
  await expect(svc.call("live", {}, ctx)).rejects.toMatchObject({ word: "busy" });
  expect(f.ai.history(payer).items).toMatchObject([{ state: "void", failed: true }]);
  expect(f.ai.balance(payer).used).toBe(0);
  fail = false;
  const session = String((await svc.call("live", { warm: true }, ctx)).session);
  expect(f.ai.balance(payer).held).toBe(45_000);
  fail = true;
  await expect(svc.call("live", { session }, ctx)).rejects.toMatchObject({ word: "busy" });
  expect(f.ai.balance(payer).held).toBe(45_000);
  await svc.call("settle", { session, usedSeconds: 0 }, ctx);
  expect(f.ai.balance(payer).used).toBe(0);
  expect(f.ai.history(payer).items.every((r) => r.state === "void")).toBe(true);
});

test("reconnects after restart hold only newly covered seconds and freeze the price of each window", async () => {
  const f = fixture();
  f.limit(200_000);
  const first = f.start(mint);
  const session = String((await first.svc.call("live", {}, ctx)).session);
  f.tick(600_000);
  const resumed = f.start(mint, { microsPerSecond: 60 });
  await resumed.svc.call("live", { session }, ctx);
  await resumed.svc.call("live", { session }, ctx);
  expect(f.ai.balance(payer).held).toBe(90_000 + 600 * 60);
  expect(f.ai.history(payer).items).toHaveLength(2);
  const final = f.start(mint, { microsPerSecond: 120 });
  await final.svc.call("settle", { session, usedSeconds: 2_000 }, ctx);
  expect(f.ai.balance(payer)).toMatchObject({ held: 0, spent: 102_000 });
  expect(final.money.used(payer, f.now())).toBe(102_000);
  expect(f.ai.history(payer).items).toMatchObject([
    { purpose: "live", reason: "extension", units: 200, cost: 12_000 },
    { purpose: "live", units: 1_800, cost: 90_000 },
  ]);
});

test("expired windows remain pending and settle only in the original month, even on a late retry", async () => {
  const f = fixture();
  f.limit(100_000);
  const start = f.start(mint);
  const month = f.ai.balance(payer).month;
  const session = String((await start.svc.call("live", {}, ctx)).session);
  f.tick(day);
  const resumed = f.start(mint, { microsPerSecond: 75 });
  await resumed.svc.call("quota", {}, ctx);
  expect(f.ai.totals(payer, month)).toMatchObject({ pending: 90_000, spent: 0, held: 0 });
  const current = String((await resumed.svc.call("live", {}, ctx)).session);
  await resumed.svc.call("settle", { session: current, usedSeconds: 20 }, ctx);
  await resumed.svc.call("settle", { session, usedSeconds: 10 }, ctx);
  await resumed.svc.call("settle", { session, usedSeconds: 20 }, ctx);
  expect(f.ai.totals(payer, month)).toMatchObject({ pending: 0, spent: 500, held: 0 });
  expect(f.ai.balance(payer).spent).toBe(1_500);
  expect(resumed.money.used(payer, f.now())).toBe(1_500);
});

test("same-month legacy receipts and active claims carry once across activation, even above a new ceiling", async () => {
  const f = fixture();
  const legacy = f.start(
    async (input) => (String(input).endsWith("/chat/completions") ? answer('{"titles":["Legacy"]}', 100, "old") : mint()),
    {},
    false,
  );
  await legacy.svc.call("titles", { excerpt: "old" }, ctx);
  const session = String((await legacy.svc.call("live", {}, ctx)).session);
  expect(legacy.money.spentMicros?.(payer, f.now())).toBe(250);
  f.limit(100);
  const active = f.start(mint);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 250, held: 90_000, available: 0 });
  expect(active.money.spentMicros?.(payer, f.now())).toBe(0);
  await expect(active.svc.call("live", {}, ctx)).rejects.toMatchObject({ word: "quota", message: /AI/ });
  const restart = f.start(mint, { microsPerSecond: 90 });
  await restart.svc.call("settle", { session, usedSeconds: 10 }, ctx);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 750, held: 0, pending: 0 });
  expect(restart.money.used(payer, f.now())).toBe(750);
  const missing = f.start(mint, {}, false);
  expect(await missing.svc.call("quota", {}, ctx)).toMatchObject({ sttReady: false, aiReady: false });
  await expect(missing.svc.call("live", {}, ctx)).rejects.toMatchObject({ word: "busy" });
  f.start(mint);
  expect(f.ai.balance(payer).spent).toBe(750);
});

function wave(seconds: number) {
  const size = Math.round(seconds * 32_000);
  const data = Buffer.alloc(44 + size);
  data.write("RIFF");
  data.writeUInt32LE(36 + size, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16_000, 24);
  data.writeUInt32LE(32_000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(size, 40);
  return data;
}

function speech(observe: () => void, result: "ok" | "refused" | "lost" | "malformed" | "timed-out" = "ok"): typeof fetch {
  let requests = 0;
  return async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (url.pathname === "/v1/files") {
      observe();
      if (init?.body instanceof ReadableStream) await new Response(init.body).arrayBuffer();
      if (result === "refused") return Response.json({}, { status: 503 });
      return Response.json({ id: "file" });
    }
    if (url.pathname === "/v1/transcriptions") {
      if (result === "timed-out") throw new Error("no confirmation");
      requests++;
      return Response.json({ id: requests === 1 ? "request" : `request${requests}` });
    }
    if (/^\/v1\/transcriptions\/request\d*$/.test(url.pathname)) {
      if (result === "lost") return Response.json({}, { status: 404 });
      return Response.json({
        id: url.pathname.split("/").at(-1),
        status: "completed",
        audio_duration_ms: 1_000,
        ...(result === "ok" ? { usage: { cost_usd: 0.000012 } } : {}),
      });
    }
    return Response.json(result === "malformed" ? {} : { tokens: [{ text: "hello", start_ms: 0, end_ms: 900 }] });
  };
}

test("recording upload reserves the full duration first and prefers the provider's receipt over the local quote", async () => {
  const f = fixture();
  f.limit(56);
  const held: number[] = [];
  const { svc, money } = f.start(speech(() => held.push(f.ai.balance(payer).held)));
  const opened = await svc.call("upload", { chunk: wave(1.01), done: false }, ctx);
  expect(f.ai.balance(payer).used).toBe(0);
  const job = String(opened.job);
  await svc.call("upload", { job, chunk: new Uint8Array(), done: true }, ctx);
  await svc.idle();
  expect(held).toEqual([56]);
  expect((await svc.call("job", { job }, ctx)).done).toBe(true);
  expect(f.ai.history(payer).items).toMatchObject([{ task: job, purpose: "transcription", units: 1, cost: 12, source: "provider" }]);
  expect(f.ai.balance(payer)).toMatchObject({ held: 0, spent: 12, pending: 0 });
  expect(money.used(payer, f.now())).toBe(28);
  expect(money.spentMicros?.(payer, f.now())).toBe(0);
  await expect(svc.call("upload", { job, chunk: new Uint8Array(), done: true }, ctx)).rejects.toMatchObject({ word: "gone" });
});

const key = "ba".repeat(32);

test("one upload intent survives concurrent delivery, a lost reply, exhausted funds and a host restart", async () => {
  const f = fixture();
  f.limit(56);
  const upstream = vi.fn(speech(() => {}));
  const { svc } = f.start(upstream);
  const request = { chunk: wave(2), done: true, key };
  const [first, again] = await Promise.all([svc.call("upload", request, ctx), svc.call("upload", request, ctx)]);
  const job = String(first.job);
  expect(again).toMatchObject({ job, reused: true });
  await svc.idle();
  const original = await svc.call("job", { job, key }, ctx);
  expect(original).toMatchObject({ done: true, tokens: [{ text: "hello" }] });
  const restart = f.start(upstream).svc;
  expect(await restart.call("upload", { ...request, done: false }, ctx)).toMatchObject({ job, reused: true });
  expect(await restart.call("job", { job, key }, ctx)).toEqual(original);
  expect(await restart.call("upload", { job, ...request }, ctx)).toMatchObject({ job, reused: true });
  await restart.idle();
  expect(upstream.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2);
  expect(f.ai.history(payer).items).toMatchObject([{ task: job, cost: 12 }]);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 12, held: 0, pending: 0 });
  const dir = join(f.root, "zutalk");
  for (const file of readdirSync(dir)) {
    const bytes = readFileSync(join(dir, file));
    expect(bytes.includes(key)).toBe(false);
    expect(bytes.includes("hello")).toBe(false);
  }
});

test("an upload intent is bound to the caller and to all chunks including the final acknowledgement", async () => {
  const f = fixture();
  f.limit(120);
  const { svc } = f.start(speech(() => {}));
  const args = { chunk: wave(2), done: false };
  await expect(svc.call("upload", { ...args, key: "bad" }, ctx)).rejects.toMatchObject({ word: "bad" });
  const job = String((await svc.call("upload", { ...args, key }, ctx)).job);
  const finish = { job, chunk: new Uint8Array(), done: true };
  const other = "ab".repeat(32);
  await expect(svc.call("upload", { ...finish, key: other }, ctx)).rejects.toMatchObject({ word: "gone" });
  await expect(svc.call("upload", finish, ctx)).rejects.toMatchObject({ word: "gone" });
  await svc.call("upload", { ...finish, key }, ctx);
  await svc.idle();
  expect(await svc.call("upload", { ...finish, key }, ctx)).toMatchObject({ job, reused: true });
  await expect(svc.call("job", { job, key: other }, ctx)).rejects.toMatchObject({ word: "gone" });
  await expect(svc.call("job", { job }, ctx)).rejects.toMatchObject({ word: "gone" });
  await expect(svc.call("job", { job, key }, { ...ctx, asker: city })).rejects.toMatchObject({ word: "gone" });
  const next = await svc.call("upload", { ...args, key: other, done: true }, ctx);
  await svc.idle();
  expect(next.job).not.toBe(job);
  expect(f.ai.balance(payer).spent).toBe(24);
});

test("a snapshot after acceptance recovers only by polling and never starts a second charge", async () => {
  const f = fixture();
  const restored = fixture();
  f.limit(200);
  restored.limit(200);
  const original = speech(() => {});
  const { svc } = f.start(async (url, init) => {
    if (String(url).endsWith("/transcriptions/request") && init?.method !== "DELETE") {
      cpSync(join(f.root, "zutalk"), join(restored.root, "zutalk"), { recursive: true });
    }
    return original(url, init);
  });
  const request = { chunk: wave(2), done: true, key };
  const job = String((await svc.call("upload", request, ctx)).job);
  await svc.idle();
  const upstream = vi.fn(original);
  const restart = restored.start(upstream).svc;
  expect(await restart.call("upload", request, ctx)).toMatchObject({ job, reused: true });
  await Promise.all([restart.call("job", { job, key }, ctx), restart.call("job", { job, key }, ctx)]);
  await restart.idle();
  expect(await restart.call("job", { job, key }, ctx)).toMatchObject({ done: true, tokens: [{ text: "hello" }] });
  expect(upstream.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  expect(upstream.mock.calls.filter(([url]) => String(url).endsWith("/transcript"))).toHaveLength(1);
  expect(restored.ai.history(payer).items).toHaveLength(0);
});

test("uncertain provider submission cannot be retried as a new purchase after restart", async () => {
  const f = fixture();
  f.limit(200);
  const attempts = vi.fn();
  const upstream = speech(attempts, "timed-out");
  const { svc } = f.start(upstream);
  const request = { chunk: wave(2), done: true, key };
  const job = String((await svc.call("upload", request, ctx)).job);
  await svc.idle();
  const restart = f.start(upstream).svc;
  expect(await restart.call("upload", request, ctx)).toMatchObject({ job, reused: true });
  expect(await restart.call("job", { job, key }, ctx)).toMatchObject({ done: true, failed: expect.any(String) });
  await restart.idle();
  expect(attempts).toHaveBeenCalledTimes(1);
  expect(f.ai.history(payer).items).toMatchObject([{ state: "pending", task: job }]);
  expect(f.ai.balance(payer).pending).toBe(56);
});

test("a second service sees an upload in progress without reporting a premature failure", async () => {
  const f = fixture();
  f.limit(56);
  const speechApi = speech(() => {});
  let resume = () => {};
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const { svc } = f.start(async (input, init) => {
    if (String(input).endsWith("/files")) await paused;
    return speechApi(input, init);
  });
  const request = { chunk: wave(2), done: true, key };
  const job = String((await svc.call("upload", request, ctx)).job);
  const parallel = f.start(speechApi).svc;
  try {
    expect(await parallel.call("upload", request, ctx)).toMatchObject({ job, reused: true });
    expect(await parallel.call("job", { key, job }, ctx)).toEqual({ done: false });
  } finally {
    resume();
    await svc.idle();
  }
  expect(await parallel.call("job", { key, job }, ctx)).toHaveProperty("tokens");
  expect(f.ai.history(payer).items).toMatchObject([{ task: job, cost: 12 }]);
});

test("an interrupted file upload releases both reservations only before a transcription could have been submitted", async () => {
  const f = fixture();
  const restored = fixture();
  f.limit(56);
  restored.limit(56);
  const { svc } = f.start(
    speech(() => {
      cpSync(join(f.root, "zutalk"), join(restored.root, "zutalk"), { recursive: true });
    }, "refused"),
  );
  const request = { chunk: wave(2), done: true, key };
  const job = String((await svc.call("upload", request, ctx)).job);
  await svc.idle();
  restored.ai.reserve({
    id: "interrupted",
    payer,
    service: "zutalk",
    purpose: "transcription",
    provider: "soniox",
    task: job,
    model: "stt-async-v6",
    ceiling: 56,
  });
  const attempts = vi.fn();
  const before = restored.start(speech(attempts));
  expect(before.money.used(payer, restored.now())).toBe(56);
  expect(restored.ai.balance(payer).held).toBe(56);
  restored.tick(16 * 60_000);
  restored.ai.recover();
  const after = restored.start(speech(attempts));
  expect(after.money.used(payer, restored.now())).toBe(0);
  expect(restored.ai.balance(payer)).toMatchObject({ pending: 0, held: 0, spent: 0 });
  const next = String((await after.svc.call("upload", request, ctx)).job);
  await after.svc.idle();
  expect(next).not.toBe(job);
  expect(restored.ai.history(payer).items).toMatchObject([
    { task: next, cost: 12 },
    { task: job, state: "void" },
  ]);
  expect(attempts).toHaveBeenCalledTimes(1);
  restored.tick(16 * 60_000);
  after.svc.sweep();
  expect(after.money.used(payer, restored.now())).toBe(28);
});

test("a slow upload cannot submit or undo a replacement charge after the reservation is reclaimed", async () => {
  const f = fixture();
  f.limit(56);
  const upstream = vi.fn(speech(() => {}));
  let resume = () => {};
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const first = f.start(async (url, init) => {
    if (String(url).endsWith("/files")) {
      await paused;
      if (init?.body instanceof ReadableStream) await new Response(init.body).arrayBuffer();
      return Response.json({ id: "late-file" });
    }
    return upstream(url, init);
  });
  const request = { chunk: wave(2), done: true, key };
  const job = String((await first.svc.call("upload", request, ctx)).job);
  try {
    f.tick(7 * 60_000);
    const next = f.start(upstream);
    const replacement = String((await next.svc.call("upload", request, ctx)).job);
    expect(replacement).not.toBe(job);
    await next.svc.idle();
    expect(next.money.used(payer, f.now())).toBe(28);
  } finally {
    resume();
    await first.svc.idle();
  }
  expect(upstream.mock.calls.filter(([url, init]) => init?.method === "POST" && String(url).endsWith("/transcriptions"))).toHaveLength(1);
  expect(f.ai.history(payer).items).toMatchObject([{ cost: 12 }, { task: job, state: "void" }]);
  expect(f.start(upstream).money.used(payer, f.now())).toBe(28);
});

test("pausing a paid transcription keeps the standalone service charge when shared billing is off", async () => {
  const f = fixture();
  const upstream = speech(() => {});
  let offline = true;
  const { svc, money } = f.start(
    async (url, init) => {
      if (offline && String(url).endsWith("/transcript")) return Response.json({}, { status: 503 });
      return upstream(url, init);
    },
    { pollMs: 10 },
    false,
  );
  const job = String((await svc.call("upload", { key, chunk: wave(2), done: true }, ctx)).job);
  await svc.idle();
  expect(money.used(payer, f.now())).toBe(56);
  offline = false;
  expect(await svc.call("job", { key, job }, ctx)).toEqual({ done: false });
  await svc.idle();
  expect(await svc.call("job", { key, job }, ctx)).toHaveProperty("tokens");
  expect(money.used(payer, f.now())).toBe(56);
});

test.each(["request", "transcript"])("a temporary failure reading %s preserves the accepted job and receipt", async (part) => {
  const f = fixture();
  f.limit(100);
  const upstream = speech(() => {});
  const calls: string[] = [];
  let fail = true;
  const { svc } = f.start(
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (fail && path.endsWith(`/${part}`) && init?.method !== "DELETE") {
        fail = false;
        return Response.json({}, { status: 503 });
      }
      return upstream(url, init);
    },
    { pollMs: 10 },
  );
  const job = String((await svc.call("upload", { key, chunk: wave(2), done: true }, ctx)).job);
  await svc.idle();
  expect(await svc.call("job", { key, job }, ctx)).toMatchObject({ done: true, tokens: [{ text: "hello" }] });
  expect(calls.filter((s) => s === "POST /v1/transcriptions")).toHaveLength(1);
  expect(calls.filter((s) => s.startsWith("GET ") && s.endsWith(`/${part}`))).toHaveLength(2);
  expect(calls.slice(-2)).toEqual(["DELETE /v1/transcriptions/request", "DELETE /v1/files/file"]);
  expect(f.ai.history(payer).items).toMatchObject([{ task: job, cost: 12 }]);
});

test("a persistent transcript outage pauses recovery until a later poll, including across a second restart", async () => {
  const f = fixture();
  f.limit(100);
  const upstream = speech(() => {});
  const calls: string[] = [];
  let offline = true;
  const start = () =>
    f.start(
      async (url, init) => {
        const path = new URL(String(url)).pathname;
        calls.push(`${init?.method ?? "GET"} ${path}`);
        if (offline && path.endsWith("/transcript")) throw new Error("offline");
        return upstream(url, init);
      },
      { pollMs: 10 },
    ).svc;
  const first = start();
  const request = { key, chunk: wave(2), done: true };
  const job = String((await first.call("upload", request, ctx)).job);
  await first.idle();
  expect(calls.some((s) => s.startsWith("DELETE"))).toBe(false);
  const next = start();
  expect(await next.call("job", { key, job }, ctx)).toEqual({ done: false });
  await next.idle();
  expect(calls.some((s) => s.startsWith("DELETE"))).toBe(false);
  offline = false;
  const last = start();
  expect(await last.call("upload", request, ctx)).toMatchObject({ job, reused: true });
  await last.call("job", { key, job }, ctx);
  await last.idle();
  expect(await last.call("job", { key, job }, ctx)).toMatchObject({ done: true, tokens: [{ text: "hello" }] });
  expect(calls.filter((s) => s === "POST /v1/transcriptions")).toHaveLength(1);
  expect(calls.slice(-2)).toEqual(["DELETE /v1/transcriptions/request", "DELETE /v1/files/file"]);
  expect(f.ai.history(payer).items).toMatchObject([{ task: job, cost: 12 }]);
});

test("a lost create response leaves only a cleanup reference after restart and never triggers another POST", async () => {
  const f = fixture();
  const restored = fixture();
  f.limit(200);
  restored.limit(200);
  const original = speech(() => {}, "timed-out");
  const { svc } = f.start(async (url, init) => {
    if (String(url).endsWith("/transcriptions")) {
      cpSync(join(f.root, "zutalk"), join(restored.root, "zutalk"), { recursive: true });
    }
    return original(url, init);
  });
  const request = { chunk: wave(2), done: true, key };
  const job = String((await svc.call("upload", request, ctx)).job);
  await svc.idle();
  restored.tick(day);
  const upstream = vi.fn(speech(() => {}));
  const restart = restored.start(upstream).svc;
  expect(await restart.call("upload", request, ctx)).toMatchObject({ job, reused: true });
  expect(await restart.call("job", { job, key }, ctx)).toMatchObject({ done: true, failed: expect.any(String) });
  await restart.idle();
  expect(upstream.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([["https://speech.test/v1/files/file", "DELETE"]]);
  await restored.start(upstream).svc.idle();
  expect(upstream).toHaveBeenCalledTimes(1);
});

test("a broken intent database blocks submission before charging and does not block legacy work", async () => {
  const f = fixture();
  f.limit(200);
  const attempts = vi.fn();
  const { svc } = f.start(speech(attempts));
  mkdirSync(join(f.root, "zutalk"), { recursive: true });
  writeFileSync(join(f.root, "zutalk", `${encodeURIComponent(city)}-jobs.sqlite`), "unreadable data");
  const request = { chunk: wave(2), done: true };
  await expect(svc.call("upload", { ...request, key }, ctx)).rejects.toMatchObject({ word: "busy" });
  expect(attempts).not.toHaveBeenCalled();
  expect(f.ai.history(payer).items).toHaveLength(0);
  const submitted = await svc.call("upload", request, ctx);
  await svc.idle();
  expect(await svc.call("job", { job: String(submitted.job) }, ctx)).toHaveProperty("tokens");
  expect(attempts).toHaveBeenCalledTimes(1);
});

test("preflight refusal releases the intent and expiry removes the result without permitting another purchase", async () => {
  const f = fixture();
  f.limit(55);
  const attempts = vi.fn();
  const { svc } = f.start(speech(attempts), { keepMs: 1_000 });
  const request = { chunk: wave(2), done: true, key };
  await expect(svc.call("upload", request, ctx)).rejects.toMatchObject({ word: "quota" });
  f.limit(200);
  const job = String((await svc.call("upload", request, ctx)).job);
  await svc.idle();
  expect(await svc.call("job", { job, key }, ctx)).toHaveProperty("tokens");
  f.tick(1_000);
  svc.sweep();
  f.tick(1);
  expect(await svc.call("job", { job, key }, ctx)).toMatchObject({ done: true, failed: expect.any(String) });
  const restart = f.start(speech(attempts), { keepMs: 1_000 }).svc;
  expect(await restart.call("upload", request, ctx)).toMatchObject({ job, reused: true });
  expect(await restart.call("job", { job, key }, ctx)).toMatchObject({ done: true, failed: expect.any(String) });
  expect(attempts).toHaveBeenCalledTimes(1);
});

test("an unaffordable recording never leaves the host and restores the service allowance", async () => {
  const f = fixture();
  f.limit(55);
  let attempts = 0;
  const { svc, money } = f.start(
    speech(() => {
      attempts++;
    }),
  );
  await expect(svc.call("upload", { chunk: wave(2), done: true }, ctx)).rejects.toMatchObject({ word: "quota", message: /AI/ });
  expect(attempts).toBe(0);
  expect(f.ai.balance(payer).used).toBe(0);
  expect(money.used(payer, f.now())).toBe(0);
  expect((await svc.call("quota", {}, ctx)).sonioxUsed).toBe(0);
});

test.each([
  { result: "refused", state: "void", spent: 0, pending: 0, local: 0 },
  { result: "timed-out", state: "pending", spent: 0, pending: 56, local: 56 },
  { result: "lost", state: "pending", spent: 0, pending: 56, local: 56 },
  { result: "malformed", state: "settled", spent: 28, pending: 0, local: 28 },
] as const)("recording $result retains only delivered or uncertain work", async ({ result, state, spent, pending, local }) => {
  const f = fixture();
  f.limit(200);
  const { svc, money } = f.start(speech(() => {}, result));
  const submitted = await svc.call("upload", { chunk: wave(2), done: true }, ctx);
  await svc.idle();
  expect(await svc.call("job", { job: String(submitted.job) }, ctx)).toHaveProperty("failed");
  expect(f.ai.balance(payer)).toMatchObject({ spent, pending, held: 0 });
  expect(f.ai.history(payer).items).toMatchObject([{ state, purpose: "transcription" }]);
  expect(money.used(payer, f.now())).toBe(local);
});

test("full-month accounting rolls the next live window into its own UTC month and keeps both rates", async () => {
  const f = fixture();
  f.limit(200_000);
  f.tick(day / 2 - 600_000);
  const month = f.ai.balance(payer).month;
  const first = f.start(mint);
  const session = String((await first.svc.call("live", {}, ctx)).session);
  f.tick(600_000);
  const next = f.start(mint, { microsPerSecond: 60 });
  await next.svc.call("live", { session }, ctx);
  expect(f.ai.totals(payer, month).held).toBe(90_000);
  expect(f.ai.balance(payer).held).toBe(36_000);
  expect(next.money.used(payer, f.now())).toBe(36_000);
  await next.svc.call("settle", { session, usedSeconds: 1_825 }, ctx);
  expect(f.ai.totals(payer, month).spent).toBe(90_000);
  expect(f.ai.balance(payer).spent).toBe(1_500);
  expect(next.money.used(payer, f.now())).toBe(1_500);
});

test("a frozen payer cannot reconnect with a new key and can always close the original session", async () => {
  const f = fixture();
  f.limit(100_000);
  let requests = 0;
  const { svc } = f.start(async () => {
    requests++;
    return mint();
  });
  const session = String((await svc.call("live", {}, ctx)).session);
  f.limit(0);
  await expect(svc.call("live", { session }, ctx)).rejects.toMatchObject({ word: "quota", message: /AI/ });
  expect(requests).toBe(1);
  await svc.call("settle", { session, usedSeconds: 8 }, ctx);
  expect(f.ai.balance(payer)).toMatchObject({ held: 0, spent: 400, available: 0 });
});

test("a recorded settlement survives a ledger outage, without enabling legacy spending", async () => {
  const f = fixture();
  f.limit(100_000);
  const original = f.start(mint);
  const session = String((await original.svc.call("live", {}, ctx)).session);
  const missing = f.start(mint, {}, false);
  await missing.svc.call("settle", { session, usedSeconds: 7 }, ctx);
  expect(f.ai.balance(payer).held).toBe(90_000);
  await expect(missing.svc.call("upload", { chunk: wave(1), done: true }, ctx)).rejects.toMatchObject({ word: "busy" });
  for (let i = 0; i < 2; i++) {
    const active = f.start(mint);
    expect(await active.svc.call("settle", { session, usedSeconds: 800 }, ctx)).toMatchObject({ alreadyClosed: true });
    expect(f.ai.balance(payer)).toMatchObject({ held: 0, spent: 350 });
  }
});

test("legacy audio without a final receipt stays pending, while older spending remains local", async () => {
  const f = fixture();
  const old = f.start(
    speech(() => {}),
    {},
    false,
  );
  await old.svc.call("upload", { chunk: wave(3), done: true }, ctx);
  await old.svc.idle();
  const lastMonth = f.now();
  f.tick(day);
  await old.svc.call("upload", { chunk: wave(2), done: true }, ctx);
  await old.svc.idle();
  f.limit(80);
  const active = f.start(mint);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 0, pending: 56, available: 24 });
  expect(f.ai.history(payer).items).toMatchObject([{ reason: "migration", state: "pending", units: 2 }]);
  expect(f.warnings.join(" ")).toContain("review");
  expect(active.money.spentMicros?.(payer, lastMonth)).toBe(84);
  expect(f.ai.totals(payer, f.ai.balance(payer).month - 1).used).toBe(0);
  await expect(active.svc.call("live", {}, ctx)).rejects.toMatchObject({ word: "quota", message: /AI/ });
});

test("replaying a verified source is idempotent and a conflicting transfer is all-or-nothing", () => {
  const f = fixture();
  const row = { id: "source", payer, amount: 43, units: 1, purpose: "ai", state: "settled" } as const;
  f.ai.carryService("zutalk", f.now(), [row]);
  f.ai.carryService("zutalk", f.now(), [row]);
  expect(() =>
    f.ai.carryService("zutalk", f.now(), [
      { ...row, id: "other" },
      { ...row, amount: 44 },
    ]),
  ).toThrow(/Conflicting/);
  expect(() => f.ai.carryService("zutalk", f.now() - 35 * day, [{ ...row, id: "stale" }])).toThrow(/month/);
  expect(f.ai.balance(payer).spent).toBe(43);
  expect(f.ai.totals().spent).toBe(43);
});

test("the city router keeps native charges for a failed primary and its successful fallback", async () => {
  const f = fixture();
  f.limit(1_000_000);
  const holds: number[] = [];
  const hub = new CityServiceHub({
    root: f.root,
    city,
    env: { DEEPSEEK_API_KEY: "test", OPENROUTER_API_KEY: "test" },
    fetcher: async (input) => {
      if (!String(input).includes("chat/completions")) return Response.json({});
      holds.push(f.ai.balance(payer).held);
      if (holds.length === 1)
        return Response.json(
          {
            id: "primary",
            error: { message: "failed" },
            usage: { cost_usd: 0.000023, prompt_tokens: 12, completion_tokens: 1 },
          },
          { status: 503 },
        );
      return Response.json({
        id: "alternate",
        usage: { cost: 0.00005, prompt_tokens: 12, completion_tokens: 3 },
        choices: [{ message: { content: '{"titles":["Recap"]}' } }],
      });
    },
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true }],
    },
  });
  const { svc } = f.start(mint, {}, true, hub);
  await svc.call("titles", { excerpt: "text" }, ctx);
  expect(holds).toHaveLength(2);
  expect(holds.every((n) => n > 0)).toBe(true);
  expect(f.ai.history(payer).items).toMatchObject([
    { reason: "fallback", cost: 50 },
    { reason: "initial", cost: 23, failed: true },
  ]);
  expect(f.ai.balance(payer).spent).toBe(73);
});

test("a signed speech grant authorizes a guest but cannot unfreeze the shared account", async () => {
  const f = fixture();
  const guest = "did:zu:guestaaaaaaaaaaaaaaaaaaa";
  const by = city;
  const body = { to: guest, cents: 1, until: f.now() + day };
  const header = await signRecord(
    { by, to: city, type: "talk/grant", key: "credit", at: f.now() - 10, prev: [], body: bodyCid(body) },
    secretKeySigner(randomSecretKey()),
  );
  const store = f.storage.person(by);
  store.putBody(bodyCid(body), encode(body));
  store.put(recordCid(header), encode(header), header);
  const { svc } = f.start(mint);
  const who = { ...ctx, asker: guest };
  f.limit(0, guest);
  expect(svc.allows?.(guest)).toBe(true);
  await expect(svc.call("live", {}, who)).rejects.toMatchObject({ word: "quota", message: /AI/ });
  f.limit(500, guest);
  const live = await svc.call("live", {}, who);
  expect(live.sessionCapS).toBe(10);
  await svc.call("settle", { session: String(live.session), usedSeconds: 3 }, who);
  expect(await svc.call("quota", {}, who)).toMatchObject({ grantUsed: 150, grantLeft: 9850, left: 350, monthlyUsed: 0 });
  expect(f.ai.balance(guest).spent).toBe(150);
  expect(f.ai.balance(city).spent).toBe(0);
  f.tick(day);
  await expect(svc.call("live", {}, who)).rejects.toMatchObject({ word: "deny" });
});

test("a pre-cutover JSON session can extend on a different rate and settle once after restart", async () => {
  const f = fixture();
  const month = f.ai.balance(payer).month;
  const dir = join(f.root, "zutalk");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${encodeURIComponent(city)}-ledger.json`);
  const session = "legacy";
  writeFileSync(
    file,
    JSON.stringify({
      sessions: {
        [session]: {
          asker: payer,
          month,
          day: Math.floor(f.now() / day),
          lanes: 1,
          warm: true,
          reservedSeconds: 900,
          residentMicros: 45_000,
          grantSlices: [],
          settledSeconds: null,
          autoSettled: false,
          settledReceipt: null,
          createdAt: f.now(),
          lastKeyAt: f.now(),
          keysIssued: 1,
        },
      },
    }),
  );
  f.limit(1_000_000);
  const live = f.start(mint, { microsPerSecond: 60 });
  expect(f.ai.balance(payer).held).toBe(45_000);
  await live.svc.call("live", { session }, ctx);
  expect(f.ai.balance(payer).held).toBe(99_000);
  const restarted = f.start(mint);
  await restarted.svc.call("settle", { session, usedSeconds: 950 }, ctx);
  expect(f.ai.history(payer).items).toMatchObject([
    { reason: "extension", units: 50, cost: 3_000 },
    { reason: "migration", units: 900, cost: 45_000 },
  ]);
  expect(f.ai.balance(payer).spent).toBe(48_000);
  expect(restarted.money.used(payer, f.now())).toBe(48_000);
  expect(restarted.money.spentMicros?.(payer, f.now())).toBe(0);
});

test("the local price for generated titles cannot bypass a missing provider quote", async () => {
  const f = fixture();
  f.limit(100_000);
  let sent = false;
  const { svc, money } = f.start(
    async () => {
      sent = true;
      return mint();
    },
    { aiModel: "unpriced", titleMicros: 0 },
  );
  await expect(svc.call("titles", { excerpt: "test" }, ctx)).rejects.toMatchObject({ word: "busy" });
  expect(sent).toBe(false);
  expect(money.used(payer, f.now())).toBe(0);
  expect(f.ai.balance(payer).used).toBe(0);
});

function deferred<T>() {
  let resolve = (_value: T) => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a live claim cannot be closed or renewed while the current renewal is still being issued", async () => {
  const f = fixture();
  f.limit(200_000);
  const gate = deferred<Response>();
  const inFlight = deferred<void>();
  let renewing = false;
  const { svc } = f.start(async () => {
    if (!renewing) return mint();
    inFlight.resolve();
    return gate.promise;
  });
  const session = String((await svc.call("live", {}, ctx)).session);
  f.tick(1_000);
  renewing = true;
  const extension = svc.call("live", { session }, ctx);
  await inFlight.promise;
  try {
    await expect(svc.call("live", { session }, ctx)).rejects.toMatchObject({ word: "busy" });
    await expect(svc.call("settle", { session, usedSeconds: 1 }, ctx)).rejects.toMatchObject({ word: "busy" });
    expect(f.ai.balance(payer).held).toBe(90_050);
  } finally {
    gate.resolve(await mint());
    await extension;
  }
  await svc.call("settle", { session, usedSeconds: 1 }, ctx);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 50, held: 0 });
});

test("rolling back the only paid window closes even a session with a zero-second reconnect", () => {
  const f = fixture();
  const { ledger } = f.start(mint, {}, false);
  const request = { asker: payer, nowMs: f.now(), grants: [], isResident: true, residentMonthlyMicros: 300_000, count: 1 };
  const original = ledger.reserveLive({ ...request, lanes: 1 });
  if (!original.ok) throw new Error("missing initial claim");
  const reconnect = { ...request, sessionId: original.session };
  expect(ledger.extendLive(reconnect).ok).toBe(true);
  ledger.rollbackClaim(original.session, original.claimToken);
  expect(ledger.extendLive(reconnect)).toEqual({ ok: false, reason: "gone" });
  expect(ledger.balance(request).residentFree).toBe(request.residentMonthlyMicros);
});

test("a long recording keeps its reservation while the provider is still answering", async () => {
  const f = fixture();
  f.limit(100);
  let recovered = -1;
  const { svc } = f.start(
    speech(() => {
      f.tick(16 * 60_000);
      recovered = f.ai.recover();
    }),
  );
  await svc.call("upload", { chunk: wave(2), done: true }, ctx);
  await svc.idle();
  expect(recovered).toBe(0);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 12, held: 0, pending: 0 });
});

test("an accepted transcription retains its provider ID when polling loses the response", async () => {
  const f = fixture();
  f.limit(100);
  const { svc } = f.start(speech(() => {}, "lost"));
  const { job } = await svc.call("upload", { chunk: wave(2), done: true }, ctx);
  await svc.idle();
  expect(f.ai.unresolved()).toMatchObject([{ task: job, receipt: "request", ceiling: 56 }]);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 0, pending: 56, held: 0 });
});

const reference = "e1e53888-eeb1-4ac0-88e8-ece15cadabc4";
const asyncTask = "aa1122334455667788990011";
const soniox = "https://api.soniox.com";
function pendingRecording(f: ReturnType<typeof fixture>, task = asyncTask, id = "pending", who = payer) {
  f.ai.reserve({
    id,
    payer: who,
    service: "zutalk",
    purpose: "transcription",
    provider: "soniox",
    task,
    model: "stt-async-v6",
    ceiling: 56,
  });
  f.ai.pending(id);
  return {
    client_reference_id: `zutalk-${task}`,
    uuid: reference,
    request_scope: "api",
    model: "stt-async-v6",
    start_time: new Date(f.now()).toISOString(),
    end_time: new Date(f.now() + 1000).toISOString(),
    input_audio_duration_ms: 1500,
    cost_usd: "0.0000125000",
  };
}

function review(f: ReturnType<typeof fixture>, fetcher: typeof fetch, base = soniox) {
  return usageReview({
    budget: f.ai,
    now: f.now,
    base,
    key: () => "test-stt",
    fetcher,
    warn: (m) => f.warnings.push(m),
  });
}

test("the last page confirms one lost recording against the original month, with no duplicate or second allowance debit", async () => {
  const f = fixture();
  const first = pendingRecording(f, asyncTask, "template");
  f.ai.settle("template", { cost: 0, source: "waived" });
  const { svc, money } = f.start(speech(() => {}, "timed-out"));
  const { job } = await svc.call("upload", { chunk: wave(2), done: true }, ctx);
  await svc.idle();
  const original = f.now();
  const month = f.ai.balance(payer).month;
  f.tick(day);
  const pages: string[] = [];
  const check = review(f, async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe(`${soniox}/v1/usage-logs`);
    expect(url.toString()).not.toContain(String(job));
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-stt");
    expect(init?.redirect).toBe("error");
    const cursor = url.searchParams.get("cursor") ?? "";
    pages.push(cursor);
    return Response.json(
      cursor === ""
        ? { usage_logs: [first], next_page_cursor: "next" }
        : {
            usage_logs: [{ ...first, uuid: "8e85e3d2-9dde-42a2-bc20-89f682958ce5", client_reference_id: `zutalk-${String(job)}` }],
            next_page_cursor: null,
          },
    );
  });
  await check.run();
  await check.run();
  expect(f.warnings).toEqual([]);
  expect(pages).toEqual(["", "next"]);
  expect(f.ai.history(payer, { month, task: String(job) }).items).toMatchObject([
    { state: "settled", cost: 13, units: 2, source: "reconciled" },
  ]);
  expect(f.ai.totals(payer, month)).toEqual({ spent: 13, held: 0, pending: 0, used: 13 });
  expect(f.ai.totals(undefined, month).used).toBe(13);
  expect(f.ai.balance(payer).used).toBe(0);
  expect(money.used(payer, original)).toBe(56);
});

test("legacy monthly totals, other services and unrecognized endpoints never trigger a usage request", async () => {
  const f = fixture();
  f.ai.carryService("zutalk", f.now(), [{ id: "old", payer, amount: 56, units: 2, purpose: "transcription", state: "pending" }]);
  f.ai.reserve({ id: "other", payer, service: "agent", purpose: "transcription", provider: "soniox", task: asyncTask, ceiling: 12 });
  f.ai.pending("other");
  f.tick(1_800_000);
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return Response.json({ usage_logs: [] });
  };
  await review(f, fetcher).run();
  pendingRecording(f);
  f.tick(1_800_000);
  await review(f, fetcher, "https://speech.test").run();
  expect(calls).toBe(0);
  expect(f.ai.balance(payer)).toMatchObject({ spent: 0, pending: 124 });
});

test.each([
  "duplicate",
  "different job",
  "wrong model",
  "wrong clock",
  "unknown scope",
  "missing cost",
  "bad decimal",
  "missing duration",
  "unfinished page",
  "bad cursor",
  "over reserve",
  "no receipt",
  "another user",
])("inconclusive evidence leaves the original reserve intact (%s)", async (reason) => {
  const f = fixture();
  const row = pendingRecording(f);
  if (reason === "another user") pendingRecording(f, asyncTask, "other", city);
  f.tick(1_800_000);
  const check = review(f, async (input) => {
    const next = new URL(String(input)).searchParams.has("cursor");
    if (next && reason === "unfinished page") return new Response(null, { status: 503 });
    const copy: Record<string, unknown> = { ...row };
    if (reason === "different job") copy.client_reference_id = `zutalk-${"0".repeat(24)}`;
    if (reason === "wrong model") copy.model = "stt-rt-v4";
    if (reason === "wrong clock") copy.start_time = new Date(f.now() - day).toISOString();
    if (reason === "unknown scope") copy.request_scope = "playground";
    if (reason === "missing cost") delete copy.cost_usd;
    if (reason === "bad decimal") copy.cost_usd = "1e-5";
    if (reason === "missing duration") delete copy.input_audio_duration_ms;
    if (reason === "over reserve") copy.cost_usd = "1.0000000000";
    if (reason === "no receipt") delete copy.uuid;
    if (next && reason === "duplicate") copy.uuid = "59b27daf-2f86-4218-a422-b26c3f281ee1";
    return Response.json({
      usage_logs: [copy],
      next_page_cursor: (!next && ["duplicate", "unfinished page"].includes(reason)) || reason === "bad cursor" ? "page-two" : null,
    });
  });
  await check.run();
  expect(f.ai.balance(payer)).toMatchObject({ spent: 0, pending: 56 });
  expect(f.warnings.join(" ")).not.toContain(asyncTask);
});

test("recent work is checked immediately even with an older backlog, and absence never cancels a request", async () => {
  const f = fixture();
  f.tick(2 * day);
  pendingRecording(f, "0".repeat(24), "oldest");
  f.tick(4 * day);
  pendingRecording(f, "1".repeat(24), "older");
  f.tick(4 * day);
  const current = pendingRecording(f);
  f.tick(15 * 60_000);
  const windows: number[] = [];
  const check = review(f, async (input) => {
    const begin = Date.parse(new URL(String(input)).searchParams.get("start_time") ?? "");
    windows.push(begin);
    return Response.json({ usage_logs: begin > f.now() - day ? [current] : [] });
  });
  await check.run();
  expect(f.ai.balance(payer)).toMatchObject({ spent: 13, pending: 112 });
  await check.run();
  await check.run();
  expect(windows).toHaveLength(3);
  expect(windows[0]).toBeGreaterThan(f.now() - day);
  expect(f.ai.unresolved()).toHaveLength(2);
});

test("unloading the plugin cancels an active read, ignores late evidence, and stops subsequent checks", async () => {
  const f = fixture();
  const row = pendingRecording(f);
  f.tick(15 * 60_000);
  vi.useFakeTimers();
  try {
    let calls = 0;
    let signal: AbortSignal | undefined;
    const wait = deferred<Response>();
    const check = review(f, async (_url, init) => {
      calls++;
      signal = init?.signal ?? undefined;
      return wait.promise;
    });
    const dispose = check.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(1);
    dispose();
    expect(signal?.aborted).toBe(true);
    wait.resolve(Response.json({ usage_logs: [row] }));
    await vi.advanceTimersByTimeAsync(2 * day);
    expect(calls).toBe(1);
    expect(f.ai.balance(payer)).toMatchObject({ pending: 56, spent: 0 });
    expect(f.warnings).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("a restart can recover the accepted ID, reject a mismatched receipt, and safely apply the right one", async () => {
  const f = fixture();
  const job = {
    id: "crash",
    service: "zutalk",
    purpose: "transcription",
    provider: "soniox",
    model: "stt-async-v6",
    task: asyncTask,
    ceiling: 56,
    payer,
  };
  f.ai.reserve(job);
  await f.ai.runReserved(job.id, async (accepted) => {
    accepted(reference);
  });
  const db = new QuotaLedger(join(f.root, "quota.sqlite"));
  cleanups.push(() => db.close());
  const second = new Quota({
    ledger: db,
    limits: memoryLimits(),
    now: f.now,
    ai: { city, roles: () => ["resident"], aliases: () => new Map() },
  });
  const budget = second.ai;
  if (!budget) throw new Error("missing AI ledger");
  const start = f.now();
  f.tick(16 * 60_000);
  expect(budget.recover()).toBe(1);
  expect(budget.unresolved()).toMatchObject([{ receipt: reference, task: asyncTask }]);
  const row = {
    client_reference_id: `zutalk-${asyncTask}`,
    uuid: "70adcc7b-5411-4774-896f-3440954d3e26",
    request_scope: "api",
    model: job.model,
    start_time: new Date(start).toISOString(),
    end_time: new Date(start + 15_000).toISOString(),
    input_audio_duration_ms: 1100,
    cost_usd: "0.0000214900",
  };
  const check = usageReview({
    budget,
    now: f.now,
    base: soniox,
    key: () => "test",
    warn: (w) => f.warnings.push(w),
    fetcher: async () => Response.json({ usage_logs: [row] }),
  });
  await check.run();
  expect(f.ai.balance(payer)).toMatchObject({ pending: 56, spent: 0 });
  row.uuid = reference;
  await check.run();
  expect(f.ai.balance(payer)).toMatchObject({ pending: 0, spent: 21 });
  expect(f.warnings).toEqual([]);
});

test("a key change or a competing settlement during the read never overwrites a charge", async () => {
  const f = fixture();
  const row = pendingRecording(f);
  f.tick(15 * 60_000);
  let key = "before";
  const check = usageReview({
    budget: f.ai,
    now: f.now,
    base: soniox,
    key: () => key,
    warn: (m) => f.warnings.push(m),
    fetcher: async () => {
      if (key === "before") key = "after";
      else f.ai.settle("pending", { cost: 22, source: "provider", receipt: reference });
      return Response.json({ usage_logs: [row] });
    },
  });
  await check.run();
  expect(f.ai.balance(payer)).toMatchObject({ pending: 56, spent: 0 });
  await check.run();
  expect(f.ai.balance(payer)).toMatchObject({ pending: 0, spent: 22 });
  expect(f.warnings).toEqual([]);
});

test("the timer retries a temporary outage without user action and stops reading after settlement", async () => {
  const f = fixture();
  const row = pendingRecording(f);
  f.tick(1_800_000);
  vi.useFakeTimers();
  let calls = 0;
  const dispose = review(f, async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 429 });
    return Response.json({ usage_logs: [row], next_page_cursor: null });
  }).start();
  try {
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.ai.totals(payer)).toMatchObject({ pending: 56, spent: 0 });
    await vi.advanceTimersByTimeAsync(2 * 15 * 60_000);
    expect(calls).toBe(2);
    expect(f.ai.totals(payer)).toMatchObject({ pending: 0, spent: 13 });
    expect(f.warnings).toHaveLength(1);
  } finally {
    dispose();
    vi.useRealTimers();
  }
});

test("one receipt cannot settle two different recordings", async () => {
  const f = fixture();
  const a = pendingRecording(f);
  const b = pendingRecording(f, "3".repeat(24), "other");
  f.tick(1_800_000);
  await review(f, async () => Response.json({ usage_logs: [a, b] })).run();
  expect(f.ai.balance(payer)).toMatchObject({ pending: 112, spent: 0 });
  f.ai.settle("pending", { source: "provider", cost: 13, receipt: reference });
  await review(f, async () => Response.json({ usage_logs: [b] })).run();
  expect(f.ai.balance(payer)).toMatchObject({ pending: 56, spent: 13 });
  expect(f.warnings).toHaveLength(1);
});
