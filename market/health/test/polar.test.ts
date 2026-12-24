import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { createLink } from "../src/client/lib/health/cloud/link.ts";
import type { ObsRow } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { decode, isoDuration } from "../src/client/lib/health/polar/decode.ts";
import { POLAR } from "../src/client/lib/health/polar/provider.ts";
import { freshDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 7, 6);
const BASE = "https://api.example.test";
const of = (rows: ObsRow[], metric: string) => rows.filter((r) => r.metric === metric);

const night = {
  date: "2026-12-06",
  sleep_start_time: "2026-12-05T23:30:00+02:00",
  sleep_end_time: "2026-12-06T07:00:00+02:00",
  light_sleep: 14_000,
  deep_sleep: 5_000,
  rem_sleep: 6_000,
  total_interruption_duration: 1_200,
  sleep_cycles: 5,
  sleep_score: 78,
};
const recharge = { date: "2026-12-06", heart_rate_avg: 52, heart_rate_variability_avg: 45, breathing_rate_avg: 13.5 };
const activity = {
  start_time: "2026-12-06T00:00:00",
  end_time: "2026-12-06T23:59:59",
  steps: 9000,
  calories: 2400,
  active_calories: 600,
  distance_from_steps: 7000.5,
  daily_activity: 89.1,
};
const exercise = {
  id: "2AC312F",
  start_time: "2026-12-06T18:00:00",
  start_time_utc_offset: 120,
  duration: "PT1H2M30S",
  calories: 500,
  distance: 10000,
  sport: "RUNNING",
  heart_rate: { average: 140, maximum: 170 },
};

describe("Polar decode", () => {
  it("puts a night at wake time with seconds turned to milliseconds, and its span as time asleep", () => {
    const rows = decode({ sleeps: [night] });
    const wake = Date.parse("2026-12-06T07:00:00+02:00");
    expect(of(rows, "x:daily_deep_sleep")[0]).toMatchObject({ start_ms: wake, tz_min: 120, value: 5_000_000, unit: "ms" });
    expect(of(rows, "x:daily_awake_time")[0]?.value).toBe(1_200_000);
    expect(of(rows, "loinc:93832-4")[0]).toMatchObject({ start_ms: Date.parse("2026-12-05T23:30:00+02:00"), end_ms: wake, value: null });
  });

  it("hangs Nightly Recharge on that night's wake, and drops one with no night", () => {
    const rows = decode({ sleeps: [night], recharges: [recharge, { ...recharge, date: "2026-12-01" }] });
    expect(of(rows, "x:daily_sleep_avg_hrv").map((r) => [r.start_ms, r.value])).toEqual([[Date.parse("2026-12-06T07:00:00+02:00"), 45]]);
  });

  it("anchors a day's activity at that local midnight, ending at now for today, so a moving start time can't add a second row", () => {
    const midnight = Date.UTC(2026, 11, 7) - 120 * 60_000;
    const early = decode(
      { activities: [{ ...activity, start_time: "2026-12-07T06:10:00", end_time: "2026-12-07T23:59:59", steps: 100 }], tz: 120 },
      NOW,
    );
    const later = decode(
      { activities: [{ ...activity, start_time: "2026-12-07T05:00:00", end_time: "2026-12-07T23:59:59", steps: 300 }], tz: 120 },
      NOW,
    );
    expect(of(early, "x:daily_steps")[0]).toMatchObject({ start_ms: midnight, end_ms: NOW, tz_min: 120 });
    expect(of(later, "x:daily_steps")[0]?.start_ms).toBe(midnight);
  });

  it("places an exercise by its local start and UTC offset, for its ISO 8601 duration", () => {
    const rows = decode({ exercises: [exercise] });
    const start = Date.UTC(2026, 11, 6, 16);
    expect(of(rows, "loinc:41981-2")[0]).toMatchObject({
      start_ms: start,
      end_ms: start + 3_750_000,
      tz_min: 120,
      value: 500,
      detail: { polar: "2AC312F", sport: "RUNNING" },
    });
    expect(of(rows, "x:heart_rate_max")[0]?.value).toBe(170);
    expect(isoDuration("PT45S")).toBe(45_000);
    expect(isoDuration("P1D")).toBeNull();
  });

  it("writes every row it makes against the catalog without a rejection", () => {
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, { now: () => NOW });
    const rows = decode({ sleeps: [night], recharges: [recharge], activities: [activity], exercises: [exercise], tz: 120 });
    expect(h.importLink({ connector: "polar", userId: "2278512", rows })).toEqual({ written: rows.length, rejected: {} });
  });
});

