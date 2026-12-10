import { x25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it } from "vitest";
import {
  createDynamoSelf,
  DYNAMO_INFO,
  type DynamoSample,
  type DynamoState,
  gateOf,
  LOW_BATTERY,
  openDynamoLive,
  readDynamoSession,
  STILL_REMIND_MS,
} from "../src/client/devices/dynamo/dynamo-flow.ts";
import { dynamoPage } from "../src/client/devices/dynamo/dynamo-model.ts";
import type { EventSourceLike } from "../src/client/devices/lab-session-flow.ts";
import { hpkeSeal } from "../src/client/lib/health/proto/hpke.ts";
import type { Failure } from "../src/client/lib/health/proto/request.ts";

const SK = x25519.utils.randomSecretKey();
const PK = Buffer.from(x25519.getPublicKey(SK)).toString("base64url");
const ME = "c".repeat(64);
const T0 = Date.UTC(2026, 11, 10, 3, 0, 0);
const DEV = "dynamo-01";
const S1 = "019b0000-0000-7000-8000-0000000000d1";
const S2 = "019b0000-0000-7000-8000-0000000000d2";
const FEED1 = "A".repeat(43);
const FEED2 = "B".repeat(43);
const PICK = { mode: "force", side: "left", movement: "shoulder_flexion" } as const;

async function sealed(payload: Record<string, unknown>, info = DYNAMO_INFO): Promise<string> {
  const { enc, ct } = await hpkeSeal(x25519.getPublicKey(SK), new TextEncoder().encode(JSON.stringify(payload)), { info });
  return Buffer.from([...enc, ...ct]).toString("base64url");
}
const result = (id: string, side: string) => ({
  v: 1,
  id,
  device: DEV,
  src: `lab:${DEV}`,
  at: T0,
  tz: 480,
  obs: [{ code: "x:dynamo/session", v: null, u: "", t: T0, end: T0 + 5000, s: side }],
});

type Reply = { ok: true; body: Record<string, unknown> } | Failure;

function rig() {
  const now = T0;
  const scratch = new Map<string, unknown>();
  const posts: { path: string; type: string; body: Record<string, unknown> }[] = [];
  const replies: Reply[] = [];
  const answers = new Map<string, Response>();
  const ingested: Record<string, unknown>[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const dynamo = createDynamoSelf({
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
        const path = String(url).replace("https://api.example", "").replace(/\?.*$/, "");
        const r = answers.get(path);
        if (!r) throw new TypeError("offline");
        return r.clone();
      },
    },
    ingest: async (doc) => {
      ingested.push(doc);
      return "saved";
    },
    me: () => ME,
    now: () => now,
  });
  const session = (id: string, side: string, over: Record<string, unknown> = {}) => ({
    id,
    state: "open",
    from: T0,
    mode: "force",
    side,
    movement: "shoulder_flexion",
    ...over,
  });
  return {
    dynamo,
    posts,
    replies,
    ingested,
    scratch,
    answer: (feed: string, body: unknown) => answers.set(`/h/1/dynamo/${feed}`, json(body)),
    raw: (feed: string, res: Response) => answers.set(`/h/1/dynamo/${feed}`, res),
    session,
  };
}

