import { start } from "@pol/app-kit/testing";
import { withFrom } from "@pol/contract/routes";
import type { Role } from "@pol/zu";
import type { ReviewHoldInput } from "@pol-market/events";
import { describe, expect, expectTypeOf, test } from "vitest";
import { spaceDutyOf } from "../src/duty.ts";
import * as spacesApp from "../src/index.ts";
import type { SpacesModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const CUR = "did:zu:cur";
const BOB = "did:zu:bob";
const GUS = "did:zu:gus";
const VIS = "did:zu:vis";
const NOW = Date.UTC(2026, 11, 2, 6);
const H = 3_600_000;
const HOLD = `ev:${GUS}~e1`;

type Device = ReturnType<typeof start>;

function device(me: string, roles: readonly Role[] = [], opts: { offline?: boolean; closed?: boolean } = {}): Device {
  const d = start(spacesApp, { me, roles, residents: [ADA, CUR, BOB], now: NOW, ...(opts.offline ? { offline: true } : {}) });
  d.office("coordinator", [ADA]);
  d.office("curator", [CUR]);
  d.seed(CUR, { type: "ev/places", key: "policy", to: CITY, at: NOW - 95_000, body: { allowVisitors: false } });
  d.seed(ADA, { type: "space/item", key: "room", to: CITY, at: NOW - 90_000, body: { name: "会议室", kind: "room", rule: "review" } });
  d.seed(GUS, {
    type: "ev/event",
    key: "e1",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "读书会", start: NOW + 2 * H, end: NOW + 3 * H, place: "会议室", space: "room", about: "" },
  });
  return d;
}

const modelOf = (d: Device): SpacesModel => d.model<SpacesModel>("spaces");
const holdOf = (d: Device, id = HOLD) =>
  modelOf(d)
    .sources.board.getSnapshot()
    .holds.find((h) => h.id === id);
const approve = (holdId = HOLD): ReviewHoldInput => ({ city: CITY, holdId, decision: "approve" });
const decline = (reason: string, holdId = HOLD): ReviewHoldInput => ({ city: CITY, holdId, decision: "decline", reason });

describe("who may review a space hold", () => {
  test.each([
    ["a coordinator", ADA, ["coordinator"] as Role[], true],
    ["a curator", CUR, ["curator"] as Role[], true],
    ["a resident who holds no office", BOB, [] as Role[], false],
    ["the event's host", GUS, [] as Role[], false],
    ["a visitor", VIS, [] as Role[], false],
    ["nobody signed in", "", [] as Role[], false],
  ])("%s", async (_who, me, roles, allowed) => {
    const d = device(me, roles);
    await d.settle();
    expect(holdOf(d)?.standing).toBe("wait");
    const approved = await modelOf(d).reviewHold(approve());
    const declined = await modelOf(d).reviewHold(decline("维修中"));
    await d.settle();
    if (allowed) {
      expect(approved).toEqual({ ok: true, data: undefined });
      expect(declined).toEqual({ ok: true, data: undefined });
      expect(holdOf(d)).toMatchObject({ standing: "no", why: "维修中" });
    } else {
      for (const out of [approved, declined]) {
        expect(out).toMatchObject({ ok: false, error: { code: "forbidden", retryable: false } });
      }
      expect(d.records("space/review")).toEqual([]);
      expect(holdOf(d)?.standing).toBe("wait");
      expect(d.askedForIdentity).toBe(0);
    }
  });

  test("a closed city takes no reviews", async () => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    const view = d.ctx.city.source.getSnapshot();
    Object.assign(view, { closed: NOW - H });
    expect(await modelOf(d).reviewHold(approve())).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(d.records("space/review")).toEqual([]);
  });
});

