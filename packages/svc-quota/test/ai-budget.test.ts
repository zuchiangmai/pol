import { memoryLimits, Quota, type QuotaGrant, QuotaLedger, utcMonthOf } from "@pol/svc-kit";
import { retOf, type ValueMap, valueProblem } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { description, quotaProvider } from "../src/index.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const ada = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const bob = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const eve = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
const seat = "did:seat:pending";
const now = Date.UTC(2026, 0, 31, 23);
const month = utcMonthOf(now);
function setup() {
  let at = now;
  const grants: QuotaGrant[] = [];
  const roles = new Map([
    [ada, ["coordinator", "resident"]],
    [bob, ["coordinator", "resident", "curator"]],
    [eve, ["curator", "resident"]],
  ]);
  const aliases = new Map<string, string>();
  const members = new Set(roles.keys());
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    grants: () => grants,
    residents: () => members,
    now: () => at,
    ai: { city, roles: (who) => roles.get(who) ?? [], aliases: () => aliases },
  });
  onTestFinished(() => quota.ledger.close());
  if (!quota.ai) throw new Error("No AI ledger");
  const ai = quota.ai;
  const logged: ValueMap[] = [];
  const service = quotaProvider({
    quota,
    members: () => members,
    is: (did, who) => !!did && !!roles.get(did)?.includes(who),
    logged: (body) => logged.push(body),
  });
  const call = async (did: string, name: string, input: ValueMap = {}) => {
    const output = await service.call(name, input, { asker: did, to: city });
    expect(valueProblem(retOf(description, name), output)).toBeUndefined();
    return output;
  };
  const change = (key: string, amount?: number, next = false) => ({
    key,
    month,
    revision: ai.revision(),
    next,
    currency: "USD",
    clear: amount === undefined,
    ...(amount !== undefined ? { amount } : {}),
  });
  const set = (key: string, amount?: number, next = false) => call(ada, "set-ai-budget", change(key, amount, next));
  const reserve = (id: string, payer = eve, task = "task1", purpose = "write") => {
    ai.reserve({
      id,
      payer,
      task,
      purpose,
      service: "agent",
      step: "draft",
      model: "internal-model",
      provider: "internal-vendor",
      ceiling: 200_000,
    });
  };
  return {
    service,
    quota,
    ai,
    call,
    set,
    change,
    logged,
    reserve,
    grants,
    aliases,
    advance() {
      at += 3_600_000;
    },
  };
}

test("residents discover only their own bill and cannot address another account or access coordinator calls", async () => {
  const { service, call, ai, reserve, set } = setup();
  expect(service.allows?.(eve)).toBe(true);
  expect(service.allows?.(undefined)).toBe(false);
  expect(service.allows?.("did:zu:visitor")).toBe(false);
  for (const name of ["overview", "people", "person", "reset", "set-limit", "ai-budgets", "preview-ai-budget", "set-ai-budget"]) {
    await expect(call(eve, name)).rejects.toMatchObject({ word: "deny" });
  }
  await expect(service.call("ai-usage", {}, { to: city })).rejects.toMatchObject({ word: "deny" });
  await set("resident", 800_000);
  reserve("mine");
  reserve("theirs", ada, "other-task");
  ai.settle("mine", { cost: 120_000, source: "provider", receipt: "private-receipt" });
  expect(await call(eve, "ai-usage")).toMatchObject({
    month,
    renews: now + 3_600_000,
    balance: { spent: 120_000, held: 0, pending: 0, available: 680_000, source: "resident" },
    groups: [{ key: "agent", spent: 120_000, attempts: 1 }],
  });
  for (const field of ["did", "payer", "person", "key", "target"]) {
    await expect(call(eve, "ai-usage", { [field]: ada })).rejects.toMatchObject({ word: "bad" });
  }
  const bill = await call(eve, "ai-usage", { group: "detail" });
  expect(bill.entries).toMatchObject([{ task: "task1", cost: 120_000, step: "draft" }]);
  expect(JSON.stringify(bill)).not.toMatch(/internal-|other-task|private-receipt|theirs/);
  await expect(call(ada, "ai-budgets", { key: eve, group: "task" })).rejects.toMatchObject({ word: "bad" });
});

