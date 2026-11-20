// The events method (src/pub/events.ts) on what the city keeps from V0.2
// (kinds/v02.ts): the same calendar readCalendar gives for the same records,
// and the archive's sign-ups, decisions, check-ins, host lists and reviews,
// stand-ins, listedBefore, and the city's own record of an event from
// elsewhere, folded from the log.

import type { CityView } from "@pol/device";
import { describe, expect, test } from "vitest";
import { type AppServices, type Happening, readCalendar, standIn } from "../src/index.ts";
import {
  allEvents,
  type CityAt,
  type EventFacts,
  type EventsState,
  eventFacts,
  eventsMethod,
  happenings,
  hereOf,
  type LogRecord,
} from "../src/pub/index.ts";

const CITY = "did:zu:city";
const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const X = "did:zu:x";
const Y = "did:zu:y";
const STRANGER = "did:zu:stranger";
const CURATOR = "did:zu:curator";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const DAY = 86_400_000;

const view = (holders: Partial<CityView["holders"]> = {}): CityView => ({
  did: CITY,
  label: "测试城",
  me: X,
  resident: true,
  roles: [],
  residents: [X],
  holders: { coordinator: [], curator: [], inviter: [], ...holders },
  loaded: true,
});

/** The city as the fold sees it at every record: the offices of `city`, held throughout. */
const at = (city: CityView): CityAt => ({
  did: city.did,
  resident: (did) => city.residents.includes(did),
  holds: (did, office) => city.holders[office].includes(did),
});

interface Row {
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly body: Record<string, unknown> | null;
  readonly at?: number;
  readonly prev?: readonly string[];
}

/** A store that answers by type (or a class written whole, `ev/*`), by and to from these rows (the rows of app-kit's v02.test.ts). */
function storeOf(rows: readonly Row[]): AppServices["store"] {
  const query = async (q: { type?: string; by?: string; to?: string; key?: string }) => {
    const type = q.type ?? "";
    return rows
      .map((row, i) => ({
        cid: { toString: () => cidOf(i) },
        header: { type: row.type, by: row.by, key: row.key, at: row.at ?? 1000 + i, to: CITY },
        body: row.body,
      }))
      .filter(
        (r) =>
          r.body !== null &&
          (type.endsWith("/*") ? r.header.type.startsWith(type.slice(0, -1)) : r.header.type === type) &&
          (q.by === undefined || r.header.by === q.by) &&
          (q.to === undefined || r.header.to === q.to) &&
          (q.key === undefined || r.header.key === q.key),
      );
  };
  return { query } as unknown as AppServices["store"];
}

const cidOf = (i: number): string => `bcid${String(i).padStart(5, "0")}`;

/** The same rows as the city's log: numbered in the order given. */
const logOf = (rows: readonly Row[]): LogRecord[] =>
  rows.map((row, i) => ({
    seq: i + 1,
    cid: cidOf(i),
    by: row.by,
    to: CITY,
    type: row.type,
    key: row.key,
    at: row.at ?? 1000 + i,
    prev: [...(row.prev ?? [])],
    body: row.body,
  }));

function fold(records: readonly LogRecord[], city: CityView = view()): EventsState {
  const state = eventsMethod.init();
  for (const rec of records) eventsMethod.step(state, rec, at(city));
  return state;
}

/** A reading exactly as the contract says (its type the record's with `v02-` before it), signed by `by` (the city unless a test says otherwise). */
const entry = (
  type: string,
  key: string,
  author: string,
  body: Record<string, unknown>,
  more: { id: string; listed?: boolean; by?: string; at?: number },
): Row => ({
  type: `v02-${type}`,
  by: more.by ?? CITY,
  key: `as-${more.id}`,
  body: {
    type,
    key,
    author,
    at: more.at ?? 500,
    body: { ...body, v02: { id: more.id, at: more.at ?? 500 } },
    from: [more.id],
    ...(more.listed === undefined ? {} : { listed: more.listed }),
  },
});
const event = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  start: NOW + DAY,
  end: NOW + DAY + 3_600_000,
  place: "",
  about: "",
  ...extra,
});
/** The city's word that `did` continues the V0.2 identity `id` (v02/link); `by` is the city unless a test says otherwise. */
const link = (did: string, id: string, by = CITY): Row => ({ type: "v02/link", by, key: id, body: { id, did } });
const OLD = `${standIn(A)}~talk`;
const oldEvent = entry("ev/event", "talk", A, event("旧活动"), { id: "e1", listed: true });
const oldJoin = entry("ev/join", OLD, B, {}, { id: "j1" });

