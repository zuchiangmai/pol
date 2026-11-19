// What the city keeps from V0.2 in its authors' place (kinds/v02.ts), read as
// the kinds' items: the calendar and the archive show it until its author
// signs it again, and refs to it follow it there.

import type { CityView } from "@pol/device";
import { expect, test } from "vitest";
import { type AppServices, Cards, Events, readArchive, readCalendar, readV02, standIn } from "../src/index.ts";

const CITY = "did:zu:city";
const A = "a".repeat(64);
const B = "b".repeat(64);
const X = "did:zu:x";
const STRANGER = "did:zu:stranger";
const NOW = Date.UTC(2026, 10, 18, 12, 0);

const city: CityView = {
  did: CITY,
  label: "测试城",
  me: X,
  resident: true,
  roles: [],
  residents: [X],
  holders: { coordinator: [], curator: [], inviter: [] },
  loaded: true,
};

interface Row {
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly body: Record<string, unknown>;
  readonly at?: number;
}

/** A store that answers by type, by and to from these rows. */
function storeOf(rows: readonly Row[]): AppServices["store"] {
  const query = async (q: { type?: string; by?: string; to?: string; key?: string }) =>
    rows
      .map((row, i) => ({
        cid: { toString: () => `cid-${i}` },
        header: { type: row.type, by: row.by, key: row.key, at: row.at ?? 1000 + i, to: CITY },
        body: row.body,
      }))
      .filter(
        (r) =>
          r.header.type === q.type &&
          (q.by === undefined || r.header.by === q.by) &&
          (q.to === undefined || r.header.to === q.to) &&
          (q.key === undefined || r.header.key === q.key),
      );
  return { query } as unknown as AppServices["store"];
}

/** A v02/as entry exactly as the contract says, signed by `by` (the city unless a test says otherwise). */
const entry = (
  type: string,
  key: string,
  author: string,
  body: Record<string, unknown>,
  more: { id: string; listed?: boolean; by?: string },
): Row => ({
  type: "v02/as",
  by: more.by ?? CITY,
  key: `as-${more.id}`,
  body: {
    type,
    key,
    author,
    at: 500,
    body: { ...body, v02: { id: more.id, at: 500 } },
    from: [more.id],
    ...(more.listed === undefined ? {} : { listed: more.listed }),
  },
});
const event = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  start: NOW + 86_400_000,
  end: NOW + 90_000_000,
  place: "",
  about: "",
  ...extra,
});
/** The city's word that `did` continues the V0.2 identity `id` (v02/link); `by` is the city unless a test says otherwise. */
const from = (did: string, id: string, by = CITY): Row => ({ type: "v02/link", by, key: id, body: { id, did } });
const oldEvent = entry("ev/event", "talk", A, event("旧活动"), { id: "e1", listed: true });
const oldJoin = entry("ev/join", `${standIn(A)}~talk`, B, {}, { id: "j1" });

test("an archived event V0.2 listed is on the calendar, read-only, with V0.2's sign-ups; one it did not list is not", async () => {
  const unlisted = entry("ev/event", "draft", A, event("没上日历"), { id: "e2", listed: false });
  const cal = await readCalendar(storeOf([oldEvent, unlisted, oldJoin]), city);
  expect(cal.map((e) => [e.ref, e.standing, e.archived, e.joined])).toEqual([[`${standIn(A)}~talk`, "on", true, [standIn(B)]]]);
});

test("an entry not signed by the city is ignored, and one that does not read is dropped and counted", async () => {
  const forged = entry("ev/event", "fake", A, event("冒充"), { id: "e3", listed: true, by: STRANGER });
  const noList = entry("ev/event", "nolist", A, event("没写 listed"), { id: "e4" });
  const badBody = entry("ev/event", "bad", A, { title: "" }, { id: "e5", listed: true });
  const store = storeOf([oldEvent, forged, noList, badBody]);
  const cal = await readCalendar(store, city);
  expect(cal.map((e) => e.key)).toEqual(["talk"]);
  const v02 = await readV02(store, CITY);
  v02.of(Events);
  expect(v02.dropped).toBe(2);
});

