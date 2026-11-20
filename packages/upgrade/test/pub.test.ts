// The city's reading of a V0.2 city made by V0.2's own code (fixtures/v02-city)
// as app-kit's events method folds it from the log (@pol/app-kit/pub), side
// by side with readCalendar on the same records: before anyone upgraded, and
// after some did and their devices signed their records again.

import { type AppServices, readCalendar } from "@pol/app-kit";
import { classOf, eventFacts, eventsMethod, happenings, type LogRecord } from "@pol/app-kit/pub";
import type { CityView } from "@pol/device";
import { describe, expect, test } from "vitest";
import { type ConvertContext, convert } from "../src/convert.ts";
import { collect, withheld } from "../src/corpus.ts";
import { asBody, asKey, asTypeOf, LINK_TYPE, parseRoster, standIn } from "../src/records.ts";
import { ids, lines, people, roster, v02City } from "./v02city.ts";

const CITY_DID = "did:zu:cccccccccccccccccccccccc";
const corpus = collect(lines());
const rosterOf = parseRoster(roster());
/** When the host signed the city's reading, and when the people who upgraded signed theirs. */
const UPGRADE = 1_795_100_000_000;

interface Row {
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly body: Record<string, unknown>;
  readonly at: number;
}

const contextOf = (successor: (id: string) => string | undefined): ConvertContext => ({
  city: v02City(),
  cityDid: CITY_DID,
  successor,
  withheld: withheld(corpus, rosterOf.items),
  ...(rosterOf.items ? { items: rosterOf.items } : {}),
  ...(rosterOf.trashed ? { trashed: rosterOf.trashed } : {}),
});

/** The city's reading (pass 5a of the host): one record per record, of its type with `v02-` before it, every V0.2 identity standing in for itself. */
function reading(): Row[] {
  const plan = convert(corpus, { ...contextOf(standIn), reading: true });
  return plan.done.map((c, i) => ({
    type: asTypeOf(c.type),
    by: CITY_DID,
    key: asKey(c.author, c.type, c.key),
    body: asBody(c, rosterOf.listed) as Record<string, unknown>,
    at: UPGRADE + i,
  }));
}

/** The city's links for `upgraded`, and what each one's device signs again (device.ts carryOver). */
function upgraded(dids: Readonly<Record<string, string>>): Row[] {
  const successor = (id: string): string | undefined => dids[id];
  const rows: Row[] = Object.entries(dids).map(([id, did], i) => ({
    type: LINK_TYPE,
    by: CITY_DID,
    key: id,
    body: { id, did },
    at: UPGRADE + 10_000 + i,
  }));
  for (const [id, did] of Object.entries(dids)) {
    const plan = convert(corpus, contextOf(successor), id);
    for (const c of plan.done)
      rows.push({ type: c.type, by: did, key: c.key, body: c.body as Record<string, unknown>, at: UPGRADE + 20_000 + rows.length });
  }
  return rows;
}

const cidOf = (i: number): string => `bfix${String(i).padStart(6, "0")}`;

/** A store that answers by type (or a class written whole, `ev/*`), by and to from these rows. */
function storeOf(rows: readonly Row[]): AppServices["store"] {
  const query = async (q: { type?: string; by?: string; to?: string; key?: string }) => {
    const type = q.type ?? "";
    return rows
      .map((row, i) => ({
        cid: { toString: () => cidOf(i) },
        header: { type: row.type, by: row.by, key: row.key, at: row.at, to: CITY_DID },
        body: row.body,
      }))
      .filter(
        (r) =>
          (type.endsWith("/*") ? r.header.type.startsWith(type.slice(0, -1)) : r.header.type === type) &&
          (q.by === undefined || r.header.by === q.by) &&
          (q.to === undefined || r.header.to === q.to) &&
          (q.key === undefined || r.header.key === q.key),
      );
  };
  return { query } as unknown as AppServices["store"];
}

const city: CityView = {
  did: CITY_DID,
  label: "",
  me: undefined,
  resident: false,
  roles: [],
  residents: [],
  holders: { coordinator: [], curator: [], inviter: [] },
  loaded: true,
};

function fold(rows: readonly Row[]) {
  const state = eventsMethod.init();
  const at = { did: CITY_DID, resident: () => false, holds: () => false };
  rows.forEach((row, i) => {
    const rec: LogRecord = {
      seq: i + 1,
      cid: cidOf(i),
      by: row.by,
      to: CITY_DID,
      type: row.type,
      key: row.key,
      at: row.at,
      prev: [],
      body: row.body,
    };
    // As the engine hands them over (packages/pub core.ts): the records of the method's classes, and no others.
    if (eventsMethod.classes.includes(classOf(rec.type))) eventsMethod.step(state, rec, at);
  });
  return state;
}

