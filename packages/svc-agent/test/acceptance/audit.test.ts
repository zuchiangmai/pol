import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { memoryLimits, Quota, QuotaLedger, quotaFiles } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { audit } from "./audit.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const person = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

test("audit distinguishes unpriced, held and pending attempts, checks adjustments and refuses to invent receipts", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-audit-"));
  const path = join(root, "quota.db");
  const store = await AgentStore.open(agentDbPath(root));
  let now = Date.UTC(2026, 11, 1);
  const quota = new Quota({
    ledger: new QuotaLedger(path),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
    now: () => now,
  });
  onTestFinished(async () => {
    await store.close();
    quota.ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("Missing test ledger.");
  const call = { provider: "test", payer: person, service: "agent", purpose: "writing", ceiling: 100 };
  ledger.reserve({ ...call, id: "one" });
  ledger.settle("one", { cost: 70, source: "provider", receipt: "one-private", input: 45, output: 10, failed: true });
  ledger.adjust({ id: "one", reference: "refund-a", by: city, delta: -10 });
  ledger.adjust({ id: "one", reference: "refund-b", by: city, delta: -20 });
  ledger.reserve({ ...call, id: "two", reason: "fallback", payer: city });
  ledger.settle("two", { cost: 30, source: "provider", receipt: "two-private" });
  ledger.reserve({ ...call, id: "three", service: "stt", purpose: "transcription" });
  ledger.pending("three", { cost: 60, source: "configured", estimated: true, receipt: "review-private" });
  ledger.reserve({ ...call, id: "four", service: "art", purpose: "image", ceiling: 0 });
  ledger.settle("four", { cost: 12, source: "configured", estimated: true });
  ledger.reserve({ provider: "custom", payer: person, id: "five", service: "ai", purpose: "compression" });
  ledger.pending("five");
  now += 86_400_000;
  ledger.reserve({ ...call, id: "six" });
  const options = { city, month: "2026-12", quota: path, root, now };
  const report = await audit(options);
  expect(report.calendar).toMatchObject({
    attempts: 6,
    net: 82,
    failedCost: 40,
    gross: 112,
    adjustment: -30,
    settledCount: 3,
    voidCount: 0,
    staleHolds: 0,
    held: 100,
    pending: 100,
    heldCount: 1,
    pendingCount: 2,
    overdue: 2,
    oldestMs: 86_400_000,
    estimated: 1,
    fallbacks: 1,
    unmatched: 1,
    accountMismatches: 0,
    adjustmentMismatches: 0,
  });
  expect(report.cohort).toMatchObject({ accepted: 0, verified: 0, costPerVerified: null, completionRate: null });
  expect(report.supplier).toBeNull();
  const invoice = [
    { provider: "test", receipt: "one-private", micros: 50 },
    { provider: "test", receipt: "other", micros: 10 },
  ];
  const out = await audit({ ...options, invoice });
  expect(out.supplier).toEqual({ matched: 1, missingOnInvoice: 1, missingInLedger: 1, mismatched: 1, matchedDelta: 10 });
  expect(JSON.stringify(out)).not.toMatch(/did:zu|private|refund-/);
  await expect(audit({ ...options, invoice: [...invoice, ...invoice] })).rejects.toThrow(/duplicate/i);
  await expect(audit({ ...options, month: "2026-00" })).rejects.toThrow(/month/i);
  expect((await audit({ ...options, month: "2027-01" })).calendar.attempts).toBe(0);
  expect((await audit({ ...options, now: now + 900000 })).calendar).toMatchObject({ staleHolds: 1 });
  const db = new DatabaseSync(path);
  db.exec("update ai_months set spent=0 where payer=''; update ai_calls set delta=delta+1 where id='one'");
  db.close();
  expect((await audit(options)).calendar).toMatchObject({ accountMismatches: 1, adjustmentMismatches: 1, net: 82 });
});

test("the audit CLI reads Pi task history without changing the snapshot or exposing private data", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-audit-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const quota = quotaFiles(root, city).ledger;
  const now = Date.UTC(2026, 11, 1);
  const ledger = new QuotaLedger(quota);
  ledger.aiBudget(
    { city, roles: () => [], aliases: () => new Map() },
    () => now,
    () => [],
  );
  ledger.close();
  const store = await AgentStore.open(agentDbPath(root));
  const { job } = store.createJob({ city, asker: person, ask: "Private prompt", slot: "main", think: false, now });
  store.recordTurnInput(job.id, { kind: "user", text: "", restoredSeq: 2, at: now + 5 });
  store.updateJob(job.id, { state: "stopped", updatedAt: now + 6 });
  await store.close();
  const snapshot = [quota, join(root, "agent", "durable.sqlite")].map((path) => new DatabaseSync(path, { readOnly: true }));
  onTestFinished(() => {
    for (const db of snapshot) db.close();
  });
  const versions = () => snapshot.map((db) => db.prepare("pragma data_version").get());
  const before = versions();
  const result = execFileSync(
    process.execPath,
    ["--experimental-strip-types", join(import.meta.dirname, "audit.ts"), "2026-12", city, root],
    { encoding: "utf8" },
  );
  expect(versions()).toEqual(before);
  expect(JSON.parse(result).cohort).toMatchObject({ accepted: 1, resumed: 1, verified: 0, states: { stopped: 1 } });
  expect(result).not.toContain(job.id);
  expect(result).not.toMatch(/did:zu|Private prompt/);
});
