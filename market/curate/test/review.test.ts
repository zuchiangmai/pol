import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { withFrom } from "@pol/contract/routes";
import type { Role } from "@pol/zu";
import type { ReviewEventInput } from "@pol-market/events";
import { describe, expect, expectTypeOf, test } from "vitest";
import { eventDutyOf } from "../src/duty.ts";
import * as curate from "../src/index.ts";
import type { CurateEvent, CurateModel } from "../src/model.ts";

const CITY = "did:zu:city";
const CO = "did:zu:co";
const CUR = "did:zu:cur";
const BOB = "did:zu:bob";
const VIS = "did:zu:vis";
const NOW = Date.UTC(2026, 11, 2, 6);
const H = 3_600_000;
const REF = `${VIS}~tea`;
const KEY = { city: CITY, event: REF };

type Device = ReturnType<typeof start>;

function device(me: string, roles: readonly Role[] = [], opts: { offline?: boolean } = {}): Device {
  const d = start(curate, { me, roles, residents: [CO, CUR, BOB], now: NOW, ...(opts.offline ? { offline: true } : {}) });
  d.office("coordinator", [CO]);
  d.office("curator", [CUR]);
  d.seed(CO, { type: "ev/places", key: "policy", to: CITY, at: NOW - 90_000, body: { allowVisitors: false } });
  d.seed(VIS, {
    type: "ev/event",
    key: "tea",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "访客茶席", start: NOW + 24 * H, end: NOW + 26 * H, place: "院子", about: "" },
  });
  return d;
}

const modelOf = (d: Device): CurateModel => d.model<CurateModel>("curate");
const eventOf = (d: Device, id = REF): CurateEvent | undefined => modelOf(d).sources.curate.getSnapshot().world.get(id);
const approve = (id = REF, city = CITY) => ({ city, id, decision: "approve" as const });
const decline = (reason: string, id = REF, city = CITY) => ({ city, id, decision: "decline" as const, reason });

describe("who may review an event", () => {
  test.each([
    ["a coordinator", CO, ["coordinator"] as Role[], true],
    ["a curator", CUR, ["curator"] as Role[], true],
    ["a resident host", BOB, [] as Role[], false],
    ["the visitor who wrote it", VIS, [] as Role[], false],
    ["nobody signed in", "", [] as Role[], false],
  ])("%s", async (_who, me, roles, allowed) => {
    const d = device(me, roles);
    await d.settle();
    expect(eventOf(d)?.review).toBe("wait");
    const approved = await modelOf(d).commands.review.run(approve());
    const declined = await modelOf(d).commands.review.run(decline("和市集撞了"));
    await d.settle();
    if (allowed) {
      expect(approved).toMatchObject({ ok: true, data: { ids: [REF], decision: "approve" } });
      expect(declined).toMatchObject({ ok: true, data: { ids: [REF], decision: "decline" } });
      expect(d.records("ev/review").map((r) => [r.header.key, r.header.to, r.body])).toEqual([
        [REF, CITY, { ok: false, why: "和市集撞了" }],
      ]);
      expect(eventOf(d)).toMatchObject({ review: "no", why: "和市集撞了", reviewBy: me });
    } else {
      for (const out of [approved, declined]) expect(out).toMatchObject({ ok: false, error: { code: "forbidden", retryable: false } });
      expect(d.records("ev/review")).toEqual([]);
      expect(d.askedForIdentity).toBe(0);
    }
  });

  test("a closed city takes no reviews", async () => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    Object.assign(d.ctx.city.source.getSnapshot(), { closed: NOW - H });
    expect(await modelOf(d).commands.review.run(approve())).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(d.records("ev/review")).toEqual([]);
  });
});