/** The calendar from both, and the same without who signed up and who came, where the two differ by design. */
async function both(rows: readonly Row[]) {
  const calendar = await readCalendar(storeOf(rows), city);
  const state = fold(rows);
  const pub = happenings(state);
  const rest = (list: typeof pub) => list.map((h) => ({ ...h, joined: [], seen: [] }));
  return { calendar, pub, state, rest: { calendar: rest(calendar), pub: rest(pub) } };
}

const RESIDENT = people["resident-a"] as string;
const WEBVH_A = people["webvh-a"] as string;
const WEBVH_B = people["webvh-b"] as string;
const COORD = people["coordinator-a"] as string;
const CURATOR = people["curator-a"] as string;
const APPROVED = `${standIn(RESIDENT)}~v02-${ids["event-approved"]}`;
const STARGAZING = `${standIn(WEBVH_A)}~v02-${ids["event-webvh"]}`;

describe("before anyone upgraded", () => {
  test("the same events, as V0.2 listed them, with the same content, hosts and standing", async () => {
    const { calendar, pub, rest } = await both(reading());
    expect(pub.map((h) => [h.ref, h.standing, h.archived])).toEqual([
      [APPROVED, "on", true],
      [STARGAZING, "on", true],
    ]);
    expect(rest.pub).toEqual(rest.calendar);
    expect(calendar.map((h) => h.ref)).toEqual(pub.map((h) => h.ref));
  });

  test("who signed up and who came: V0.2's check-ins count; sign-ups made once it had begun do not", async () => {
    const { calendar, pub } = await both(reading());
    // 读书会 began an hour before coordinator-a and curator-a signed up: not taken, as the events app folds a list
    // (and as V0.2 showed it); calendar() lists everyone who signed. resident-a checked coordinator-a in: they came.
    expect(calendar.map((h) => [h.joined, h.seen])).toEqual([
      [[standIn(COORD), standIn(CURATOR)], []],
      [[standIn(WEBVH_B)], []],
    ]);
    expect(pub.map((h) => [h.joined, h.seen])).toEqual([
      [[], [standIn(COORD)]],
      [[standIn(WEBVH_B)], [standIn(WEBVH_B)]],
    ]);
  });
});

describe("after resident-a, coordinator-a and webvh-b upgraded and their devices signed their records again", () => {
  const dids = {
    [RESIDENT]: `did:zu:${"r".repeat(24)}`,
    [COORD]: `did:zu:${"o".repeat(24)}`,
    [WEBVH_B]: `did:zu:${"w".repeat(24)}`,
  };
  const rows = () => [...reading(), ...upgraded(dids)];
  const NOW_APPROVED = `${dids[RESIDENT]}~v02-${ids["event-approved"]}`;
  const NOW_WAITING = `${dids[RESIDENT]}~v02-${ids["event-waiting"]}`;

  test("resident-a's events are theirs, the one V0.2 listed on without a review; the rest is the same", async () => {
    const { pub, rest, state } = await both(rows());
    expect(pub.map((h) => [h.ref, h.standing, h.archived])).toEqual([
      [NOW_APPROVED, "on", undefined],
      [STARGAZING, "on", true],
      [NOW_WAITING, "pending", undefined],
    ]);
    expect(rest.pub).toEqual(rest.calendar);
    expect(eventFacts(state, APPROVED)).toMatchObject({ ref: NOW_APPROVED, listedBefore: true, was: [APPROVED, ids["event-approved"]] });
  });

  test("the sign-ups and check-ins follow; stand-ins are the people who continue them", async () => {
    const { calendar, pub, state } = await both(rows());
    // coordinator-a signed their sign-up again: still after 读书会 began (V0.2's time is kept), so not taken.
    // resident-a signed the check-in again: both count it now. webvh-b's sign-up and check-in to 夜间观星 stay
    // the city's (its host has not upgraded) and are webvh-b's DID's.
    // curator-a's sign-up to 周末徒步 (not upgraded) follows resident-a's record of it.
    expect(calendar.map((h) => [h.joined, h.seen])).toEqual([
      [[standIn(CURATOR), dids[COORD]], [dids[COORD]]],
      [[dids[WEBVH_B]], []],
      [[standIn(CURATOR)], []],
    ]);
    expect(pub.map((h) => [h.joined, h.seen])).toEqual([
      [[], [dids[COORD]]],
      [[dids[WEBVH_B]], [dids[WEBVH_B]]],
      [[standIn(CURATOR)], []],
    ]);
    const approved = eventFacts(state, NOW_APPROVED);
    expect(approved?.signups.map((x) => [x.who, x.status, x.archived])).toEqual([
      [dids[COORD], "late", undefined],
      [standIn(CURATOR), "late", true],
    ]);
    expect(approved?.checkins.map((x) => [x.who, x.by, x.archived])).toEqual([[dids[COORD], dids[RESIDENT], undefined]]);
  });
});
