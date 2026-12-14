import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { world } from "./tabs-world.ts";

const T = Date.UTC(2026, 4, 2, 1, 0, 0);
const TZ = 480;
const HOUR = 3_600_000;
const weight = (v: number, dt = HOUR) => ({ entries: [{ metric: "loinc:29463-7", value: v, unit: "kg", at: { ms: T - dt, tz_min: TZ } }] });
const uuid = (n: number) => `0190a1b2-c3d4-7e5f-8a9b-${n.toString(16).padStart(12, "0")}`;
const say = (n: number) => ({
  session_uid: uuid(1),
  uid: uuid(100 + n),
  role: "user" as const,
  blocks: JSON.stringify([{ type: "text", text: `n${n}` }]),
});

const real = () => new Promise<void>((r) => setImmediate(r));
const tick = async (ms = 0) => {
  for (let left = ms; ; left -= 50) {
    await vi.advanceTimersByTimeAsync(Math.min(50, Math.max(left, 0)));
    for (let i = 0; i < 3; i++) await real();
    if (left <= 50) return;
  }
};

beforeEach(() => {
  vi.useFakeTimers({ now: T, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const ready = async (p: Promise<unknown>) => {
  await tick(3_000);
  return p;
};

describe("two tabs open at once", () => {
  it("both read and write; the one that holds the database answers the other, and each sees the other's writes", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    expect(a.db.status()).toMatchObject({ state: "ready" });
    expect(b.db.status()).toMatchObject({ state: "ready", first: false });
    expect(a.db.leading()).toBe(true);
    expect(b.db.leading()).toBe(false);
    expect(b.spawned()).toBe(0);
    let seenA = 0;
    let seenB = 0;
    a.db.onChanged(() => seenA++);
    b.db.onChanged(() => seenB++);
    const wrote = b.db.rpc.enterManual(weight(70));
    await tick(10);
    await wrote;
    await tick(400);
    expect(seenA).toBe(1);
    expect(seenB).toBe(0);
    const rows = b.db.rpc.latest();
    await tick(10);
    expect((await rows).some((r) => r.code === "loinc:29463-7")).toBe(true);
    await a.db.rpc.enterManual(weight(71, 2 * HOUR));
    await tick(400);
    expect(seenB).toBe(1);
  });

  it("a write is not lost or done twice when the tab holding the database closes while it is on its way", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    const sent = [1, 2, 3].map((n) => b.db.rpc.chatAdd(say(n)));
    void a.db.close();
    await tick(15_000);
    await Promise.all(sent);
    expect(b.db.leading()).toBe(true);
    const n = w.main.all<{ n: number }>("SELECT count(*) AS n FROM chat_message")[0]?.n;
    expect(Number(n)).toBe(3);
  });

  it("a tab that is frozen keeps its unanswered requests and sends them again with the same number, so they are done once", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    const sent = b.db.rpc.chatAdd(say(7));
    await tick(5);
    void b.db.close({ now: true });
    await tick(50);
    void b.db.open();
    await tick(3_000);
    await sent;
    expect(Number(w.main.all<{ n: number }>("SELECT count(*) AS n FROM chat_message")[0]?.n)).toBe(1);
  });

  it("heavy work asked for in the other tab moves the database there instead of being sent across", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    const files = b.db.rpc.libMine({ cap: 10 });
    await tick(3_000);
    await files;
    expect(b.db.leading()).toBe(true);
    expect(a.db.leading()).toBe(false);
    expect(a.db.status()).toMatchObject({ state: "ready" });
    const read = a.db.rpc.counts();
    await tick(50);
    expect((await read).observations).toBeGreaterThanOrEqual(0);
  });

  it("the tab holding the database keeps it while it is busy with long work, and passes it on after", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    let finish = () => {};
    const long = a.db.longOp(() => new Promise<void>((r) => (finish = r)));
    const heavy = b.db.rpc.libMine({ cap: 1 });
    await tick(5_000);
    expect(a.db.leading()).toBe(true);
    finish();
    await long;
    await tick(5_000);
    await heavy;
    expect(b.db.leading()).toBe(true);
  });
});

