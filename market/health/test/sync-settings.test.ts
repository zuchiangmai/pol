import { describe, expect, it } from "vitest";
import { createLink } from "../src/client/lib/health/cloud/link.ts";
import { HLC_SHIFT } from "../src/client/lib/health/db/hlc.ts";
import {
  applySettings,
  defaultSyncState,
  nextAt,
  nextStamp,
  readSettings,
  readSyncState,
  type Settings,
  type SettingsHere,
  settingLines,
} from "../src/client/lib/health/db/sync.ts";
import { WHOOP } from "../src/client/lib/health/whoop/provider.ts";
import { createProfile } from "../src/client/profile.ts";
import { createSyncStore } from "../src/client/sync-store.ts";
import { freshDb } from "./sqlite.ts";

const T0 = 1_795_000_000_000;
const at = (ms: number, n = 0) => ((BigInt(ms) << HLC_SHIFT) + BigInt(n)).toString();
const A = "a".repeat(32);
const B = "b".repeat(32);
const none: SettingsHere = { whoop: null };

describe("synced settings", () => {
  it("writes both lines always, an unset one as 0 and empty text", () => {
    expect(settingLines({})).toEqual(["s profile 0 0: 0: 0: 0:", "s whoop/stopped 0 0: 0"]);
    expect(settingLines({ profile: { set_at: at(T0), set_by: A, birth: "1985-04", gender: "Male" } })[0]).toBe(
      `s profile ${at(T0)} 32:${A} 7:1985-04 4:Male 0:`,
    );
  });

  it("the larger (set_at, set_by, value) wins; two unstamped profiles converge by value", () => {
    const mine = { ...none, profile: { set_at: at(T0, 5), set_by: B, birth: "1990-01" } };
    expect(applySettings(mine, { profile: { set_at: at(T0, 4), set_by: B, birth: "1999-01" } }, T0).applied.profile).toBe(false);
    expect(applySettings(mine, { profile: { set_at: at(T0, 5), set_by: A, birth: "1999-01" } }, T0).applied.profile).toBe(false);
    const r = applySettings(mine, { profile: { set_at: at(T0, 5), set_by: B, birth: "1990-02" } }, T0);
    expect([r.applied.profile, r.next.profile?.birth]).toEqual([true, "1990-02"]);
    const u = (birth: string) => ({ ...none, profile: { set_at: "0", set_by: "", birth } });
    expect(applySettings(u("1980-01"), { profile: { set_at: "0", set_by: "", birth: "1981-01" } }, T0).applied.profile).toBe(true);
    expect(applySettings(u("1981-01"), { profile: { set_at: "0", set_by: "", birth: "1980-01" } }, T0).applied.profile).toBe(false);
  });

  it("refuses a stamp from more than a day ahead, a malformed stamp and values outside the profile's", () => {
    const refused = (p: NonNullable<Settings["profile"]>) => applySettings(none, { profile: p }, T0).applied.refused;
    expect(refused({ set_at: at(T0 + 86_400_000 + 1), set_by: A })).toBe(true);
    expect(refused({ set_at: at(T0 + 86_400_000), set_by: A })).toBe(false);
    expect(refused({ set_at: at(T0), set_by: "" })).toBe(true);
    expect(refused({ set_at: "0", set_by: A })).toBe(true);
    expect(refused({ set_at: "007", set_by: A })).toBe(true);
    expect(refused({ set_at: at(T0), set_by: "a b" })).toBe(true);
    for (const bad of [{ birth: "2000-+1" }, { birth: "" }, { gender: "" }, { gender: "male" }, { ethnicity: "Martian" }])
      expect(refused({ set_at: at(T0), set_by: A, ...bad }), JSON.stringify(bad)).toBe(true);
  });

  it("reads the message as the desktop's serde does: null is absent, set_at only as a string, no other fields", () => {
    expect(readSettings({ t: "settings", profile: { set_at: "1", set_by: A, birth: null } })).toEqual({
      profile: { set_at: "1", set_by: A },
    });
    expect(() => readSettings({ t: "settings", profile: { set_at: 1, set_by: A } })).toThrow();
    expect(() => readSettings({ t: "settings", profile: { set_at: "1", set_by: A, x: 1 } })).toThrow();
    expect(() => readSettings({ t: "settings", whoop_stopped: { at: 1.5, set_at: "1", set_by: A } })).toThrow();
  });

  it("a newer WHOOP stop disconnects a connection made before it, or one with no time kept, but not a later one", () => {
    const stop = { whoop_stopped: { at: T0, set_at: at(T0), set_by: A } };
    expect(applySettings({ whoop: { connectedAt: T0 - 10_000 } }, stop, T0 + 1).applied.whoop_disconnected).toBe(true);
    expect(applySettings({ whoop: {} }, stop, T0 + 1).applied.whoop_disconnected).toBe(true);
    const later = applySettings({ whoop: { connectedAt: T0 + 5 } }, stop, T0 + 10).applied;
    expect([later.whoop_stopped, later.whoop_disconnected]).toEqual([true, false]);
  });

  it("stamps above every correction and source stamp here, but not above one from the future", () => {
    const db = freshDb();
    expect(nextAt(db, T0)).toBe(BigInt(at(T0)));
    db.exec("INSERT INTO source (connector, external_id, name, priority, meta) VALUES ('lab', 'x', 'x', 100, ?)", [
      JSON.stringify({ set_at: at(T0, 7), set_by: A }),
    ]);
    db.exec("INSERT INTO source (connector, external_id, name, priority, meta) VALUES ('lab', 'y', 'y', 100, ?)", [
      JSON.stringify({ set_at: at(T0 + 2 * 86_400_000), set_by: A }),
    ]);
    expect(nextAt(db, T0)).toBe(BigInt(at(T0, 8)));
    expect(nextStamp(BigInt(at(T0)), { whoop_stopped: { at: 0, set_at: at(T0, 20), set_by: A } })).toBe(BigInt(at(T0, 21)));
  });

  it("a damaged sync state resets instead of blocking sync, and a WHOOP stop from the future is refused", () => {
    expect(applySettings(none, { whoop_stopped: { at: T0 + 86_400_001, set_at: at(T0), set_by: A } }, T0).applied.refused).toBe(true);
    expect(readSyncState("garbage")).toEqual(defaultSyncState());
    expect(readSyncState({ joined: true, skip: [{ peer: 1 }] })).toEqual(defaultSyncState());
    expect(readSyncState({ joined: true })).toEqual({ ...defaultSyncState(), joined: true });
  });
});

