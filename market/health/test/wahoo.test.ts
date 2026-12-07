import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { createLink } from "../src/client/lib/health/cloud/link.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { decode } from "../src/client/lib/health/wahoo/decode.ts";
import { WAHOO } from "../src/client/lib/health/wahoo/provider.ts";
import { freshDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 7, 6);
const API = "https://api.wahooligan.com";

const ride = (id: number, starts: string) => ({
  id,
  starts,
  minutes: 60,
  workout_type_id: 0,
  workout_summary: { calories_accum: "750.00", distance_accum: "30123.40", duration_total_accum: "3725.00", time_zone: "Europe/Berlin" },
});

describe("Wahoo decode", () => {
  it("reads the summary's text amounts, timing the ride by its total duration in its own zone", () => {
    const rows = decode([ride(7, "2026-12-06T09:00:00.000Z")]);
    const start = Date.UTC(2026, 11, 6, 9);
    expect(rows.map((r) => [r.metric, r.value, r.unit])).toEqual([
      ["loinc:41981-2", 750, "kcal"],
      ["loinc:55412-1", 30123.4, "m"],
    ]);
    expect(rows[0]).toMatchObject({ start_ms: start, end_ms: start + 3_725_000, tz_min: 60, detail: { wahoo: "7", type: 0 } });
  });

  it("skips a planned workout with no summary or length", () => {
    expect(decode([{ id: 1, starts: "2026-12-06T09:00:00.000Z", minutes: 0, workout_summary: null }])).toEqual([]);
  });

  it("writes every row it makes against the catalog without a rejection", () => {
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, { now: () => NOW });
    const rows = decode([ride(7, "2026-12-06T09:00:00.000Z")]);
    expect(h.importLink({ connector: "wahoo", userId: "4", rows })).toEqual({ written: rows.length, rejected: {} });
  });
});

type Call = { url: string; init: RequestInit };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

function rig(reply: (c: Call) => Response) {
  const store = new Map<string, unknown>();
  const calls: Call[] = [];
  let now = NOW;
  const link = createLink(WAHOO, {
    scratch: { get: async (k) => store.get(k), set: async (k, v) => void (v === undefined ? store.delete(k) : store.set(k, v)) },
    box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
    net: {
      base: "",
      fetch: (async (url: string, init: RequestInit = {}) => {
        const c = { url, init };
        calls.push(c);
        return reply(c);
      }) as typeof fetch,
    },
    importRows: async (_uid, rows) => ({ written: rows.length }),
    redirect: "https://app.example.test/health/wahoo",
    now: () => now,
    tz: () => 0,
  });
  const later = (ms: number) => {
    now += ms;
  };
  return { link, calls, later };
}
const form = (c: Call) => new URLSearchParams(String(c.init.body));
const tokens = (n = 1) => json({ access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 7200, token_type: "Bearer" });
const connect = async (link: ReturnType<typeof createLink>) => {
  const url = new URL(await link.begin("id-1", ""));
  return { url, done: await link.complete(new URLSearchParams({ code: "c-1", state: url.searchParams.get("state") ?? "" })) };
};

describe("Wahoo link", () => {
  it("connects straight to Wahoo as a public client, with PKCE and no secret", async () => {
    const r = rig((c) => (c.url.endsWith("/oauth/token") ? tokens() : json({ id: 4 })));
    const { url, done } = await connect(r.link);
    expect(done).toEqual({ ok: true });
    expect(url.origin + url.pathname).toBe(`${API}/oauth/authorize`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(r.calls.every((c) => c.url.startsWith(`${API}/`))).toBe(true);
    const t = form(r.calls[0] as Call);
    expect([t.get("grant_type"), t.has("client_secret"), (t.get("code_verifier") ?? "").length > 40]).toEqual([
      "authorization_code",
      false,
      true,
    ]);
  });

  it("refreshes with the code verifier instead of a secret", async () => {
    let n = 0;
    const r = rig((c) => {
      if (c.url.endsWith("/oauth/token")) return tokens(++n);
      if (c.url.endsWith("/v1/user")) return json({ id: 4 });
      return json({ workouts: [], total: 0, page: 1, per_page: 50 });
    });
    await connect(r.link);
    const verifier = form(r.calls[0] as Call).get("code_verifier");
    r.later(3 * 3_600_000);
    expect(await r.link.sync({ force: true })).toMatchObject({ ok: true });
    const refresh = form(r.calls.filter((c) => c.url.endsWith("/oauth/token"))[1] as Call);
    expect([refresh.get("grant_type"), refresh.get("refresh_token"), refresh.get("code_verifier"), refresh.has("client_secret")]).toEqual([
      "refresh_token",
      "r1",
      verifier,
      false,
    ]);
  });

  it("pages back through workouts until it passes the window, keeping only those inside it", async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => ride(100 - i, new Date(NOW - (i + 1) * 3_600_000).toISOString()));
    const page2 = [ride(1, "2026-12-01T09:00:00.000Z"), ride(0, "2026-01-01T09:00:00.000Z")];
    const r = rig((c) => {
      if (c.url.endsWith("/oauth/token")) return tokens();
      if (c.url.endsWith("/v1/user")) return json({ id: 4 });
      return json({ workouts: new URL(c.url).searchParams.get("page") === "1" ? page1 : page2 });
    });
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: true, written: 2 * 51 });
    expect(r.calls.filter((c) => c.url.includes("/v1/workouts")).map((c) => new URL(c.url).search)).toEqual([
      "?page=1&per_page=50",
      "?page=2&per_page=50",
    ]);
  });

  it("revokes the token at Wahoo on disconnect and before reconnecting, so old grants don't pile up", async () => {
    const r = rig((c) => (c.url.endsWith("/oauth/token") ? tokens() : json({ id: 4 })));
    await connect(r.link);
    await r.link.begin("id-1", "");
    await connect(r.link);
    await r.link.disconnect();
    const drops = r.calls.filter((c) => c.init.method === "DELETE");
    expect(drops.map((c) => [c.url, new Headers(c.init.headers).get("authorization")])).toEqual([
      [`${API}/v1/permissions`, "Bearer a1"],
      [`${API}/v1/permissions`, "Bearer a1"],
    ]);
    expect(await r.link.status()).toEqual({ state: "none" });
  });

  it("stops paging once it has every workout Wahoo says there is, even when pages come back short", async () => {
    const r = rig((c) => {
      if (c.url.endsWith("/oauth/token")) return tokens();
      if (c.url.endsWith("/v1/user")) return json({ id: 4 });
      const page = Number(new URL(c.url).searchParams.get("page"));
      return json({ workouts: [ride(10 - page, new Date(NOW - page * 3_600_000).toISOString())], total: 3, per_page: 1 });
    });
    await connect(r.link);
    expect(await r.link.sync({ force: true })).toEqual({ ok: true, written: 6 });
    expect(r.calls.filter((c) => c.url.includes("/v1/workouts"))).toHaveLength(3);
  });
});
