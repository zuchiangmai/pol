import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { asObject, KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import { Config, moneySource, zutalkLedger, zutalkProvider } from "../src/index.ts";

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
  const start = (fetcher: typeof fetch, options: Record<string, unknown> = {}, shared = true) => {
    const config = Config({ sonioxBase: "https://speech.test", aiBase: "https://chat.test", ...options });
    const ledger = zutalkLedger(storage, city, config, now);
    const svc = zutalkProvider({
      city,
      config,
      storage,
      ledger,
      now,
      fetcher,
      ...(shared ? { budget: ai } : {}),
      aiKeys: new KeyState("test-ai", now),
      sttKeys: new KeyState("test-stt", now),
      is: (who, role) => who === payer && role === "resident",
      maySignGrant: () => false,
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
  await expect(title()).rejects.toMatchObject({ word: "full" });
  f.ai.settle("other", { cost: 0, source: "waived" });
  f.limit(0, "total");
  await expect(title()).rejects.toMatchObject({ word: "full" });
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
  await expect(svc.call("live", { lanes: 1 }, ctx)).rejects.toMatchObject({ word: "full" });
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
  await expect(active.svc.call("live", {}, ctx)).rejects.toMatchObject({ word: "full" });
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
