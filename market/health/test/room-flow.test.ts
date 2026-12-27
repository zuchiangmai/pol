import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import type { Failure } from "../src/client/lib/health/proto/request.ts";
import { createRoomSelf, type RoomDeps } from "../src/client/room/room-flow.ts";
import { freshDb } from "./sqlite.ts";

interface Step {
  name: string;
  at: number;
  as: string;
  id?: string;
  body?: Record<string, unknown>;
  status: number;
  reply: Record<string, unknown>;
}
const FLOW = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "room", "flow.json"), "utf8")) as { steps: Step[] };
const STAY1 = "stay1_________________";
const STAY2 = "stay2_________________";
const STAY3 = "stay3_________________";

function world(who: string) {
  const db = freshDb();
  seedMetrics(db);
  const steps = FLOW.steps.filter((s) => s.as === who);
  const dev = new Map(FLOW.steps.filter((s) => s.as === "dev").map((s) => [s.id, s]));
  let clock = FLOW.steps[0]?.at ?? 0;
  const h = createHandlers(db, { now: () => clock });
  const store = new Map<string, unknown>();
  const sent: Record<string, unknown>[] = [];
  const deps: RoomDeps = {
    scratch: {
      get: async (k) => store.get(k),
      set: async (k, v) => store.set(k, v),
    },
    box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
    keys: {
      registeredPk: async () => "pk",
      async post<T>(path: string, type: string, body: Record<string, unknown>) {
        expect([path, type]).toEqual(["/h/1/room", "health/room"]);
        const step = steps.shift();
        if (!step) throw new Error(`no step left for ${JSON.stringify(body)}`);
        expect(body, step.name).toEqual(step.body);
        clock = step.at;
        sent.push(body);
        if (step.status !== 200) return { ok: false, code: step.reply.err, status: step.status } as Failure;
        return { ok: true as const, body: step.reply as T };
      },
    },
    net: {
      base: "https://h.test",
      fetch: async (url) => {
        const step = dev.get(String(url).split("/").pop());
        return new Response(JSON.stringify(step?.reply ?? { err: "gone" }), { status: step?.status ?? 410 });
      },
    },
    importRoom: async (a) => h.importRoom(a),
    eraseRoomStay: async (stay) => h.eraseRoomStay({ stay }),
    now: () => clock,
    tz: () => 0,
  };
  return { db, h, room: createRoomSelf(deps), steps, sent };
}

const readings = (db: ReturnType<typeof world>["db"]) =>
  db.all<{ ext: string; code: string; t: number; value: number | null }>(
    `SELECT s.external_id AS ext, m.code, o.start_ms AS t, o.value FROM observation o
       JOIN source s ON s.id = o.source_id JOIN metric m ON m.id = o.metric_id ORDER BY o.start_ms, m.code DESC`,
  );

