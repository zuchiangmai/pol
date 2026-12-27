import { x25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it, vi } from "vitest";
import { createFdSelf, FD_INFO, type FetchResult, GRACE_MS, LATE_ASK_MS } from "../src/client/devices/forcedecks/fd-self-flow.ts";
import { deviceKind } from "../src/client/devices/self-flow.ts";
import { KEEP_MS } from "../src/client/devices/station-flow.ts";
import { hpkeSeal } from "../src/client/lib/health/proto/hpke.ts";
import type { Failure, Net } from "../src/client/lib/health/proto/request.ts";
import { net } from "../src/client/lib/net.ts";

const SK = x25519.utils.randomSecretKey();
const PK = Buffer.from(x25519.getPublicKey(SK)).toString("base64url");
const ME = "c".repeat(64);
const T0 = Date.UTC(2026, 10, 24, 3, 0, 0);
const DEV = "forcedecks-01";
const EXT = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const EXT2 = "0a1b2c3d-4e5f-4061-8728-394a5b6c7d8e";
const FEED = "F".repeat(43);
const FEED2 = "G".repeat(43);

async function sealed(payload: Record<string, unknown>, pk = x25519.getPublicKey(SK)): Promise<string> {
  const { enc, ct } = await hpkeSeal(pk, new TextEncoder().encode(JSON.stringify(payload)), { info: FD_INFO });
  return Buffer.from([...enc, ...ct]).toString("base64url");
}
const result = (id: string, extra: Record<string, unknown> = {}) => ({
  v: 1,
  id,
  device: DEV,
  at: T0,
  tz: 480,
  obs: [{ code: "x:fd/cmj/jump_height", v: 31.2, u: "cm", t: T0 }],
  test: { type: "CMJ", trials: 1 },
  ...extra,
});

type Reply = { ok: true; body: Record<string, unknown> } | Failure;

function rig(profile: { birth?: string; gender?: "Male" | "Female" } = { birth: "1990-05", gender: "Male" }) {
  let now = T0;
  const scratch = new Map<string, unknown>();
  const posts: { path: string; type: string; body: Record<string, unknown> }[] = [];
  const replies: Reply[] = [];
  const gets: { path: string }[] = [];
  const answers = new Map<string, (Response | (() => Response))[]>();
  const ingested: Record<string, unknown>[] = [];
  let ingestFails = false;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const net: Pick<Net, "fetch" | "base"> = {
    base: "https://api.example",
    fetch: async (url) => {
      const path = String(url).replace("https://api.example", "");
      gets.push({ path });
      const q = answers.get(path.replace(/\?.*$/, ""));
      if (!q?.length) throw new TypeError("offline");
      const a = (q.length > 1 ? q.shift() : q[0]) as Response | (() => Response);
      return typeof a === "function" ? a() : a.clone();
    },
  };
  const fd = createFdSelf({
    scratch: { get: async (k) => scratch.get(k), set: async (k, v) => void (v === undefined ? scratch.delete(k) : scratch.set(k, v)) },
    keys: {
      registeredPk: async () => PK,
      register: async () => ({ ok: true, pk: PK }),
      secret: async () => SK,
      post: async <T>(path: string, type: string, body: Record<string, unknown>) => {
        posts.push({ path, type, body });
        return (replies.shift() ?? { ok: false, code: "network" }) as { ok: true; body: T } | Failure;
      },
    },
    net,
    ingest: async (doc) => {
      if (ingestFails) throw new Error("db");
      const seen = ingested.some((d) => d.id === doc.id);
      ingested.push(doc);
      return seen ? "seen" : "saved";
    },
    profile: async () => profile,
    me: () => ME,
    now: () => now,
  });
  const answer = (path: string, ...rs: (Response | (() => Response))[]) => answers.set(path, rs);
  const view = (over: Record<string, unknown> = {}) =>
    json({ profile: { state: "ready", label: "K7Q2", name: "20261124200002 K7Q2" }, lease: null, items: [], more: false, ...over });
  return {
    fd,
    kind: (device: string) => deviceKind(net, device),
    scratch,
    posts,
    replies,
    gets,
    ingested,
    answer,
    json,
    view,
    failIngest: (v: boolean) => (ingestFails = v),
    tick: (ms: number) => (now += ms),
    now: () => now,
  };
}

const PROFILE_OK = (ext = EXT, feed = FEED, state = "creating"): Reply => ({ ok: true, body: { ext, feed, label: "K7Q2", state } });