describe("what a review takes", () => {
  test("approving takes no reason and declining may give one, in the types", () => {
    expectTypeOf<{ city: string; holdId: string; decision: "approve" }>().toMatchTypeOf<ReviewHoldInput>();
    expectTypeOf<{ city: string; holdId: string; decision: "decline"; reason: string }>().toMatchTypeOf<ReviewHoldInput>();
    expectTypeOf<{ city: string; holdId: string; decision: "decline" }>().toMatchTypeOf<ReviewHoldInput>();
    expectTypeOf<{ city: string; holdId: string; decision: "approve"; reason: string }>().not.toMatchTypeOf<ReviewHoldInput>();
  });

  test.each([
    ["approving with a reason", { city: CITY, holdId: HOLD, decision: "approve", reason: "挺好" }, "reason"],
    ["approving with an empty reason", { city: CITY, holdId: HOLD, decision: "approve", reason: "" }, "reason"],
    ["declining with a reason that is not text", { city: CITY, holdId: HOLD, decision: "decline", reason: 7 }, "reason"],
    ["declining at length", { city: CITY, holdId: HOLD, decision: "decline", reason: "久".repeat(401) }, "reason"],
    ["an unknown decision", { city: CITY, holdId: HOLD, decision: "maybe" }, "decision"],
    ["no hold", { city: CITY, holdId: "", decision: "approve" }, "holdId"],
    ["a hold id that is not text", { city: CITY, holdId: null, decision: "approve" }, "holdId"],
  ])("%s is refused at run time", async (_what, input, field) => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    const out = await modelOf(d).reviewHold(input as ReviewHoldInput);
    expect(out).toMatchObject({ ok: false, error: { code: "invalid", field, retryable: false } });
    expect(d.records("space/review")).toEqual([]);
  });

  test.each([
    ["without a reason", undefined],
    ["with only spaces", " \n\t "],
    ["with control characters only", "\u0000\u0007"],
  ])("declining %s is taken and keeps no reason", async (_what, reason) => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    const input: ReviewHoldInput = reason === undefined ? { city: CITY, holdId: HOLD, decision: "decline" } : decline(reason);
    expect(await modelOf(d).reviewHold(input)).toEqual({ ok: true, data: undefined });
    await d.settle();
    expect(holdOf(d)?.standing).toBe("no");
    expect(holdOf(d)?.why ?? "").toBe("");
  });

  test("a reason of the longest length is kept, trimmed and cleaned", async () => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    expect(await modelOf(d).reviewHold(decline(`  ${"久".repeat(400)}\u0007 `))).toMatchObject({ ok: true });
    expect(holdOf(d)?.why).toBe("久".repeat(400));
  });

  test("an unknown hold or another city's is not found", async () => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    expect(await modelOf(d).reviewHold(approve("ev:nope"))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await modelOf(d).reviewHold({ city: "did:zu:other", holdId: HOLD, decision: "approve" })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  test("approving a slot someone holds already is a conflict; declining it is not", async () => {
    const d = device(ADA, ["coordinator"]);
    d.seed(ADA, {
      type: "space/hold",
      key: "h0",
      to: CITY,
      at: NOW - 80_000,
      body: { space: "room", start: NOW + 2 * H, end: NOW + 4 * H, title: "维修" },
    });
    await d.settle();
    expect(await modelOf(d).reviewHold(approve())).toMatchObject({ ok: false, error: { code: "conflict", retryable: false } });
    expect(await modelOf(d).reviewHold(decline("已有安排"))).toMatchObject({ ok: true });
  });
});

describe("a review is of a slot", () => {
  test("the review names the slot it judged, so moving the event asks again", async () => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    expect(await modelOf(d).reviewHold(approve())).toMatchObject({ ok: true });
    expect(d.records("space/review").map((r) => r.body)).toEqual([{ ok: true, space: "room", start: NOW + 2 * H, end: NOW + 3 * H }]);
    expect(holdOf(d)?.standing).toBe("ok");
    d.seed(GUS, {
      type: "ev/edit",
      key: `${GUS}~e1`,
      to: CITY,
      at: NOW - 1_000,
      body: { title: "读书会", start: NOW + 5 * H, end: NOW + 6 * H, place: "会议室", space: "room", about: "" },
    });
    await d.settle();
    expect(holdOf(d)).toMatchObject({ standing: "wait", start: NOW + 5 * H });
  });
});

describe("offline", () => {
  test("a review made offline is kept here, shows pending, and is sent once when back", async () => {
    const d = device(ADA, ["coordinator"], { offline: true });
    await d.settle();
    expect(await modelOf(d).reviewHold(approve())).toEqual({ ok: true, data: undefined });
    expect(holdOf(d)).toMatchObject({ standing: "ok", pending: true });
    d.online(true);
    await d.settle();
    expect(holdOf(d)).toMatchObject({ standing: "ok", pending: false });
    expect(d.records("space/review")).toHaveLength(1);
    d.online(false);
    d.online(true);
    await d.settle();
    expect(d.records("space/review")).toHaveLength(1);
  });
});

