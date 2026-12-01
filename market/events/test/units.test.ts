import { type CityView, checkUnit, eventSpaceStatus, foldDraft, type HeldRecord, type Unit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { eventFormsUnit, eventsProofUnit, eventsUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";

const rec = (n: number, type: string, key: string, body: ValueMap, to = CITY) => {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + n)}a`);
  return {
    cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by: ALICE,
      to,
      type,
      key,
      at: 1000 + n,
      prev: [],
      body: cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body,
  };
};

test("eventsUnit is order-invariant and ignores unrelated records", () => {
  const unit = eventsUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Workshop", start: 2000, end: 3000, place: "Lab", about: "" }),
      rec(2, "ev/join", `${ALICE}~e1`, {}),
    ],
    [
      rec(3, "other/type", "x", { ok: true }),
      rec(4, "ev/event", "e2", { title: "Other", start: 1, end: 2, place: "", about: "" }, "did:zu:other"),
    ],
  );
  const folded = res.fold({
    did: CITY,
    label: "City",
    me: ALICE,
    resident: true,
    roles: ["coordinator"],
    residents: [ALICE],
    holders: { coordinator: [ALICE], curator: [], inviter: [] },
    loaded: true,
  });
  expect(folded.world.size).toBe(1);
});

const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const COORD = "did:zu:coord";
const EVENT = `${HOST}~k1`;

const cidOf = (n: number): Cid => {
  let v = n;
  const digits = new Array<string>(8).fill("a");
  for (let i = 7; i >= 0 && v > 0; i--) {
    digits[i] = String.fromCharCode(97 + (v % 26));
    v = Math.floor(v / 26);
  }
  return Cid.parse(`bafyrei${"a".repeat(43)}${digits.join("")}a`);
};

let seq = 0;
const held = (by: string, type: string, key: string, at: number, body: ValueMap | undefined, to = CITY, pending = false): HeldRecord => {
  const cid = cidOf(++seq);
  return {
    cid,
    header: { $type: "record" as const, v: 1 as const, by, to, type, key, at, prev: [], body: cid, pub: "", sig: new Uint8Array() },
    body,
    ...(pending ? { pending: true as const } : {}),
  };
};

const cityView: CityView = {
  did: CITY,
  label: "City",
  me: HOST,
  resident: true,
  roles: [],
  residents: [HOST, COHOST, GUEST, COORD],
  holders: { coordinator: [COORD], curator: [], inviter: [] },
  loaded: true,
};

const event = (key = "k1", body: ValueMap = {}) =>
  held(HOST, "ev/event", key, 100, { title: "读书会", start: 10_000, end: 20_000, place: "天台", about: "", ...body });
const capability = (by: string, at: number, id: string, enabled: boolean, ev = EVENT) =>
  held(by, "ev/capability", `${ev}~${id}`, at, { event: ev, capability: id, enabled });

const capabilitiesUnit = (): Unit<ReturnType<ReturnType<typeof eventsUnit>["init"]>, unknown> => {
  const unit = eventsUnit(CITY);
  const proofs = eventsProofUnit(CITY);
  return {
    ...unit,
    view: (state) => new Map([...unit.view(state).fold(cityView, proofs.view(proofs.init())).world].map(([id, e]) => [id, e.capabilities])),
  };
};

describe("capabilities through the events unit", () => {
  test("host and current co-host records count, order-invariant; a guest's and unknown ids are dropped", () => {
    const view = checkUnit(
      capabilitiesUnit(),
      [
        event(),
        held(HOST, "ev/hosts", EVENT, 150, { hosts: [HOST, COHOST] }),
        capability(HOST, 200, "poap", true),
        capability(COHOST, 300, "poap", false),
        capability(COHOST, 300, "live", true),
        capability(GUEST, 900, "archive", true),
        capability(HOST, 400, "calendar", true),
      ],
      [
        held(HOST, "other/type", "x", 1, { ok: true }),
        held(HOST, "ev/capability", `${EVENT}~echo`, 1, { event: EVENT, capability: "echo", enabled: true }, "did:zu:else"),
      ],
    ) as Map<string, Record<string, { enabled: boolean; source: string }>>;
    const caps = view.get(EVENT);
    expect(caps?.poap).toMatchObject({ enabled: false, source: "record" });
    expect(caps?.live).toMatchObject({ enabled: true, source: "record" });
    expect(caps?.archive).toEqual({ enabled: false, source: "default" });
    expect(caps && "calendar" in caps).toBe(false);
  });

  test("the event's own live switch proves live for an old event, and an explicit off still wins", () => {
    const view = checkUnit(capabilitiesUnit(), [
      event("k1", { live: true }),
      event("k2", { live: true }),
      capability(HOST, 200, "live", false, `${HOST}~k2`),
    ]) as Map<string, Record<string, { enabled: boolean; source: string }>>;
    expect(view.get(EVENT)?.live).toEqual({ enabled: true, source: "proven" });
    expect(view.get(`${HOST}~k2`)?.live).toMatchObject({ enabled: false, source: "record" });
  });
});

describe("the proof unit (D4)", () => {
  test("is order-invariant, idempotent and retractable; a later record at the same path replaces an earlier proof", () => {
    const view = checkUnit(
      eventsProofUnit(CITY),
      [
        held(HOST, "poap/drop", "d1", 200, { title: "章", event: EVENT }),
        held(GUEST, "live/say", "s1", 300, { event: EVENT, text: "hi" }),
        held(COORD, "sola/pick", EVENT, 300, { send: true }),
        held(COORD, "sola/pick", EVENT, 400, { send: false }),
        held(GUEST, "arc/file", "f1", 500, { event: `${HOST}~k2` }),
        held(HOST, "live/report", EVENT, 600, { event: EVENT, title: "x" }),
        held(HOST, "poap/drop", "d2", 700, undefined),
      ],
      [
        held(HOST, "ev/event", "k1", 1, {}),
        held(HOST, "poap/drop", "d9", 1, { title: "x", event: EVENT }, "did:zu:else"),
        held(HOST, "other/x", "x", 1, {}),
      ],
    );
    expect([...view.keys()].sort()).toEqual([EVENT, `${HOST}~k2`]);
    expect(view.get(EVENT)?.map((p) => [p.capability, p.by])).toEqual([
      ["live", GUEST],
      ["live", HOST],
      ["poap", HOST],
    ]);
    expect(view.get(`${HOST}~k2`)).toEqual([{ event: `${HOST}~k2`, capability: "archive", by: GUEST, at: 500, anyone: true }]);
  });

  test("asks the city only for the record types that can prove a capability", () => {
    const types = eventsProofUnit(CITY).reads.map((r) => [r.to, r.type]);
    expect(types.sort()).toEqual(
      ["arc/file", "arc/item", "live/report", "live/say", "poap/drop", "sola/pick", "sola/sent"].map((type) => [CITY, type]),
    );
  });

  test("folding tens of thousands of live thoughts stays linear-ish and keeps state for an unrelated record", () => {
    const unit = eventsProofUnit(CITY);
    const run = (n: number): number => {
      let state = unit.init();
      const records = Array.from({ length: n }, (_, i) =>
        held(`did:zu:p${i % 500}`, "live/say", `s${i}`, i, { event: `${HOST}~k${i % 200}`, text: "x" }),
      );
      const t0 = performance.now();
      const draft = foldDraft();
      for (const r of records) state = unit.apply(state, r, draft);
      unit.view(state);
      const spent = performance.now() - t0;
      expect(unit.apply(state, held(HOST, "ev/event", "z", 1, {}))).toBe(state);
      return spent;
    };
    run(2_000);
    const small = run(5_000);
    const big = run(20_000);
    expect(big).toBeLessThan(Math.max(small, 5) * 12);
    expect(big).toBeLessThan(2_000);
  });
});

describe("space status through the events unit", () => {
  const spaceUnit = (): Unit<ReturnType<ReturnType<typeof eventsUnit>["init"]>, unknown> => {
    const unit = eventsUnit(CITY);
    return { ...unit, view: (state) => eventSpaceStatus(unit.view(state).spaces(cityView), EVENT) ?? null };
  };
  const room = held(COORD, "space/item", "room1", 10, { name: "会议室", rule: "review" });

  test("explicit hold first, reviewed by the newest officer review, order-invariant", () => {
    const id = `${HOST}~h1`;
    const view = checkUnit(spaceUnit(), [
      room,
      event("k1", { space: "room1" }),
      held(HOST, "space/hold", "h1", 200, { space: "room1", start: 10_000, end: 20_000, title: "读书会", ref: EVENT }),
      held(COORD, "space/review", id, 300, { ok: true }),
      held(COORD, "space/review", id, 400, { ok: false, why: "维修中" }),
      held(GUEST, "space/review", id, 900, { ok: true }),
    ]);
    expect(view).toEqual({
      spaceId: "room1",
      spaceName: "会议室",
      rule: "review",
      holdId: id,
      standing: "no",
      why: "维修中",
      sync: "synced",
    });
  });

  test("falls back to the event's own hold, pending while not kept", () => {
    const view = checkUnit(spaceUnit(), [room, event("k1", { space: "room1" })]);
    expect(view).toMatchObject({ holdId: `ev:${EVENT}`, spaceId: "room1" });
    const pending = checkUnit(spaceUnit(), [
      room,
      event("k1", { space: "room1" }),
      held(HOST, "space/hold", "h1", 200, { space: "room1", start: 10_000, end: 20_000, title: "读书会", ref: EVENT }, CITY, true),
    ]);
    expect(pending).toMatchObject({ holdId: `${HOST}~h1`, sync: "pending", standing: "wait" });
  });
});

test("eventFormsUnit is order-invariant and ignores unrelated records", () => {
  const unit = eventFormsUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "form/entry", `event-feedback:${ALICE}~e1`, {
        form: `event-feedback:${ALICE}~e1`,
        target: `${ALICE}~e1`,
        answers: { overall: 5, communication: 5, support: 4 },
        at: 1001,
      }),
    ],
    [
      rec(2, "other/type", "x", { ok: true }),
      rec(3, "form/entry", "other", { form: "x", target: "y", answers: {}, at: 1003 }, "did:zu:other"),
    ],
  );
  const folded = res.fold({
    did: CITY,
    label: "City",
    me: ALICE,
    resident: true,
    roles: ["coordinator"],
    residents: [ALICE],
    holders: { coordinator: [ALICE], curator: [], inviter: [] },
    loaded: true,
  });
  expect(folded.entries).toHaveLength(1);
});