test("previews are read-only, edits are guarded by revision and month, role limits neither stack nor rewrite history", async () => {
  const { ai, call, change, reserve, set, logged, advance } = setup();
  await set("default", 100_000);
  await set("curator", 2_000_000);
  await set("coordinator", 3_000_000);
  await set(eve, 0);
  await set(city, 300_000);
  await set("total", 4_000_000);
  reserve("held", bob);
  const draft = change("coordinator", 80_000);
  const preview = await call(ada, "preview-ai-budget", draft);
  expect(preview).toMatchObject({ saved: false, changed: 2, before: 3_000_000, after: 80_000, selfBefore: 3_000_000, selfAfter: 80_000 });
  expect(ai.balance(bob).limit).toBe(3_000_000);
  expect(await call(ada, "set-ai-budget", { ...draft, reason: "Monthly review" })).toMatchObject({ saved: true });
  expect(await call(bob, "set-ai-budget", draft)).toMatchObject({ saved: false, conflict: true, revision: ai.revision(), before: 80_000 });
  expect(await call(ada, "ai-budgets", { key: bob })).toMatchObject({
    balance: { limit: 2_000_000, source: "curator", held: 200_000, available: 1_800_000 },
    total: { limit: 4_000_000, held: 200_000 },
  });
  expect(await call(ada, "ai-budgets", { key: "coordinator", group: "service" })).toMatchObject({
    groups: [{ key: "agent", held: 200_000 }],
  });
  expect(await call(ada, "preview-ai-budget", change("curator", 60_000))).toMatchObject({
    overridden: 1,
    overrides: [eve],
    paused: 1,
    tasks: 1,
  });
  expect(await call(ada, "ai-budgets", { key: city })).toMatchObject({ balance: { limit: 300_000, held: 0 } });
  await set(eve);
  await set(eve, 90_000, true);
  expect(await call(ada, "ai-budgets", { key: eve })).toMatchObject({ nextAmount: 90_000, balance: { limit: 2_000_000 } });
  const stale = change(eve, 0);
  advance();
  expect(await call(ada, "set-ai-budget", stale)).toMatchObject({ saved: false, conflict: true });
  expect((await call(eve, "ai-usage")).balance).toMatchObject({ limit: 90_000 });
  expect(logged).toEqual([]);
});

test("earlier service usage keeps its origin, units and pending amount when a coordinator sets their budget", async () => {
  const { ai, call, set } = setup();
  ai.carryService("zutalk", now, [
    { id: "previous-plan", payer: ada, purpose: "transcription", amount: 100_800, units: 3600, state: "pending" },
    { id: "previous-live", payer: ada, purpose: "live", amount: 180_000, units: 3600, state: "settled" },
  ]);
  await set(ada, 30_000_000);
  const bill = await call(ada, "ai-usage", { group: "detail" });
  expect(bill).toMatchObject({
    balance: { spent: 180_000, pending: 100_800, available: 29_719_200 },
    entries: [
      { reason: "migration", state: "settled", units: 3600, cost: 180_000 },
      { reason: "migration", state: "pending", units: 3600, ceiling: 100_800 },
    ],
  });
  expect(JSON.stringify(bill)).not.toContain("previous-plan");
  const summary = await call(ada, "ai-usage", { group: "service" });
  expect(summary).toMatchObject({
    groups: [{ key: "zutalk", spent: 180_000, pending: 100_800 }],
    entries: [{ service: "zutalk", reason: "migration", state: "pending", purpose: "transcription", units: 3600, ceiling: 100_800 }],
  });
  expect(JSON.stringify(summary)).not.toContain("previous-plan");
  expect((await call(eve, "ai-usage", { group: "service" })).entries).toEqual([]);
  expect((await call(ada, "ai-usage", { group: "service", task: "other" })).entries).toEqual([]);
  expect((await call(ada, "ai-usage", { group: "purpose" })).entries).toEqual([]);
  expect(await call(ada, "ai-budgets", { key: ada, group: "rule" })).toMatchObject({
    groups: [{ key: "legacy", pending: 100_800, spent: 180_000 }],
  });
});

