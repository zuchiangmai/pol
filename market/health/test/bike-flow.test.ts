import { x25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it, vi } from "vitest";
import {
  BIKE_INFO,
  type BikeCheck,
  createBikeSelf,
  type EventSourceLike,
  HR_WARN_MS,
  openLive,
  readinessOf,
  readSession,
} from "../src/client/devices/bike/bike-flow.ts";
import { bikePage, ENDED_SHOWN_MS } from "../src/client/devices/bike/bike-model.ts";
import { KEEP_MS } from "../src/client/devices/station-flow.ts";
import { normalizedPower } from "../src/client/lib/health/lab/bike.ts";
import { hpkeSeal } from "../src/client/lib/health/proto/hpke.ts";
import type { Failure } from "../src/client/lib/health/proto/request.ts";

const SK = x25519.utils.randomSecretKey();
const PK = Buffer.from(x25519.getPublicKey(SK)).toString("base64url");
const ME = "c".repeat(64);
const T0 = Date.UTC(2026, 10, 30, 3, 0, 0);
const DEV = "kickr-01";
const S1 = "019ad3a0-0000-7000-8000-0000000000a1";
const S2 = "019ad3a0-0000-7000-8000-0000000000a2";
const FEED = "F".repeat(43);

async function sealed(payload: Record<string, unknown>, info = BIKE_INFO): Promise<string> {
  const { enc, ct } = await hpkeSeal(x25519.getPublicKey(SK), new TextEncoder().encode(JSON.stringify(payload)), { info });
  return Buffer.from([...enc, ...ct]).toString("base64url");
}
const ride = (id: string, extra: Record<string, unknown> = {}) => ({
  v: 1,
  id,
  device: DEV,
  src: `lab:${DEV}`,
  at: T0,
  tz: 480,
  obs: [{ code: "x:bike/session", v: null, u: "", t: T0, end: T0 + 60_000 }],
  ...extra,
});

type Reply = { ok: true; body: Record<string, unknown> } | Failure;

function rig() {
  let now = T0;
  const scratch = new Map<string, unknown>();
  const posts: { path: string; type: string; body: Record<string, unknown> }[] = [];
  const replies: Reply[] = [];
  const gets: string[] = [];
  const answers = new Map<string, Response[]>();
  const ingested: Record<string, unknown>[] = [];
  const db = { shut: false, refuses: "" };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const bike = createBikeSelf({
    scratch: { get: async (k) => scratch.get(k), set: async (k, v) => void scratch.set(k, v) },
    keys: {
      registeredPk: async () => PK,
      register: async () => ({ ok: true, pk: PK }),
      secret: async () => SK,
      post: async <T>(path: string, type: string, body: Record<string, unknown>) => {
        posts.push({ path, type, body });
        return (replies.shift() ?? { ok: false, code: "network" }) as { ok: true; body: T } | Failure;
      },
    },
    net: {
      base: "https://api.example",
      fetch: async (url) => {
        const path = String(url).replace("https://api.example", "");
        gets.push(path);
        const q = answers.get(path.replace(/\?.*$/, ""));
        if (!q?.length) throw new TypeError("offline");
        return ((q.length > 1 ? q.shift() : q[0]) as Response).clone();
      },
    },
    ingest: async (doc) => {
      if (db.shut) throw new Error("closed");
      if (doc.id === db.refuses) throw Object.assign(new Error("bad_result: value"), { code: "bad_result" });
      const seen = ingested.some((d) => d.id === doc.id);
      ingested.push(doc);
      return seen ? "seen" : "saved";
    },
    me: () => ME,
    now: () => now,
  });
  const session = (over: Record<string, unknown> = {}) => ({ id: S1, state: "open", from: T0, ...over });
  const feed = (over: Record<string, unknown> = {}, items: unknown[] = [], more = false) => json({ session: session(over), items, more });
  return {
    bike,
    scratch,
    posts,
    replies,
    gets,
    ingested,
    db,
    json,
    feed,
    answer: (path: string, ...rs: Response[]) => answers.set(path, rs),
    tick: (ms: number) => (now += ms),
  };
}

const started = async (r: ReturnType<typeof rig>) => {
  r.replies.push({ ok: true, body: { session: S1, feed: FEED } });
  return r.bike.start(DEV);
};

