import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { createLink } from "../src/client/lib/health/cloud/link.ts";
import type { ObsRow } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { decode } from "../src/client/lib/health/oura/decode.ts";
import { OURA } from "../src/client/lib/health/oura/provider.ts";
import { freshDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 7, 6);
const HOUR = 3_600_000;
const BASE = "https://api.example.test";
const REDIRECT = "https://app.example.test/health/oura";

const sleep = {
  id: "s-1",
  type: "long_sleep",
  day: "2026-12-06",
  bedtime_start: "2026-12-05T23:00:00+08:00",
  bedtime_end: "2026-12-06T07:00:00+08:00",
  light_sleep_duration: 14_400,
  deep_sleep_duration: 5_400,
  rem_sleep_duration: 7_200,
  awake_time: 1_800,
  total_sleep_duration: 27_000,
  latency: 600,
  efficiency: 90,
  average_heart_rate: 55.5,
  lowest_heart_rate: 48,
  average_hrv: 42,
  average_breath: 14.25,
  readiness: { temperature_deviation: -0.2 },
};

const of = (rows: ObsRow[], metric: string) => rows.filter((r) => r.metric === metric);

describe("Oura decode", () => {
  it("puts a main sleep's summaries at wake time in the sleep's own offset, with seconds turned to milliseconds", () => {
    const rows = decode({ sleeps: [sleep] }, NOW);
    const wake = Date.parse("2026-12-06T07:00:00+08:00");
    expect(of(rows, "x:daily_deep_sleep")).toEqual([
      { metric: "x:daily_deep_sleep", start_ms: wake, tz_min: 480, value: 5_400_000, unit: "ms", detail: { oura: "s-1" } },
    ]);
    expect(of(rows, "x:daily_sleep_avg_hrv")[0]?.value).toBe(42);
    expect(of(rows, "x:daily_sleep_temperature_delta")[0]?.value).toBe(-0.2);
    expect(of(rows, "loinc:103213-5")[0]).toMatchObject({ start_ms: Date.parse("2026-12-05T23:00:00+08:00"), end_ms: wake, value: null });
  });

  it("records a short sleep as a nap, and leaves out rest and deleted periods", () => {
    const nap = {
      ...sleep,
      id: "n-1",
      type: "late_nap",
      bedtime_start: "2026-12-06T13:00:00+08:00",
      bedtime_end: "2026-12-06T13:30:00+08:00",
    };
    const rows = decode({ sleeps: [nap, { ...sleep, id: "r-1", type: "rest" }, { ...sleep, id: "d-1", type: "deleted" }] }, NOW);
    expect(rows.map((r) => [r.metric, r.value])).toEqual([["x:sleep_nap", 1_800_000]]);
  });

  it("anchors the daily sleep score and SpO2 to that day's wake, and drops a day with no main sleep", () => {
    const rows = decode(
      {
        sleeps: [sleep],
        dailySleeps: [
          { id: "ds-1", day: "2026-12-06", score: 81 },
          { id: "ds-2", day: "2026-12-05", score: 70 },
        ],
        spo2: [{ id: "o-1", day: "2026-12-06", spo2_percentage: { average: 97.5 } }],
      },
      NOW,
    );
    const wake = Date.parse("2026-12-06T07:00:00+08:00");
    expect(of(rows, "x:sleep_overall_score").map((r) => [r.start_ms, r.value])).toEqual([[wake, 81]]);
    expect(of(rows, "loinc:59408-5").map((r) => [r.start_ms, r.value])).toEqual([[wake, 97.5]]);
  });

  it("spans a daily activity from 4 a.m. local, cut at now while the day is still running", () => {
    const rows = decode(
      {
        activities: [
          {
            id: "a-1",
            day: "2026-12-07",
            timestamp: "2026-12-07T04:00:00+08:00",
            steps: 5000,
            active_calories: 300,
            total_calories: 2100,
            score: 77,
          },
        ],
      },
      NOW,
    );
    const start = Date.parse("2026-12-07T04:00:00+08:00");
    expect(of(rows, "x:daily_steps")).toEqual([
      { metric: "x:daily_steps", start_ms: start, end_ms: NOW, tz_min: 480, value: 5000, detail: { oura: "a-1" } },
    ]);
    expect(of(rows, "x:daily_calories_total")[0]?.unit).toBe("kcal");
  });

  it("keeps a workout's span and activity, and a profile height only when it is in meters", () => {
    const rows = decode(
      {
        workouts: [
          {
            id: "w-1",
            activity: "cycling",
            start_datetime: "2026-12-06T18:00:00+08:00",
            end_datetime: "2026-12-06T19:00:00+08:00",
            calories: 400,
            distance: 20000,
          },
        ],
        personal: { id: "u", height: 175, weight: 70 },
        tz: 480,
      },
      NOW,
    );
    expect(of(rows, "loinc:55412-1")[0]).toMatchObject({ value: 20000, unit: "m", detail: { oura: "w-1", sport: "cycling" } });
    expect(of(rows, "loinc:8302-2")).toEqual([]);
    expect(of(rows, "loinc:29463-7")[0]?.value).toBe(70);
  });

  it("writes every row it makes against the catalog without a rejection", () => {
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, { now: () => NOW });
    const rows = decode(
      {
        sleeps: [sleep],
        dailySleeps: [{ id: "ds-1", day: "2026-12-06", score: 81 }],
        spo2: [{ id: "o-1", day: "2026-12-06", spo2_percentage: { average: 97.5 } }],
        activities: [
          {
            id: "a-1",
            day: "2026-12-06",
            timestamp: "2026-12-06T04:00:00+08:00",
            steps: 5000,
            active_calories: 300,
            total_calories: 2100,
            score: 77,
          },
        ],
        workouts: [
          {
            id: "w-1",
            activity: "cycling",
            start_datetime: "2026-12-06T18:00:00+08:00",
            end_datetime: "2026-12-06T19:00:00+08:00",
            calories: 400,
            distance: 20000,
          },
        ],
        personal: { id: "u", height: 1.75, weight: 70 },
        tz: 480,
      },
      NOW,
    );
    const r = h.importLink({ connector: "oura", userId: "u-1", rows });
    expect(r).toEqual({ written: rows.length, rejected: {} });
    expect(h.sources().map((s) => s.connector)).toEqual(["oura"]);
  });

  it("refuses a connector outside the list and an id outside the pattern", () => {
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, { now: () => NOW });
    expect(() => h.importLink({ connector: "toString" as "oura", userId: "u-1", rows: [] })).toThrow();
    expect(() => h.importLink({ connector: "oura", userId: "u/1", rows: [] })).toThrow();
  });
});