describe("handheld dynamometer test, against the backend", () => {
  it("starts with mode, side and movement in the signed request and keeps the session and feed", async () => {
    const r = rig();
    r.replies.push({ ok: true, body: { session: S1, mode: "force", side: "left", movement: "shoulder_flexion", feed: FEED1 } });
    expect(await r.dynamo.start(DEV, PICK)).toEqual({ ok: true, session: S1, closed: null });
    expect(r.posts).toEqual([
      {
        path: "/h/1/dynamo",
        type: "health/dynamo",
        body: { op: "start", device: DEV, pk: PK, mode: "force", side: "left", movement: "shoulder_flexion" },
      },
    ]);
    expect(await r.dynamo.saved(DEV)).toEqual({ session: S1, feed: FEED1 });
  });

  it("refuses a movement id the backend would reject, without asking it", async () => {
    const r = rig();
    expect(await r.dynamo.start(DEV, { ...PICK, movement: "Shoulder Flexion" })).toEqual({ ok: false, code: "bad" });
    expect(r.posts).toEqual([]);
  });

  it("passes on busy when someone else is using the device", async () => {
    const r = rig();
    r.replies.push({ ok: false, code: "busy", status: 409 });
    expect(await r.dynamo.start(DEV, PICK)).toMatchObject({ ok: false, code: "busy" });
    expect(await r.dynamo.saved(DEV)).toBeNull();
  });

  it("after switching side, still collects the first side's result from its own feed and then lets it go", async () => {
    const r = rig();
    r.replies.push({ ok: true, body: { session: S1, feed: FEED1 } });
    await r.dynamo.start(DEV, PICK);
    r.replies.push({ ok: true, body: { session: S2, feed: FEED2, closed: S1 } });
    expect(await r.dynamo.start(DEV, { ...PICK, side: "right" })).toEqual({ ok: true, session: S2, closed: S1 });
    r.answer(FEED1, {
      session: r.session(S1, "left", { state: "closed", to: T0 + 5000, reason: "switch", result: "pending" }),
      items: [],
      more: false,
    });
    r.answer(FEED2, { session: r.session(S2, "right"), items: [], more: false });
    const first = await r.dynamo.check(DEV);
    expect(first).toMatchObject({ ok: true, taken: 0, older: 1, session: { id: S2, side: "right" } });
    r.answer(FEED1, {
      session: r.session(S1, "left", { state: "closed", to: T0 + 5000, reason: "switch", result: "ready" }),
      items: [{ seq: 7, ct: await sealed(result(S1, "left")) }],
      more: false,
    });
    const second = await r.dynamo.check(DEV);
    expect(second).toMatchObject({ ok: true, taken: 1, older: 0 });
    expect(r.ingested.map((d) => d.id)).toEqual([S1]);
    expect((await r.dynamo.check(DEV)).ok && r.ingested.length).toBe(1);
  });

  it("lets go of a feed the backend doesn't know, for an older side and for the current one, instead of asking again", async () => {
    const r = rig();
    const unknown = () =>
      new Response(JSON.stringify({ err: "unknown" }), { status: 404, headers: { "content-type": "application/json" } });
    r.replies.push({ ok: true, body: { session: S1, feed: FEED1 } });
    await r.dynamo.start(DEV, PICK);
    r.replies.push({ ok: true, body: { session: S2, feed: FEED2, closed: S1 } });
    await r.dynamo.start(DEV, { ...PICK, side: "right" });
    r.raw(FEED1, unknown());
    r.answer(FEED2, { session: r.session(S2, "right"), items: [], more: false });
    expect(await r.dynamo.check(DEV)).toMatchObject({ ok: true, older: 0 });
    r.raw(FEED2, unknown());
    expect(await r.dynamo.check(DEV)).toEqual({ ok: false, code: "none" });
    expect(await r.dynamo.saved(DEV)).toBeNull();
    expect(await r.dynamo.catchUp()).toEqual({ taken: 0, following: false });
  });

  it("only opens results sealed for the dynamometer", async () => {
    const r = rig();
    r.replies.push({ ok: true, body: { session: S1, feed: FEED1 } });
    await r.dynamo.start(DEV, PICK);
    r.answer(FEED1, {
      session: r.session(S1, "left", { state: "closed", to: T0 + 5000, reason: "user", result: "ready" }),
      items: [{ seq: 1, ct: await sealed(result(S1, "left"), new TextEncoder().encode("zu-health-bike-1")) }],
      more: false,
    });
    expect(await r.dynamo.check(DEV)).toMatchObject({ ok: true, taken: 0, bad: 1 });
  });

  it("reads a session only with a known mode, side and movement", () => {
    const base = {
      id: S1,
      state: "closed",
      from: T0,
      to: T0 + 1000,
      mode: "rom",
      side: "right",
      movement: "shoulder_flexion",
      reason: "switch",
      result: "empty",
    };
    expect(readDynamoSession(base)).toMatchObject({ mode: "rom", side: "right", reason: "switch", result: "empty" });
    expect(readDynamoSession({ ...base, side: "both" })).toBeNull();
    expect(readDynamoSession({ ...base, mode: "speed" })).toBeNull();
  });
});

