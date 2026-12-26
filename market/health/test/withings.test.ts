import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { createLink } from "../src/client/lib/health/cloud/link.ts";
import type { ObsRow } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { offsetIn } from "../src/client/lib/health/time.ts";
import { decode } from "../src/client/lib/health/withings/decode.ts";
import { WITHINGS } from "../src/client/lib/health/withings/provider.ts";
import { freshDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 7, 6);
const BASE = "https://api.example.test";
const AT = Date.UTC(2026, 11, 6, 0) / 1000;
const of = (rows: ObsRow[], metric: string) => rows.filter((r) => r.metric === metric);

const group = {
  grpid: 42,
  date: AT,
  category: 1,
  measures: [
    { value: 7512, type: 1, unit: -2 },
    { value: 215, type: 6, unit: -1 },
    { value: 120, type: 10, unit: 0 },
    { value: 80, type: 9, unit: 0 },
    { value: 1, type: 999, unit: 0 },
  ],
};
const sleep = {
  id: 7,
  timezone: "Asia/Shanghai",
  startdate: AT - 8 * 3600,
  enddate: AT,
  data: { deepsleepduration: 3600, total_sleep_time: 25_200, sleep_efficiency: 0.9, wakeupcount: 2, hr_min: 50, sleep_score: 80 },
};

describe("Withings decode", () => {
  it("scales each measure by its power of ten and keeps only the types it knows", () => {
    const rows = decode({ groups: [group], groupsZone: "Asia/Shanghai" }, NOW);
    expect(rows.map((r) => [r.metric, r.value, r.unit])).toEqual([
      ["loinc:29463-7", 75.12, "kg"],
      ["loinc:41982-0", 21.5, "%"],
      ["loinc:8480-6", 120, "mm[Hg]"],
      ["loinc:8462-4", 80, "mm[Hg]"],
    ]);
    expect(rows[0]).toMatchObject({ start_ms: AT * 1000, tz_min: 480, detail: { withings: "42" } });
  });

  it("leaves out user objectives, weigh-ins Withings couldn't tie to this user, and steps it took from a phone", () => {
    expect(decode({ groups: [{ ...group, category: 2 }] }, NOW)).toEqual([]);
    expect(decode({ groups: [{ ...group, attrib: 1 }] }, NOW)).toEqual([]);
    expect(decode({ activities: [{ date: "2026-12-06", timezone: "UTC", steps: 5000, is_tracker: false }] }, NOW)).toEqual([]);
  });

  it("puts a night's summary at wake time, with sleep efficiency as a percentage", () => {
    const rows = decode({ sleeps: [sleep] }, NOW);
    expect(of(rows, "x:daily_deep_sleep")[0]).toMatchObject({ start_ms: AT * 1000, tz_min: 480, value: 3_600_000, unit: "ms" });
    expect(of(rows, "x:sleep_efficiency")[0]?.value).toBe(90);
    expect(of(rows, "loinc:103213-5")[0]).toMatchObject({ start_ms: (AT - 8 * 3600) * 1000, end_ms: AT * 1000, value: null });
  });

  it("spans a day's activity from local midnight in the day's own time zone", () => {
    const rows = decode(
      { activities: [{ date: "2026-12-06", timezone: "Europe/Paris", steps: 8000, distance: 6000, totalcalories: 2200 }] },
      NOW,
    );
    const start = Date.UTC(2026, 11, 5, 23);
    expect(of(rows, "x:daily_steps")[0]).toMatchObject({ start_ms: start, end_ms: start + 86_400_000, tz_min: 60, value: 8000 });
  });

  it("reads an IANA zone's offset at that instant, and gives null for one it doesn't know", () => {
    expect(offsetIn("America/New_York", Date.UTC(2026, 6, 1))).toBe(-240);
    expect(offsetIn("America/New_York", Date.UTC(2026, 0, 1))).toBe(-300);
    expect(offsetIn("UTC", NOW)).toBe(0);
    expect(offsetIn("Not/AZone", NOW)).toBeNull();
  });

  it("writes every row it makes against the catalog without a rejection", () => {
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, { now: () => NOW });
    const rows = decode(
      {
        groups: [group],
        groupsZone: "Asia/Shanghai",
        sleeps: [sleep],
        activities: [
          { date: "2026-12-06", timezone: "Asia/Shanghai", steps: 8000, distance: 6000, elevation: 3, calories: 400, totalcalories: 2200 },
        ],
      },
      NOW,
    );
    expect(h.importLink({ connector: "withings", userId: "12345", rows })).toEqual({ written: rows.length, rejected: {} });
  });
});

type Call = { url: string; init: RequestInit };
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
const ok = (body: unknown) => json({ status: 0, body });