test("once its author signs it again, the entry gives way, and V0.2's sign-ups and listing follow the new record", async () => {
  const again: Row = { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动，新签"), v02: { id: "e1", at: 500 } } };
  const realJoin: Row = { type: "ev/join", by: "did:zu:new", key: `${X}~talk`, body: {} };
  const cal = await readCalendar(storeOf([oldEvent, oldJoin, from(X, A), again, realJoin]), city);
  expect(cal.map((e) => [e.ref, e.standing, e.archived, e.joined])).toEqual([[`${X}~talk`, "on", undefined, [standIn(B), "did:zu:new"]]]);
});

test("a record that claims the entry's V0.2 id but is not signed by its author's DID takes nothing's place", async () => {
  const claim: Row = { type: "ev/event", by: STRANGER, key: "talk", body: { ...event("冒领"), v02: { id: "e1", at: 500 } } };
  const cal = await readCalendar(storeOf([oldEvent, from(X, A), claim]), city);
  expect(cal.map((e) => [e.ref, e.standing])).toEqual([
    [`${STRANGER}~talk`, "pending"],
    [`${standIn(A)}~talk`, "on"],
  ]);
});

test("a stand-in who signed up and has since upgraded is counted as their DID", async () => {
  const cal = await readCalendar(storeOf([oldEvent, oldJoin, from("did:zu:b", B)]), city);
  expect(cal[0]?.joined).toEqual(["did:zu:b"]);
});

test("archived material shows with the real, its event followed to where that event is now", async () => {
  const item = entry("arc/item", "notes", B, { kind: "note", title: "旧笔记", event: `${standIn(A)}~talk` }, { id: "i1" });
  const again: Row = { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动"), v02: { id: "e1", at: 500 } } };
  const read = await readArchive(storeOf([oldEvent, item, from(X, A), again]), city);
  expect(read.map((i) => [i.by, i.archived, i.body.event])).toEqual([[standIn(B), true, `${X}~talk`]]);
});

test("an archived card reads as its author's card", async () => {
  const card = entry("site/card", "card", A, { name: "老阿", bio: "", links: [] }, { id: "c1" });
  const v02 = await readV02(storeOf([card]), CITY, []);
  expect(v02.of(Cards).map((c) => [c.by, c.body.name])).toEqual([[standIn(A), "老阿"]]);
  expect(v02.links.old(X)).toBeUndefined();
});

test("any card of their own takes the place of the archived card, with or without v02 in it", async () => {
  const card = entry("site/card", "card", A, { name: "老阿", bio: "", links: [] }, { id: "c1" });
  const own: Row = { type: "site/card", by: X, key: "card", body: { name: "新阿", bio: "", links: [] } };
  const store = storeOf([card, from(X, A), own]);
  const v02 = await readV02(store, CITY, []);
  const real = await Cards.list(store, { to: CITY, key: "card" });
  expect(v02.with(Cards, real).map((c) => [c.by, c.body.name])).toEqual([[X, "新阿"]]);
});

test("only the city's word links an old identity to a DID: a link signed by anyone else changes nothing", async () => {
  const again: Row = { type: "ev/event", by: STRANGER, key: "talk", body: { ...event("冒领"), v02: { id: "e1", at: 500 } } };
  // A stranger says they continue A, and signs A's event again: the entry stays, and the stranger's record is their own.
  const cal = await readCalendar(storeOf([oldEvent, from(STRANGER, A, STRANGER), again]), city);
  expect(cal.filter((e) => e.archived).map((e) => e.ref)).toEqual([`${standIn(A)}~talk`]);
  const v02 = await readV02(storeOf([from(STRANGER, A, STRANGER)]), CITY);
  expect(v02.links.did(standIn(A))).toBe(standIn(A));
  expect(v02.links.old(STRANGER)).toBeUndefined();
});

test("an event V0.2 took in from elsewhere gives way to the city's own record of the same source", async () => {
  const CURATOR = "did:zu:curator";
  const town: CityView = { ...city, holders: { coordinator: [], curator: [CURATOR], inviter: [] } };
  const src = { from: "Social Layer", id: "77", gid: "g1", url: "https://sola.day/event/detail/77" };
  const kept = entry("ev/event", "sl-77", A, event("收进来的", { src }), { id: "e7", listed: true });
  const own: Row = { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的，那边改过", { src }) };
  const other: Row = { type: "ev/event", by: CITY, key: "sola-78", body: event("另一场", { src: { ...src, id: "78" } }) };
  const grant = (on: boolean): Row => ({ type: "sola/auto", by: CURATOR, key: "g1", body: { on, key: CITY }, at: 2000 });
  const shown = async (rows: readonly Row[]) =>
    (await readCalendar(storeOf(rows), town))
      .map((e) => [e.key, e.standing, e.archived])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  // No intake yet: what V0.2 left is what the calendar shows.
  expect(await shown([kept])).toEqual([["sl-77", "on", true]]);
  // The city took the same event in under a grant that holds: its own record is the event, shown once.
  expect(await shown([kept, own, other, grant(true)])).toEqual([
    ["sola-77", "on", undefined],
    ["sola-78", "on", undefined],
  ]);
  // The grant is off: the city's record is the event still, and it waits for a review like any record of the city's.
  expect(await shown([kept, own, grant(false)])).toEqual([["sola-77", "pending", undefined]]);
  // An event V0.2 took in by hand carries no group id in its source: it is the same event, shown once.
  const byHand = entry(
    "ev/event",
    "sl-78",
    A,
    event("手工收的", { src: { from: "Social Layer", id: "78", url: "https://sola.day/event/detail/78" } }),
    {
      id: "e8",
      listed: true,
    },
  );
  expect(await shown([byHand, other, grant(true)])).toEqual([["sola-78", "on", undefined]]);
  // A reviewer took the city's record off here: the event is gone, the one kept from V0.2 does not bring it back.
  const off: Row = { type: "ev/trash", by: CURATOR, key: `${CITY}~sola-77`, body: { on: true } };
  expect(await shown([kept, own, grant(true), off])).toEqual([]);
});

test("what pointed at an event V0.2 took in from elsewhere counts for the city's own record of it", async () => {
  const CURATOR = "did:zu:curator";
  const town: CityView = { ...city, holders: { coordinator: [], curator: [CURATOR], inviter: [] } };
  const src = { from: "Social Layer", id: "77", gid: "g1", url: "https://sola.day/event/detail/77" };
  const old = `${standIn(A)}~sl-77`;
  const now = `${CITY}~sola-77`;
  const kept = entry("ev/event", "sl-77", A, event("收进来的", { src }), { id: "e7", listed: true });
  const join = entry("ev/join", old, B, {}, { id: "j7" });
  const item = entry("arc/item", "notes", B, { kind: "note", title: "那一场的笔记", event: old }, { id: "i7" });
  const own: Row = { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的", { src }) };
  const grant: Row = { type: "sola/auto", by: CURATOR, key: "g1", body: { on: true, key: CITY }, at: 2000 };

  // Before the city takes it in, everything is where V0.2 left it.
  const before = await readV02(storeOf([kept, join, item]), CITY);
  expect([before.here(old), before.was(now), before.was(old)]).toEqual([old, [], []]);

  const store = storeOf([kept, join, item, own, grant]);
  const v02 = await readV02(store, CITY);
  // A ref to the kept event leads to the city's record; the kept ref and V0.2's id of the event led there.
  expect(v02.here(old)).toBe(now);
  expect(v02.was(now)).toEqual([old, "e7"]);
  expect(v02.with(Events, await Events.list(store, { to: CITY })).map((e) => [e.by, e.key, e.archived])).toEqual([
    [CITY, "sola-77", undefined],
  ]);
  // V0.2's sign-up to it is a sign-up to the city's record, and the note made in it is in the city's record.
  const cal = await readCalendar(store, town);
  expect(cal.map((e) => [e.ref, e.standing, e.joined])).toEqual([[now, "on", [standIn(B)]]]);
  expect((await readArchive(store, town)).map((i) => [i.archived, i.body.event])).toEqual([[true, now]]);
});

test("whoever took the event in by hand in V0.2 and signed it again gives way to the city's record with it", async () => {
  const CURATOR = "did:zu:curator";
  const town: CityView = { ...city, holders: { coordinator: [], curator: [CURATOR], inviter: [] } };
  const src = { from: "Social Layer", id: "78", url: "https://sola.day/event/detail/78" };
  const old = `${standIn(A)}~sl-78`;
  const now = `${CITY}~sola-78`;
  const byHand = entry("ev/event", "sl-78", A, event("手工收的", { src }), { id: "e8", listed: true });
  const again: Row = { type: "ev/event", by: X, key: "sl-78", body: { ...event("手工收的"), src, v02: { id: "e8", at: 500 } } };
  const own: Row = { type: "ev/event", by: CITY, key: "sola-78", body: event("手工收的", { src: { ...src, gid: "g1" } }) };
  const grant: Row = { type: "sola/auto", by: CURATOR, key: "g1", body: { on: true, key: CITY }, at: 2000 };
  const refs = async (rows: readonly Row[]) => (await readCalendar(storeOf(rows), town)).map((e) => [e.ref, e.standing]);

  // Signed again and the city has not taken it in: the person's record is the event, as for any event.
  expect(await refs([byHand, from(X, A), again])).toEqual([[`${X}~sl-78`, "on"]]);
  // The city took the same one in: one event, the city's; the kept ref, V0.2's id and the person's ref led there.
  const rows = [byHand, from(X, A), again, own, grant];
  expect(await refs(rows)).toEqual([[now, "on"]]);
  const v02 = await readV02(storeOf(rows), CITY);
  expect([v02.here(old), v02.here(`${X}~sl-78`)]).toEqual([now, now]);
  expect([...v02.was(now)].sort()).toEqual([old, `${X}~sl-78`, "e8"].sort());
  // A stranger's record that copies the source and the V0.2 id is a record of its own, as before: it takes no place.
  const claim: Row = { type: "ev/event", by: STRANGER, key: "sl-78", body: { ...event("冒领"), src, v02: { id: "e8", at: 500 } } };
  expect((await refs([byHand, claim, own, grant])).sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
    [now, "on"],
    [`${STRANGER}~sl-78`, "pending"],
  ]);
});