type Call = { url: string; init: RequestInit };

function rig(
  reply: (c: Call) => Response,
  o: { store?: Map<string, unknown>; lock?: <T>(name: string, fn: () => Promise<T>) => Promise<T> } = {},
) {
  const store = o.store ?? new Map<string, unknown>();
  const calls: Call[] = [];
  const imported: ObsRow[][] = [];
  const now = { t: NOW };
  const link = createLink(OURA, {
    scratch: { get: async (k) => store.get(k), set: async (k, v) => void (v === undefined ? store.delete(k) : store.set(k, v)) },
    box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
    net: {
      base: BASE,
      fetch: (async (url: string, init: RequestInit = {}) => {
        const c = { url, init };
        calls.push(c);
        return reply(c);
      }) as typeof fetch,
    },
    importRows: async (_uid, rows) => {
      imported.push(rows);
      return { written: rows.length };
    },
    redirect: REDIRECT,
    now: () => now.t,
    tz: () => 480,
    ...(o.lock ? { lock: o.lock } : {}),
  });
  return { link, calls, imported, store, now };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const page = (data: unknown[]) => json({ data, next_token: null });
const tokens = (n: number) => json({ access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 86_400, token_type: "bearer" });

const connect = async (link: ReturnType<typeof createLink>) => {
  const url = new URL(await link.begin(" id-1 ", " secret-1 "));
  const state = url.searchParams.get("state") ?? "";
  return { url, done: await link.complete(new URLSearchParams({ code: "c-1", state })) };
};

describe("Oura link", () => {
  it("authorizes with PKCE, trades the code through the relay and keys the account by its Oura id", async () => {
    let n = 0;
    const r = rig((c) => (c.url.endsWith("/h/1/oura/token") ? tokens(++n) : json({ id: "oura-user-1" })));
    const { url, done } = await connect(r.link);
    expect(url.origin + url.pathname).toBe("https://cloud.ouraring.com/oauth/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("client_id")).toBe("id-1");
    expect(done).toEqual({ ok: true });
    const form = new URLSearchParams(String(r.calls[0]?.init.body));
    expect([form.get("grant_type"), form.get("client_secret"), form.get("redirect_uri")]).toEqual([
      "authorization_code",
      "secret-1",
      REDIRECT,
    ]);
    expect(form.get("code_verifier")?.length).toBeGreaterThanOrEqual(43);
    expect(r.calls[1]?.url).toBe(`${BASE}/h/1/oura/v2/usercollection/personal_info`);
    expect(await r.link.status()).toEqual({ state: "connected", lastSync: null });
  });

  it("refuses a return whose state isn't the one it sent", async () => {
    const r = rig(() => tokens(1));
    await r.link.begin("id-1", "secret-1");
    expect(await r.link.complete(new URLSearchParams({ code: "c", state: "other" }))).toEqual({ ok: false, code: "state" });
    expect(r.calls).toEqual([]);
  });

  it("pulls every collection, follows next_token, and refreshes once when the access token is turned away", async () => {
    let n = 0;
    let stale = true;
    const r = rig((c) => {
      if (c.url.endsWith("/h/1/oura/token")) return tokens(++n);
      if (c.url.includes("personal_info")) return json({ id: "oura-user-1", weight: 70 });
      if (c.url.includes("/sleep?") && stale) {
        stale = false;
        return json({ detail: "expired" }, 401);
      }
      if (c.url.includes("/workout?") && !c.url.includes("next_token")) return json({ data: [], next_token: "p2" });
      return page([]);
    });
    await connect(r.link);
    const s = await r.link.sync({ force: true });
    expect(s).toEqual({ ok: true, written: 1 });
    const paths = r.calls.map((c) => new URL(c.url).pathname.replace("/h/1/oura/", ""));
    expect(paths.filter((p) => p === "token")).toHaveLength(2);
    expect(r.calls.some((c) => c.url.includes("next_token=p2"))).toBe(true);
    for (const p of ["sleep", "daily_sleep", "daily_spo2", "daily_activity", "workout"]) expect(paths).toContain(`v2/usercollection/${p}`);
    const sleepQ = new URL(r.calls.find((c) => c.url.includes("/sleep?"))?.url ?? BASE).searchParams;
    expect([sleepQ.get("start_date"), sleepQ.get("end_date")]).toEqual(["2026-11-06", "2026-12-08"]);
    expect(await r.link.status()).toEqual({ state: "connected", lastSync: NOW });
  });

  it("says an account Oura forbids is forbidden, not broken, and skips a sync within the hour", async () => {
    const r = rig((c) =>
      c.url.endsWith("/h/1/oura/token") ? tokens(1) : c.url.includes("personal_info") ? json({ id: "u-1" }) : json({}, 403),
    );
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: false, code: "forbidden" });
    const ok = rig((c) =>
      c.url.endsWith("/h/1/oura/token") ? tokens(1) : c.url.includes("personal_info") ? json({ id: "u-1" }) : page([]),
    );
    await connect(ok.link);
    await ok.link.sync({ force: true });
    ok.now.t = NOW + HOUR - 1;
    expect(await ok.link.sync()).toEqual({ ok: true, skipped: true });
  });

  it("asks to connect again when the refresh token is refused, and forgets everything on disconnect", async () => {
    let n = 0;
    const r = rig((c) =>
      c.url.endsWith("/h/1/oura/token")
        ? ++n === 1
          ? tokens(1)
          : json({ error: "invalid_grant" }, 400)
        : c.url.includes("personal_info")
          ? json({ id: "u-1" })
          : json({}, 401),
    );
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: false, code: "reauth" });
    expect(await r.link.status()).toMatchObject({ state: "reauth" });
    await r.link.disconnect();
    expect(await r.link.status()).toEqual({ state: "none" });
    expect(r.store.size).toBe(0);
  });

  it("still syncs when a scope was withheld: SpO2 turned away costs only the SpO2", async () => {
    let n = 0;
    const r = rig((c) => {
      if (c.url.endsWith("/h/1/oura/token")) return tokens(++n);
      if (c.url.includes("personal_info")) return json({ id: "u-1" });
      if (c.url.includes("daily_spo2")) return json({ detail: "scope" }, n > 1 ? 401 : 403);
      return page([]);
    });
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: true, written: 0 });
    r.now.t = NOW + 2 * 86_400_000;
    expect(await r.link.sync({ force: true })).toEqual({ ok: true, written: 0 });
    expect(r.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2);
  });

  it("takes the tokens another tab already rotated instead of asking to connect again", async () => {
    let n = 0;
    const r = rig((c) =>
      c.url.endsWith("/h/1/oura/token")
        ? ++n === 1
          ? tokens(1)
          : json({ error: "invalid_grant" }, 400)
        : c.url.includes("personal_info")
          ? json({ id: "u-1" })
          : page([]),
    );
    await connect(r.link);
    const key = [...r.store.keys()][0] as string;
    const old = r.store.get(key);
    r.store.set(key, JSON.stringify({ ...JSON.parse(String(old)), access: "a9", refresh: "r9", expires: NOW + 3 * 86_400_000 }));
    const get = r.store.get.bind(r.store);
    let first = true;
    r.store.get = (k: string) => {
      if (!first || k !== key) return get(k);
      first = false;
      return old;
    };
    r.now.t = NOW + 2 * 86_400_000;
    expect(await r.link.sync({ force: true })).toEqual({ ok: true, written: 0 });
    expect(await r.link.status()).toMatchObject({ state: "connected" });
  });

  it("tells the relay's own refusal from Oura's: a relay 403 is not a membership problem", async () => {
    const relay = (status: number) => new Response(JSON.stringify({ err: "auth" }), { status, headers: { "x-zu-relay": "1" } });
    const r = rig((c) =>
      c.url.endsWith("/h/1/oura/token") ? tokens(1) : c.url.includes("personal_info") ? json({ id: "u-1" }) : relay(403),
    );
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: false, code: "server" });
    const busy = rig((c) =>
      c.url.endsWith("/h/1/oura/token") ? tokens(1) : c.url.includes("personal_info") ? json({ id: "u-1" }) : relay(429),
    );
    await connect(busy.link);
    expect(await busy.link.sync({ force: true })).toEqual({ ok: false, code: "slow" });
  });
});