describe("room flow against the backend's vectors", () => {
  it("plays alice's stay from check-in to leaving and stores what she is owed", async () => {
    const { db, room, steps } = world("alice");
    const east = await room.place("e1-east");
    const west = await room.place("e2-west");
    expect(east).toEqual({ ok: true, place: { name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] } });
    expect(west).toEqual({ ok: true, place: { name: "E2 West", tz: "Asia/Bangkok", sides: [] } });
    if (!east.ok || !west.ok) return;

    expect(await room.checkIn("e1-east", east.place)).toMatchObject({ ok: true, again: false, stay: { stay: STAY1, from: 1796688000000 } });
    expect(await room.checkIn("e1-east", east.place)).toMatchObject({ ok: true, again: true });
    expect(await room.refresh()).toEqual({ ok: true, current: STAY1 });

    expect(await room.pull(STAY1)).toEqual({ ok: true, written: 4, finished: false, more: false });
    const kept = [
      { ext: "e1-east", code: "x:room_temperature", t: 1796688000000, value: 23.5 },
      { ext: "e1-east", code: "x:room_humidity", t: 1796688000000, value: 58 },
      { ext: "e1-east", code: "x:room_temperature", t: 1796688030000, value: 24 },
      { ext: "e1-east/right", code: "x:bed_temperature", t: 1796688120000, value: 30 },
    ];
    expect(readings(db)).toEqual(kept);
    expect(await room.pull(STAY1)).toEqual({ ok: true, written: 0, finished: false, more: false });
    expect(await room.pull(STAY1)).toEqual({ ok: true, written: 0, finished: false, more: false });
    expect(readings(db)).toEqual(kept);

    expect(steps.shift()?.body).toMatchObject({ op: "data", after: 0 });
    expect(await room.checkIn("e2-west", west.place)).toMatchObject({ ok: true, stay: { stay: STAY2 } });
    expect(await room.checkIn("e1-east", east.place)).toEqual({ ok: false, code: "busy", status: 409 });
    expect(await room.refresh()).toEqual({ ok: true, current: STAY2 });
    const stays = await room.stays();
    expect(stays.find((s) => s.stay === STAY1)).toMatchObject({ reason: "moved", to: 1796688600000, finished: false });
    expect(stays.find((s) => s.stay === STAY2)).toMatchObject({ reason: null, to: null });

    expect(await room.pull(STAY1)).toEqual({ ok: true, written: 0, finished: false, more: false });
    expect(readings(db)).toEqual([
      ...kept,
      { ext: "e1-east", code: "x:room_temperature", t: 1796688600000, value: null },
      { ext: "e1-east", code: "x:room_humidity", t: 1796688600000, value: null },
      { ext: "e1-east/right", code: "x:bed_temperature", t: 1796688600000, value: null },
    ]);
    expect((await room.stays()).find((s) => s.stay === STAY1)).toMatchObject({
      finished: false,
      settle: 1796688720000,
      doneTo: 1796688600000,
      gap: null,
    });

    expect(await room.leave(STAY2)).toEqual({ ok: true });
    expect(await room.leave(STAY2)).toEqual({ ok: true });
    expect(await room.refresh()).toEqual({ ok: true, current: null });
    expect((await room.stays()).find((s) => s.stay === STAY2)).toMatchObject({ reason: "left", to: 1796689200000 });

    expect(steps.map((s) => s.name)).toHaveLength(2);
    steps.shift();
    expect(await room.checkIn("no-such-room")).toEqual({ ok: false, code: "gone", status: 410 });
  });

  it("plays bob's side: turned away while alice stays, let in once she has moved, and still in after thirty days", async () => {
    const { room, steps } = world("bob");
    const east = await room.place("e1-east");
    if (!east.ok) throw new Error("no room");
    expect(await room.checkIn("e1-east", east.place)).toEqual({ ok: false, code: "busy", status: 409 });
    expect(await room.stays()).toEqual([]);
    expect(await room.checkIn("e1-east", east.place)).toMatchObject({ ok: true, stay: { stay: STAY3 } });
    steps.splice(0, 1);
    expect(await room.refresh()).toEqual({ ok: true, current: STAY3 });
    expect((await room.stays())[0]).toMatchObject({ stay: STAY3, to: null });
    expect(steps).toEqual([]);
  });

  it("learns a stay from another device, fetching the room's time zone", async () => {
    const { room, steps } = world("alice");
    steps.splice(0, 2);
    expect(await room.refresh()).toEqual({ ok: true, current: STAY1 });
    expect((await room.stays())[0]).toMatchObject({ stay: STAY1, tz: "Asia/Bangkok", sides: ["left", "right"], winTo: 1796687910000 });
  });

  it("forgets every stay, so a pull already under way can't write into the next account", async () => {
    const { room, steps, db } = world("alice");
    const east = await room.place("e1-east");
    if (!east.ok) return;
    await room.checkIn("e1-east", east.place);
    steps.splice(0, 2);
    const pull = room.pull(STAY1);
    await room.forget();
    expect(await pull).toEqual({ ok: false, code: "none" });
    expect(await room.stays()).toEqual([]);
    expect(db.all("SELECT 1 FROM observation")).toEqual([]);
  });
});

