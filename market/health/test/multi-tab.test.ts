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

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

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
  it("hands the database to the tab in use when the one holding it is hidden and the browser would keep it awake", async () => {
    const w = world({ freezes: true });
    const a = w.tab();
    const b = w.tab();
    const opened = [a.db.open()];
    await tick(3_000);
    opened.push(b.db.open());
    await tick(3_000);
    await Promise.all(opened);
    expect(a.db.leading()).toBe(true);
    b.show(false);
    a.show(false);
    b.show(true);
    await tick(5_000);
    expect(b.db.leading()).toBe(true);
    const counts = b.db.rpc.counts();
    await tick(1_000);
    await expect(counts).resolves.toBeTruthy();
  });

  it("answers a new tab when the hidden one holding the database is busy, then hands it over", async () => {
    const w = world({ freezes: true });
    const a = w.tab();
    const b = w.tab();
    const opened = a.db.open();
    await tick(3_000);
    await opened;
    const unpin = a.db.pin();
    a.show(false);
    b.show(true);
    const second = b.db.open();
    await tick(3_000);
    await second;
    expect(b.db.status()).toMatchObject({ state: "ready" });
    expect(a.db.leading()).toBe(true);
    unpin();
    await tick(5_000);
    expect(b.db.leading()).toBe(true);
  });

  it("tells the tab that holds the database about what another tab kept outside it", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    const wrote = vi.fn();
    a.db.onWritten(wrote);
    b.db.keptOutside();
    await tick(50);
    expect(wrote).toHaveBeenCalledTimes(1);
    a.db.keptOutside();
    await tick(50);
    expect(wrote).toHaveBeenCalledTimes(2);
  });

  it("tells the tab that holds the database about writes from any tab, and not about reads", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    const opened = [a.db.open()];
    await tick(3_000);
    opened.push(b.db.open());
    await tick(3_000);
    await Promise.all(opened);
    const wrote = vi.fn();
    a.db.onWritten(wrote);
    const read = b.db.rpc.counts();
    await tick(500);
    await read;
    expect(wrote).not.toHaveBeenCalled();
    const dump = a.db.rpc.libMine({ cap: 1 });
    await tick(500);
    await dump;
    expect(wrote).not.toHaveBeenCalled();
    const set = b.db.rpc.setSettings({ values: { "sleep.goal.min": 420 } });
    await tick(500);
    await set;
    expect(wrote).toHaveBeenCalledTimes(1);
  });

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
    const before = b.db.revision();
    const wrote = b.db.rpc.enterManual(weight(70));
    await tick(10);
    await wrote;
    expect(b.db.revision()).toBe(before + 1);
    await tick(400);
    expect(b.db.revision()).toBe(before + 1);
    expect(seenA).toBe(1);
    expect(seenB).toBe(1);
    const rows = b.db.rpc.latest();
    await tick(10);
    expect((await rows).some((r) => r.code === "loinc:29463-7")).toBe(true);
    await a.db.rpc.enterManual(weight(71, 2 * HOUR));
    await tick(2_100);
    expect([seenA, seenB]).toEqual([2, 2]);
    a.db.keptOutside();
    await tick(2_100);
    expect([seenA, seenB]).toEqual([3, 3]);
  });

  it("says what kind of thing changed, and stays quiet about its own chat and seen marks", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    const told: Record<"a" | "b", string[]> = { a: [], b: [] };
    a.db.onChanged((x) => told.a.push([...x].sort().join("+")));
    b.db.onChanged((x) => told.b.push([...x].sort().join("+")));
    const before = a.db.revision();
    await a.db.rpc.chatAdd(say(1));
    await tick(2_100);
    expect(told).toEqual({ a: [], b: ["chat"] });
    await a.db.rpc.setSettings({ values: { "stamp.seca": 1 } } as never);
    await tick(2_100);
    expect(told).toEqual({ a: [], b: ["chat", "data"] });
    expect(a.db.revision()).toBe(before);
  });

  it("tells about a long run of writes now and then, not once for each and not only at the end", async () => {
    const w = world();
    const a = w.tab();
    await ready(a.db.open());
    let told = 0;
    a.db.onChanged(() => told++);
    for (let i = 0; i < 20; i++) {
      await a.db.rpc.enterManual(weight(70 + i / 10, (i + 1) * HOUR));
      await tick(500);
    }
    await tick(2_100);
    expect(told).toBeGreaterThan(3);
    expect(told).toBeLessThan(8);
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
    expect(a.db.status().state).toBe("opening");
    void a.db.close();
    void a.db.open();
    await tick(0);
    expect(a.db.status().state).toBe("opening");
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
    expect(b.db.leading()).toBe(true);
    expect(b.spawned()).toBe(3);
    expect((await read).observations).toBe(0);
  });

  it("a tab taking over gives up after one series of retries when the database never opens, and tells the other tabs", async () => {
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
    await tick(20_000);
    expect(b.db.status()).toMatchObject({ state: "fail", code: "open" });
    expect(await read).toBe("closed");
    expect(b.spawned()).toBeLessThanOrEqual(7);
  });

  it("shows a failure at once when the database worker cannot even start, instead of retrying it", async () => {
    const w = world({ crash: true });
    const a = w.tab();
    const b = w.tab();
    const opened = a.db.open();
    await tick(1_000);
    expect(await opened).toMatchObject({ state: "fail", code: "crash" });
    expect(a.spawned()).toBe(1);
    const other = b.db.open();
    await tick(2_000);
    expect(await other).toMatchObject({ state: "fail" });
    expect(b.spawned()).toBeLessThanOrEqual(1);
  });

  it("a tab that opens, closes and opens again in one go ends up holding the database it locked, and a new tab can still read", async () => {
    const w = world();
    const a = w.tab();
    void a.db.open();
    void a.db.close();
    void a.db.open();
    await tick(10_000);
    expect(a.db.leading()).toBe(true);
    const read = a.db.rpc.counts();
    await tick(1_000);
    expect((await read).observations).toBe(0);
    const b = w.tab();
    await ready(b.db.open());
    const other = b.db.rpc.counts();
    await tick(1_000);
    expect((await other).observations).toBe(0);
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
  it("opens on its own when it starts hidden and no other tab is open, without saying another tab has it", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    a.show(false);
    const opened = a.db.open();
    await tick(3_000);
    expect(await opened).toMatchObject({ state: "ready" });
    expect(a.spawned()).toBe(1);
    a.show(true);
    const read = a.db.rpc.counts();
    await tick(1_000);
    expect((await read).observations).toBe(0);
  });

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
    expect(a.spawned()).toBe(1);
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

describe("a tab whose holder stops answering", () => {
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: { code?: string }) => e.code,
    );

  it("stops waiting on a read, says the other tab is working, then that it isn't responding, and takes over once it is closed", async () => {
    const w = world();
    w.hang("counts");
    const a = w.tab();
    await ready(a.db.open());
    w.hang(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    const read = code(b.db.rpc.counts());
    await tick(19_000);
    expect(b.db.stuck()).toBe(null);
    await tick(2_000);
    expect(await read).toBe("busy");
    expect(b.db.stuck()).toBe("waiting");
    expect(b.db.status()).toMatchObject({ state: "fail", code: "busy" });
    expect(await code(b.db.rpc.latest())).toBe("busy");
    expect(await b.db.open()).toMatchObject({ state: "fail", code: "busy" });
    await tick(10_000);
    expect(b.db.status()).toMatchObject({ state: "fail", code: "busy" });
    await tick(60_000);
    expect(b.db.stuck()).toBe("silent");
    await a.db.close({ now: true });
    await tick(5_000);
    expect(b.db.leading()).toBe(true);
    expect(b.db.stuck()).toBe(null);
    expect(b.db.status()).toMatchObject({ state: "ready" });
    const again = b.db.rpc.counts();
    await tick(100);
    expect((await again).observations).toBe(0);
  });

  it("keeps a write that was waiting and saves it once after taking over", async () => {
    const w = world();
    w.hang("counts");
    const a = w.tab();
    await ready(a.db.open());
    w.hang(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    const read = code(b.db.rpc.counts());
    await tick(21_000);
    expect(await read).toBe("busy");
    const wrote = b.db.rpc.enterManual(weight(70));
    await tick(1_000);
    await a.db.close({ now: true });
    await tick(5_000);
    await wrote;
    expect(w.main.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0]?.n).toBe(1);
  });

  it("goes back to ready when the holder answers again after the tab gave up waiting", async () => {
    const w = world();
    w.slow({ op: "counts", ms: 30_000 });
    const a = w.tab();
    await ready(a.db.open());
    w.slow(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    const read = code(b.db.rpc.counts());
    await tick(21_000);
    expect(await read).toBe("busy");
    expect(b.db.stuck()).toBe("waiting");
    await tick(10_000);
    expect(b.db.stuck()).toBe(null);
    expect(b.db.status()).toMatchObject({ state: "ready" });
    expect(a.db.leading() !== b.db.leading()).toBe(true);
    const again = b.db.rpc.latest();
    await tick(3_000);
    expect(Array.isArray(await again)).toBe(true);
  });

  it("two stuck tabs take over with one opening once the holder closes, and a slow opening is not taken back and forth", async () => {
    const w = world();
    w.hang("counts");
    const a = w.tab();
    await ready(a.db.open());
    w.hang(undefined);
    const b = w.tab();
    const c = w.tab();
    await ready(b.db.open());
    await ready(c.db.open());
    a.freeze();
    void code(b.db.rpc.counts());
    void code(c.db.rpc.counts());
    await tick(21_000);
    expect(b.db.stuck()).toBe("waiting");
    expect(c.db.stuck()).toBe("waiting");
    w.slowOpens(25_000);
    await a.db.close({ now: true });
    const reads = setInterval(() => {
      for (const t of [b, c]) if (!t.db.leading() && t.db.status().state === "ready") void code(t.db.rpc.counts());
    }, 1_000);
    await tick(120_000);
    clearInterval(reads);
    expect(b.spawned() + c.spawned()).toBe(1);
    expect(b.db.leading() || c.db.leading()).toBe(true);
    expect(b.db.stuck()).toBe(null);
    expect(c.db.stuck()).toBe(null);
  });

  it("the holder runs a request sent again only once", async () => {
    const w = world();
    w.slow({ op: "enterManual", ms: 8_000 });
    const a = w.tab();
    await ready(a.db.open());
    w.slow(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    const wrote = b.db.rpc.enterManual(weight(70));
    await tick(1_000);
    const d = w.tab();
    void d.db.open();
    await tick(10_000);
    await wrote;
    expect(w.main.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0]?.n).toBe(1);
  });

  it("a freeze that lets one late tick through does not count as being stuck", async () => {
    const w = world();
    w.slow({ op: "counts", ms: 3_000 });
    const a = w.tab();
    await ready(a.db.open());
    w.slow(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    const read = b.db.rpc.counts();
    vi.setSystemTime(Date.now() + 60_000);
    await tick(4_000);
    expect((await read).observations).toBe(0);
    expect(b.db.stuck()).toBe(null);
  });

  it("a heavy job still gives up with busy after its own wait while the tab is taking over", async () => {
    const w = world();
    w.hang("counts");
    const a = w.tab();
    await ready(a.db.open());
    w.hang(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    void code(b.db.rpc.counts());
    const hold = a.db.pin();
    await tick(21_000);
    expect(b.db.stuck()).toBe("waiting");
    const heavy = code(b.db.rpc.libMine({ cap: 1 }));
    await tick(31_000);
    expect(await heavy).toBe("busy");
    hold();
  });

  it("is reset by closing and opening again", async () => {
    const w = world();
    w.hang("counts");
    const a = w.tab();
    await ready(a.db.open());
    w.hang(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    void code(b.db.rpc.counts());
    await tick(21_000);
    expect(b.db.stuck()).toBe("waiting");
    await b.db.close();
    expect(b.db.stuck()).toBe(null);
    await a.db.close({ now: true });
    await ready(b.db.open());
    expect(b.db.leading()).toBe(true);
  });

  it("a tab whose holder never finishes opening stops waiting on its reads", async () => {
    const w = world();
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    await ready(b.db.open());
    w.stallOpens(true);
    b.show(false);
    await tick(100);
    await a.db.close({ now: true });
    const c = w.tab();
    void c.db.open();
    await tick(500);
    b.show(true);
    const read = code(b.db.rpc.counts());
    await tick(25_000);
    expect(await read).toBe("busy");
  });
});

describe("a tab whose own database stops answering", () => {
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: { code?: string }) => e.code,
    );

  it("tries again when the database never finishes opening on coming back to the page, and then answers", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    w.stallOpens(true);
    a.show(true);
    const page = code(a.db.rpc.sleepPage({ today: "2026-05-02", age: 40, days: 30 }));
    await tick(5_000);
    w.stallOpens(false);
    await tick(12_000);
    expect(await page).toBe("ok");
    expect(a.db.leading()).toBe(true);
    expect(w.most()).toBe(1);
  });

  it("says so within half a minute when it still doesn't open, answers what was waiting with an error, and opens on asking again", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    w.stallOpens(true);
    a.show(true);
    const read = code(a.db.rpc.counts());
    const copy = code(a.db.rpc.exportPlain());
    await tick(30_000);
    expect(await read).toBe("closed");
    expect(await copy).toBe("closed");
    expect(a.db.status()).toMatchObject({ state: "fail", code: "open" });
    w.stallOpens(false);
    expect(await ready(a.db.open())).toMatchObject({ state: "ready" });
    expect(await ready(code(a.db.rpc.counts()))).toBe("ok");
  });

  it("does not count the time the page is hidden", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    w.stallOpens(true);
    const wrote = code(a.db.rpc.chatAdd(say(1)));
    await tick(120_000);
    expect(a.spawned()).toBe(1);
    expect(a.db.status()).toMatchObject({ state: "ready" });
    w.stallOpens(false);
    a.show(true);
    await tick(15_000);
    expect(await wrote).toBe("ok");
    expect(a.spawned()).toBe(2);
  });

  it("lets the database go when it can't be opened in the background, so the page in use is not kept waiting", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    w.stallOpens(true);
    const wrote = code(a.db.rpc.chatAdd(say(1)));
    await tick(1_000);
    expect(w.locks.holder("health:device")).toBe(true);
    const b = w.tab();
    void b.db.open();
    await tick(500);
    w.stallOpens(false);
    await tick(14_000);
    expect(b.db.leading()).toBe(true);
    expect(await ready(code(b.db.rpc.counts()))).toBe("ok");
    expect(await wrote).toBe("ok");
    expect(w.most()).toBe(1);
  });

  it("a hidden page does not take the database just to read, and reads when it is shown again", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    a.show(false);
    await tick(2_000);
    const read = code(a.db.rpc.counts());
    await tick(60_000);
    expect(w.locks.holder("health:device")).toBe(false);
    expect(a.db.status()).toMatchObject({ state: "ready" });
    a.show(true);
    expect(await ready(read)).toBe("ok");
  });

  it("keeps one worker for the page however often it is hidden and shown, and ends it when the page lets go", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    const b = w.tab();
    await ready(a.db.open());
    for (let i = 0; i < 5; i++) {
      a.show(false);
      await tick(1_500);
      expect(w.locks.holder("health:device")).toBe(false);
      a.show(true);
      expect(await ready(code(a.db.rpc.counts()))).toBe("ok");
    }
    expect(a.spawned()).toBe(1);
    a.show(false);
    await ready(b.db.open());
    expect(b.db.leading()).toBe(true);
    expect(w.most()).toBe(1);
    await a.db.close();
    await b.db.close();
    expect(w.live()).toBe(0);
  });

  it("opens the database again when a read is never answered, and does the read then", async () => {
    const w = world();
    const a = w.tab();
    w.hang("counts");
    await ready(a.db.open());
    const read = code(a.db.rpc.counts());
    const other = code(a.db.rpc.latest());
    await tick(10_000);
    w.hang(undefined);
    await tick(15_000);
    expect(await read).toBe("ok");
    expect(await other).toBe("ok");
    expect(a.spawned()).toBe(2);
  });

  it("opens the database again when a read sent from another tab is never answered", async () => {
    const w = world();
    const a = w.tab();
    w.hang("counts");
    await ready(a.db.open());
    w.hang(undefined);
    const b = w.tab();
    await ready(b.db.open());
    const reads = code(b.db.rpc.counts());
    await tick(30_000);
    expect(["ok", "busy"]).toContain(await reads);
    expect(b.db.stuck()).toBe(null);
    expect(await ready(code(b.db.rpc.counts()))).toBe("ok");
  });

  it("answers with an error, not a wait without end, when the same request hangs again", async () => {
    const w = world();
    const a = w.tab();
    w.hang("counts");
    await ready(a.db.open());
    const read = code(a.db.rpc.counts());
    await tick(45_000);
    expect(await read).toBe("crash");
    expect(await ready(code(a.db.rpc.latest()))).toBe("ok");
  });

  it("saves a write once when the answer never came and it was sent again", async () => {
    const w = world();
    const a = w.tab();
    w.hang("chatAdd");
    await ready(a.db.open());
    const wrote = code(a.db.rpc.chatAdd(say(1)));
    await tick(30_000);
    w.hang(undefined);
    await tick(35_000);
    expect(await wrote).toBe("ok");
    expect(Number(w.main.all<{ n: number }>("SELECT count(*) AS n FROM chat_message")[0]?.n)).toBe(1);
  });

  it("gives the database up when it hangs in a tab in the background and the tab in use asks for it", async () => {
    const w = world();
    const a = w.tab();
    w.hang("counts");
    await ready(a.db.open());
    w.hang(undefined);
    const b = w.tab();
    await ready(b.db.open());
    a.show(false);
    void code(b.db.rpc.counts());
    await tick(30_000);
    expect(b.db.leading()).toBe(true);
    expect(b.db.stuck()).toBe(null);
    expect(b.db.status()).toMatchObject({ state: "ready" });
    expect(await ready(code(b.db.rpc.counts()))).toBe("ok");
    expect(w.most()).toBe(1);
  });

  it("stops waiting for the key when another tab never lets its lock go, and opens on asking again", async () => {
    const w = world();
    let free = () => {};
    vi.stubGlobal("navigator", {
      locks: { request: (_: string, a: unknown, b?: unknown) => w.locks.request("key", {}, (b ?? a) as () => Promise<void>) },
    });
    void w.locks.request("key", {}, () => new Promise<void>((done) => (free = done)));
    const a = w.tab();
    void a.db.open();
    await tick(70_000);
    expect(a.db.status()).toMatchObject({ state: "fail", code: "open" });
    free();
    expect(await ready(a.db.open())).toMatchObject({ state: "ready" });
    vi.unstubAllGlobals();
  });

  it("gives a save back when the tab holding the database is frozen for minutes", async () => {
    const w = world();
    const a = w.tab();
    w.hang("chatAdd");
    await ready(a.db.open());
    const b = w.tab();
    await ready(b.db.open());
    a.freeze();
    const wrote = code(b.db.rpc.chatAdd(say(1)));
    await tick(190_000);
    expect(await Promise.race([wrote, Promise.resolve("still waiting")])).toBe("busy");
  });

  it("a save given back as busy still shows up once it is made", async () => {
    const w = world();
    const a = w.tab();
    w.slow({ op: "chatAdd", ms: 200_000 });
    await ready(a.db.open());
    const b = w.tab();
    await ready(b.db.open());
    let changed = 0;
    b.db.onChanged(() => changed++);
    a.freeze();
    const wrote = code(b.db.rpc.chatAdd(say(1)));
    await tick(190_000);
    expect(await Promise.race([wrote, Promise.resolve("still waiting")])).toBe("busy");
    expect(changed).toBe(0);
    await tick(15_000);
    expect(changed).toBe(1);
  });

  it("stops an import that has said nothing for a quarter of an hour", async () => {
    const w = world();
    const a = w.tab();
    w.hang("mergeBackup");
    await ready(a.db.open());
    const got = code(a.db.rpc.mergeBackup({ bytes: new Uint8Array(1) }));
    await tick(890_000);
    expect(a.spawned()).toBe(1);
    await tick(20_000);
    expect(await Promise.race([got, Promise.resolve("still waiting")])).toBe("closed");
  });

  it("lets an export that is still working take minutes", async () => {
    const w = world();
    const a = w.tab();
    w.slow({ op: "syncExport", ms: 110_000 });
    await ready(a.db.open());
    const out = code(a.db.rpc.syncExport({ job: { kind: "subset", uids: [], corrections: false, blobs: [] }, batchRows: 1 }));
    await tick(109_000);
    expect(a.spawned()).toBe(1);
    await tick(2_000);
    expect(await out).not.toBe("closed");
    expect(a.spawned()).toBe(1);
  });

  it("stops an export that never comes back, and leaves a long import alone", async () => {
    const w = world();
    const a = w.tab();
    w.hang("exportPlain");
    await ready(a.db.open());
    const copy = code(a.db.rpc.exportPlain());
    await tick(65_000);
    expect(await copy).toBe("closed");
    const b = world();
    const c = b.tab();
    b.hang("mergeBackup");
    await ready(c.db.open());
    let over = false;
    void code(c.db.rpc.mergeBackup({ bytes: new Uint8Array(1) })).then(() => {
      over = true;
    });
    await tick(300_000);
    expect(over).toBe(false);
    expect(c.spawned()).toBe(1);
  });
});