test("a coordinator can preview and save a first personal budget without changing prior charges or holds", async () => {
  const { ai, call, change, reserve } = setup();
  reserve("done", ada);
  ai.settle("done", { cost: 130_000, source: "provider", receipt: "receipt" });
  reserve("review", ada);
  ai.pending("review");
  const input = { ...change(ada, 30_000_000), reason: "Monthly plan" };
  const proposal = await call(ada, "preview-ai-budget", input);
  expect(proposal).toMatchObject({ saved: false, key: ada, effectiveAfter: 30_000_000, selfAfter: 30_000_000, cityAfter: 0 });
  expect(ai.revision()).toBe(0);
  expect(ai.balance(ada).limit).toBeUndefined();
  expect(await call(ada, "set-ai-budget", input)).toMatchObject({ saved: true, revision: 1 });
  expect(await call(ada, "ai-budgets", { key: ada })).toMatchObject({
    balance: { source: "personal", spent: 130_000, pending: 200_000, available: 29_670_000 },
    changes: [{ by: ada, amount: 30_000_000, reason: "Monthly plan" }],
  });
  expect(await call(ada, "set-ai-budget", input)).toMatchObject({ conflict: true, saved: false });
  expect(ai.balance(bob).limit).toBeUndefined();
  for (const name of ["preview-ai-budget", "set-ai-budget"]) {
    await expect(call(eve, name, change(eve, 30_000_000))).rejects.toMatchObject({ word: "deny" });
  }
});

test("a coordinator may change, pause, inherit or schedule their own allowance through the same account", async () => {
  const { ai, set, aliases, advance } = setup();
  await set("coordinator", 20_000_000);
  await set("total", 25_000_000);
  await set(ada, 0);
  aliases.set(seat, ada);
  await set(seat, 30_000_000);
  expect(ai.balance(ada)).toMatchObject({ limit: 30_000_000, total: 25_000_000 });
  expect(() => ai.check(ada, 26_000_000)).toThrow(/city-wide/);
  await set(ada, 0);
  await set(seat);
  expect(ai.balance(ada).limit).toBe(20_000_000);
  await set(ada, 40_000_000, true);
  expect(ai.balance(ada).limit).toBe(20_000_000);
  advance();
  expect(ai.balance(ada).limit).toBe(40_000_000);
});

test("a budget edit validates money, currency and revision before changing an account", async () => {
  const { ai, set, call, change } = setup();
  await set("resident", 800_000);
  await set(ada, 0);
  const draft = change(eve, 1);
  for (const input of [
    { amount: 1.1 },
    { amount: -1 },
    { amount: 2_000_000_000_000 },
    { amount: 1n << 64n },
    { currency: "EUR" },
    { clear: true },
    { key: "curat0r" },
    { key: "did:/" },
    { next: 1 },
    { revision: -1 },
    { reason: "x".repeat(257) },
  ])
    await expect(call(ada, "set-ai-budget", { ...draft, ...input })).rejects.toMatchObject({ word: "bad" });
  expect(ai.balance(ada).limit).toBe(0);
  expect(ai.revision()).toBe(2);
});

test("the city defaults to paused when any rule takes effect, and returns to service limits once every rule is cleared", async () => {
  const { ai, call, change, set, advance } = setup();
  expect(ai.balance(city).limit).toBeUndefined();
  expect(await call(ada, "preview-ai-budget", change("coordinator", 700_000))).toMatchObject({ cityAfter: 0 });
  expect(ai.balance(city).limit).toBeUndefined();
  await set("coordinator", 700_000);
  expect(ai.balance(city).limit).toBe(0);
  expect(ai.balance(eve).limit).toBeUndefined();
  await set(city, 200_000);
  expect(ai.balance(city).limit).toBe(200_000);
  await set("coordinator");
  await set(city);
  expect(ai.balance(city).limit).toBeUndefined();
  await set(eve, 0, true);
  expect(ai.balance(city).limit).toBeUndefined();
  advance();
  expect(ai.balance(city).limit).toBe(0);
  expect(ai.balance(ada).limit).toBeUndefined();
});