function scripted(replies: Record<string, unknown>[], start = 1796688000000, o: { registered?: boolean; hang?: boolean } = {}) {
  const db = freshDb();
  seedMetrics(db);
  let clock = start;
  const h = createHandlers(db, { now: () => clock });
  const store = new Map<string, unknown>();
  const sent: Record<string, unknown>[] = [];
  let eraseBroken = false;
  let locked = false;
  const room = createRoomSelf({
    scratch: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
    box: {
      seal: async (v) => JSON.stringify(v),
      open: async (b) => {
        if (locked) throw new Error("no key");
        return JSON.parse(String(b));
      },
    },
    keys: {
      registeredPk: async () => (o.registered === false ? null : "pk"),
      async post<T>(_path: string, _type: string, body: Record<string, unknown>) {
        sent.push(body);
        if (o.hang && body.op === "data") return new Promise<never>(() => {});
        const r = replies.shift();
        if (!r) throw new Error("no reply left");
        return typeof r.err === "string" ? ({ ok: false, code: r.err } as Failure) : { ok: true as const, body: r as T };
      },
    },
    net: { base: "https://h.test", fetch: async () => new Response("{}") },
    importRoom: async (a) => h.importRoom(a),
    eraseRoomStay: async (stay) => {
      if (eraseBroken) throw new Error("erase failed");
      return h.eraseRoomStay({ stay });
    },
    now: () => clock,
    tz: () => 0,
  });
  return {
    db,
    h,
    room,
    sent,
    at: (t: number) => (clock = t),
    breakErase: (on: boolean) => (eraseBroken = on),
    lock: (on: boolean) => (locked = on),
  };
}
const S1 = "AAAAAAAAAAAAAAAAAAAAAQ";
const IN = { stay: S1, room: "e1-east", name: "E1 East", from: 1796688000000, until: 1796688000000 + 30 * 86_400_000 };
const PLACE = { name: "E1 East", tz: "UTC", sides: [] };
const page = (o: Record<string, unknown>) => ({ points: [], next: 0, more: false, seen: 0, win_to: 0, kept_from: 0, ...o });

