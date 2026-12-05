import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  fileLimits,
  memoryLimits,
  memoryQuota,
  nextResetMs,
  Quota,
  type QuotaGrant,
  QuotaLedger,
  quotaFiles,
  SvcFailure,
  utcDayOf,
} from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANN = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BO = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const DAY = 86_400_000;

const word = (f: () => void): string => {
  try {
    f();
    return "ok";
  } catch (err) {
    return err instanceof SvcFailure ? err.word : String(err);
  }
};

const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "pol-quota-"));
  dirs.push(d);
  return d;
};

test("a meter counts a person and the city against their limits, and a new UTC day starts again", () => {
  let t = 20 * DAY + 3_600_000;
  const quota = memoryQuota(() => t);
  const { meter } = quota.register({
    service: "ai",
    id: "tokens",
    label: "AI chat",
    unit: "tokens",
    window: "day",
    perPerson: 100,
    perCity: 150,
  });
  meter.take(ANN, 60);
  expect(word(() => meter.take(ANN, 50))).toBe("full");
  expect(meter.used(ANN)).toBe(60);
  meter.take(BO, 80);
  expect(word(() => meter.check(BO, 20))).toBe("full");
  meter.add(ANN, 70);
  expect(meter.used(ANN)).toBe(130);
  t += DAY;
  expect(meter.used(ANN)).toBe(0);
  expect(word(() => meter.take(ANN, 100))).toBe("ok");
});

test("an answer counted afterwards may go over by itself, and the next check is full", () => {
  const quota = memoryQuota(() => 5 * DAY);
  const { meter } = quota.register({ service: "ai", id: "tokens", label: "AI chat", unit: "tokens", window: "day", perPerson: 1_000 });
  meter.check(ANN, 1);
  meter.add(ANN, 1_400);
  expect(word(() => meter.check(ANN, 1))).toBe("full");
});

test("giving back returns room to the person and the city, and takes the spending off the rollup", () => {
  const quota = memoryQuota(() => 3 * DAY);
  const { meter } = quota.register({
    service: "art",
    id: "images",
    label: "Image generation",
    unit: "images",
    window: "day",
    perPerson: 4,
    perCity: 4,
    costMicrosPerUnit: 40_000,
  });
  meter.take(ANN, 4);
  expect(quota.overview().monthMicros).toBe(160_000);
  meter.giveBack(ANN, 3);
  expect(meter.used(ANN)).toBe(1);
  expect(word(() => meter.take(BO, 3))).toBe("ok");
  expect(quota.overview().monthMicros).toBe(160_000);
});

test("grants add to one person's limit of one meter until they expire, and stay in their history 30 days after", () => {
  let t = 10 * DAY;
  const grants: QuotaGrant[] = [
    { id: "g1", type: "pol/grant", by: CITY, key: "k1", at: t, to: ANN, service: "ai", meter: "tokens", amount: 500, until: t + 2 * DAY },
  ];
  const quota = memoryQuota(
    () => t,
    () => grants,
  );
  const { meter } = quota.register({ service: "ai", id: "tokens", label: "AI chat", unit: "tokens", window: "day", perPerson: 100 });
  expect(meter.limit(ANN)).toBe(600);
  expect(meter.limit(BO)).toBe(100);
  meter.take(ANN, 550);
  t += 3 * DAY;
  expect(meter.limit(ANN)).toBe(100);
  expect(quota.person(ANN).meters[0]).toMatchObject({ limit: 100, granted: 0 });
  expect(quota.person(ANN).grants.map((g) => g.id)).toEqual(["g1"]);
  expect(quota.overview().grants).toBe(0);
  t += 29 * DAY;
  expect(quota.person(ANN).grants).toEqual([]);
});