function rig(reply: (c: Call) => Response) {
  const store = new Map<string, unknown>();
  const calls: Call[] = [];
  const link = createLink(WITHINGS, {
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
    redirect: "https://app.example.test/health/withings",
    now: () => NOW,
    tz: () => 480,
  });
  return { link, calls };
}
const form = (c: Call | undefined) => new URLSearchParams(String(c?.init.body));
let n = 0;
const tokens = () => ok({ userid: 12345, access_token: `a${++n}`, refresh_token: `r${n}`, expires_in: 10_800 });
const connect = async (link: ReturnType<typeof createLink>) => {
  const url = new URL(await link.begin("id-1", "secret-1"));
  return { url, done: await link.complete(new URLSearchParams({ code: "c-1", state: url.searchParams.get("state") ?? "" })) };
};

describe("Withings link", () => {
  it("connects with the user id from the token reply, asking no other endpoint", async () => {
    const r = rig(() => tokens());
    const { url, done } = await connect(r.link);
    expect(url.origin + url.pathname).toBe("https://account.withings.com/oauth2_user/authorize2");
    expect(done).toEqual({ ok: true });
    expect(r.calls.map((c) => c.url)).toEqual([`${BASE}/h/1/withings/token`]);
    expect([form(r.calls[0]).get("action"), form(r.calls[0]).get("grant_type")]).toEqual(["requesttoken", "authorization_code"]);
  });

  it("posts each data call as a form with the bearer, and follows more/offset", async () => {
    const r = rig((c) => {
      if (c.url.endsWith("/token")) return tokens();
      const f = form(c);
      if (f.get("action") === "getmeas")
        return ok(
          f.get("offset")
            ? { measuregrps: [group], more: 0, timezone: "Asia/Shanghai" }
            : { measuregrps: [], more: 1, offset: 9, timezone: "Asia/Shanghai" },
        );
      return ok({ series: [], activities: [], more: 0 });
    });
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: true, written: 4 });
    const data = r.calls.filter((c) => !c.url.endsWith("/token"));
    const steps = data.map((c) => `${c.url.replace(`${BASE}/h/1/withings/`, "")} ${c.init.method} ${form(c).get("action")}`);
    expect(steps.slice(0, 2)).toEqual(["measure POST getmeas", "measure POST getmeas"]);
    expect(steps.at(-1)).toBe("v2/measure POST getactivity");
    const nights = data
      .filter((c) => form(c).get("action") === "getsummary")
      .map((c) => [form(c).get("startdateymd"), form(c).get("enddateymd")]);
    expect(nights).toEqual([
      ["2026-11-07", "2026-11-13"],
      ["2026-11-14", "2026-11-20"],
      ["2026-11-21", "2026-11-27"],
      ["2026-11-28", "2026-12-04"],
      ["2026-12-05", "2026-12-07"],
    ]);
    expect(new Headers(data[0]?.init.headers).get("authorization")).toMatch(/^Bearer a\d+$/);
  });

  it("refreshes on Withings' in-body 401 and asks to reconnect when the refresh token is refused", async () => {
    let refreshed = 0;
    const r = rig((c) => {
      if (c.url.endsWith("/token")) {
        if (form(c).get("grant_type") === "refresh_token")
          return refreshed++ ? json({ status: 503, body: {}, error: "Invalid Params: invalid refresh_token" }) : tokens();
        return tokens();
      }
      return json({ status: 401, body: {}, error: "invalid_token" });
    });
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: false, code: "server" });
    expect(await r.link.sync({ force: true })).toEqual({ ok: false, code: "reauth" });
  });

  it("keeps the link when Withings complains about a missing parameter rather than a refused token", async () => {
    let refreshing = false;
    const r = rig((c) => {
      if (c.url.endsWith("/token")) {
        if (form(c).get("grant_type") !== "refresh_token") return tokens();
        refreshing = true;
        return json({ status: 503, body: {}, error: "Invalid Params: Missing parameter refresh_token" });
      }
      return json({ status: 401, body: {}, error: "invalid_token" });
    });
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: false, code: "server" });
    expect(refreshing).toBe(true);
    expect(await r.link.status()).toMatchObject({ state: "connected" });
  });

  it("says the client is wrong when Withings refuses the id and secret, in either wording", async () => {
    const underscored = rig(() => json({ status: 503, body: {}, error: "Invalid Params: invalid client_id" }));
    expect((await connect(underscored.link)).done).toEqual({ ok: false, code: "client" });
    const r = rig(() => json({ status: 503, body: {}, error: "Invalid Params: invalid client id/secret" }));
    const { done } = await connect(r.link);
    expect(done).toEqual({ ok: false, code: "client" });
  });

  it("asks for sleep up to and including today, even when a week starts part-way through the last day", async () => {
    const spans: (string | null)[][] = [];
    const get = async (path: string, q?: URLSearchParams) => {
      if (path === "v2/sleep") spans.push([q?.get("startdateymd") ?? null, q?.get("enddateymd") ?? null]);
      return {};
    };
    await WITHINGS.pull(get, { from: NOW - 13.5 * 86_400_000, now: NOW, tz: 480 }, get);
    expect(spans).toEqual([
      ["2026-11-24", "2026-11-30"],
      ["2026-12-01", "2026-12-07"],
    ]);
  });
});