describe("what a review takes", () => {
  test("approving takes no reason and declining needs one, in the types", () => {
    expectTypeOf<{ key: typeof KEY; decision: "approve" }>().toMatchTypeOf<ReviewEventInput>();
    expectTypeOf<{ key: typeof KEY; decision: "decline"; reason: string }>().toMatchTypeOf<ReviewEventInput>();
    expectTypeOf<{ key: typeof KEY; decision: "approve"; reason: string }>().not.toMatchTypeOf<ReviewEventInput>();
    expectTypeOf<{ key: typeof KEY; decision: "decline" }>().not.toMatchTypeOf<ReviewEventInput>();
  });

  test.each([
    ["approving with a reason", { city: CITY, id: REF, decision: "approve", reason: "挺好" }],
    ["approving with an empty reason", { city: CITY, id: REF, decision: "approve", reason: "" }],
    ["declining without a reason", { city: CITY, id: REF, decision: "decline" }],
    ["declining with only spaces", { city: CITY, id: REF, decision: "decline", reason: " \n\t " }],
    ["declining with control characters only", { city: CITY, id: REF, decision: "decline", reason: "\u0000\u0007" }],
    ["declining with a reason that is not text", { city: CITY, id: REF, decision: "decline", reason: 7 }],
    ["declining at length", { city: CITY, id: REF, decision: "decline", reason: "久".repeat(201) }],
    ["an unknown decision", { city: CITY, id: REF, decision: "maybe" }],
    ["no event", { city: CITY, id: "", decision: "approve" }],
    ["no id", { decision: "approve" }],
    ["nothing at all", null],
    ["undefined", undefined],
    ["a bare word", "approve"],
  ])("%s is refused at run time", async (_what, input) => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    const out = await modelOf(d).commands.review.run(input as never);
    expect(out).toMatchObject({ ok: false, error: { code: "invalid", retryable: false } });
    expect(d.records("ev/review")).toEqual([]);
  });

  test("a reason of the longest length is kept, trimmed and cleaned", async () => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    expect(await modelOf(d).commands.review.run(decline(`  ${"久".repeat(190)}\u0007 `))).toMatchObject({ ok: true });
    expect(eventOf(d)?.why).toBe("久".repeat(190));
    expect(await modelOf(d).commands.review.run(decline("久".repeat(200)))).toMatchObject({ ok: true });
    expect(eventOf(d)?.why).toBe("久".repeat(200));
  });

  test("an unknown event, another city's or one taken off is not found; one kept from V0.2 is not reviewed", async () => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    expect(await modelOf(d).commands.review.run(approve(`${VIS}~nope`, CITY))).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await modelOf(d).commands.review.run(approve(REF, "did:zu:other"))).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    d.seed(CO, { type: "ev/trash", key: REF, to: CITY, at: NOW - 1_000, body: { on: true } });
    await d.settle();
    expect(await modelOf(d).commands.review.run(approve())).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(d.records("ev/review")).toEqual([]);
  });
});

describe("offline", () => {
  test("a review made offline is kept here, shows as unsent, and is sent once when back", async () => {
    const d = device(CUR, ["curator"], { offline: true });
    await d.settle();
    expect(await modelOf(d).commands.review.run(approve())).toMatchObject({ ok: true, data: { ids: [REF], decision: "approve" } });
    expect(eventOf(d)?.review).toBe("ok");
    expect(modelOf(d).sources.curate.getSnapshot().online).toBe(false);
    d.online(true);
    await d.settle();
    expect(modelOf(d).sources.curate.getSnapshot().online).toBe(true);
    expect(d.records("ev/review")).toHaveLength(1);
    d.online(false);
    d.online(true);
    await d.settle();
    expect(d.records("ev/review")).toHaveLength(1);
    expect(eventOf(d)?.review).toBe("ok");
  });
});

describe("reviews arriving out of order or twice", () => {
  const reviews = [
    { by: CUR, at: NOW - 30_000, body: { ok: true } },
    { by: CO, at: NOW - 20_000, body: { ok: false, why: "撞期" } },
    { by: CUR, at: NOW - 10_000, body: { ok: true } },
  ];
  test.each([
    ["in order", [0, 1, 2]],
    ["backwards", [2, 1, 0]],
    ["shuffled with repeats", [1, 2, 0, 2, 1]],
  ])("%s fold to the newest", async (_how, order) => {
    const d = device(BOB);
    for (const i of order) {
      const r = reviews[i];
      if (r) d.seed(r.by, { type: "ev/review", key: REF, to: CITY, at: r.at, body: r.body });
    }
    await d.settle();
    expect(eventOf(d)).toMatchObject({ review: "ok", why: "", reviewBy: CUR, reviewAt: NOW - 10_000 });
  });
});