describe("the space duty on the events home", () => {
  test("officers see how many holds wait; others see none", async () => {
    const target = withFrom("/spaces/review", "/events");
    const officer = device(ADA, ["coordinator"]);
    officer.seed(BOB, {
      type: "space/hold",
      key: "h2",
      to: CITY,
      at: NOW - 5_000,
      body: { space: "room", start: NOW + 9 * H, end: NOW + 10 * H, title: "录音" },
    });
    await officer.settle();
    expect(spaceDutyOf(modelOf(officer).sources.board.getSnapshot())).toEqual({ kind: "space-review", count: 2, target });
    await modelOf(officer).reviewHold(approve());
    await modelOf(officer).reviewHold(decline("不行", `${BOB}~h2`));
    expect(spaceDutyOf(modelOf(officer).sources.board.getSnapshot())).toBeUndefined();

    for (const [me, roles] of [
      [BOB, []],
      [GUS, []],
      [VIS, []],
      ["", []],
    ] as const) {
      const d = device(me, roles);
      await d.settle();
      expect(spaceDutyOf(modelOf(d).sources.board.getSnapshot())).toBeUndefined();
    }
  });

  test("before the board is read there is no duty", () => {
    const d = device(ADA, ["coordinator"]);
    expect(spaceDutyOf(modelOf(d).sources.board.getSnapshot())).toBeUndefined();
  });

  test("a hold whose time is over is no longer a duty, whether it is an event's or a booking", async () => {
    const d = device(ADA, ["coordinator"]);
    d.seed(GUS, {
      type: "ev/event",
      key: "old",
      to: CITY,
      at: NOW - 50_000,
      body: { title: "上周读书会", start: NOW - 3 * H, end: NOW - 2 * H, place: "会议室", space: "room", about: "" },
    });
    d.seed(BOB, {
      type: "space/hold",
      key: "gone",
      to: CITY,
      at: NOW - 5_000,
      body: { space: "room", start: NOW - 5 * H, end: NOW - 4 * H, title: "录音" },
    });
    d.seed(BOB, {
      type: "space/hold",
      key: "now",
      to: CITY,
      at: NOW - 5_000,
      body: { space: "room", start: NOW - H, end: NOW + H, title: "排练" },
    });
    await d.settle();
    expect(spaceDutyOf(modelOf(d).sources.board.getSnapshot())).toMatchObject({ count: 2 });
  });
});

describe("what reviewHold is handed", () => {
  test.each<unknown>([null, undefined, "approve", 7])("%s is refused as invalid, writing nothing", async (input) => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    expect(await modelOf(d).reviewHold(input as ReviewHoldInput)).toMatchObject({
      ok: false,
      error: { code: "invalid", retryable: false },
    });
    expect(d.records("space/review")).toEqual([]);
  });
});

describe("what a failed review write reports", () => {
  test("a sign-in or permission refusal is forbidden and not retried; raw text never becomes the key", async () => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    const store = d.ctx.store;
    const write = store.write;
    store.write = async () => {
      throw Object.assign(new Error("401 from host: token expired"), { word: "auth" });
    };
    const out = await modelOf(d).reviewHold(approve());
    store.write = write;
    expect(out).toEqual({ ok: false, error: { code: "forbidden", retryable: false, messageKey: "Sign in first." } });
  });

  test("an unknown failure is said in one sentence and may be tried again", async () => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    const store = d.ctx.store;
    const write = store.write;
    store.write = async () => {
      throw new Error("SQLITE_BUSY: database is locked");
    };
    const out = await modelOf(d).reviewHold(decline("维修中"));
    store.write = write;
    expect(out).toEqual({ ok: false, error: { code: "unavailable", retryable: true, messageKey: "Something went wrong here." } });
  });
});

describe("an officer's cancel of an event's hold", () => {
  test("names the slot it judged, so it does not stick to the event after it moves", async () => {
    const d = device(ADA, ["coordinator"]);
    await d.settle();
    await modelOf(d).cancelHold(HOLD);
    await d.settle();
    expect(d.records("space/review").map((r) => r.body)).toEqual([{ ok: false, space: "room", start: NOW + 2 * H, end: NOW + 3 * H }]);
    expect(holdOf(d)?.standing).toBe("no");
    d.seed(GUS, {
      type: "ev/event",
      key: "e1",
      to: CITY,
      at: NOW + 1000,
      body: { title: "读书会", start: NOW + 5 * H, end: NOW + 6 * H, place: "会议室", space: "room", about: "" },
    });
    await d.settle();
    expect(holdOf(d)?.standing).toBe("wait");
  });
});