test("group totals include failed and adjusted charges, holds and pending once, and drill-down is cursor paged within a month", async () => {
  const { ai, call, reserve, set, advance } = setup();
  await set("resident", 5_000_000);
  reserve("a");
  reserve("b", eve, "task1", "repair");
  reserve("c", eve, "task2");
  reserve("d", eve, "task3");
  ai.settle("a", { cost: 120_000, source: "catalog", failed: true });
  ai.adjust({ by: ada, id: "a", reference: "return", delta: -10_000 });
  ai.pending("b");
  ai.settle("c", { cost: 1, source: "provider" });
  const first = await call(eve, "ai-usage", { group: "task", limit: 1 });
  expect(first.groups).toMatchObject([{ key: "task1", attempts: 2, spent: 110_000, pending: 200_000, failed: 110_000 }]);
  expect(first.nextCursor).toBe("task1");
  expect((await call(eve, "ai-usage", { group: "task", cursor: "task1" })).groups).toMatchObject([
    { key: "task2", spent: 1 },
    { key: "task3", held: 200_000 },
  ]);
  const filter = { task: "task1", group: "detail", limit: 1, month };
  const detail = await call(eve, "ai-usage", filter);
  expect(detail.entries).toMatchObject([{ purpose: "repair", state: "pending", ceiling: 200_000 }]);
  advance();
  reserve("newer");
  expect((await call(eve, "ai-usage", { ...filter, cursor: String(detail.nextCursor) })).entries).toMatchObject([{ cost: 110_000 }]);
  expect((await call(eve, "ai-usage", { group: "purpose", month })).groups).toMatchObject([
    { key: "repair", pending: 200_000 },
    { key: "write", spent: 110_001, held: 200_000 },
  ]);
  expect((await call(eve, "ai-usage", { task: "task1", group: "detail" })).entries).toHaveLength(1);
});

test("paused work is identified by the same short references on the personal bill and preview, without exposing task or request IDs", async () => {
  const { call, change, reserve, set } = setup();
  await set("resident", 10_000_000);
  for (let n = 0; n < 26; n++) reserve(`private-call-${n}`, eve, `private-task-${n}`);
  const preview = await call(ada, "preview-ai-budget", change(eve, 0));
  expect(preview.tasks).toBe(26);
  expect(preview.pausedTasks).toHaveLength(25);
  expect(preview.nextCursor).toBe("25");
  const tail = await call(ada, "preview-ai-budget", { ...change(eve, 0), limit: 10, cursor: "25" });
  expect(tail.tasks).toBe(26);
  expect(tail.pausedTasks).toHaveLength(1);
  expect(tail.nextCursor).toBeUndefined();
  expect(new Set([...(preview.pausedTasks as ValueMap[]), ...(tail.pausedTasks as ValueMap[])].map((t) => t.ref))).toHaveLength(26);
  expect(JSON.stringify(preview)).not.toContain("private-");
  const detail = await call(eve, "ai-usage", { group: "detail", limit: 30 });
  const refs = new Set((detail.entries as ValueMap[]).map((entry) => entry.taskRef));
  expect(refs).toHaveLength(26);
  for (const task of preview.pausedTasks as ValueMap[]) {
    expect(task.payer).toBe(eve);
    expect(refs.has(task.ref)).toBe(true);
  }
  const groups = await call(eve, "ai-usage", { group: "group", limit: 25 });
  expect(JSON.stringify(groups)).not.toContain("private-");
  expect(groups.groups).toHaveLength(25);
  expect((await call(eve, "ai-usage", { group: "group", cursor: String(groups.nextCursor) })).groups).toHaveLength(1);
});

test("claiming a seat keeps reported charges, active work and credits together and cannot grant oneself extra spending", async () => {
  const { ai, call, change, aliases, reserve, set, grants } = setup();
  await set(seat, 1_300_000);
  reserve("before-claim", seat);
  aliases.set(seat, eve);
  reserve("after-claim", eve);
  grants.push({
    id: "credit",
    type: "pol/grant",
    to: seat,
    by: eve,
    key: "credit",
    at: now,
    service: "ai",
    meter: "spend",
    amount: 1_000_000,
    until: now + 1_000,
  });
  expect(ai.balance(eve)).toMatchObject({ limit: 1_300_000, extra: 0, held: 400_000 });
  expect(await call(ada, "ai-budgets", { key: "total", group: "payer" })).toMatchObject({
    groups: [{ key: eve, held: 400_000, attempts: 2 }],
  });
  expect(await call(ada, "preview-ai-budget", change(seat, 0))).toMatchObject({ key: eve, tasks: 1, pausedTasks: [{ payer: eve }] });
  await call(ada, "set-ai-budget", { ...change(eve, 0), reason: "Child account retired" });
  expect((await call(ada, "ai-budgets", { key: eve })).changes).toMatchObject([
    { previous: 1_300_000, prior: 1, amount: 0, reason: "Child account retired", by: ada },
    { amount: 1_300_000 },
  ]);
});