describe("what the device is", () => {
  it("asks /h/1/dev and doesn't guess: gone for a bad or unknown id, network when it can't ask", async () => {
    const r = rig();
    r.answer(`/h/1/dev/${DEV}`, r.json({ kind: "forcedecks", name: "ForceDecks", state: "in_use", since: T0 }));
    r.answer("/h/1/dev/seca-mbca-01", r.json({ kind: "seca", name: "seca mBCA Pro" }));
    r.answer("/h/1/dev/room-1", r.json({ kind: "lab", name: "Room" }));
    r.answer("/h/1/dev/nope", r.json({ err: "gone" }, 410));
    expect(await r.kind(DEV)).toEqual({ ok: true, kind: "forcedecks", name: "ForceDecks", state: "in_use", since: T0 });
    expect(await r.kind("seca-mbca-01")).toEqual({ ok: true, kind: "seca", name: "seca mBCA Pro" });
    expect(await r.kind("room-1")).toEqual({ ok: true, kind: "lab", name: "Room" });
    expect(await r.kind("nope")).toEqual({ ok: false, code: "gone" });
    expect(await r.kind("Not A Device")).toEqual({ ok: false, code: "gone" });
    expect(await r.kind("offline-1")).toEqual({ ok: false, code: "network" });
  });
});

describe("the profile", () => {
  it("signs health/fd once with birth month and sex (no ethnicity) and keeps the handle under one key", async () => {
    const r = rig();
    expect(await r.fd.saved(DEV)).toBeNull();
    r.replies.push(PROFILE_OK());
    expect(await r.fd.register(DEV, { birth: "1990-05", gender: "Male" })).toEqual({ ok: true, label: "K7Q2", state: "creating" });
    expect(r.posts[0]).toEqual({
      path: "/h/1/fd",
      type: "health/fd",
      body: { op: "profile", device: DEV, birth: "1990-05", gender: "Male", pk: PK },
    });
    expect(await r.fd.saved(DEV)).toEqual({ ext: EXT, feed: FEED, label: "K7Q2" });
    expect([...r.scratch.keys()]).toEqual(["fd"]);
  });

  it("forgets what was made from an older profile, and drops a handle that came back after the profile changed", async () => {
    const r = rig();
    r.replies.push(PROFILE_OK());
    await r.fd.register(DEV, { birth: "1990-05", gender: "Male" });
    await r.fd.forget();
    expect(await r.fd.saved(DEV)).toBeNull();
    r.replies.push(PROFILE_OK(EXT2, FEED2));
    const reg = r.fd.register(DEV, { birth: "1990-06", gender: "Male" });
    await r.fd.forget();
    expect(await reg).toEqual({ ok: false, code: "server" });
    expect(await r.fd.saved(DEV)).toBeNull();
  });

  it("passes the backend's refusals on as codes, and refuses a malformed reply", async () => {
    const r = rig();
    r.replies.push(
      { ok: false, code: "upstream" },
      { ok: false, code: "slow" },
      { ok: true, body: { ext: "x", feed: FEED, label: "K7Q2", state: "creating" } },
    );
    expect(await r.fd.register(DEV, { birth: "1990-05", gender: "Male" })).toMatchObject({ ok: false, code: "upstream" });
    expect(await r.fd.register(DEV, { birth: "1990-05", gender: "Male" })).toMatchObject({ ok: false, code: "slow" });
    expect(await r.fd.register(DEV, { birth: "1990-05", gender: "Male" })).toEqual({ ok: false, code: "server" });
    expect(await r.fd.saved(DEV)).toBeNull();
  });

  it("reads the 4-character label, and the name the screen shows only once the profile is made", async () => {
    const r = rig();
    r.replies.push(PROFILE_OK(EXT, FEED, "creating"), { ok: true, body: { ext: EXT, feed: FEED, label: "FD-7K3Q", state: "creating" } });
    await r.fd.register(DEV, { birth: "1990-05", gender: "Male" });
    expect(await r.fd.register(DEV, { birth: "1990-05", gender: "Male" })).toEqual({ ok: false, code: "server" });
    const name = async (profile: Record<string, unknown>) => {
      r.answer(`/h/1/fd/${FEED}`, r.view({ profile }));
      const c = await r.fd.check(DEV);
      return c.ok ? c.view.profile.name : c.code;
    };
    expect(await name({ state: "creating", label: "K7Q2" })).toBeNull();
    expect(await name({ state: "ready", label: "K7Q2", name: "20261124200002 K7Q2" })).toBe("20261124200002 K7Q2");
    expect(await name({ state: "ready", label: "K7Q2", name: "Guest FD-K7Q2" })).toBeNull();
    expect(await name({ state: "ready", label: "K7O2" })).toBe("server");
  });
});

