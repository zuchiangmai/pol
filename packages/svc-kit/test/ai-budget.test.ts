import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { memoryLimits, Quota, type QuotaGrant, QuotaLedger } from "../src/quota.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const first = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const second = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const seat = "did:seat:example";
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "ai-accounts-"));
  let time = Date.UTC(2026, 0, 31, 23);
  const roles = new Map<string, Set<string>>([
    [first, new Set(["resident", "coordinator", "curator"])],
    [second, new Set(["resident"])],
  ]);
  const aliases = new Map<string, string>();
  const grants: QuotaGrant[] = [];
  const open = () =>
    new Quota({
      ledger: new QuotaLedger(join(dir, "city.db")),
      limits: memoryLimits(),
      grants: () => grants,
      now: () => time,
      ai: { city, roles: (who) => roles.get(who) ?? [], aliases: () => aliases },
    });
  const a = open(),
    b = open();
  onTestFinished(() => {
    a.ledger.close();
    b.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  if (!a.ai || !b.ai) throw new Error("The shared AI ledger is missing");
  const ai = a.ai;
  const set = (key: string, amount?: number, next = false) => ai.configure({ by: city, key, amount, revision: ai.revision(), next });
  const attempt = (id: string, payer = first, ceiling = 400_000) => ({
    id,
    payer,
    service: "agent",
    purpose: "write",
    provider: "example",
    model: "demo",
    ceiling,
    task: "article-1",
  });
  return {
    a,
    b,
    ai,
    other: b.ai,
    attempt,
    roles,
    aliases,
    set,
    grants,
    advance: () => {
      time += 3_600_000;
    },
  };
}

test("first use preserves service limits until configured, then account settings override the best role, including zero", () => {
  const { ai, set, roles, advance } = fixture();
  expect(ai.balance(first).limit).toBeUndefined();
  set("default", 10_000_000);
  set("coordinator", 100_000_000);
  set("curator", 70_000_000);
  expect(ai.balance(city).limit).toBe(0);
  set(city, 300_000_000);
  expect(ai.balance(city).limit).toBe(300_000_000);
  expect(ai.balance(first)).toMatchObject({ limit: 100_000_000, source: "coordinator" });
  set(first, 0);
  expect(ai.balance(first)).toMatchObject({ limit: 0, source: first });
  set(first);
  roles.get(first)?.delete("coordinator");
  expect(ai.balance(first)).toMatchObject({ limit: 70_000_000, source: "curator" });
  expect(ai.balance(second)).toMatchObject({ limit: 10_000_000, source: "default" });
  set("resident", 30_000_000, true);
  expect(ai.balance(second).limit).toBe(10_000_000);
  expect(() => ai.configure({ key: first, by: city, amount: 40, revision: 0 })).toThrow(/changed/i);
  advance();
  expect(ai.balance(second)).toMatchObject({ limit: 30_000_000, source: "resident" });
});

test("two host connections compete for one balance and duplicate provider receipts do not settle twice", () => {
  const { a, ai, other, set, attempt } = fixture();
  set(first, 600_000);
  ai.reserve(attempt("a"));
  expect(other.balance(first)).toMatchObject({ available: 200_000, held: 400_000, spent: 0 });
  expect(() => other.reserve(attempt("b"))).toThrow(/budget/i);
  expect(() => other.reserve(attempt("a"))).toThrow(/already/i);
  ai.pending("a");
  expect(other.balance(first)).toMatchObject({ available: 200_000, held: 0, pending: 400_000 });
  const receipt = { cost: 180_000, source: "provider", receipt: "invoice-a" } as const;
  other.settle("a", receipt);
  ai.settle("a", receipt);
  expect(() => ai.settle("a", { ...receipt, cost: 200_000 })).toThrow(/conflict/i);
  expect(other.balance(first)).toMatchObject({ available: 420_000, spent: 180_000, pending: 0 });
  ai.reserve(attempt("b"));
  expect(() => ai.settle("b", receipt)).toThrow(/receipt/i);
  ai.settle("b", { ...receipt, cost: 270_000, receipt: "invoice-b" });
  const credit = { id: "b", by: city, delta: -30_000, reference: "refund-1" };
  ai.adjust(credit);
  other.adjust(credit);
  expect(ai.balance(first)).toMatchObject({ available: 180_000, spent: 420_000 });
  expect(a.overview().monthMicros).toBe(420_000);
  expect(a.people().find((p) => p.did === first)?.monthMicros).toBe(420_000);
  expect(a.reset(first)).toEqual([]);
  expect(ai.balance(first).spent).toBe(420_000);
});

test("the global ceiling and the city account are separate, even after a late response and a rate change", () => {
  const { ai, set, attempt, other, advance } = fixture();
  set("total", 800_000);
  set(city, 500_000);
  set(first, 800_000);
  ai.reserve(attempt("public", city));
  ai.reserve(attempt("personal"));
  expect(() => other.reserve(attempt("over", first, 1))).toThrow(/city/i);
  ai.settle("public", { cost: 100_000, source: "catalog" });
  set(first, 0);
  expect(ai.balance(first).held).toBe(400_000);
  expect(ai.balance(city)).toMatchObject({ available: 400_000, spent: 100_000 });
  const month = ai.balance(first).month;
  advance();
  other.settle("personal", { cost: 250_000, source: "provider" });
  expect(ai.balance(first)).toMatchObject({ available: 0, spent: 0 });
  expect(ai.totals(undefined, month)).toMatchObject({ spent: 350_000, held: 0 });
  expect(ai.totals(first, month).spent).toBe(250_000);
  expect(() => ai.reserve(attempt("over", first, 1))).toThrow(/budget/i);
});

test("a seat claim combines existing holds, original charges, grants and account settings", () => {
  const { ai, set, attempt, aliases, grants } = fixture();
  set(seat, 900_000);
  ai.reserve(attempt("before", seat));
  aliases.set(seat, first);
  expect(ai.balance(first)).toMatchObject({ limit: 900_000, held: 400_000 });
  grants.push({
    id: "credit",
    type: "pol/grant",
    to: first,
    by: city,
    key: "temporary",
    service: "ai",
    meter: "spend",
    amount: 100_000,
    until: Date.UTC(2026, 1, 1),
    at: 1,
  });
  expect(ai.balance(first).limit).toBe(1_000_000);
  ai.settle("before", { cost: 200_000, source: "provider" });
  expect(ai.balance(first)).toMatchObject({ available: 800_000, held: 0 });
  set(first, 0);
  expect(ai.balance(first)).toMatchObject({ available: 0, limit: 0 });
  expect(() => ai.reserve(attempt("after", seat, 1))).toThrow(/budget/i);
});

test("usage can be attributed to task and purpose, retaining an uncertain attempt after a restart", () => {
  const { ai, other, attempt, set } = fixture();
  set("coordinator", 2_000_000);
  for (const purpose of ["write", "translation", "compress", "repair", "image"]) {
    ai.reserve({ ...attempt(purpose), purpose });
    ai.settle(purpose, { cost: 20_000, source: "catalog", output: 8, input: 12 });
  }
  ai.reserve({ ...attempt("fallback"), purpose: "repair", reason: "fallback" });
  ai.pending("fallback");
  const page = other.history(first, { limit: 3 });
  expect(page.items).toHaveLength(3);
  expect(page.items[0]).toMatchObject({ reason: "fallback", purpose: "repair", state: "pending", task: "article-1" });
  const next = other.history(first, { limit: 3, before: page.next });
  expect(next.items).toHaveLength(3);
  expect(other.history(second).items).toEqual([]);
  expect(ai.totals(first)).toMatchObject({ spent: 100_000, pending: 400_000 });
  expect(() => ai.reserve({ ...attempt("no-price"), ceiling: undefined })).toThrow(/price/i);
});

test("the spending meter becomes visible on first policy or use, across host connections", () => {
  const { a, b, set } = fixture();
  expect(a.list()).toHaveLength(0);
  set("resident", 1000);
  expect(b.list().map((m) => m.key)).toEqual(["ai.spend"]);
  const { ai, attempt, b: live } = fixture();
  ai.reserve(attempt("a"));
  expect(live.list().map((m) => m.key)).toEqual(["ai.spend"]);
});

test("legacy public services can report guest costs only until a budget takes effect", () => {
  const { a, ai, attempt, set } = fixture();
  const guest = ai.servicePayer("");
  ai.reserve(attempt("public-job", guest));
  ai.settle("public-job", { source: "provider", cost: 30 });
  expect(ai.totals().spent).toBe(30);
  expect(ai.totals(city).used).toBe(0);
  expect(a.people().find((row) => row.did === guest)).toBeUndefined();
  set("coordinator", 1_000_000);
  expect(() => ai.servicePayer("")).toThrow(/sign in/i);
  expect(() => ai.reserve(attempt("after-policy", guest))).toThrow(/sign in/i);
  expect(ai.servicePayer(first)).toBe(first);
});

test("cloud computer seconds are a priced unit service charged to the job's payer like any other", () => {
  const { ai, other, attempt, set } = fixture();
  set("coordinator", 2_000_000);
  expect(ai.unitPrice("sandbox", "exe.dev")).toBeUndefined();
  const unbind = ai.bindPrice("sandbox", (provider) => (provider === "exe.dev" ? 40 : undefined));
  expect(ai.unitPrice("sandbox", "exe.dev")).toBe(40);
  expect(ai.unitPrice("sandbox", "other")).toBeUndefined();
  ai.reserve({ ...attempt("vm-1"), service: "sandbox", purpose: "vm", provider: "exe.dev", model: "", ceiling: 4_000 });
  ai.settle("vm-1", { cost: 3_600, source: "configured", units: 90 });
  expect(other.history(first).items[0]).toMatchObject({ service: "sandbox", purpose: "vm", units: 90, cost: 3_600, state: "settled" });
  expect(ai.totals(first)).toMatchObject({ spent: 3_600 });
  unbind();
  expect(ai.unitPrice("sandbox", "exe.dev")).toBeUndefined();
});