function rig(now = T0) {
  const scratch = new Map<string, unknown>();
  const own = new Map<string, unknown>();
  const store = (m: Map<string, unknown>) => ({
    get: async (k: string) => m.get(k),
    set: async (k: string, v: unknown) => void (v === undefined ? m.delete(k) : m.set(k, v)),
  });
  const box = {
    seal: async (v: unknown) => ({ sealed: JSON.stringify(v) }),
    open: async (b: unknown) => JSON.parse((b as { sealed: string }).sealed),
  };
  let conn: { connectedAt?: number } | null = { connectedAt: now - 10_000 };
  let changed = 0;
  let sent = 0;
  const db = freshDb();
  const profile = createProfile({ scratch: store(scratch), box, changed: () => void changed++, stamp: () => sync.stamp() });
  const sync = createSyncStore({
    scratch: store(scratch),
    own: store(own),
    box,
    profile,
    whoop: {
      connection: async () => conn,
      disconnect: async () => {
        conn = null;
      },
    },
    nextAt: async (n) => nextAt(db, n).toString(),
    now: () => now,
    changed: () => void sent++,
    random: (n) => new Uint8Array(n).fill(0xab),
  });
  return { sync, profile, conn: () => conn, changed: () => changed, sent: () => sent, scratch };
}