describe("starting and results", () => {
  async function ready() {
    const r = rig();
    r.replies.push(PROFILE_OK(EXT, FEED, "ready"));
    await r.fd.register(DEV, { birth: "1990-05", gender: "Male" });
    return r;
  }

  it("starts with the handle, then takes each sealed result once, as lab:<device>, moving the cursor past it", async () => {
    const r = await ready();
    r.replies.push({ ok: true, body: { state: "opening" } }, { ok: false, code: "busy" });
    expect(await r.fd.start(DEV)).toEqual({ ok: true });
    expect(r.posts[1]?.body).toEqual({ op: "start", device: DEV, ext: EXT, pk: PK });
    expect(await r.fd.start(DEV)).toMatchObject({ ok: false, code: "busy" });
    const lease = { state: "open", device: DEV, since: T0 };
    r.answer(`/h/1/fd/${FEED}`, r.view({ lease, items: [{ seq: 11, ct: await sealed(result("r1")) }] }), r.view({ lease, items: [] }));
    const got = await r.fd.check(DEV);
    expect(got).toMatchObject({ ok: true, taken: 1, bad: 0, view: { lease: { state: "open" } } });
    expect(r.ingested).toEqual([{ v: 1, id: "r1", uid: ME, src: `lab:${DEV}`, at: T0, tz: 480, obs: result("r1").obs }]);
    await r.fd.check(DEV);
    expect(r.gets.at(-1)?.path).toBe(`/h/1/fd/${FEED}?after=11`);
  });

  it("skips what it can never read (another key, another device, v≠1, garbage) and counts it; a failed write is tried again", async () => {
    const r = await ready();
    const other = x25519.getPublicKey(x25519.utils.randomSecretKey());
    r.answer(
      `/h/1/fd/${FEED}`,
      r.view({
        items: [
          { seq: 1, ct: await sealed(result("a"), other) },
          { seq: 2, ct: await sealed(result("b", { device: "forcedecks-02" })) },
          { seq: 3, ct: await sealed(result("c", { v: 2 })) },
          { seq: 4, ct: "!!" },
          { seq: 5, ct: await sealed(result("e")) },
        ],
      }),
    );
    r.failIngest(true);
    expect(await r.fd.check(DEV)).toMatchObject({ ok: true, taken: 0, bad: 4, unsaved: true });
    expect(r.gets.length).toBe(1);
    r.failIngest(false);
    expect(await r.fd.check(DEV)).toMatchObject({ ok: true, taken: 1, bad: 4, unsaved: false });
    expect(r.gets.at(-1)?.path).toBe(`/h/1/fd/${FEED}?after=4`);
    expect(r.ingested.map((d) => d.id)).toEqual(["e"]);
  });

  it("a result already in the database moves the cursor on but isn't counted as new", async () => {
    const r = await ready();
    const one = await sealed(result("r1"));
    r.answer(`/h/1/fd/${FEED}`, r.view({ items: [{ seq: 3, ct: one }] }));
    expect(await r.fd.check(DEV)).toMatchObject({ ok: true, taken: 1, bad: 0 });
    r.answer(`/h/1/fd/${FEED}`, r.view({ items: [{ seq: 9, ct: one }] }));
    expect(await r.fd.check(DEV)).toMatchObject({ ok: true, taken: 0, bad: 0 });
    await r.fd.check(DEV);
    expect(r.gets.at(-1)?.path).toBe(`/h/1/fd/${FEED}?after=9`);
  });

  it("with the network down nothing moves: the cursor stays and the same results come next time", async () => {
    const r = await ready();
    expect(await r.fd.check(DEV)).toEqual({ ok: false, code: "network" });
    r.answer(`/h/1/fd/${FEED}`, r.view({ items: [{ seq: 7, ct: await sealed(result("x")) }] }));
    expect(await r.fd.check(DEV)).toMatchObject({ ok: true, taken: 1 });
    expect(r.gets.at(-1)?.path).toBe(`/h/1/fd/${FEED}?after=0`);
  });

  it("a feed the backend no longer knows is renewed once with the same profile, which keeps the cursor", async () => {
    const r = await ready();
    r.answer(`/h/1/fd/${FEED}`, r.view({ items: [{ seq: 3, ct: await sealed(result("y")) }] }), r.json({ err: "unknown" }, 404));
    await r.fd.check(DEV);
    r.replies.push(PROFILE_OK(EXT, FEED2, "ready"));
    r.answer(`/h/1/fd/${FEED2}`, r.view());
    expect(await r.fd.check(DEV)).toMatchObject({ ok: true });
    expect(r.posts.at(-1)?.body.op).toBe("profile");
    expect(r.gets.at(-1)?.path).toBe(`/h/1/fd/${FEED2}?after=3`);
    expect(await r.fd.saved(DEV)).toEqual({ ext: EXT, feed: FEED2, label: "K7Q2" });
  });

  it("catches up once for a device with a lease in the last 7 days, and not after", async () => {
    const r = await ready();
    expect(await r.fd.catchUp()).toEqual({ taken: 0, following: false, failed: false });
    expect(r.gets.length).toBe(0);
    r.replies.push({ ok: true, body: { state: "opening" } });
    await r.fd.start(DEV);
    r.answer(`/h/1/fd/${FEED}`, r.view({ items: [{ seq: 9, ct: await sealed(result("z")) }] }));
    expect((await r.fd.catchUp()).taken).toBe(1);
    r.tick(KEEP_MS + 1);
    const before = r.gets.length;
    expect((await r.fd.catchUp()).taken).toBe(0);
    expect(r.gets.length).toBe(before);
  });

  it("stops asking once a finished test's jumps are in; a test with none yet is still asked about", async () => {
    const r = await ready();
    r.replies.push({ ok: true, body: { state: "opening" } });
    await r.fd.start(DEV);
    const closed = { lease: { state: "closed", since: 1, code: null } };
    r.answer(`/h/1/fd/${FEED}`, r.view(closed));
    expect((await r.fd.catchUp()).following).toBe(true);
    r.tick(GRACE_MS + 1);
    r.answer(`/h/1/fd/${FEED}`, r.view(closed));
    expect((await r.fd.catchUp()).following).toBe(false);
    r.answer(`/h/1/fd/${FEED}`, r.view({ ...closed, items: [{ seq: 9, ct: await sealed(result("late")) }] }));
    expect((await r.fd.catchUp()).taken).toBe(1);
    const asked = r.gets.length;
    expect(await r.fd.catchUp()).toEqual({ taken: 0, following: false, failed: false });
    expect(r.gets.length).toBe(asked);
    r.answer(`/h/1/fd/${FEED}`, r.view({ ...closed, items: [{ seq: 10, ct: await sealed(result("later")) }] }));
    expect((await r.fd.catchUp(true)).taken).toBe(1);
    r.tick(LATE_ASK_MS + 1);
    r.answer(`/h/1/fd/${FEED}`, r.view({ ...closed, items: [{ seq: 11, ct: await sealed(result("latest")) }] }));
    expect((await r.fd.catchUp()).taken).toBe(1);
  });
});