describe("the review duty on the events home", () => {
  test("reviewers see how many events wait; others see none", async () => {
    const target = withFrom("/curate/inbox", "/events");
    const reviewer = device(CUR, ["curator"]);
    await reviewer.settle();
    expect(eventDutyOf(modelOf(reviewer).sources.curate.getSnapshot())).toEqual({ kind: "event-review", count: 1, target });
    await unwrapOutcome(modelOf(reviewer).commands.review.run(approve()));
    expect(eventDutyOf(modelOf(reviewer).sources.curate.getSnapshot())).toBeUndefined();
    for (const me of [BOB, VIS, ""]) {
      const d = device(me);
      await d.settle();
      expect(eventDutyOf(modelOf(d).sources.curate.getSnapshot())).toBeUndefined();
    }
  });

  test("before anything is read there is no duty", () => {
    expect(eventDutyOf(modelOf(device(CUR, ["curator"])).sources.curate.getSnapshot())).toBeUndefined();
  });
});

describe("the inbox's bulk approve and reject judge as curate.review does", () => {
  test("a closed city takes no bulk review either", async () => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    const e = eventOf(d);
    if (!e) throw new Error("no event");
    Object.assign(d.ctx.city.source.getSnapshot(), { closed: NOW - H });
    await expect(unwrapOutcome(modelOf(d).commands.approve.run({ ids: [e.id] }))).rejects.toThrow(
      "This city has closed. You can no longer review events.",
    );
    await expect(unwrapOutcome(modelOf(d).commands.reject.run({ ids: [e.id], reason: "不合适" }))).rejects.toThrow(
      "This city has closed. You can no longer review events.",
    );
    expect(d.records("ev/review")).toEqual([]);
  });

  test("an event taken off is not reviewed in bulk, and nothing of the batch is written", async () => {
    const d = device(CUR, ["curator"]);
    d.seed(BOB, {
      type: "ev/event",
      key: "run",
      to: CITY,
      at: NOW - 60_000,
      body: { title: "夜跑", start: NOW + 30 * H, end: NOW + 31 * H, place: "河边", about: "" },
    });
    await d.settle();
    const tea = eventOf(d);
    const run = eventOf(d, `${BOB}~run`);
    if (!tea || !run) throw new Error("no events");
    d.seed(CO, { type: "ev/trash", key: REF, to: CITY, at: NOW - 1_000, body: { on: true } });
    await d.settle();
    await expect(unwrapOutcome(modelOf(d).commands.approve.run({ ids: [run.id, tea.id] }))).rejects.toThrow("This event can’t be found.");
    expect(d.records("ev/review")).toEqual([]);
  });

  test("a bulk decline keeps its reason as the role bar keeps one: control characters dropped, trimmed", async () => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    const e = eventOf(d);
    if (!e) throw new Error("no event");
    expect((await modelOf(d).commands.reject.run({ ids: [e.id], reason: "  和市集\u0007撞了 " })).ok).toBe(true);
    expect(d.records("ev/review").map((r) => r.body)).toEqual([{ ok: false, why: "和市集撞了" }]);
  });
});

describe("what a failed review write reports", () => {
  test("a sign-in or permission refusal is forbidden and not retried; raw text never becomes the key", async () => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    const store = d.ctx.store;
    const write = store.write;
    store.write = async () => {
      throw Object.assign(new Error("401 from host: token expired"), { word: "auth" });
    };
    const out = await modelOf(d).commands.review.run(approve());
    store.write = write;
    expect(out).toMatchObject({ ok: false, error: { code: "forbidden", retryable: false, messageKey: "Sign in first." } });
  });

  test("an unknown failure is said in one sentence and may be tried again", async () => {
    const d = device(CUR, ["curator"]);
    await d.settle();
    const store = d.ctx.store;
    const write = store.write;
    store.write = async () => {
      throw new Error("SQLITE_BUSY: database is locked");
    };
    const out = await modelOf(d).commands.review.run(decline("和市集撞了"));
    store.write = write;
    expect(out).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true, messageKey: "Something went wrong here." } });
  });
});