describe("room flow", () => {
  it("marks a gap once readings the server has already dropped were never pulled", async () => {
    const { room } = scripted([IN, page({ next: 3, win_to: IN.from + 3_600_000, kept_from: IN.from + 86_400_000 })]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect((await room.stays())[0]).toMatchObject({ gap: [IN.from, IN.from + 86_400_000], gapShown: false, doneTo: IN.from + 3_600_000 });
    await room.ack(S1, "gap");
    expect((await room.stays())[0]?.gapShown).toBe(true);
  });

  it("never writes over stays it couldn't open, and asks the server for nothing at check-in then", async () => {
    const { room, sent, lock } = scripted([IN]);
    await room.checkIn("e1-east", PLACE);
    lock(true);
    expect(await room.stays()).toEqual([]);
    await expect(room.ack(S1, "end")).rejects.toThrow("no key");
    await expect(room.checkIn("e2-west", PLACE)).rejects.toThrow("no key");
    expect(sent).toHaveLength(1);
    lock(false);
    expect(await room.stays()).toMatchObject([{ stay: S1, endShown: false }]);
    lock(true);
    await room.forget();
    lock(false);
    expect(await room.stays()).toEqual([]);
  });

  it("keeps paging while the server has more, and stops after twenty pages", async () => {
    const pages = Array.from({ length: 25 }, (_, i) => page({ next: i + 1, more: true }));
    const { room, sent } = scripted([IN, ...pages]);
    await room.checkIn("e1-east", PLACE);
    expect(await room.pull(S1)).toEqual({ ok: true, written: 0, finished: false, more: true });
    expect(sent.slice(1).map((b) => b.after)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it("runs one pull per stay at a time", async () => {
    const { room, sent } = scripted([IN, page({ next: 1 })]);
    await room.checkIn("e1-east", PLACE);
    const [a, b] = await Promise.all([room.pull(S1), room.pull(S1)]);
    expect(a).toEqual(b);
    expect(sent).toHaveLength(2);
  });

  it("forgets a stay the server no longer knows, ending its readings without an expiry or gap notice", async () => {
    const { room, db, at } = scripted([
      IN,
      page({
        next: 1,
        win_to: IN.from + 60_000,
        points: [{ seq: 1, code: "x:room_co2", s: "zh/sensor.co2", t: IN.from + 180_000, v: 600, u: "[ppm]" }],
      }),
      { err: "gone" },
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    at(IN.from + 7_200_000);
    expect(await room.pull(S1)).toEqual({ ok: false, code: "gone" });
    expect(await room.stays()).toEqual([]);
    expect(db.all<{ value: number | null }>("SELECT value FROM observation ORDER BY start_ms")).toEqual([{ value: 600 }, { value: null }]);
  });

  it("shows the air as it was at check-in right away, but nothing from before it and no mattress reading from the first two minutes", async () => {
    const pt = (seq: number, t: number, v: number, o = {}) => ({
      seq,
      code: "x:room_co2",
      s: "zh/sensor.co2",
      t: IN.from + t,
      v,
      u: "[ppm]",
      ...o,
    });
    const { room, db } = scripted([
      IN,
      page({
        next: 5,
        points: [
          pt(1, -1000, 400, { pre: true }),
          pt(2, 0, 500),
          pt(3, 119_999, 600),
          pt(4, 0, 31, { code: "x:bed_temperature", u: "°C" }),
          pt(5, 119_999, 1, { code: "x:bed_occupied", u: undefined }),
        ],
      }),
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect(readings(db)).toEqual([
      { ext: "e1-east", code: "x:room_co2", t: IN.from, value: 500 },
      { ext: "e1-east", code: "x:room_co2", t: IN.from + 119_999, value: 600 },
    ]);
  });

  it("asks for the air at check-in again until the sensors have reported past check-in, so a late upload replaces it", async () => {
    const co2 = (v: number | null) => ({ code: "x:room_co2", s: "zh/sensor.co2", t: IN.from, v, u: "[ppm]" });
    const { room, h, sent } = scripted([
      IN,
      page({ next: 3, win_to: IN.from - 1000, points: [co2(null)] }),
      page({ next: 5, win_to: IN.from + 60_000, points: [co2(600)] }),
      page({ next: 5, win_to: IN.from + 120_000 }),
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect(h.roomLatest({ room: "e1-east" })).toMatchObject([{ code: "x:room_co2", value: null, at: IN.from }]);
    await room.pull(S1);
    expect(h.roomLatest({ room: "e1-east" })).toMatchObject([{ code: "x:room_co2", value: 600, at: IN.from }]);
    await room.pull(S1);
    expect(sent.filter((b) => b.op === "data").map((b) => b.after)).toEqual([0, 0, 5]);
  });

  it("drops a stay thirty days after it ended, closing it first if it never finished", async () => {
    const { room, at } = scripted([IN, { stay: null }]);
    await room.checkIn("e1-east", PLACE);
    at(IN.until + 31 * 86_400_000);
    expect(await room.sync()).toEqual({ ok: true, written: 0 });
    expect(await room.stays()).toEqual([]);
  });

  it("keeps only this guest's mattress data: nothing from before check-in, and nightly results only after they were in bed", async () => {
    const H = 3_600_000;
    const pt = (seq: number, code: string, t: number, v: number, o = {}) => ({ seq, code, s: `zh/sensor.${seq}`, t: IN.from + t, v, ...o });
    const { room, db } = scripted([
      IN,
      page({
        next: 5,
        points: [
          pt(1, "x:bed_target_temperature", -H, 18, { pre: true }),
          pt(2, "x:bed_occupied", 60_000, 1),
          pt(3, "x:bed_target_temperature", H, 24),
          pt(4, "x:bed_sleep_quality_score", 4 * H, 41),
        ],
      }),
      page({ next: 6, points: [pt(6, "x:bed_occupied", 5 * H, 1)] }),
      page({ next: 7, points: [pt(7, "x:bed_sleep_quality_score", 13 * H, 88)] }),
    ]);
    await room.checkIn("e1-east", PLACE);
    for (let i = 0; i < 3; i++) await room.pull(S1);
    const got = db.all<{ code: string; value: number }>(
      "SELECT m.code, o.value FROM observation o JOIN metric m ON m.id = o.metric_id ORDER BY o.start_ms",
    );
    expect(got).toEqual([
      { code: "x:bed_target_temperature", value: 24 },
      { code: "x:bed_occupied", value: 1 },
      { code: "x:bed_sleep_quality_score", value: 88 },
    ]);
  });

  it("keeps the night's results for a guest who lay down in the first two minutes and slept through", async () => {
    const H = 3_600_000;
    const pt = (seq: number, code: string, t: number, v: number, o = {}) => ({ seq, code, s: `zh/sensor.${seq}`, t: IN.from + t, v, ...o });
    const { room, db } = scripted([
      IN,
      page({
        next: 4,
        points: [
          pt(1, "x:bed_occupied", 9 * H, 0, { side: "left" }),
          pt(2, "x:bed_sleep_quality_score", 9.5 * H, 88, { side: "left" }),
          pt(3, "x:bed_sleep_quality_score", 9.5 * H, 41, { side: "right" }),
        ],
      }),
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect(readings(db).filter((r) => r.code === "x:bed_sleep_quality_score")).toEqual([
      { ext: "e1-east/left", code: "x:bed_sleep_quality_score", t: IN.from + 9.5 * H, value: 88 },
    ]);
  });

  it("takes readings sent late for a stay that has ended, but none from after it, and shows the stay as ended by the operator", async () => {
    const H = 3_600_000;
    const pt = (seq: number, t: number, v: number) => ({ seq, code: "x:room_co2", s: "zh/sensor.co2", t: IN.from + t, v, u: "[ppm]" });
    const { room, db } = scripted([
      IN,
      page({ next: 1, win_to: IN.from + H, points: [pt(1, H, 600)] }),
      page({
        next: 3,
        win_to: IN.from + 6 * H,
        points: [pt(2, 2 * H, 700), pt(3, 5 * H, 900)],
        ended: { reason: "expired", to: IN.from + 4 * H },
      }),
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    await room.pull(S1);
    expect(readings(db).map((r) => [r.t - IN.from, r.value])).toEqual([
      [H, 600],
      [2 * H, 700],
      [4 * H, null],
    ]);
    expect((await room.stays())[0]).toMatchObject({ to: IN.from + 4 * H, reason: "expired" });
  });

  it("leaves the current stay alone when the next room is taken", async () => {
    const { room } = scripted([IN, { err: "busy" }]);
    await room.checkIn("e1-east", PLACE);
    expect(await room.checkIn("e2-west", PLACE)).toEqual({ ok: false, code: "busy" });
    expect(await room.stays()).toMatchObject([{ stay: S1, to: null, reason: null }]);
  });

  it("follows the server's end time, so a stay already open on this device no longer lapses after thirty days", async () => {
    const far = IN.from + 3650 * 86_400_000;
    const { room } = scripted([IN, { ...IN, until: far }]);
    await room.checkIn("e1-east", PLACE);
    await room.refresh();
    expect((await room.stays())[0]?.until).toBe(far);
  });

  it("drops a reading from before check-in that the server didn't mark as one", async () => {
    const { room, db } = scripted([
      IN,
      page({ next: 1, points: [{ seq: 1, code: "x:room_co2", s: "zh/sensor.co2", t: IN.from - 1000, v: 900, u: "[ppm]" }] }),
    ]);
    await room.checkIn("e1-east", PLACE);
    expect(await room.pull(S1)).toMatchObject({ ok: true, written: 0 });
    expect(db.all("SELECT 1 FROM observation")).toEqual([]);
  });

  it("writes nothing from a page that comes back after this device forgot its stays", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, { now: () => IN.from });
    const store = new Map<string, unknown>();
    const replies: Record<string, unknown>[] = [
      IN,
      page({ next: 1, points: [{ seq: 1, code: "x:room_co2", s: "zh/sensor.co2", t: IN.from + 180_000, v: 600, u: "[ppm]" }] }),
    ];
    const room = createRoomSelf({
      scratch: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
      box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
      keys: {
        registeredPk: async () => "pk",
        async post<T>(_path: string, _type: string, body: Record<string, unknown>) {
          if (body.op === "data") await gate;
          return { ok: true as const, body: replies.shift() as T };
        },
      },
      net: { base: "", fetch: async () => new Response("{}") },
      importRoom: async (a) => h.importRoom(a),
      eraseRoomStay: async (stay) => h.eraseRoomStay({ stay }),
      now: () => IN.from,
      tz: () => 0,
    });
    await room.checkIn("e1-east", PLACE);
    const pull = room.pull(S1);
    await new Promise((r) => setTimeout(r, 0));
    await room.forget();
    release();
    expect(await pull).toEqual({ ok: false, code: "none" });
    expect(db.all("SELECT 1 FROM observation")).toEqual([]);
  });

  it("pulls an ended stay once more a day after it looked complete, then stops for good", async () => {
    const OUT = IN.from + 3_600_000;
    const { room, sent, at } = scripted([
      IN,
      page({ next: 1, win_to: OUT + 60_000, ended: { reason: "left", to: OUT } }),
      page({
        next: 2,
        win_to: OUT + 86_400_000,
        ended: { reason: "left", to: OUT },
        points: [{ seq: 2, code: "x:room_co2", s: "zh/sensor.co2", t: OUT - 1000, v: 650, u: "[ppm]" }],
      }),
    ]);
    await room.checkIn("e1-east", PLACE);
    at(OUT + 120_000);
    expect(await room.pull(S1)).toEqual({ ok: true, written: 0, finished: false, more: false });
    at(OUT + 3_600_000);
    expect(await room.pull(S1)).toEqual({ ok: true, written: 0, finished: false, more: false });
    expect(sent).toHaveLength(2);
    at(OUT + 120_000 + 86_400_000);
    expect(await room.pull(S1)).toEqual({ ok: true, written: 1, finished: true, more: false });
    expect(await room.pull(S1)).toEqual({ ok: true, written: 0, finished: true, more: false });
    expect(sent).toHaveLength(3);
  });

  it("asks the server nothing until this device has an account, so opening the app never makes one", async () => {
    const { room, sent } = scripted([], 1796688000000, { registered: false });
    expect(await room.sync()).toEqual({ ok: true, written: 0 });
    expect(sent).toEqual([]);
  });

  it("does not report a gap for readings it already pulled in an earlier page of a long catch-up", async () => {
    const t1 = IN.from + 5 * 86_400_000;
    const { room } = scripted([
      IN,
      page({
        next: 1,
        more: true,
        win_to: t1 + 60_000,
        points: [{ seq: 1, code: "x:room_co2", s: "zh/sensor.co2", t: t1, v: 600, u: "[ppm]" }],
      }),
      page({ next: 2, more: false, win_to: t1 + 60_000, kept_from: IN.from + 86_400_000 }),
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect((await room.stays())[0]).toMatchObject({ gap: null, reach: t1, doneTo: t1 + 60_000 });
  });

  it("gives up on a request that never answers, so the next sync can try again", async () => {
    vi.useFakeTimers();
    try {
      const { room } = scripted([IN], 1796688000000, { hang: true });
      await room.checkIn("e1-east", PLACE);
      const r = room.pull(S1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await r).toEqual({ ok: false, code: "network" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells subscribers when a stay changes", async () => {
    const { room } = scripted([IN]);
    let n = 0;
    const off = room.subscribe(() => n++);
    await room.checkIn("e1-east", PLACE);
    expect(n).toBeGreaterThan(0);
    off();
    const seen = n;
    await room.ack(S1, "end");
    expect(n).toBe(seen);
  });
});

describe("whether a stay's data really failed to arrive", () => {
  const IN_OK = { ...IN, ended: null };

  it("isn't said before a download was tried, is said once it fails, and is taken back when it works", async () => {
    const w = scripted([IN_OK, { err: "network" }, page({ next: 3, win_to: IN.from + 1000, ended: null })]);
    let told = 0;
    w.room.subscribe(() => {
      told += 1;
    });
    await w.room.checkIn("e1-east", PLACE);
    expect(w.room.missed(S1)).toBe(false);
    const before = told;
    await w.room.pull(S1);
    expect(w.room.missed(S1)).toBe(true);
    expect(told).toBe(before + 1);
    expect(await w.room.pull(S1)).toMatchObject({ ok: true });
    expect(w.room.missed(S1)).toBe(false);
  });

  it("is also said when the check before the download can't reach the server", async () => {
    const w = scripted([IN_OK, { err: "network" }]);
    await w.room.checkIn("e1-east", PLACE);
    await w.room.sync();
    expect(w.room.missed(S1)).toBe(true);
  });
});

describe("two tabs", () => {
  const busy = () => {
    const held = new Set<string>();
    const queue = new Map<string, Promise<unknown>>();
    return {
      async request<T>(name: string, options: { ifAvailable?: boolean }, fn: (got: boolean) => Promise<T>): Promise<T> {
        if (options.ifAvailable && held.has(name)) return fn(false);
        const before = queue.get(name) ?? Promise.resolve();
        const run = before.then(async () => {
          held.add(name);
          try {
            return await fn(true);
          } finally {
            held.delete(name);
          }
        });
        queue.set(
          name,
          run.catch(() => {}),
        );
        if (options.ifAvailable) held.add(name);
        return run;
      },
    };
  };

  it("fetch once between them, and neither loses what the other kept", async () => {
    const store = new Map<string, unknown>();
    const locks = busy();
    const stay = "AAAAAAAAAAAAAAAAAAAAAQ";
    let fetched = 0;
    let free = () => {};
    const gate = new Promise<void>((ok) => {
      free = ok;
    });
    const tab = () =>
      createRoomSelf({
        scratch: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
        box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
        keys: {
          registeredPk: async () => "pk",
          async post<T>(_path: string, _type: string, body: Record<string, unknown>) {
            if (body.op === "in")
              return { ok: true as const, body: { room: "e1-east", name: "E1 East", stay, from: 1000, until: 9e12, ended: null } as T };
            fetched += 1;
            await gate;
            return { ok: true as const, body: { points: [], next: 7, more: false, win_to: 2000, ended: null } as T };
          },
        },
        net: { base: "https://h.test", fetch: async () => new Response("{}", { status: 410 }) },
        importRoom: async () => ({ written: 0 }),
        eraseRoomStay: async () => ({ erased: 0 }),
        now: () => 3000,
        tz: () => 0,
        locks,
      });
    const [a, b] = [tab(), tab()];
    await a.checkIn("e1-east", { name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    const first = a.pull(stay);
    await vi.waitFor(() => expect(fetched).toBe(1));
    expect(await b.pull(stay)).toMatchObject({ ok: true, written: 0, skipped: true });
    await b.ack(stay, "gap");
    free();
    expect(await first).toMatchObject({ ok: true });
    expect(fetched).toBe(1);
    expect((await b.stays())[0]).toMatchObject({ after: 7, winTo: 2000, gapShown: true });
  });
});

describe("a stay the desk moved because the guest scanned the wrong room", () => {
  const S2 = "AAAAAAAAAAAAAAAAAAAAAg";
  const NEXT = { room: "e2-west", name: "E2 West" };
  const VOID = { stay: S1, room: "e1-east", name: "E1 East", reason: "moved", to: IN.from, by: "desk", next: NEXT, void: true };
  const co2 = (seq: number, t: number, v: number) => ({ seq, code: "x:room_co2", s: "zh/sensor.co2", t, v, u: "[ppm]" });
  const values = (db: ReturnType<typeof scripted>["db"]) =>
    db.all<{ v: number }>("SELECT value AS v FROM observation ORDER BY start_ms").map((r) => Number(r.v));

  it("erases what it pulled from the wrong room, keeps the right room's night, and leaves one notice", async () => {
    const { db, room } = scripted([
      IN,
      page({ next: 1, win_to: IN.from + 600_000, points: [co2(1, IN.from + 180_000, 600)] }),
      { stay: S2, room: NEXT.room, name: NEXT.name, from: IN.from, until: IN.until, ended: VOID, voided: [VOID] },
      page({ next: 2, win_to: IN.from + 600_000, points: [co2(2, IN.from + 200_000, 700)] }),
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect(values(db)).toEqual([600]);
    await room.sync();
    expect(values(db)).toEqual([700]);
    expect((await room.stays()).map((s) => s.stay)).toEqual([S2]);
    expect(await room.moves()).toMatchObject([{ stay: S1, name: "E1 East", movedTo: "E2 West", voided: true, erased: true }]);
    await room.ack(S1, "end");
    expect(await room.moves()).toEqual([]);
  });

  it("stops pulling the moment the server says the stay was voided, and erases it on the next sync", async () => {
    const { db, room } = scripted([
      IN,
      page({ next: 1, more: false, win_to: IN.from + 600_000, points: [co2(1, IN.from + 180_000, 600)] }),
      page({ next: 1, ended: { reason: "moved", to: IN.from, by: "desk", next: NEXT, void: true } }),
      { ended: null, voided: [] },
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect(await room.pull(S1)).toEqual({ ok: true, written: 0, finished: true, more: false });
    expect(await room.stays()).toEqual([]);
    expect(values(db)).toEqual([600]);
    await room.sync();
    expect(values(db)).toEqual([]);
    expect(await room.moves()).toMatchObject([{ stay: S1, movedTo: "E2 West" }]);
  });

  it("erases a voided stay this device never pulled itself, from the server's list, every time it syncs", async () => {
    const { db, h, room } = scripted([
      { ended: null, voided: [VOID] },
      { ended: null, voided: [VOID] },
    ]);
    const row = {
      metric: "x:room_co2",
      start_ms: IN.from + 180_000,
      end_ms: null,
      tz_min: 0,
      value: 600,
      unit: "[ppm]",
      detail: { s: "x" },
    };
    h.importRoom({ room: "e1-east", name: "E1 East", stay: S1, rows: [row] });
    await room.sync();
    expect(values(db)).toEqual([]);
    h.importRoom({ room: "e1-east", name: "E1 East", stay: S1, rows: [{ ...row, start_ms: IN.from + 240_000 }] });
    await room.sync();
    expect(values(db)).toEqual([]);
    expect(await room.moves()).toEqual([]);
  });

  it("erases on the voided end alone when the server sends no list, and counts the erase as a change", async () => {
    const { db, room } = scripted([
      IN,
      page({ next: 1, more: false, win_to: IN.from + 600_000, points: [co2(1, IN.from + 180_000, 600)] }),
      { ended: VOID },
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    expect(await room.sync()).toEqual({ ok: true, written: 1 });
    expect(values(db)).toEqual([]);
  });

  it("still erases a stay it knows was voided when the server refuses the sync", async () => {
    const { db, room } = scripted([
      IN,
      page({ next: 1, more: false, win_to: IN.from + 600_000, points: [co2(1, IN.from + 180_000, 600)] }),
      page({ next: 1, ended: { reason: "moved", to: IN.from, by: "desk", next: NEXT, void: true } }),
      { err: "server" },
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    await room.pull(S1);
    expect(await room.sync()).toMatchObject({ ok: false, code: "server" });
    expect(values(db)).toEqual([]);
    expect(await room.moves()).toMatchObject([{ stay: S1 }]);
  });

  it("finishes the sync when erasing fails, and erases on the next one", async () => {
    const { db, room, breakErase } = scripted([
      IN,
      page({ next: 1, more: false, win_to: IN.from + 600_000, points: [co2(1, IN.from + 180_000, 600)] }),
      { ended: VOID, voided: [VOID] },
      { ended: VOID, voided: [VOID] },
    ]);
    await room.checkIn("e1-east", PLACE);
    await room.pull(S1);
    breakErase(true);
    expect(await room.sync()).toEqual({ ok: true, written: 0 });
    expect(values(db)).toEqual([600]);
    expect(await room.moves()).toEqual([]);
    breakErase(false);
    expect(await room.sync()).toEqual({ ok: true, written: 1 });
    expect(values(db)).toEqual([]);
    expect(await room.moves()).toMatchObject([{ stay: S1 }]);
  });

  it("drops the tombstone a month later even if the guest never saw the notice", async () => {
    const { room, at } = scripted([IN, { ended: VOID, voided: [VOID] }, { ended: null }]);
    await room.checkIn("e1-east", PLACE);
    await room.sync();
    expect(await room.moves()).toHaveLength(1);
    at(IN.from + 31 * 86_400_000);
    await room.sync();
    expect(await room.moves()).toEqual([]);
  });

  it("treats a move the desk made without voiding as an ordinary end that names the new room", async () => {
    const { room } = scripted([IN, { ended: { ...VOID, void: undefined, to: IN.from + 3_600_000 }, voided: [] }]);
    await room.checkIn("e1-east", PLACE);
    await room.refresh();
    expect((await room.stays())[0]).toMatchObject({ stay: S1, to: IN.from + 3_600_000, movedTo: "E2 West", voided: false });
  });
});

describe("when the service is asked about a stay", () => {
  function rig(linked = false) {
    const store = new Map<string, unknown>();
    let reply: { ok: true; body: Record<string, unknown> } | Failure = { ok: false, code: "network" };
    let now = 1_796_688_000_000;
    const room = createRoomSelf({
      scratch: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
      box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
      keys: { registeredPk: async () => "pk", post: async <T>() => reply as { ok: true; body: T } | Failure },
      net: { base: "https://h.test", fetch: async () => new Response("{}", { status: 410 }) },
      importRoom: async () => ({ written: 0 }),
      eraseRoomStay: async () => ({ erased: 0 }),
      now: () => now,
      tz: () => 0,
      linked: async () => linked,
    });
    return { room, answer: (r: typeof reply) => (reply = r), tick: (ms: number) => (now += ms), now: () => now };
  }

  it("never, for someone who has not stayed; on opening only, when another device could have checked in", async () => {
    expect(await rig().room.due(false)).toBe(false);
    expect(await rig(true).room.due(false)).toBe(true);
    expect(await rig(true).room.due(true)).toBe(false);
  });

  it("all through a stay, and after a check-in whose answer was lost", async () => {
    const r = rig();
    expect(await r.room.checkIn("e1-east")).toMatchObject({ ok: false, code: "network" });
    expect(await r.room.due(true)).toBe(true);
    r.answer({ ok: true, body: {} });
    await r.room.refresh();
    expect(await r.room.due(true)).toBe(false);
    r.answer({ ok: true, body: { stay: STAY1, room: "e1-east", from: r.now(), until: r.now() + 86_400_000 } });
    expect(await r.room.checkIn("e1-east")).toMatchObject({ ok: true });
    expect(await r.room.due(true)).toBe(true);
  });
});