test("a coordinator's limit wins over the code's at once, and clearing it goes back", () => {
  const quota = memoryQuota(() => DAY);
  const { meter } = quota.register({
    service: "shot",
    id: "shots",
    label: "Page screenshots",
    unit: "shots",
    window: "day",
    perPerson: 2,
    perCity: 10,
  });
  meter.take(ANN, 2);
  expect(word(() => meter.take(ANN))).toBe("full");
  quota.setLimit("shot.shots", { perPerson: 5 });
  expect(meter.limit(ANN)).toBe(5);
  expect(meter.cityLimit()).toBe(10);
  meter.take(ANN);
  const view = quota.overview().meters[0];
  expect(view).toMatchObject({ perPerson: 5, basePerPerson: 2, overridden: true, cityUsed: 3 });
  quota.setLimit("shot.shots", {});
  expect(meter.limit(ANN)).toBe(2);
});

test("a meter whose service sets its limits from config refuses a coordinator's limit", () => {
  const quota = memoryQuota(() => DAY);
  quota.register({ service: "x", id: "y", label: "Y", unit: "calls", window: "day", perPerson: 1, editable: false });
  expect(word(() => quota.setLimit("x.y", { perPerson: 3 }))).toBe("bad");
  expect(word(() => quota.setLimit("x.z", { perPerson: 3 }))).toBe("none");
});

test("reset clears one person's count of the window and frees the city's room; the history keeps what was spent", () => {
  const quota = memoryQuota(() => 7 * DAY);
  const { meter } = quota.register({
    service: "stt",
    id: "audio",
    label: "Transcription",
    unit: "seconds",
    window: "day",
    perPerson: 100,
    perCity: 120,
    costMicrosPerUnit: 28,
  });
  meter.take(ANN, 100);
  expect(word(() => meter.take(BO, 30))).toBe("full");
  expect(quota.reset(ANN)).toEqual(["stt.audio"]);
  expect(meter.used(ANN)).toBe(0);
  expect(word(() => meter.take(BO, 30))).toBe("ok");
  expect(quota.people().find((p) => p.did === ANN)?.monthMicros).toBe(2_800);
});

test("people lists residents and those with use, most spending first, with the meters they are at the limit of", () => {
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    residents: () => new Set([ANN, BO]),
    now: () => 2 * DAY,
  });
  const { meter } = quota.register({
    service: "ai",
    id: "tokens",
    label: "AI chat",
    unit: "tokens",
    window: "day",
    perPerson: 10,
    costMicrosPerUnit: 1,
  });
  const VISITOR = "did:zu:vvvvvvvvvvvvvvvvvvvvvvvv";
  meter.take(BO, 10);
  meter.take(VISITOR, 3);
  expect(quota.people()).toEqual([
    { did: BO, resident: true, full: ["ai.tokens"], grants: 0, monthMicros: 10 },
    { did: VISITOR, resident: false, full: [], grants: 0, monthMicros: 3 },
    { did: ANN, resident: true, full: [], grants: 0, monthMicros: 0 },
  ]);
  expect(quota.overview().meters[0]?.full).toBe(1);
});

test("a source meter shows the counts its service keeps, and the registry neither counts nor clears it", () => {
  const quota = memoryQuota(() => DAY);
  const { meter } = quota.register({
    service: "garden",
    id: "records",
    label: "Garden storage",
    unit: "bytes",
    window: "total",
    perPerson: 1_000,
    source: { used: (p) => (p === ANN ? 900 : 0), cityUsed: () => 900, people: () => [ANN], spentMicros: () => 0 },
  });
  expect(meter.used(ANN)).toBe(900);
  expect(word(() => meter.check(ANN, 200))).toBe("full");
  expect(() => meter.take(ANN, 1)).toThrow(/counted by its service/);
  expect(word(() => quota.reset(ANN, "garden.records"))).toBe("bad");
  expect(quota.overview().meters[0]).toMatchObject({ cityUsed: 900, full: 0 });
  expect(quota.overview().meters[0]?.resetsAt).toBeUndefined();
});