describe("power bike test, against the backend", () => {
  it("starts with the person's key, signed, and keeps the test and its feed", async () => {
    const r = rig();
    expect(await started(r)).toEqual({ ok: true, session: S1 });
    expect(r.posts).toEqual([{ path: "/h/1/bike", type: "health/bike", body: { op: "start", device: DEV, pk: PK } }]);
    expect(await r.bike.saved(DEV)).toEqual({ session: S1, feed: FEED });
  });

  it("passes the backend's not_ready on as it is (409: the bike or the strap isn't working) and keeps nothing", async () => {
    const r = rig();
    r.replies.push({ ok: false, code: "not_ready", status: 409 });
    expect(await r.bike.start(DEV)).toEqual({ ok: false, code: "not_ready", status: 409 });
    expect(await r.bike.saved(DEV)).toBeNull();
  });

  it("refuses a feed or session of the wrong shape, and a malformed device without asking", async () => {
    const r = rig();
    r.replies.push({ ok: true, body: { session: "nope", feed: FEED } });
    expect(await r.bike.start(DEV)).toEqual({ ok: false, code: "server" });
    expect(await r.bike.start("Bad Device")).toEqual({ ok: false, code: "gone" });
    expect(r.posts).toHaveLength(1);
  });

  it("stops the test it started, by its id", async () => {
    const r = rig();
    expect(await r.bike.stop(DEV)).toEqual({ ok: false, code: "none" });
    await started(r);
    r.replies.push({ ok: true, body: {} });
    expect(await r.bike.stop(DEV)).toEqual({ ok: true });
    expect(r.posts.at(-1)?.body).toEqual({ op: "stop", session: S1 });
  });

  it("opens each sealed result, ingests it under this account, and moves the cursor past it", async () => {
    const r = rig();
    await started(r);
    r.answer(
      `/h/1/bike/${FEED}`,
      r.feed({ state: "closed", to: T0 + 60_000, reason: "user", result: "ready" }, [{ seq: 4, ct: await sealed(ride(S1)) }]),
    );
    const got = await r.bike.check(DEV);
    expect(got).toMatchObject({ ok: true, taken: 1, bad: 0, session: { state: "closed", reason: "user", result: "ready" } });
    expect(r.ingested[0]).toMatchObject({ v: 1, id: S1, uid: ME, src: `lab:${DEV}`, at: T0, tz: 480 });
    expect(r.gets).toEqual([`/h/1/bike/${FEED}?after=0`]);
    await r.bike.check(DEV);
    expect(r.gets.at(-1)).toBe(`/h/1/bike/${FEED}?after=4`);
  });

  it("counts a result sealed for another purpose, or naming another bike, as bad, and steps past it", async () => {
    const r = rig();
    await started(r);
    r.answer(
      `/h/1/bike/${FEED}`,
      r.feed({ state: "closed", result: "ready" }, [
        { seq: 1, ct: await sealed(ride(S1), new TextEncoder().encode("zu-health-fd-1")) },
        { seq: 2, ct: await sealed(ride(S2, { device: "kickr-02" })) },
      ]),
    );
    expect(await r.bike.check(DEV)).toMatchObject({ ok: true, taken: 0, bad: 2 });
    expect(r.ingested).toEqual([]);
    r.answer(`/h/1/bike/${FEED}`, r.feed({ state: "closed", result: "ready" }));
    expect(await r.bike.check(DEV)).toMatchObject({ ok: true, taken: 0, bad: 2 });
  });

  it("steps past a result the database will never take, and saves the ones after it", async () => {
    const r = rig();
    await started(r);
    r.db.refuses = S1;
    r.answer(
      `/h/1/bike/${FEED}`,
      r.feed({ state: "closed", result: "ready" }, [
        { seq: 1, ct: await sealed(ride(S1)) },
        { seq: 2, ct: await sealed(ride(S2)) },
      ]),
    );
    expect(await r.bike.check(DEV)).toMatchObject({ ok: true, taken: 1, bad: 1 });
    expect(r.ingested.map((d) => d.id)).toEqual([S2]);
  });

  it("follows while the test is open or its result is being put together, and stops once it is ready or empty", () => {
    const { bike } = rig();
    const s = (o: Record<string, unknown>) =>
      readSession({ id: S1, state: "closed", from: T0, ...o }) as NonNullable<ReturnType<typeof readSession>>;
    expect(bike.following(s({ state: "open" }))).toBe(true);
    expect(bike.following(s({ result: "pending", reason: "idle" }))).toBe(true);
    expect(bike.following(s({ result: "ready", reason: "user" }))).toBe(false);
    expect(bike.following(s({ result: "empty", reason: "no_hr" }))).toBe(false);
    expect(s({ result: "ready", reason: "desk" }).reason).toBe("desk");
    expect(s({ result: "ready", reason: "later" }).reason).toBeNull();
    expect(s({ holder: "other" }).moved).toBe(true);
    expect(s({ holder: "this" }).moved).toBeUndefined();
    expect(s({}).moved).toBeUndefined();
  });

  it("a result the database can't take (held in another tab) is reported unsaved, keeps its place, and is taken once it can", async () => {
    const r = rig();
    await started(r);
    r.answer(
      `/h/1/bike/${FEED}`,
      r.feed({ state: "closed", to: T0 + 60_000, reason: "user", result: "ready" }, [{ seq: 4, ct: await sealed(ride(S1)) }]),
    );
    r.db.shut = true;
    expect(await r.bike.check(DEV)).toMatchObject({ ok: true, taken: 0, unsaved: true, session: { result: "ready" } });
    expect(r.ingested).toEqual([]);
    r.db.shut = false;
    expect(await r.bike.check(DEV)).toMatchObject({ ok: true, taken: 1, unsaved: false });
    expect(r.gets).toEqual([`/h/1/bike/${FEED}?after=0`, `/h/1/bike/${FEED}?after=0`]);
    expect(r.ingested).toHaveLength(1);
  });

  it("keeps asking, backing off, while a ready result is unsaved, even though the test has ended", async () => {
    const r = rig();
    await started(r);
    r.answer(
      `/h/1/bike/${FEED}`,
      r.feed({ state: "closed", to: T0 + 60_000, reason: "user", result: "ready" }, [{ seq: 4, ct: await sealed(ride(S1)) }]),
    );
    r.db.shut = true;
    const timers: { fn: () => void; ms: number }[] = [];
    const seen: BikeCheck[] = [];
    r.bike.follow(DEV, {
      visible: () => true,
      onVisible: () => () => {},
      onResult: (x) => seen.push(x),
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: () => {},
    });
    await vi.waitFor(() => expect(timers.map((x) => x.ms)).toEqual([3000]));
    timers.shift()?.fn();
    await vi.waitFor(() => expect(timers.map((x) => x.ms)).toEqual([6000]));
    r.db.shut = false;
    timers.shift()?.fn();
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(seen.map((x) => (x.ok ? x.unsaved : x.code))).toEqual([true, true, false]);
    expect(r.ingested).toHaveLength(1);
    expect(timers).toHaveLength(0);
  });

  it("asks every 3 s while following, waits while the page is hidden, and stops on an ended test", async () => {
    const r = rig();
    await started(r);
    r.answer(
      `/h/1/bike/${FEED}`,
      r.feed(),
      r.feed({ state: "closed", reason: "idle", result: "pending" }),
      r.feed({ state: "closed", reason: "idle", result: "empty" }),
    );
    const timers: { fn: () => void; ms: number }[] = [];
    const seen: BikeCheck[] = [];
    let visible = true;
    let wake: () => void = () => {};
    r.bike.follow(DEV, {
      visible: () => visible,
      onVisible: (fn) => {
        wake = fn;
        return () => {};
      },
      onResult: (x) => seen.push(x),
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: () => {},
    });
    await new Promise((res) => setTimeout(res, 0));
    expect(timers.map((x) => x.ms)).toEqual([3000]);
    visible = false;
    timers.shift()?.fn();
    await new Promise((res) => setTimeout(res, 0));
    expect(seen).toHaveLength(1);
    visible = true;
    wake();
    await new Promise((res) => setTimeout(res, 0));
    timers.shift()?.fn();
    await new Promise((res) => setTimeout(res, 0));
    expect(seen.map((x) => (x.ok ? `${x.session.state}/${x.session.result}` : x.code))).toEqual([
      "open/null",
      "closed/pending",
      "closed/empty",
    ]);
    expect(timers).toHaveLength(0);
  });

  it("catches up on opening the app for a test started in the last week, not an older one, nor after the account went", async () => {
    const r = rig();
    await started(r);
    r.answer(`/h/1/bike/${FEED}`, r.feed({ state: "open", result: null }, []));
    expect(await r.bike.catchUp()).toEqual({ taken: 0, following: true, failed: false });
    r.tick(KEEP_MS + 1);
    const asked = r.gets.length;
    expect((await r.bike.catchUp()).taken).toBe(0);
    expect(r.gets.length).toBe(asked);
    await r.bike.forget();
    expect(await r.bike.saved(DEV)).toBeNull();
  });

  it("stops asking once a ride's result is in, and asks again for the next ride", async () => {
    const r = rig();
    await started(r);
    r.answer(`/h/1/bike/${FEED}`, r.feed({ state: "closed", result: "ready" }, [{ seq: 1, ct: await sealed(ride(S1)) }]));
    expect(await r.bike.catchUp()).toEqual({ taken: 1, following: false, failed: false });
    const asked = r.gets.length;
    expect(await r.bike.catchUp()).toEqual({ taken: 0, following: false, failed: false });
    expect(r.gets.length).toBe(asked);
    await started(r);
    r.answer(`/h/1/bike/${FEED}`, r.feed({ state: "open", result: null }, []));
    expect((await r.bike.catchUp()).following).toBe(true);
  });

  it("offline: a feed it can't reach is a network failure, and what it kept stays", async () => {
    const r = rig();
    await started(r);
    expect(await r.bike.check(DEV)).toEqual({ ok: false, code: "network" });
    expect(await r.bike.saved(DEV)).toEqual({ session: S1, feed: FEED });
    expect(await r.bike.catchUp()).toEqual({ taken: 0, following: false, failed: true });
  });
});