describe("handheld dynamometer live stream", () => {
  it("reads state and one-second samples, and drops malformed ones", () => {
    const fns = new Map<string, (d: string | null) => void>();
    const src: EventSourceLike = { on: (t, fn) => fns.set(t, fn), close: () => {} };
    const states: DynamoState[] = [];
    const samples: DynamoSample[] = [];
    let url = "";
    openDynamoLive(
      { base: "https://api.example" },
      DEV,
      { state: (s) => states.push(s), sample: (s) => samples.push(s), connected: () => {} },
      (u) => {
        url = u;
        return src;
      },
    );
    expect(url).toBe(`https://api.example/h/1/dynamo/${DEV}/live`);
    fns.get("state")?.(JSON.stringify({ state: "available", detail: "streaming", since: T0, open: 1 }));
    fns.get("sample")?.(JSON.stringify({ at: T0, mode: "force", v: [-3.2, 1, 45.7], peak: 47, battery: 18, bad: false }));
    fns.get("sample")?.(JSON.stringify({ at: T0, mode: "force", v: [1, 2, 3, 4, 5, 6], peak: 6, battery: 50, bad: false }));
    fns.get("sample")?.(JSON.stringify({ at: T0, mode: "speed", v: [1], peak: 1, battery: 50, bad: false }));
    expect(states).toEqual([{ state: "available", detail: "streaming", since: T0, open: 1 }]);
    expect(samples).toEqual([{ at: T0, mode: "force", v: [-3.2, 1, 45.7], peak: 47, battery: 18, bad: false }]);
  });

  it("tells why the device can't start, and says busy only when it isn't this person's test", () => {
    const st = (state: DynamoState["state"], detail: DynamoState["detail"]): DynamoState => ({ state, detail, since: null, open: 0 });
    expect(gateOf(null, false)).toBe("waiting");
    expect(gateOf(st("available", "idle"), false)).toBe("ready");
    expect(gateOf(st("unavailable", "no_device"), false)).toBe("no_device");
    expect(gateOf(st("unavailable", "low_battery"), false)).toBe("low_battery");
    expect(gateOf(st("available", "no_heartbeat"), false)).toBe("down");
    expect(gateOf(st("in_use", "streaming"), false)).toBe("busy");
    expect(gateOf(st("in_use", "streaming"), true)).toBe("ready");
  });
});

describe("handheld dynamometer page", () => {
  const open = { mode: "rom" as const, state: "open" as const, from: T0, to: null, reason: null, result: null };
  const base = { gate: "ready" as const, mine: null, firstAt: null, battery: null, refused: null, unsaved: false, now: T0 };
  const page = (p: Partial<Parameters<typeof dynamoPage>[0]>) => dynamoPage({ ...base, ...p }, LOW_BATTERY, STILL_REMIND_MS);

  it("asks to hold still before the first angle sample, again after 20 seconds, then measures", () => {
    expect(page({ mine: open })).toMatchObject({ phase: "prep", prep: "still", canStart: false });
    expect(page({ mine: open, now: T0 + STILL_REMIND_MS })).toMatchObject({ phase: "prep", prep: "still_again" });
    expect(page({ mine: open, firstAt: T0 + 3000 })).toMatchObject({ phase: "measuring", prep: null });
  });

  it("says not to touch the device while force zeroes", () => {
    expect(page({ mine: { ...open, mode: "force" } })).toMatchObject({ phase: "prep", prep: "zeroing" });
  });

  it("warns on low battery, and explains a refused start", () => {
    expect(page({ battery: 15 }).lowBattery).toBe(true);
    expect(page({ battery: 20 }).lowBattery).toBe(false);
    expect(page({ refused: "busy" })).toMatchObject({ hint: "busy", canStart: true });
    expect(page({ gate: "busy" })).toMatchObject({ hint: "busy", canStart: false });
  });

  it("follows the result after the test ends", () => {
    const closed = { ...open, state: "closed" as const, to: T0 + 9000, reason: "user" };
    expect(page({ mine: { ...closed, result: "pending" }, now: T0 + 10_000 }).phase).toBe("sorting");
    expect(page({ mine: { ...closed, result: "ready" }, now: T0 + 10_000 }).phase).toBe("saved");
    expect(page({ mine: { ...closed, result: "empty" }, now: T0 + 10_000 }).phase).toBe("empty");
    expect(page({ mine: { ...closed, result: "ready" }, unsaved: true, now: T0 + 10_000 }).phase).toBe("unsaved");
  });
});

describe("movement list", () => {
  it("shows all seven movements in production too, grip first, each with one mode and a pose", async () => {
    const { movementsFor } = await import("../src/client/devices/dynamo/dynamo-movements.ts");
    const all = movementsFor(false);
    expect(movementsFor(true).map((m) => m.id)).toEqual(all.map((m) => m.id));
    expect(all.map((m) => m.id)).toEqual([
      "grip",
      "shoulder_flexion",
      "shoulder_extension",
      "shoulder_abduction",
      "shoulder_er",
      "shoulder_ir",
      "elbow_flexion",
    ]);
    for (const m of all) {
      expect(m.modes).toHaveLength(1);
      expect(/^[a-z][a-z0-9_]{1,39}$/.test(m.id)).toBe(true);
      expect(m.pose().length).toBeGreaterThan(0);
    }
    expect(all.find((m) => m.id === "grip")?.modes).toEqual(["force"]);
  });
});