describe("following", () => {
  function clock() {
    const timers: { fn: () => void; ms: number }[] = [];
    return {
      timers,
      setTimer: (fn: () => void, ms: number) => {
        const t = { fn, ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t: unknown) => {
        const i = timers.indexOf(t as (typeof timers)[number]);
        if (i >= 0) timers.splice(i, 1);
      },
      next: async () => {
        const t = timers.shift();
        t?.fn();
        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => setTimeout(r, 0));
        return t?.ms;
      },
    };
  }
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  it("asks every 3 s while the profile is made or the lease is open, backs off after errors, and stops when idle", async () => {
    const r = rig();
    r.replies.push(PROFILE_OK());
    await r.fd.register(DEV, { birth: "1990-05", gender: "Male" });
    const c = clock();
    const seen: FetchResult[] = [];
    r.answer(
      `/h/1/fd/${FEED}`,
      r.view({ profile: { state: "creating", label: "K7Q2" } }),
      r.json({ err: "slow" }, 429),
      r.json({ err: "slow" }, 429),
      r.view({ profile: { state: "ready", label: "K7Q2", name: "20261124200002 K7Q2" } }),
    );
    const stop = r.fd.follow(DEV, { visible: () => true, onVisible: () => () => {}, onResult: (x) => seen.push(x), ...c });
    await settle();
    expect(c.timers.map((t) => t.ms)).toEqual([3_000]);
    expect(await c.next()).toBe(3_000);
    expect(c.timers.map((t) => t.ms)).toEqual([3_000]);
    await c.next();
    expect(c.timers.map((t) => t.ms)).toEqual([6_000]);
    await c.next();
    expect(c.timers).toEqual([]);
    expect(seen.map((x) => (x.ok ? x.view.profile.state : x.code))).toEqual(["creating", "slow", "slow", "ready"]);
    stop();
  });

  it("keeps asking, backing off, while a result can't be stored (the database is held in another tab), then stops once it is", async () => {
    const r = rig();
    r.replies.push(PROFILE_OK(EXT, FEED, "ready"));
    await r.fd.register(DEV, { birth: "1990-05", gender: "Male" });
    const c = clock();
    const seen: FetchResult[] = [];
    r.answer(`/h/1/fd/${FEED}`, r.view({ items: [{ seq: 1, ct: await sealed(result("a")) }] }));
    r.failIngest(true);
    const stop = r.fd.follow(DEV, { visible: () => true, onVisible: () => () => {}, onResult: (x) => seen.push(x), ...c });
    await vi.waitFor(() => expect(c.timers.map((t) => t.ms)).toEqual([3_000]));
    await c.next();
    await vi.waitFor(() => expect(c.timers.map((t) => t.ms)).toEqual([6_000]));
    r.failIngest(false);
    await c.next();
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(c.timers.map((t) => t.ms)).toEqual([]);
    expect(seen.map((x) => (x.ok ? x.unsaved : x.code))).toEqual([true, true, false]);
    expect(r.ingested.map((d) => d.id)).toEqual(["a"]);
    stop();
  });

  it("watches the device every 3 s while visible, says each state, backs off when it can't ask, and stops", async () => {
    const r = rig();
    const c = clock();
    const states: unknown[] = [];
    let shown = true;
    let back: (() => void) | null = null;
    r.answer(
      `/h/1/dev/${DEV}`,
      r.json({ kind: "forcedecks", name: "ForceDecks", state: "in_use", since: T0 }),
      r.json({ kind: "forcedecks", name: "ForceDecks", state: "unavailable", since: T0 }),
      r.json({ err: "slow" }, 429),
      r.json({ kind: "forcedecks", name: "ForceDecks", state: "available", since: T0 }),
    );
    const stop = r.fd.followDevice(DEV, {
      visible: () => shown,
      onVisible: (fn) => {
        back = fn;
        return () => {
          back = null;
        };
      },
      onState: (x) => states.push(x),
      ...c,
    });
    await settle();
    expect(states).toEqual(["in_use"]);
    expect(c.timers.map((t) => t.ms)).toEqual([3_000]);
    await c.next();
    expect(states).toEqual(["in_use", "unavailable"]);
    await c.next();
    expect(states).toEqual(["in_use", "unavailable"]);
    expect(c.timers.map((t) => t.ms)).toEqual([3_000]);
    shown = false;
    await c.next();
    expect(c.timers).toEqual([]);
    shown = true;
    (back as (() => void) | null)?.();
    await settle();
    expect(states).toEqual(["in_use", "unavailable", "available"]);
    stop();
    expect(c.timers).toEqual([]);
    expect(back).toBeNull();
  });

  it("doesn't ask while the page is hidden, and asks again when it's back", async () => {
    const r = rig();
    r.replies.push(PROFILE_OK());
    await r.fd.register(DEV, { birth: "1990-05", gender: "Male" });
    r.answer(`/h/1/fd/${FEED}`, r.view({ profile: { state: "creating", label: "K7Q2" } }));
    const c = clock();
    let shown = false;
    let back: () => void = () => {};
    const stop = r.fd.follow(DEV, {
      visible: () => shown,
      onVisible: (fn) => {
        back = fn;
        return () => {};
      },
      onResult: () => {},
      ...c,
    });
    await settle();
    expect(r.gets.length).toBe(0);
    shown = true;
    back();
    await settle();
    expect(r.gets.length).toBe(1);
    stop();
    expect(c.timers).toEqual([]);
  });

  it("keeps asking for 5 minutes after the lease ends, for a last result, then stops", async () => {
    const r = rig();
    r.replies.push(PROFILE_OK(EXT, FEED, "ready"));
    await r.fd.register(DEV, { birth: "1990-05", gender: "Male" });
    r.answer(`/h/1/fd/${FEED}`, r.view({ lease: { state: "closed", device: DEV, since: T0 } }));
    const view = (await r.fd.check(DEV)) as Extract<FetchResult, { ok: true }>;
    expect(r.fd.following(DEV, view.view)).toBe(true);
    r.tick(GRACE_MS + 1);
    expect(r.fd.following(DEV, view.view)).toBe(false);
  });
});