describe("the bike's public stream", () => {
  function source() {
    const fns = new Map<string, (data: string | null) => void>();
    let url = "";
    let closed = false;
    const make = (u: string): EventSourceLike => {
      url = u;
      return { on: (type, fn) => fns.set(type, fn), close: () => (closed = true) };
    };
    return { make, emit: (type: string, data: string | null) => fns.get(type)?.(data), url: () => url, closed: () => closed };
  }

  it("listens at /h/1/bike/<id>/live without signing, reads sample and state, skips what is malformed, and closes", () => {
    const s = source();
    const got: unknown[] = [];
    const stop = openLive(
      { base: "https://api.example" },
      DEV,
      { state: (x) => got.push(x), sample: (x) => got.push(x), connected: (x) => got.push(x) },
      s.make,
    );
    expect(s.url()).toBe("https://api.example/h/1/bike/kickr-01/live");
    s.emit("open", null);
    s.emit("state", JSON.stringify({ state: "available", detail: "no_hr", since: T0, open: 2 }));
    s.emit("sample", JSON.stringify({ at: T0, power: 180, cadence: 88, speed: 8.4, distance: 1200, hr: null }));
    s.emit("sample", "{not json");
    s.emit("state", JSON.stringify({ state: "unavailable", detail: "releasing", since: T0, open: 0 }));
    s.emit("state", JSON.stringify({ state: "asleep" }));
    s.emit("error", null);
    expect(got).toEqual([
      true,
      { state: "available", detail: "no_hr", since: T0, open: 2 },
      { at: T0, power: 180, cadence: 88, speed: 8.4, distance: 1200, hr: null },
      { state: "unavailable", detail: "releasing", since: T0, open: 0 },
      false,
    ]);
    stop();
    expect(s.closed()).toBe(true);
  });

  it("is ready only when the bike and the strap both work", () => {
    const st = (state: "available" | "in_use" | "unavailable", detail: string | null = null) =>
      ({ state, detail, since: T0, open: 0 }) as Parameters<typeof readinessOf>[0];
    const beat = { at: T0, power: 0, cadence: 0, speed: 0, distance: 0, hr: 72 };
    expect(readinessOf(null, null)).toBe("waiting");
    expect(readinessOf(st("unavailable", "releasing"), beat)).toBe("releasing");
    expect(readinessOf(st("available"), beat)).toBe("ready");
    expect(readinessOf(st("in_use"), beat)).toBe("ready");
    expect(readinessOf(st("available", "no_hr"), beat)).toBe("no_hr");
    expect(readinessOf(st("available"), { ...beat, hr: null })).toBe("no_hr");
    expect(readinessOf(st("unavailable", "no_bike"), beat)).toBe("no_bike");
    expect(readinessOf(st("unavailable", "no_heartbeat"), beat)).toBe("down");
    expect(readinessOf(st("unavailable"), beat)).toBe("down");
  });
});