describe("what this device keeps for sync", () => {
  it("makes its device id once and keeps it", async () => {
    const r = rig();
    const id = await r.sync.deviceId();
    expect(id).toBe("ab".repeat(16));
    expect(await r.sync.deviceId()).toBe(id);
  });

  it("tells the other devices about a WHOOP stop made here, and not about one that came from them", async () => {
    const here = rig();
    await here.sync.stopWhoop();
    expect(here.sent()).toBe(1);
    const there = rig();
    await there.sync.apply(await here.sync.settings());
    expect(there.conn()).toBeNull();
    expect(there.sent()).toBe(0);
  });

  it("tells the other devices about a profile restored from a backup, but not one older than the profile here", async () => {
    const r = rig();
    await r.sync.restore({ birth: "1980-01", set_at: at(T0), set_by: A });
    expect(await r.profile.get()).toMatchObject({ birth: "1980-01" });
    expect(r.sent()).toBe(1);
    await r.sync.restore({ birth: "1970-01", set_at: at(T0 - 1_000), set_by: A });
    expect(await r.profile.get()).toMatchObject({ birth: "1980-01" });
    expect(r.sent()).toBe(1);
  });

  it("an edit here stamps the profile with this device; stopping WHOOP stamps later and disconnects", async () => {
    const r = rig();
    await r.profile.set({ birth: "1980-01" });
    const p = await r.profile.synced();
    expect(p).toMatchObject({ set_by: "ab".repeat(16), birth: "1980-01" });
    expect(BigInt(p?.set_at ?? "0") >= BigInt(at(T0))).toBe(true);
    await r.sync.stopWhoop();
    const s = await r.sync.settings();
    expect(r.conn()).toBeNull();
    expect(s.whoop_stopped?.at).toBe(T0);
    expect(BigInt(s.whoop_stopped?.set_at ?? "0") > BigInt(p?.set_at ?? "0")).toBe(true);
  });

  it("a profile set before sync travels unstamped", async () => {
    const r = rig();
    r.scratch.set("profile", { sealed: JSON.stringify({ birth: "1970-03" }) });
    expect(await r.profile.synced()).toEqual({ set_at: "0", set_by: "", birth: "1970-03" });
  });

  it("takes another device's profile and stop, and lets seca register again", async () => {
    const r = rig(T0 + 1);
    r.scratch.set("profile", { sealed: JSON.stringify({ birth: "1970-03" }) });
    const applied = await r.sync.apply({
      profile: { set_at: at(T0), set_by: B, birth: "1985-04", gender: "Male" },
      whoop_stopped: { at: T0, set_at: at(T0), set_by: B },
    });
    expect(applied).toEqual({ profile: true, whoop_stopped: true, whoop_disconnected: true, refused: false });
    expect(await r.profile.get()).toEqual({ birth: "1985-04", gender: "Male" });
    expect(r.changed()).toBe(1);
    expect(r.conn()).toBeNull();
    expect((await r.sync.apply({ profile: { set_at: at(T0), set_by: B, birth: "1985-04", gender: "Male" } })).profile).toBe(false);
  });

  it("keeps the sync state per person, read-change-write one at a time", async () => {
    const r = rig();
    await Promise.all([
      r.sync.update((s) => {
        s.joined = true;
      }),
      r.sync.update((s) => {
        s.paused = true;
      }),
    ]);
    const s = await r.sync.state();
    expect([s.joined, s.paused, s.enabled]).toEqual([true, true, true]);
  });
});

describe("sync state shared by two tabs", () => {
  it("keeps both tabs' changes", async () => {
    const own = new Map<string, unknown>();
    const slow = () => new Promise((done) => setTimeout(done, 5));
    const box = { seal: async (v: unknown) => JSON.stringify(v), open: async (b: unknown) => JSON.parse(String(b)) };
    const kept = {
      get: async (k: string) => {
        await slow();
        return own.get(k);
      },
      set: async (k: string, v: unknown) => {
        await slow();
        own.set(k, v);
      },
    };
    let chain: Promise<unknown> = Promise.resolve();
    const lock = <T>(_: string, fn: () => Promise<T>): Promise<T> => {
      const run = chain.then(fn);
      chain = run.catch(() => {});
      return run;
    };
    const tab = () =>
      createSyncStore({
        scratch: kept,
        own: kept,
        box,
        profile: { synced: async () => undefined, take: async () => {} },
        whoop: { connection: async () => null, disconnect: async () => {} },
        nextAt: async () => "1",
        changed: () => {},
        now: () => T0,
        lock,
      });
    const [one, two] = [tab(), tab()];
    await Promise.all([one.update((s) => Object.assign(s, { enabled: false })), two.update((s) => Object.assign(s, { joined: true }))]);
    const s = await one.state();
    expect([s.enabled, s.joined]).toEqual([false, true]);
  });
});

describe("WHOOP's connection time", () => {
  it("is kept when the sign-in completes, and a pending sign-in has none", async () => {
    const m = new Map<string, unknown>();
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    const w = createLink(WHOOP, {
      scratch: { get: async (k) => m.get(k), set: async (k, v) => void (v === undefined ? m.delete(k) : m.set(k, v)) },
      box: { seal: async (v) => v, open: async (b) => b },
      net: {
        base: "https://backend.test",
        fetch: (async (url: string) =>
          String(url).endsWith("/token")
            ? json({ access_token: "a1", refresh_token: "r1", expires_in: 3600 })
            : json({ user_id: 7 })) as unknown as typeof fetch,
      },
      importRows: async () => ({ written: 0, rejected: {} }),
      redirect: "https://site.test/health/whoop",
      now: () => T0,
      tz: () => 480,
    });
    expect(await w.connection()).toBeNull();
    const url = new URL(await w.begin("id", "secret"));
    expect(await w.connection()).toBeNull();
    expect(await w.complete(new URLSearchParams({ code: "c", state: url.searchParams.get("state") ?? "" }))).toEqual({ ok: true });
    expect(await w.connection()).toEqual({ connectedAt: T0 });
  });
});