test("a first personal rule warns about the city pause, and a full shared budget does not reveal city totals to a resident", async () => {
  const { call, change, reserve, set } = setup();
  reserve("city", city);
  expect(await call(ada, "preview-ai-budget", change(eve, 500_000))).toMatchObject({
    changed: 2,
    paused: 1,
    tasks: 1,
    pausedTasks: [{ payer: city }],
  });
  await set(eve, 500_000);
  await set("total", 200_000);
  const bill = await call(eve, "ai-usage");
  expect(bill.balance).toMatchObject({ cityFull: true, spent: 0, available: 500_000 });
  expect(bill).not.toHaveProperty("total");
  expect(JSON.stringify(bill)).not.toContain("200000");
});

test("bot summaries include non-bot spending once without exposing another payer or any prompt", async () => {
  const { ai, call, set, reserve } = setup();
  await set("resident", 2_000_000);
  reserve("before");
  ai.settle("before", { cost: 100, source: "configured" });
  for (const payer of [eve, ada]) {
    const id = payer === eve ? "self" : "other";
    ai.reserve({
      id,
      payer,
      service: "agent",
      purpose: "writing",
      bot: payer === eve ? "content" : "private-bot",
      task: "article",
      provider: "internal",
      ceiling: 500,
      bytes: { requestBytes: 850, messageBytes: 231, resultBytes: 18, definitionBytes: 92, imageBytes: 5 },
    });
    ai.settle(id, { cost: 345, source: "provider" });
  }
  const first = await call(eve, "ai-usage", { group: "bot", limit: 1 });
  expect(first.groups).toMatchObject([{ key: "", spent: 100 }]);
  expect((await call(eve, "ai-usage", { group: "bot", cursor: String(first.nextCursor) })).groups).toMatchObject([
    { key: "content", spent: 345 },
  ]);
  const detail = await call(eve, "ai-usage", { group: "detail", task: "article" });
  expect(detail.entries).toMatchObject([
    { bot: "content", requestBytes: 850, messageBytes: 231, resultBytes: 18, definitionBytes: 92, imageBytes: 5 },
  ]);
  expect(JSON.stringify(detail)).not.toMatch(/private-bot|internal/);
  expect(ai.totals(eve).spent).toBe(445);
});

test("task totals span UTC months for just the requester including claimed seats, corrections and unpriced pending work", async () => {
  const { ai, call, reserve, advance, aliases } = setup();
  reserve("owned", seat);
  ai.settle("owned", { cost: 120_000, source: "provider" });
  ai.adjust({ id: "owned", reference: "return", by: ada, delta: -50_000 });
  reserve("another-person", bob);
  ai.settle("another-person", { cost: 5_000, source: "catalog" });
  aliases.set(seat, eve);
  advance();
  reserve("image");
  ai.settle("image", { cost: 65_000, source: "provider" });
  reserve("retry");
  reserve("another-task", eve, "task2");
  ai.reserve({ id: "review", service: "agent", payer: eve, provider: "custom", purpose: "compression", task: "task1" });
  ai.pending("review");
  const filter = { group: "detail", task: "task1", limit: 1 };
  const page = await call(eve, "ai-usage", filter);
  const total = { spent: 135_000, held: 200_000, pending: 0, unresolved: 2, attempts: 4 };
  expect(page.taskTotal).toEqual(total);
  expect(page.entries).toHaveLength(1);
  expect((await call(eve, "ai-usage", { ...filter, cursor: String(page.nextCursor) })).taskTotal).toEqual(total);
  const earlier = await call(eve, "ai-usage", { ...filter, month });
  expect(earlier.taskTotal).toEqual(total);
  expect(earlier.entries).toMatchObject([{ cost: 70_000 }]);
  expect((await call(bob, "ai-usage", filter)).taskTotal).toEqual({ spent: 5_000, held: 0, pending: 0, unresolved: 0, attempts: 1 });
  expect((await call(ada, "ai-usage", filter)).taskTotal).toBeUndefined();
  expect((await call(eve, "ai-usage", { group: "detail" })).taskTotal).toBeUndefined();
  expect((await call(eve, "ai-usage", { group: "detail", task: "" })).taskTotal).toBeUndefined();
});