const byStart = (list: readonly Happening[]): Happening[] =>
  [...list].sort((a, b) => a.body.start - b.body.start || (a.ref < b.ref ? -1 : 1));

/** The calendar readCalendar reads from the store, and happenings() from the log of the same rows. */
async function both(rows: readonly Row[], city: CityView = view()) {
  const calendar = byStart(await readCalendar(storeOf(rows), city));
  const state = fold(logOf(rows), city);
  return { calendar, pub: byStart(happenings(state)), state };
}

const facts = (state: EventsState, id: string): EventFacts => {
  const f = eventFacts(state, id);
  if (!f) throw new Error(`no facts for ${id}`);
  return f;
};

describe("parity with readCalendar on what the city keeps from V0.2 (the rows of v02.test.ts)", () => {
  const SRC = { from: "Social Layer", id: "77", gid: "g1", url: "https://sola.day/event/detail/77" };
  const grant = (on: boolean): Row => ({ type: "sola/auto", by: CURATOR, key: "g1", body: { on, key: CITY }, at: 2000 });
  const town = view({ curator: [CURATOR] });
  const byHandSrc = { from: "Social Layer", id: "78", url: "https://sola.day/event/detail/78" };
  const byHand = entry("ev/event", "sl-78", A, event("手工收的", { src: byHandSrc }), { id: "e8", listed: true });
  const cases: Record<string, { rows: Row[]; city?: CityView }> = {
    "an archived event V0.2 listed, with its sign-ups; one it did not list": {
      rows: [oldEvent, entry("ev/event", "draft", A, event("没上日历"), { id: "e2", listed: false }), oldJoin],
    },
    "entries not signed by the city, or that do not read": {
      rows: [
        oldEvent,
        entry("ev/event", "fake", A, event("冒充"), { id: "e3", listed: true, by: STRANGER }),
        entry("ev/event", "nolist", A, event("没写 listed"), { id: "e4" }),
        entry("ev/event", "bad", A, { title: "" }, { id: "e5", listed: true }),
      ],
    },
    "its author signs it again, and a real sign-up to the new record": {
      rows: [
        oldEvent,
        oldJoin,
        link(X, A),
        { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动，新签"), v02: { id: "e1", at: 500 } } },
        { type: "ev/join", by: "did:zu:new", key: `${X}~talk`, body: {} },
      ],
    },
    "a record that claims the entry's V0.2 id but is not its author's": {
      rows: [oldEvent, link(X, A), { type: "ev/event", by: STRANGER, key: "talk", body: { ...event("冒领"), v02: { id: "e1", at: 500 } } }],
    },
    "a stand-in who signed up and has since upgraded": { rows: [oldEvent, oldJoin, link("did:zu:b", B)] },
    "a link anyone else signed": {
      rows: [
        oldEvent,
        link(STRANGER, A, STRANGER),
        { type: "ev/event", by: STRANGER, key: "talk", body: { ...event("冒领"), v02: { id: "e1", at: 500 } } },
      ],
    },
    "an event from elsewhere before the city takes it in": {
      rows: [entry("ev/event", "sl-77", A, event("收进来的", { src: SRC }), { id: "e7", listed: true })],
      city: town,
    },
    "the city took the same event in under a grant that holds": {
      rows: [
        entry("ev/event", "sl-77", A, event("收进来的", { src: SRC }), { id: "e7", listed: true }),
        { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的，那边改过", { src: SRC }) },
        { type: "ev/event", by: CITY, key: "sola-78", body: event("另一场", { src: { ...SRC, id: "78" }, start: NOW + 2 * DAY }) },
        grant(true),
      ],
      city: town,
    },
    "the grant is off: the city's record waits for a review": {
      rows: [
        entry("ev/event", "sl-77", A, event("收进来的", { src: SRC }), { id: "e7", listed: true }),
        { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的", { src: SRC }) },
        grant(false),
      ],
      city: town,
    },
    "one V0.2 took in by hand is the same event": {
      rows: [byHand, { type: "ev/event", by: CITY, key: "sola-78", body: event("另一场", { src: { ...SRC, id: "78" } }) }, grant(true)],
      city: town,
    },
    "a reviewer took the city's record off": {
      rows: [
        entry("ev/event", "sl-77", A, event("收进来的", { src: SRC }), { id: "e7", listed: true }),
        { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的", { src: SRC }) },
        grant(true),
        { type: "ev/trash", by: CURATOR, key: `${CITY}~sola-77`, body: { on: true } },
      ],
      city: town,
    },
    "V0.2's sign-up to an event from elsewhere counts for the city's record": {
      rows: [
        entry("ev/event", "sl-77", A, event("收进来的", { src: SRC }), { id: "e7", listed: true }),
        entry("ev/join", `${standIn(A)}~sl-77`, B, {}, { id: "j7" }),
        { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的", { src: SRC }) },
        grant(true),
      ],
      city: town,
    },
    "the copy its taker signed again gives way to the city's record": {
      rows: [
        byHand,
        link(X, A),
        { type: "ev/event", by: X, key: "sl-78", body: { ...event("手工收的"), src: byHandSrc, v02: { id: "e8", at: 500 } } },
        { type: "ev/event", by: CITY, key: "sola-78", body: event("手工收的", { src: { ...byHandSrc, gid: "g1" } }) },
        grant(true),
      ],
      city: town,
    },
    "a stranger's copy of the source and the V0.2 id takes no place": {
      rows: [
        byHand,
        { type: "ev/event", by: STRANGER, key: "sl-78", body: { ...event("冒领"), src: byHandSrc, v02: { id: "e8", at: 500 } } },
        { type: "ev/event", by: CITY, key: "sola-78", body: event("手工收的", { src: { ...byHandSrc, gid: "g1" } }) },
        grant(true),
      ],
      city: town,
    },
  };
  for (const [name, { rows, city }] of Object.entries(cases)) {
    test(name, async () => {
      const { calendar, pub } = await both(rows, city);
      expect(pub).toEqual(calendar);
    });
  }

  test("the cases above show what they are about", async () => {
    const shown = async (name: string) =>
      (await both(cases[name]?.rows ?? [], cases[name]?.city)).pub.map((h) => [h.ref, h.standing, h.archived]);
    expect(await shown("its author signs it again, and a real sign-up to the new record")).toEqual([[`${X}~talk`, "on", undefined]]);
    expect(await shown("the city took the same event in under a grant that holds")).toEqual([
      [`${CITY}~sola-77`, "on", undefined],
      [`${CITY}~sola-78`, "on", undefined],
    ]);
    expect(await shown("the copy its taker signed again gives way to the city's record")).toEqual([[`${CITY}~sola-78`, "on", undefined]]);
  });
});

describe("archived events and the archive's sign-ups, decisions, check-ins, host lists and reviews", () => {
  const PAST = NOW - DAY;
  const list = entry("ev/hosts", OLD, A, { hosts: [standIn(C)] }, { id: "h1", at: 600 });
  const rows: Row[] = [
    oldEvent,
    entry("ev/event", "draft", A, event("没上日历"), { id: "e2", listed: false }),
    oldJoin,
    entry("ev/join", OLD, C, {}, { id: "j2", at: 510 }),
    // C checks B in before C was a host, then again after; A turns C down; a review by a stand-in decides nothing.
    entry("ev/seen", `talk~${standIn(B)}`, C, { who: standIn(B), event: OLD }, { id: "s0", at: 550 }),
    list,
    entry("ev/seen", `talk~${standIn(B)}`, C, { who: standIn(B), event: OLD, how: "scan" }, { id: "s1", at: 700 }),
    entry("ev/ok", `${OLD}~${standIn(C)}`, A, { event: OLD, who: standIn(C), ok: false, why: "满了" }, { id: "o1", at: 650 }),
    entry("ev/review", OLD, C, { ok: false }, { id: "r1" }),
    { type: "ev/trash", by: CURATOR, key: OLD, body: { on: true } },
  ];

  test("an archived event stands as V0.2 left it; its host list, decisions and check-ins are judged at V0.2's time", () => {
    const state = fold(logOf(rows), view({ curator: [CURATOR] }));
    const f = facts(state, OLD);
    expect(f).toMatchObject({ archived: true, listed: true, standing: "on", host: standIn(A), review: undefined, binned: undefined });
    expect(f.hosts).toEqual([standIn(A), standIn(C)]);
    expect(f.turns.map((t) => [t.at, t.hosts])).toEqual([
      [Number.NEGATIVE_INFINITY, [standIn(A)]],
      [600, [standIn(A), standIn(C)]],
    ]);
    expect(f.checkins.map((x) => [x.who, x.by, x.at, x.how, x.archived])).toEqual([[standIn(B), standIn(C), 700, "scan", true]]);
    expect(f.decisions.map((x) => [x.who, x.ok, x.why, x.archived])).toEqual([[standIn(C), false, "满了", true]]);
    expect(f.signups.map((x) => [x.who, x.status, x.archived])).toEqual([
      [standIn(B), "going", true],
      [standIn(C), "rejected", true],
    ]);
    expect(facts(state, `${standIn(A)}~draft`)).toMatchObject({ archived: true, listed: false, standing: "pending" });
    expect(happenings(state).map((h) => [h.ref, h.archived, h.joined, h.seen])).toEqual([
      [OLD, true, [standIn(B), standIn(C)], [standIn(B)]],
    ]);
  });

  test("its review decides nothing, for it or for the record its author signs again", () => {
    const unlisted = entry("ev/event", "talk", A, event("旧活动"), { id: "e1", listed: false });
    const no = entry("ev/review", OLD, C, { ok: false }, { id: "r1" });
    const yes = entry("ev/review", OLD, C, { ok: true }, { id: "r2" });
    const again: Row = { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动"), v02: { id: "e1", at: 500 } } };
    expect(facts(fold(logOf([oldEvent, no])), OLD).standing).toBe("on");
    // C has become Y, a curator now: their V0.2 review still decides nothing; V0.2's listing is what was carried.
    const city = view({ curator: [Y] });
    expect(facts(fold(logOf([unlisted, yes, link(X, A), link(Y, C), again]), city), `${X}~talk`).standing).toBe("pending");
    expect(facts(fold(logOf([oldEvent, no, link(X, A), link(Y, C), again]), city), `${X}~talk`).standing).toBe("on");
  });

  test("only the city's own entries count", () => {
    const forged = entry("ev/join", OLD, C, {}, { id: "j9", by: STRANGER });
    const state = fold(logOf([oldEvent, forged]));
    expect(facts(state, OLD).signups).toEqual([]);
  });

  test("the method reads the readings of the events' class alone; one of the old type v02/as, or whose body names another type, is not read", () => {
    // The engine hands a method the records of its classes: v02-ev for the readings, v02 for the links.
    expect(eventsMethod.classes).toEqual(["ev", "sola", "v02", "v02-ev"]);
    const before: Row = { ...entry("ev/event", "old", A, event("旧类型"), { id: "e3", listed: true }), type: "v02/as" };
    const part: Row = { ...entry("ev/event", "part", A, event("头说录音"), { id: "e4", listed: true }), type: "v02-tape/part" };
    const asJoin: Row = { ...entry("ev/event", "fake", A, event("头说报名"), { id: "e5", listed: true }), type: "v02-ev/join" };
    const state = fold(logOf([oldEvent, before, part, asJoin]));
    expect(allEvents(state).map((f) => f.ref)).toEqual([OLD]);
  });

  test("an entry the city removed is gone, and one it signed again at its path is read as signed again", () => {
    const records = logOf([oldEvent, oldJoin]);
    const join = records[1] as LogRecord;
    const removal: LogRecord = { ...join, seq: 3, cid: "bcidzz", body: null, prev: [join.cid] };
    expect(facts(fold([...records, removal]), OLD).signups).toEqual([]);
    const moved = { ...(join.body as Record<string, unknown>), at: PAST };
    const resigned: LogRecord = { ...join, seq: 3, cid: "bcidyy", body: moved, prev: [join.cid] };
    expect(facts(fold([...records, resigned]), OLD).signups.map((x) => x.at)).toEqual([PAST]);
  });
});

describe("stand-ins count as the person who continues them", () => {
  test("a sign-up and a check-in by a stand-in are the linked DID's, from when the city's link comes", () => {
    const seen = entry("ev/seen", `talk~${standIn(B)}`, A, { who: standIn(B), event: OLD }, { id: "s1", at: 700 });
    const rows = [oldEvent, oldJoin, seen];
    const before = facts(fold(logOf(rows)), OLD);
    expect([before.signups.map((x) => x.who), before.checkins.map((x) => x.who)]).toEqual([[standIn(B)], [standIn(B)]]);
    const after = facts(fold(logOf([...rows, link(Y, B), link(X, A)])), OLD);
    expect(after.signups.map((x) => [x.who, x.by])).toEqual([[Y, Y]]);
    expect(after.checkins.map((x) => [x.who, x.by])).toEqual([[Y, X]]);
    // The event is A's still: its host list is as the city kept it, and it stays archived until A signs it again.
    expect(after).toMatchObject({ host: standIn(A), hosts: [standIn(A)], archived: true });
  });

  test("the person signing up again in V0.3 is one person on the list", () => {
    const rows = [oldEvent, oldJoin, link(Y, B), { type: "ev/join", by: Y, key: OLD, body: {} }];
    expect(facts(fold(logOf(rows)), OLD).signups.map((x) => [x.who, x.archived])).toEqual([[Y, true]]);
  });

  test("a link signed by anyone but the city links nobody", () => {
    const f = facts(fold(logOf([oldEvent, oldJoin, link(Y, B, STRANGER)])), OLD);
    expect(f.signups.map((x) => x.who)).toEqual([standIn(B)]);
  });

  test("the newest of the city's links for an identity holds", () => {
    const first: Row = { ...link(X, B), at: 100 };
    const later: Row = { ...link(Y, B), at: 200, prev: [] };
    const records = logOf([oldEvent, oldJoin, first]);
    const relinked: LogRecord = { ...(logOf([later])[0] as LogRecord), seq: 9, cid: "bcidlater", prev: [(records[2] as LogRecord).cid] };
    expect(facts(fold([...records, relinked]), OLD).signups.map((x) => x.who)).toEqual([Y]);
  });
});

describe("listedBefore: a real event in the place of one V0.2 listed needs no review", () => {
  const again = (by: string): Row => ({ type: "ev/event", by, key: "talk", body: { ...event("旧活动"), v02: { id: "e1", at: 500 } } });

  test("its author's record is on without a review; it was not, had V0.2 not listed it", () => {
    const listed = facts(fold(logOf([oldEvent, link(X, A), again(X)])), OLD);
    expect(listed).toMatchObject({ ref: `${X}~talk`, standing: "on", listedBefore: true, was: [OLD, "e1"] });
    expect(listed.archived).toBeUndefined();
    const unlisted = entry("ev/event", "talk", A, event("旧活动"), { id: "e1", listed: false });
    const f = facts(fold(logOf([unlisted, link(X, A), again(X)])), `${X}~talk`);
    expect([f.standing, f.listedBefore]).toEqual(["pending", undefined]);
  });

  test("a stranger's record that claims it is not; nor its author's before the city links them", () => {
    expect(facts(fold(logOf([oldEvent, link(X, A), again(STRANGER)])), `${STRANGER}~talk`).standing).toBe("pending");
    const state = fold(logOf([oldEvent, again(X)]));
    expect(facts(state, `${X}~talk`).standing).toBe("pending");
    expect(facts(state, OLD).archived).toBe(true);
  });
});

describe("the city's record is that event", () => {
  const SRC = { from: "Social Layer", id: "78", url: "https://sola.day/event/detail/78" };
  const KEPT = `${standIn(A)}~sl-78`;
  const COPY = `${X}~sl-78`;
  const CITYS = `${CITY}~sola-78`;
  const town = view({ curator: [CURATOR] });
  const rows: Row[] = [
    entry("ev/event", "sl-78", A, event("手工收的", { src: SRC }), { id: "e8", listed: true }),
    entry("ev/hosts", KEPT, A, { hosts: [standIn(C)] }, { id: "h8", at: 520 }),
    entry("ev/join", KEPT, B, {}, { id: "j8", at: 530 }),
    entry("ev/seen", `sl-78~${standIn(B)}`, C, { who: standIn(B), event: KEPT }, { id: "s8", at: 540 }),
    link(X, A),
    { type: "ev/event", by: X, key: "sl-78", body: { ...event("手工收的"), src: SRC, v02: { id: "e8", at: 500 } } },
    // Real records keyed by the archived ref and by the copy that will give way.
    { type: "ev/join", by: "did:zu:early", key: KEPT, body: {} },
    { type: "ev/join", by: "did:zu:copy", key: COPY, body: {} },
    { type: "ev/review", by: CURATOR, key: COPY, body: { ok: false, why: "重复" } },
    { type: "ev/event", by: CITY, key: "sola-78", body: event("手工收的", { src: { ...SRC, gid: "g1" } }) },
  ];

  test("it takes the place of the entry and of the author's copy; what was keyed by either follows it", () => {
    const state = fold(logOf(rows), town);
    const f = facts(state, CITYS);
    expect([hereOf(state, KEPT), hereOf(state, COPY)]).toEqual([CITYS, CITYS]);
    expect([...f.was].sort()).toEqual([KEPT, COPY, "e8"].sort());
    expect(f.signups.map((x) => [x.who, x.archived])).toEqual([
      [standIn(B), true],
      ["did:zu:early", undefined],
      ["did:zu:copy", undefined],
    ]);
    // V0.2's check-in by a V0.2 co-host keeps the archive's judgment; the review keyed by the copy decides here.
    expect(f.checkins.map((x) => [x.who, x.by])).toEqual([[standIn(B), standIn(C)]]);
    expect([f.standing, f.review?.why, f.hosts]).toEqual(["declined", "重复", [CITY]]);
    // Old refs lead here; the calendar lists the event once, under the city's ref.
    expect(eventFacts(state, KEPT)?.ref).toBe(CITYS);
    expect(eventFacts(state, COPY)?.ref).toBe(CITYS);
    expect(allEvents(state).map((x) => x.ref)).toEqual([CITYS]);
  });

  test("before the city takes it in, the author's copy is the event, with what was keyed by the archived ref", () => {
    const state = fold(logOf(rows.slice(0, -1)), town);
    expect(allEvents(state).map((x) => x.ref)).toEqual([COPY]);
    const f = facts(state, COPY);
    expect(f.signups.map((x) => x.who)).toEqual([standIn(B), "did:zu:early", "did:zu:copy"]);
    expect([f.standing, f.listedBefore, f.was]).toEqual(["declined", true, [KEPT, "e8"]]);
  });
});

describe("time", () => {
  test("a sign-up its author signed again keeps V0.2's time: not late for an event that is over", () => {
    const over = entry("ev/event", "talk", A, event("旧活动", { start: NOW, end: NOW + 3_600_000 }), { id: "e1", listed: true });
    const join = entry("ev/join", OLD, B, {}, { id: "j1", at: NOW - DAY });
    const again: Row = { type: "ev/join", by: Y, key: OLD, body: { v02: { id: "j1", at: NOW - DAY } }, at: NOW + DAY };
    const f = facts(fold(logOf([over, join, link(Y, B), again])), OLD);
    expect(f.signups.map((x) => [x.who, x.status, x.at, x.archived])).toEqual([[Y, "going", NOW - DAY, undefined]]);
    // Not linked: it is a record of its own, signed after the event; V0.2's sign-up stands beside it.
    const g = facts(fold(logOf([over, join, again])), OLD);
    expect(g.signups.map((x) => [x.who, x.status])).toEqual([
      [standIn(B), "going"],
      [Y, "late"],
    ]);
  });
});

/** A seeded shuffle, so a failure can be run again. */
function shuffled<T>(list: readonly T[], seed: number): T[] {
  const out = [...list];
  let x = seed;
  for (let i = out.length - 1; i > 0; i--) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const j = x % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

describe("folding as the log comes equals folding it from the start", () => {
  const SRC = { from: "Social Layer", id: "78", url: "https://sola.day/event/detail/78" };
  const KEPT = `${standIn(A)}~sl-78`;
  const rows: Row[] = [
    oldEvent,
    entry("ev/event", "sl-78", A, event("手工收的", { src: SRC, start: NOW + 3 * DAY }), { id: "e8", listed: true }),
    { type: "ev/join", by: "did:zu:early", key: OLD, body: {} },
    oldJoin,
    entry("ev/hosts", OLD, A, { hosts: [standIn(C)] }, { id: "h1", at: 600 }),
    entry("ev/seen", `talk~${standIn(B)}`, C, { who: standIn(B), event: OLD }, { id: "s1", at: 700 }),
    entry("ev/join", KEPT, C, {}, { id: "j8", at: 530 }),
    { type: "ev/review", by: CURATOR, key: OLD, body: { ok: true } },
    link(Y, B),
    { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动"), v02: { id: "e1", at: 500 } } },
    link(X, A),
    { type: "ev/join", by: Y, key: `${X}~talk`, body: { v02: { id: "j1", at: 500 } } },
    { type: "ev/join", by: "did:zu:late", key: `${X}~sl-78`, body: {} },
    {
      type: "ev/event",
      by: X,
      key: "sl-78",
      body: { ...event("手工收的", { start: NOW + 3 * DAY }), src: SRC, v02: { id: "e8", at: 500 } },
    },
    { type: "sola/auto", by: CURATOR, key: "g1", body: { on: true, key: CITY } },
    { type: "ev/event", by: CITY, key: "sola-78", body: event("收进来的", { src: { ...SRC, gid: "g1" }, start: NOW + 3 * DAY }) },
    { type: "ev/seen", by: X, key: `talk~${Y}`, body: { who: Y, event: `${X}~talk` } },
    // Signed to refs that lead elsewhere by now: they count where those refs lead.
    { type: "ev/join", by: "did:zu:after", key: OLD, body: {} },
    { type: "ev/join", by: "did:zu:after", key: KEPT, body: {} },
  ];
  const city = view({ curator: [CURATOR] });
  const read = (state: EventsState) => ({
    all: allEvents(state)
      .map((f) => ({ ...f }))
      .sort((a, b) => (a.ref < b.ref ? -1 : 1)),
    calendar: happenings(state),
  });

  test("read after every record, the facts are those of the log so far folded afresh", () => {
    const records = logOf(rows);
    const state = eventsMethod.init();
    for (const [i, rec] of records.entries()) {
      eventsMethod.step(state, rec, at(city));
      expect(read(state)).toEqual(read(fold(records.slice(0, i + 1), city)));
      // A copy goes on by itself: the next record stepped into it leaves this state as it is.
      const next = records[i + 1];
      if (next) {
        const before = read(state);
        eventsMethod.step(eventsMethod.clone(state), next, at(city));
        expect(read(state)).toEqual(before);
      }
    }
    const end = read(state);
    expect(end.calendar.map((h) => h.ref)).toEqual([`${X}~talk`, `${CITY}~sola-78`]);
    // Y signed V0.2's sign-up again: it keeps V0.2's time, before the one signed to the archived event in V0.3.
    expect(end.calendar.map((h) => h.joined)).toEqual([
      [Y, "did:zu:early", "did:zu:after"],
      [standIn(C), "did:zu:late", "did:zu:after"],
    ]);
    expect(end.calendar[0]?.seen).toEqual([Y]);
  });

  test("the archive's records and the links come in any order with the same facts", () => {
    const records = logOf(rows);
    const v02 = records.filter((r) => r.type.startsWith("v02/"));
    const rest = records.filter((r) => !r.type.startsWith("v02/"));
    // The archive came all at once, before what was signed in V0.3 (as the upgrade signs it), in any order.
    const numbered = (list: readonly LogRecord[]) => list.map((r, i) => ({ ...r, seq: i + 1 }));
    const want = read(fold(numbered([...v02, ...rest]), city));
    // Numbered otherwise, the calendar is the same as in the order the records were made.
    expect(want.calendar).toEqual(read(fold(records, city)).calendar);
    for (let seed = 1; seed <= 12; seed++) expect(read(fold(numbered([...shuffled(v02, seed), ...rest]), city))).toEqual(want);
  });
});