describe("power bike page", () => {
  const open = { state: "open" as const, from: T0, to: null, reason: null, result: null };
  const at = (o: Partial<Parameters<typeof bikePage>[0]>) =>
    bikePage(
      { readiness: "ready", mine: null, lastHr: null, refused: false, unsaved: false, bad: false, connected: true, now: T0, ...o },
      HR_WARN_MS,
    );

  it("lets a test start only when both are ready, and says why not otherwise", () => {
    expect(at({})).toMatchObject({ phase: "idle", canStart: true, hint: null });
    expect(at({ readiness: "no_hr" })).toMatchObject({ canStart: false, hint: "no_hr" });
    expect(at({ readiness: "no_bike" })).toMatchObject({ canStart: false, hint: "no_bike" });
    expect(at({ readiness: "waiting" })).toMatchObject({ canStart: false, hint: "waiting" });
  });

  it("says the bike wasn't ready after a 409, while still letting the person try again", () => {
    expect(at({ refused: true })).toMatchObject({ phase: "idle", canStart: true, hint: "not_ready" });
  });

  it("warns about the strap after 15 s without a heart rate in a test, not before", () => {
    expect(at({ mine: open, now: T0 + HR_WARN_MS - 1 })).toMatchObject({ phase: "riding", hrWarn: false, canStart: false });
    expect(at({ mine: open, now: T0 + HR_WARN_MS })).toMatchObject({ hrWarn: true, elapsed: HR_WARN_MS });
    expect(at({ mine: open, lastHr: T0 + 10_000, now: T0 + 20_000 })).toMatchObject({ hrWarn: false });
    expect(at({ mine: open, readiness: "no_hr", now: T0 + 1 })).toMatchObject({ hint: null });
  });

  it("shows how a test ended: put together, saved, or empty, with the reason the backend gave", () => {
    const closed = (o: Record<string, unknown>) => ({ ...open, state: "closed" as const, to: T0 + 90_000, ...o });
    expect(at({ mine: closed({ reason: "no_hr", result: "pending" }), now: T0 + 100_000 })).toMatchObject({
      phase: "sorting",
      reason: "no_hr",
      elapsed: 90_000,
    });
    expect(at({ mine: closed({ reason: "idle", result: "ready" }), now: T0 + 100_000 })).toMatchObject({ phase: "saved", reason: "idle" });
    expect(at({ mine: closed({ reason: "user", result: "empty" }), now: T0 + 100_000 })).toMatchObject({ phase: "empty", reason: "user" });
    expect(at({ mine: closed({ reason: "max", result: "ready" }), now: T0 + 90_000 + ENDED_SHOWN_MS })).toMatchObject({
      phase: "idle",
      reason: null,
    });
  });

  it("never says saved while the result isn't stored here, and lets no new test start over it", () => {
    const closed = { ...open, state: "closed" as const, to: T0 + 90_000, reason: "user", result: "ready" as const };
    expect(at({ mine: closed, unsaved: true, now: T0 + 100_000 })).toMatchObject({ phase: "unsaved", canStart: false });
    expect(at({ mine: closed, unsaved: true, now: T0 + 90_000 + ENDED_SHOWN_MS })).toMatchObject({ phase: "unsaved", canStart: false });
    expect(at({ mine: closed, unsaved: false, now: T0 + 100_000 })).toMatchObject({ phase: "saved", canStart: true });
  });
});

describe("normalized power", () => {
  it("is null under 30 s, the power itself when steady, and above the mean when it varies", () => {
    expect(normalizedPower(Array(29).fill(200))).toBeNull();
    expect(normalizedPower(Array(600).fill(200))).toBeCloseTo(200, 9);
    const surges = Array.from({ length: 600 }, (_, i) => (Math.floor(i / 60) % 2 ? 300 : 100));
    const np = normalizedPower(surges) as number;
    expect(np).toBeGreaterThan(200);
    expect(np).toBeLessThan(300);
  });

  it("matches the 30 s rolling mean worked by hand", () => {
    const p = [...Array(30).fill(100), ...Array(30).fill(200)];
    const rolled = Array.from({ length: 31 }, (_, k) => (100 * (30 - k) + 200 * k) / 30);
    const want = (rolled.reduce((s, v) => s + v ** 4, 0) / rolled.length) ** 0.25;
    expect(normalizedPower(p)).toBeCloseTo(want, 9);
  });
});
