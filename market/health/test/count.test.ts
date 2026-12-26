import { expect, test } from "vitest";
import {
  ageOf,
  COUNT_HOSTS,
  COUNT_ON_BY_DEFAULT,
  type CounterDeps,
  type CountState,
  countOn,
  createCounter,
  dayOf,
  emptyCount,
  planCount,
  platformOf,
  readCount,
} from "../src/client/count.ts";
import { daysBetween } from "../src/client/day.ts";
import vectors from "./fixtures/count/vectors.json" with { type: "json" };

const at = (date: string, hour = 12) => new Date(`${date}T${String(hour).padStart(2, "0")}:00:00`).getTime();

function rig(o: { live?: boolean; gpc?: boolean; fail?: boolean | (() => boolean) } = {}) {
  const kept = new Map<string, unknown>();
  const sent: { url: string; init: RequestInit | undefined; body: unknown }[] = [];
  let now = at("2026-12-05");
  const fail = typeof o.fail === "function" ? o.fail : () => !!o.fail;
  const counter = createCounter({
    kept: { get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v) },
    net: {
      base: "https://backend.test",
      fetch: async (url, init) => {
        if (fail()) throw new TypeError("offline");
        sent.push({ url: String(url), init, body: JSON.parse(String(init?.body)) });
        return new Response(null, { status: 204 });
      },
    },
    live: o.live ?? true,
    now: () => now,
    gpc: o.gpc ?? false,
    platform: "ios-pwa",
    version: "0.1.45",
  });
  return {
    counter,
    sent,
    kept,
    go: (date: string, hour = 12) => {
      now = at(date, hour);
    },
  };
}

test("a new device checks in once on its first day: new, first this month, age 0, and the six fields only", async () => {
  const r = rig();
  await r.counter.checkIn();
  await r.counter.checkIn();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]?.url).toBe("https://backend.test/h/1/count");
  expect(r.sent[0]?.init).toMatchObject({ method: "POST", credentials: "omit", keepalive: true });
  expect(r.sent[0]?.init?.headers).toEqual({ "Content-Type": "text/plain;charset=UTF-8" });
  expect(r.sent[0]?.body).toEqual({
    items: [{ date: "2026-12-05", new: 1, month: 1, age: "0", platform: "ios-pwa", v: "0.1.45" }],
  });
  expect(Object.keys((r.sent[0]?.body as { items: object[] } | undefined)?.items[0] ?? {}).sort()).toEqual([
    "age",
    "date",
    "month",
    "new",
    "platform",
    "v",
  ]);
  expect((await r.counter.state()).last).toBe(JSON.stringify(r.sent[0]?.body));
});

test("the next day it checks in again, not new and not first this month, aged 1-7; a new month counts once more", async () => {
  const r = rig();
  await r.counter.checkIn();
  r.go("2026-12-06");
  await r.counter.checkIn();
  r.go("2027-01-02");
  await r.counter.checkIn();
  expect(r.sent.map((s) => s.body)).toEqual([
    { items: [{ date: "2026-12-05", new: 1, month: 1, age: "0", platform: "ios-pwa", v: "0.1.45" }] },
    { items: [{ date: "2026-12-06", new: 0, month: 0, age: "1-7", platform: "ios-pwa", v: "0.1.45" }] },
    { items: [{ date: "2027-01-02", new: 0, month: 1, age: "8-30", platform: "ios-pwa", v: "0.1.45" }] },
  ]);
});

test("offline: nothing breaks, the days wait, and coming online sends each waiting day once, oldest first", async () => {
  let offline = true;
  const r = rig({ fail: () => offline });
  await r.counter.checkIn();
  r.go("2026-12-06");
  await r.counter.checkIn();
  r.go("2026-12-07");
  await r.counter.checkIn();
  expect(r.sent).toEqual([]);
  expect((await r.counter.state()).pending).toEqual(["2026-12-05", "2026-12-06", "2026-12-07"]);
  offline = false;
  await r.counter.checkIn();
  expect(r.sent.map((s) => s.body)).toEqual([
    {
      items: [
        { date: "2026-12-05", new: 1, month: 1, age: "0", platform: "ios-pwa", v: "0.1.45" },
        { date: "2026-12-06", new: 0, month: 0, age: "1-7", platform: "ios-pwa", v: "0.1.45" },
        { date: "2026-12-07", new: 0, month: 0, age: "1-7", platform: "ios-pwa", v: "0.1.45" },
      ],
    },
  ]);
  expect((await r.counter.state()).pending).toEqual([]);
  await r.counter.checkIn();
  expect(r.sent).toHaveLength(1);
});

test("days that waited more than 30 days are dropped, not sent", async () => {
  let offline = true;
  const r = rig({ fail: () => offline });
  await r.counter.checkIn();
  r.go("2027-01-06");
  offline = false;
  await r.counter.checkIn();
  expect(r.sent.map((s) => s.body)).toEqual([
    { items: [{ date: "2027-01-06", new: 1, month: 1, age: "0", platform: "ios-pwa", v: "0.1.45" }] },
  ]);
});