describe("a tab closed and opened again while it is still opening", () => {
  it("runs one worker, not one for each time it was opened", async () => {
    const w = world();
    const a = w.tab();
    void a.db.open();
    await tick(0);
    void a.db.close();
    void a.db.open();
    await tick(0);
    void a.db.close({ now: true });
    void a.db.open();
    await tick(15_000);
    expect(a.db.leading()).toBe(true);
    expect(w.most()).toBe(1);
    const n = a.db.rpc.counts();
    await tick(50);
    await n;
  });
});

describe("when things go wrong", () => {
  it("a request that brings the worker down is answered with an error, not sent again and again", async () => {
    const w = world({ poison: "chatEraseAll" });
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    const bad = b.db.rpc.chatEraseAll().then(
      () => "ok",
      (e: { code?: string }) => e.code,
    );
    await tick(20_000);
    expect(await bad).toBe("crash");
    expect(a.spawned() + b.spawned()).toBeLessThanOrEqual(3);
    const read = b.db.rpc.counts();
    await tick(3_000);
    expect((await read).observations).toBe(0);
  });

  it("heavy work in a tab stops waiting with busy when the tab holding the database stays busy", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    const unpin = a.db.pin();
    const heavy = b.db.rpc.libMine({ cap: 1 }).then(
      () => "ok",
      (e: { code?: string }) => e.code,
    );
    await tick(31_000);
    expect(await heavy).toBe("busy");
    expect(a.db.leading()).toBe(true);
    unpin();
    const again = b.db.rpc.libMine({ cap: 1 });
    await tick(5_000);
    await again;
    expect(b.db.leading()).toBe(true);
  });

  it("a tab taking over retries when the database does not open at first, and then answers", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    w.failOpens(2);
    await a.db.close();
    const read = b.db.rpc.counts();
    await tick(10_000);
    expect((await read).observations).toBe(0);
    expect(b.db.leading()).toBe(true);
    expect(b.spawned()).toBe(3);
  });

  it("a tab taking over gives up after a few rounds when the database never opens, instead of trying without end", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    w.failOpens(1_000);
    await a.db.close();
    const read = b.db.rpc.counts().then(
      () => "ok",
      (e: { code?: string }) => e.code,
    );
    await tick(70_000);
    expect(b.db.status()).toMatchObject({ state: "fail", code: "open" });
    expect(await read).toBe("closed");
    expect(b.spawned()).toBeLessThanOrEqual(18);
  });

  it("a call made after the tab let go of the database fails at once", async () => {
    const w = world();
    const a = w.tab();
    await ready(a.db.open());
    await a.db.close();
    await expect(a.db.rpc.counts()).rejects.toMatchObject({ code: "closed" });
  });

  it("tells whoever listens once the tab really holds the database, and open waits until it is ready", async () => {
    const w = world();
    const a = w.tab();
    const seen: boolean[] = [];
    a.db.subscribe(() => seen.push(a.db.leading()));
    const opened = a.db.open();
    const again = a.db.open();
    await tick(3_000);
    expect(await opened).toMatchObject({ state: "ready" });
    expect(await again).toMatchObject({ state: "ready" });
    expect(seen.at(-1)).toBe(true);
  });
});

describe("a tab that is hidden", () => {
  it("lets the database go in browsers that never freeze a page, and takes it back when shown", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    expect(a.db.leading()).toBe(false);
    expect(w.locks.holder("health:device")).toBe(false);
    a.show(true);
    const read = a.db.rpc.counts();
    await tick(3_000);
    await read;
    expect(a.db.leading()).toBe(true);
  });

  it("still saves a write made while hidden, by taking the database for it", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    const wrote = a.db.rpc.chatAdd(say(1));
    await tick(3_000);
    await wrote;
    expect(Number(w.main.all<{ n: number }>("SELECT count(*) AS n FROM chat_message")[0]?.n)).toBe(1);
  });

  it("keeps the database in browsers that freeze pages, since the freeze lets it go", async () => {
    const w = world({ freezes: true });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    expect(a.db.leading()).toBe(true);
  });
});

describe("a tab beside an older version", () => {
  it("says the database is open in another tab when the holder never answers", async () => {
    const w = world();
    let release = () => {};
    void w.locks.request("health:device", {}, () => new Promise<void>((r) => (release = r)));
    const b = w.tab();
    const opened = b.db.open();
    await tick(3_000);
    expect(await opened).toMatchObject({ state: "fail", code: "busy" });
    release();
    await tick(3_000);
    expect(b.db.leading()).toBe(true);
    expect(b.db.status()).toMatchObject({ state: "ready" });
  });
});