describe("tabs on different versions", () => {
  it("a newer tab takes the database from an older one it can see", async () => {
    const w = world();
    const a = w.tab();
    await ready(a.db.open());
    const b = w.tab({ version: "0.1.48" });
    await ready(b.db.open());
    await tick(3_000);
    expect(b.db.leading()).toBe(true);
    expect(a.db.leading()).toBe(false);
    const read = a.db.rpc.counts();
    await tick(100);
    expect((await read).observations).toBe(0);
  });

  it("tabs on the same version, or an older tab beside a newer holder, leave the holder alone", async () => {
    const w = world();
    const a = w.tab({ version: "0.1.48" });
    await ready(a.db.open());
    const b = w.tab({ version: "0.1.48" });
    const c = w.tab({ version: "0.1.9" });
    const d = w.tab({ version: "nightly" });
    await ready(b.db.open());
    await ready(c.db.open());
    await ready(d.db.open());
    await tick(10_000);
    expect(a.db.leading()).toBe(true);
  });

  it("a newer tab that is hidden before it takes over leaves the older holder alone until it is shown", async () => {
    const w = world();
    const a = w.tab();
    await ready(a.db.open());
    const b = w.tab({ version: "0.1.48" });
    b.show(false);
    await ready(b.db.open());
    await tick(10_000);
    expect(a.db.leading()).toBe(true);
    b.show(true);
    await tick(3_000);
    expect(b.db.leading()).toBe(true);
  });

  it("a hidden newer tab does not take the database back and forth in browsers that never freeze a page", async () => {
    const w = world({ freezes: false });
    const a = w.tab();
    await ready(a.db.open());
    const b = w.tab({ version: "0.1.48" });
    await ready(b.db.open());
    await tick(3_000);
    expect(b.db.leading()).toBe(true);
    b.show(false);
    await tick(3_000);
    let moves = 0;
    let was = a.db.leading();
    for (let i = 0; i < 20; i++) {
      await tick(1_000);
      if (a.db.leading() !== was) moves++;
      was = a.db.leading();
    }
    expect(moves).toBe(0);
    expect(a.db.leading()).toBe(true);
  });
});