type Call = { url: string; init: RequestInit };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

function rig(reply: (c: Call) => Response) {
  const store = new Map<string, unknown>();
  const calls: Call[] = [];
  const link = createLink(POLAR, {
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
    importRows: async (_uid, rows) => ({ written: rows.length }),
    redirect: "https://app.example.test/health/polar",
    now: () => NOW,
    tz: () => 120,
  });
  return { link, calls };
}
const token = () => json({ access_token: "a1", token_type: "bearer", x_user_id: 2278512 });
const connect = async (link: ReturnType<typeof createLink>) => {
  const url = new URL(await link.begin("id-1", "secret-1"));
  return { url, done: await link.complete(new URLSearchParams({ code: "c-1", state: url.searchParams.get("state") ?? "" })) };
};
const path = (c: Call) => c.url.replace(`${BASE}/h/1/polar/`, "");

describe("Polar link", () => {
  it("trades the code with Basic credentials, then registers the user once as a random member", async () => {
    const r = rig((c) => (c.url.endsWith("/token") ? token() : json({}, 409)));
    const { url, done } = await connect(r.link);
    expect(url.origin + url.pathname).toBe("https://flow.polar.com/oauth2/authorization");
    expect(done).toEqual({ ok: true });
    const [t, reg] = r.calls;
    expect(new Headers(t?.init.headers).get("authorization")).toBe(`Basic ${btoa("id-1:secret-1")}`);
    const f = new URLSearchParams(String(t?.init.body));
    expect([f.get("grant_type"), f.has("client_secret"), f.has("client_id")]).toEqual(["authorization_code", false, false]);
    expect([path(reg as Call), reg?.init.method, new Headers(reg?.init.headers).get("content-type")]).toEqual([
      "v3/users",
      "POST",
      "application/json",
    ]);
    expect(Object.keys(JSON.parse(String(reg?.init.body)))).toEqual(["member-id"]);
    expect(JSON.parse(String(reg?.init.body))["member-id"]).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(await r.link.status()).toEqual({ state: "connected", lastSync: null });
  });

  it("refuses to connect when Polar won't register a user who hasn't accepted its consents", async () => {
    const r = rig((c) => (c.url.endsWith("/token") ? token() : json({}, 403)));
    expect((await connect(r.link)).done).toEqual({ ok: false, code: "forbidden" });
    expect(await r.link.status()).toEqual({ state: "none", clientId: "id-1" });
  });

  it("pulls sleep, recharge, activity and exercises, taking 204 as nothing new, with from before to", async () => {
    const r = rig((c) => {
      if (c.url.endsWith("/token")) return token();
      if (path(c) === "v3/users") return json({ "polar-user-id": 2278512 });
      if (path(c) === "v3/users/sleep") return json({ nights: [night] });
      if (path(c) === "v3/users/nightly-recharge") return new Response(null, { status: 204 });
      if (path(c).startsWith("v3/users/activities")) return json([activity]);
      return json([exercise]);
    });
    await connect(r.link);
    const s = await r.link.sync({ force: true });
    expect(s.ok && "written" in s && s.written).toBeGreaterThan(0);
    const act = r.calls.find((c) => path(c).startsWith("v3/users/activities"));
    expect(act?.url.split("?")[1]).toBe("from=2026-11-10&to=2026-12-07");
    expect(r.calls.filter((c) => !c.url.endsWith("/token") && path(c) !== "v3/users").every((c) => !c.init.method)).toBe(true);
  });

  it("says the sign-in didn't finish when Polar won't take the fresh token to register", async () => {
    const r = rig((c) => (c.url.endsWith("/token") ? token() : json({}, 401)));
    expect((await connect(r.link)).done).toEqual({ ok: false, code: "state" });
  });

  it("asks to connect again when Polar turns the token away, since it has no refresh token", async () => {
    const r = rig((c) => (c.url.endsWith("/token") ? token() : path(c) === "v3/users" ? json({}, 200) : json({}, 401)));
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: false, code: "reauth" });
    expect(await r.link.status()).toEqual({ state: "reauth", clientId: "id-1" });
    expect(r.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(1);
  });
});
