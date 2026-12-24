import { describe, expect, it } from "vitest";
import { createLink } from "../src/client/lib/health/cloud/link.ts";
import type { ObsRow } from "../src/client/lib/health/db/write.ts";
import { WHOOP } from "../src/client/lib/health/whoop/provider.ts";

const NOW = Date.UTC(2026, 11, 7, 6);
const DAY = 86_400_000;
const BASE = "https://api.example.test";
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

function rig(store: Map<string, unknown>, reply: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const imported: ObsRow[][] = [];
  const link = createLink(WHOOP, {
    scratch: { get: async (k) => store.get(k), set: async (k, v) => void (v === undefined ? store.delete(k) : store.set(k, v)) },
    box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
    net: {
      base: BASE,
      fetch: async (input, init = {}) => {
        const url = new URL(String(input));
        calls.push({ url, init });
        return reply(url, init);
      },
    },
    importRows: async (_id, rows) => {
      imported.push(rows);
      return { written: rows.length };
    },
    redirect: "https://app.example.test/health/whoop",
    now: () => NOW,
    tz: () => 480,
  });
  return { link, calls, imported };
}

const connected = () =>
  new Map<string, unknown>([
    [
      "whoop",
      JSON.stringify({
        clientId: "id-1",
        clientSecret: "secret-1",
        access: "a1",
        refresh: "r1",
        expires: NOW + DAY,
        userId: "7",
        connectedAt: NOW - DAY,
      }),
    ],
  ]);
const saved = (store: Map<string, unknown>) => JSON.parse(String(store.get("whoop")));

describe("WHOOP link", () => {
  it("goes on with a connection stored before, following pages and starting a day earlier for sleep", async () => {
    const store = connected();
    const r = rig(store, (url) => {
      if (url.pathname.endsWith("/v2/cycle") && !url.searchParams.has("nextToken")) return json({ records: [], next_token: "p2" });
      return json(url.pathname.endsWith("/body") ? { weight_kilogram: 70 } : { records: [] });
    });
    expect(await r.link.status()).toEqual({ state: "connected", lastSync: null });
    expect(await r.link.sync()).toMatchObject({ ok: true });
    expect(r.imported).toHaveLength(1);
    expect(r.calls.map((c) => c.url.pathname.replace("/h/1/whoop/v2/", ""))).toEqual([
      "cycle",
      "cycle",
      "activity/sleep",
      "recovery",
      "activity/workout",
      "user/measurement/body",
    ]);
    const start = (i: number) => Date.parse(r.calls[i]?.url.searchParams.get("start") ?? "");
    expect([start(0), start(2)]).toEqual([NOW - 30 * DAY, NOW - 31 * DAY]);
    expect(r.calls[1]?.url.searchParams.get("nextToken")).toBe("p2");
    expect(saved(store).lastSync).toBe(NOW);
  });

  it("sends its scope again when it refreshes", async () => {
    const store = connected();
    store.set("whoop", JSON.stringify({ ...saved(store), expires: NOW }));
    const r = rig(store, (url) =>
      url.pathname.endsWith("/token") ? json({ access_token: "a2", refresh_token: "r2", expires_in: 3600 }) : json({ records: [] }),
    );
    await r.link.sync();
    const form = new URLSearchParams(String(r.calls[0]?.init.body));
    expect([form.get("grant_type"), form.get("scope")]).toEqual(["refresh_token", WHOOP.scope]);
    expect(saved(store)).toMatchObject({ access: "a2", refresh: "r2", expires: NOW + 3_600_000 });
  });

  it("stays disconnected, and imports nothing, when another tab disconnects during a sync", async () => {
    const store = connected();
    const other = rig(store, () => json({}));
    const r = rig(store, async (url) => {
      if (url.pathname.endsWith("/body")) await other.link.disconnect();
      return json({ records: [] });
    });
    expect(await r.link.sync()).toEqual({ ok: false, code: "none" });
    expect(r.imported).toEqual([]);
    expect(await r.link.status()).toEqual({ state: "none" });
  });

  it("connects again with the saved Client ID and Secret, but not with another app's secret", async () => {
    const store = connected();
    store.set("whoop", JSON.stringify({ ...saved(store), reauth: true }));
    const r = rig(store, () => json({}));
    expect(await r.link.status()).toEqual({ state: "reauth", clientId: "id-1" });
    await r.link.begin("id-1", "");
    expect(saved(store)).toMatchObject({ clientId: "id-1", clientSecret: "secret-1" });
    expect(await r.link.status()).toEqual({ state: "none", clientId: "id-1" });
    await r.link.begin("id-2", "");
    expect(saved(store)).toMatchObject({ clientId: "id-2", clientSecret: "" });
  });
});