test("a source may give one person a base limit of their own, which a coordinator’s limit for everyone leaves alone", () => {
  const quota = memoryQuota(
    () => DAY,
    () => [
      { id: "g1", type: "pol/grant", by: CITY, key: "k", at: 0, to: BO, service: "garden", meter: "records", amount: 50, until: 2 * DAY },
    ],
  );
  const { meter } = quota.register({
    service: "garden",
    id: "records",
    label: "Garden storage",
    unit: "bytes",
    window: "total",
    perPerson: 1_000,
    source: { used: (p) => (p === BO ? 90 : 0), cityUsed: () => 90, people: () => [BO], baseOf: (p) => (p === BO ? 100 : undefined) },
  });
  expect(meter.limit(ANN)).toBe(1_000);
  expect(meter.limit(BO)).toBe(150);
  expect(quota.person(BO).meters[0]).toMatchObject({ used: 90, limit: 150, granted: 50, full: false });
  quota.setLimit("garden.records", { perPerson: 2_000 });
  expect(meter.limit(ANN)).toBe(2_000);
  expect(meter.limit(BO)).toBe(150);
});

test("a meter disposed leaves the list, and its key may be registered again", () => {
  const quota = memoryQuota(() => DAY);
  const spec = { service: "test", id: "probe", label: "Probe", unit: "calls", window: "day", perPerson: 1 } as const;
  const first = quota.register(spec);
  expect(() => quota.register(spec)).toThrow(/registered already/);
  expect(quota.overview().meters.map((m) => m.key)).toEqual(["test.probe"]);
  first.dispose();
  expect(quota.overview().meters).toEqual([]);
  quota.register(spec);
});

test("counts and the coordinators' limits survive a restart; history older than 400 days is dropped", () => {
  const root = tmp();
  let t = 500 * DAY;
  const files = quotaFiles(root, CITY);
  const open = () => new Quota({ ledger: new QuotaLedger(files.ledger), limits: fileLimits(files.limits), now: () => t });
  const spec = {
    service: "ai",
    id: "tokens",
    label: "AI chat",
    unit: "tokens",
    window: "day",
    perPerson: 100,
    costMicrosPerUnit: 1,
  } as const;
  const a = open();
  a.register(spec).meter.take(ANN, 40);
  a.setLimit("ai.tokens", { perPerson: 50 });
  a.ledger.close();
  const b = open();
  const { meter } = b.register(spec);
  expect(meter.used(ANN)).toBe(40);
  expect(meter.limit(ANN)).toBe(50);
  t += 401 * DAY;
  meter.take(ANN, 1);
  expect(b.ledger.spent("ai.tokens", ANN, 0, utcDayOf(t))).toBe(1);
  b.ledger.close();
});

test("today's counts of an older usage book are carried over once, and never twice", () => {
  const root = tmp();
  const t = 30 * DAY + 5_000;
  const files = quotaFiles(root, CITY);
  const old = files.oldBook("art");
  mkdirSync(join(old, ".."), { recursive: true });
  const db = new DatabaseSync(old);
  db.exec("create table used (name text not null, win integer not null, who text not null, n integer not null, primary key (name, who))");
  const put = db.prepare("insert into used (name, win, who, n) values (?, ?, ?, ?)");
  put.run("day", 30, `p:${ANN}`, 7);
  put.run("day", 30, "city", 9);
  put.run("day", 29, `p:${BO}`, 3);
  db.close();
  const spec = {
    service: "art",
    id: "images",
    label: "Image generation",
    unit: "images",
    window: "day",
    perPerson: 12,
    perCity: 80,
    carry: { book: "art", name: "day" },
  } as const;
  const open = () => new Quota({ ledger: new QuotaLedger(files.ledger), limits: memoryLimits(), oldBook: files.oldBook, now: () => t });
  const a = open();
  const { meter } = a.register(spec);
  expect(meter.used(ANN)).toBe(7);
  expect(meter.used(BO)).toBe(0);
  expect(a.overview().meters[0]?.cityUsed).toBe(9);
  meter.giveBack(ANN, 7);
  a.ledger.close();
  const b = open();
  expect(b.register(spec).meter.used(ANN)).toBe(0);
  b.ledger.close();
});

test("a day resets at the next UTC midnight and a month on the first of the next UTC month", () => {
  const t = Date.UTC(2026, 11, 5, 15, 30);
  expect(nextResetMs("day", t)).toBe(Date.UTC(2026, 11, 6));
  expect(nextResetMs("month", t)).toBe(Date.UTC(2027, 0, 1));
  expect(nextResetMs("total", t)).toBeUndefined();
});