describe("Oura link in two tabs", () => {
  it("trades a refresh token once when both tabs sync at the same moment, so the token that was spent is not sent again", async () => {
    let n = 0;
    const spent = new Set<string>();
    const refreshes: string[] = [];
    const reply = (c: Call) => {
      if (c.url.endsWith("/h/1/oura/token")) {
        const form = new URLSearchParams(String(c.init.body));
        if (form.get("grant_type") === "refresh_token") {
          const r = form.get("refresh_token") ?? "";
          refreshes.push(r);
          if (spent.has(r)) return json({ error: "invalid_grant" }, 400);
          spent.add(r);
        }
        return tokens(++n);
      }
      if (c.url.includes("personal_info")) return json({ id: "u-1" });
      return page([]);
    };
    let chain: Promise<unknown> = Promise.resolve();
    const names: string[] = [];
    const lock = <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      names.push(name);
      const run = chain.then(fn);
      chain = run.catch(() => {});
      return run;
    };
    const store = new Map<string, unknown>();
    const a = rig(reply, { store, lock });
    const b = rig(reply, { store, lock });
    await connect(a.link);
    a.now.t = b.now.t = NOW + 2 * 86_400_000;
    const [ra, rb] = await Promise.all([a.link.sync({ force: true }), b.link.sync({ force: true })]);
    expect(ra).toMatchObject({ ok: true });
    expect(rb).toMatchObject({ ok: true });
    expect(refreshes).toEqual(["r1"]);
    expect(new Set(names)).toEqual(new Set(["health:oauth:oura"]));
    expect(await b.link.status()).toMatchObject({ state: "connected" });
  });
});