test("turned off, it sends nothing and forgets the days waiting; Global Privacy Control means off until the person turns it on", async () => {
  const off = rig({ fail: true });
  await off.counter.checkIn();
  await off.counter.setEnabled(false);
  expect((await off.counter.state()).pending).toEqual([]);
  await off.counter.checkIn();
  expect((await off.counter.state()).pending).toEqual([]);

  const gpc = rig({ gpc: true });
  await gpc.counter.checkIn();
  expect(gpc.sent).toEqual([]);
  await gpc.counter.setEnabled(true);
  await gpc.counter.checkIn();
  expect(gpc.sent).toHaveLength(1);
});

test("not live (preview, local, a store that doesn't last), it sends nothing and keeps nothing", async () => {
  const r = rig({ live: false });
  await r.counter.checkIn();
  expect(r.sent).toEqual([]);
  expect(r.kept.size).toBe(0);
});

test("a server error is silent and the day waits for the next try", async () => {
  const kept = new Map<string, unknown>();
  const deps: CounterDeps = {
    kept: { get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v) },
    net: { base: "https://backend.test", fetch: async () => new Response("no", { status: 503 }) },
    live: true,
    now: () => at("2026-12-05"),
    gpc: false,
    platform: "desktop",
    version: "0.1.45",
  };
  const c = createCounter(deps);
  await expect(c.checkIn()).resolves.toBeUndefined();
  expect((await c.state()).pending).toEqual(["2026-12-05"]);
  expect((await c.state()).first).toBeNull();
});

test("two tabs checking in at once send one count between them", async () => {
  const kept = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  const locks = {
    request<T>(_name: string, fn: () => Promise<T>): Promise<T> {
      const run = chain.then(fn);
      chain = run.catch(() => {});
      return run;
    },
  };
  let n = 0;
  const make = () =>
    createCounter({
      kept: { get: async (k) => structuredClone(kept.get(k)), set: async (k, v) => void kept.set(k, v) },
      net: {
        base: "https://backend.test",
        fetch: async () => {
          n++;
          return new Response(null, { status: 204 });
        },
      },
      live: true,
      locks,
      now: () => at("2026-12-05"),
      gpc: false,
      platform: "desktop",
      version: "0.1.45",
    });
  await Promise.all([make().checkIn(), make().checkIn()]);
  expect(n).toBe(1);
});

test("dates are the device's local day; ages fall in their bands; platforms are coarse", () => {
  expect(dayOf(at("2026-12-05", 0))).toBe("2026-12-05");
  expect(dayOf(at("2026-12-05", 23))).toBe("2026-12-05");
  expect(
    ["2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13", "2027-01-04", "2027-01-05", "2027-03-05", "2027-03-06"].map((d) =>
      ageOf("2026-12-05", d),
    ),
  ).toEqual(["0", "1-7", "1-7", "8-30", "8-30", "31-90", "31-90", "91+"]);
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
  const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
  const android = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";
  expect(platformOf(iphone, false)).toBe("ios-web");
  expect(platformOf(iphone, true)).toBe("ios-pwa");
  expect(platformOf(ipad, false, 5)).toBe("ios-web");
  expect(platformOf(ipad, false, 0)).toBe("desktop");
  expect(platformOf(android, true)).toBe("android-pwa");
  expect(platformOf(android, false)).toBe("android-web");
});

test("what was kept is read defensively: anything malformed becomes the empty state", () => {
  expect(readCount(undefined)).toEqual(emptyCount());
  expect(readCount({ enabled: "yes", first: "5 Dec", reported: ["2026-12-05", 3], pending: null })).toEqual({
    ...emptyCount(),
    reported: ["2026-12-05"],
  });
  expect(countOn(emptyCount(), false)).toBe(COUNT_ON_BY_DEFAULT);
  expect(daysBetween("2026-12-31", "2027-03-01")).toBe(60);
  expect(countOn(emptyCount(), true)).toBe(false);
  expect(countOn({ ...emptyCount(), enabled: true }, true)).toBe(true);
});

test("the shared vectors: each case's state and day plan to exactly its items", () => {
  for (const c of vectors.plan) {
    const s: CountState = { ...emptyCount(), ...(c.state as Partial<CountState>) };
    expect(planCount(s, c.today, "desktop", "0.1.45").items, c.name).toEqual(c.items);
  }
});

test("production and the preview site count; local pages never do", () => {
  expect([...COUNT_HOSTS].sort()).toEqual(["polis.exe.xyz", "www.zuchiangmai.com", "zuchiangmai.com"]);
  expect(COUNT_HOSTS).not.toContain("localhost");
});