describe("a damaged database", () => {
  it("is reported in every tab rather than handed from tab to tab", async () => {
    const w = world({ fail: "damaged" });
    const a = w.tab();
    const b = w.tab();
    const pa = a.db.open();
    const pb = b.db.open();
    await tick(20_000);
    await Promise.all([pa, pb]);
    expect(a.db.status()).toMatchObject({ state: "fail", code: "damaged" });
    expect(b.db.status()).toMatchObject({ state: "fail", code: "damaged" });
  });
});

type Act =
  | { t: "write"; tab: number }
  | { t: "close"; tab: number }
  | { t: "bounce"; tab: number }
  | { t: "freeze"; tab: number }
  | { t: "open"; tab: number }
  | { t: "hide"; tab: number; shown: boolean }
  | { t: "wait"; ms: number };

const act = (tabs: number): fc.Arbitrary<Act> => {
  const tab = fc.nat(tabs - 1);
  return fc.oneof(
    { weight: 5, arbitrary: tab.map((t) => ({ t: "write" as const, tab: t })) },
    { weight: 1, arbitrary: tab.map((t) => ({ t: "close" as const, tab: t })) },
    { weight: 1, arbitrary: tab.map((t) => ({ t: "bounce" as const, tab: t })) },
    { weight: 1, arbitrary: tab.map((t) => ({ t: "freeze" as const, tab: t })) },
    { weight: 2, arbitrary: tab.map((t) => ({ t: "open" as const, tab: t })) },
    { weight: 1, arbitrary: fc.tuple(tab, fc.boolean()).map(([t, shown]) => ({ t: "hide" as const, tab: t, shown })) },
    { weight: 2, arbitrary: fc.integer({ min: 0, max: 600 }).map((ms) => ({ t: "wait" as const, ms })) },
  );
};

describe("writes from several tabs while tabs open, close, freeze and hide", () => {
  it("each write that is answered is in the database once, none is there twice, and every write is answered once all tabs settle", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .integer({ min: 2, max: 3 })
          .chain((n) => fc.tuple(fc.constant(n), fc.boolean(), fc.array(act(n), { minLength: 4, maxLength: 24 }))),
        async ([n, freezes, acts]) => {
          const w = world({ freezes });
          const tabs = Array.from({ length: n }, () => w.tab());
          for (const t of tabs) void t.db.open();
          await tick(2_000);
          let next = 0;
          const writes: { n: number; result: Promise<string> }[] = [];
          for (const a of acts) {
            if (a.t === "wait") await tick(a.ms);
            else if (a.t === "write") {
              const k = next++;
              writes.push({
                n: k,
                result:
                  tabs[a.tab]?.db.rpc.chatAdd(say(k)).then(
                    () => "ok",
                    (e: { code?: string }) => e.code ?? "?",
                  ) ?? Promise.resolve("closed"),
              });
            } else if (a.t === "close") void tabs[a.tab]?.db.close();
            else if (a.t === "bounce") {
              void tabs[a.tab]?.db.close();
              void tabs[a.tab]?.db.open();
            } else if (a.t === "freeze") void tabs[a.tab]?.db.close({ now: true });
            else if (a.t === "open") void tabs[a.tab]?.db.open();
            else tabs[a.tab]?.show(a.shown);
            await tick(5);
          }
          for (const t of tabs) {
            t.show(true);
            void t.db.open();
          }
          await tick(40_000);
          const results = await Promise.all(writes.map((x) => x.result));
          const counts = new Map(
            w.main
              .all<{ uid: string; n: number }>("SELECT uid, count(*) AS n FROM chat_message GROUP BY uid")
              .map((r) => [r.uid, Number(r.n)]),
          );
          expect(w.most()).toBe(1);
          for (const [i, x] of writes.entries()) {
            const c = counts.get(uuid(100 + x.n)) ?? 0;
            expect(c).toBeLessThanOrEqual(1);
            expect(["ok", "closed"]).toContain(results[i]);
            if (results[i] === "ok") expect(c).toBe(1);
          }
          for (const t of tabs) void t.db.close();
          await tick(2_000);
        },
      ),
      { numRuns: 25 },
    );
  }, 120_000);
});
