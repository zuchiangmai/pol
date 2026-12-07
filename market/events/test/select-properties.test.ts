import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { AttendanceQuery, Ev, EventKey, EventsSnap, OsRecord, Person } from "../src/model.ts";
import { attendanceOf, hasControls, publicEventOf, publicEvOf } from "../src/select.ts";
import * as data from "./screens/data.ts";

const KEY: EventKey = { city: data.CITY, event: data.READING };
const OTHER = `${data.ME}~other`;
const FILTERS = ["all", "checked", "going", "pending", "walkin"] as const;
const STATUSES = ["checked", "going", "pending", "rejected"] as const;

function snapOf(events: readonly Ev[], me: string = data.ME): EventsSnap {
  return {
    loaded: true,
    me,
    world: new Map(events.map((e) => [e.id, e])),
    gone: new Set(),
    city: null,
    pref: {},
    reviewSeen: { since: 0, ids: {} },
    joinSeen: { since: 0, ids: {} },
  };
}

const nameArb = fc
  .string({ unit: "grapheme", minLength: 1, maxLength: 12 })
  .map((text) => text.trim())
  .filter((text) => text !== "" && !hasControls(text));
const cursorCharArb = fc.constantFrom("\t", "\n", "\u0000", "\u007f", "\u0085", "\u2028", "\u2029", "%", ".", "%25", " ", "~", "中", "😀");
const awkwardArb = fc
  .array(fc.oneof(cursorCharArb, fc.string({ unit: "grapheme", maxLength: 2 })), { maxLength: 8 })
  .map((parts) => parts.join(""));
const longArb = fc.constantFrom("中".repeat(512), "😀".repeat(256), "%".repeat(512));
const didArb = fc.stringMatching(/^did:zu:[a-z0-9]{1,8}$/);
const whoArb = fc.oneof(nameArb, didArb, awkwardArb, longArb);

const personArb = (who: string): fc.Arbitrary<Person> =>
  fc
    .record({
      status: fc.constantFrom(...STATUSES),
      checkAt: fc.integer({ min: 0, max: 5 }),
      start: fc.boolean(),
    })
    .map(({ status, checkAt, start }) =>
      data.person(who, status, data.AT, status === "checked" ? { checkAt: data.AT + checkAt, kind: "scan", start } : {}),
    );

const peopleArb: fc.Arbitrary<readonly Person[]> = fc
  .uniqueArray(whoArb, { minLength: 0, maxLength: 12 })
  .chain((whos) => fc.tuple(...whos.map(personArb)));

const eventWith = (people: readonly Person[], id: string = data.READING): Ev =>
  data.ev(id, data.ME, "读书会", data.AT, { people: new Map(people.map((p) => [p.who, p])) });

const identity = (who: string): string => who;
const timeOf = (p: Person): number => (p.status === "checked" && p.checkAt !== null ? p.checkAt : -1);
const ordered = (people: readonly Person[]): string[] =>
  [...people].sort((a, b) => timeOf(b) - timeOf(a) || (a.who < b.who ? -1 : a.who > b.who ? 1 : 0)).map((p) => p.who);

function walk(snap: EventsSnap, limit: number, q: Omit<AttendanceQuery, "key" | "page"> = {}): string[] {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let turn = 0; turn < 64; turn++) {
    const out = attendanceOf(snap, { key: KEY, ...q, page: { limit, ...(cursor === undefined ? {} : { cursor }) } }, identity);
    if (!out.ok) throw new Error(`${out.error.code}:${out.error.field ?? ""} at page ${turn}`);
    seen.push(...out.data.recent.items.map((row) => row.who));
    cursor = out.data.recent.nextCursor;
    if (cursor === undefined) return seen;
  }
  throw new Error("the list never ended");
}

describe("attendance cursors", () => {
  test("paging by any limit visits every person exactly once in list order, whatever their names hold (fix 8724721d8)", () => {
    fc.assert(
      fc.property(peopleArb, fc.integer({ min: 1, max: 4 }), (people, limit) => {
        expect(walk(snapOf([eventWith(people)]), limit)).toEqual(ordered(people));
      }),
      { numRuns: 150 },
    );
  });

  test("a cursor that is not a string is refused by field, even when it prints as a cursor the list made (fix 8724721d8)", () => {
    const wrapped = (made: string): fc.Arbitrary<unknown> =>
      fc.oneof(
        fc.constant([made]),
        fc.constant([[made]]),
        fc.constant({ toString: () => made }),
        fc.integer(),
        fc.boolean(),
        fc.constant(null),
        fc.dictionary(fc.string(), fc.string()),
      );
    fc.assert(
      fc.property(
        peopleArb
          .filter((people) => people.length >= 2)
          .chain((people) => {
            const snap = snapOf([eventWith(people)]);
            const first = attendanceOf(snap, { key: KEY, page: { limit: 1 } }, identity);
            const made = first.ok ? (first.data.recent.nextCursor ?? "") : "";
            return fc.tuple(fc.constant(snap), fc.constant(made), wrapped(made));
          }),
        ([snap, made, cursor]) => {
          expect(made).not.toBe("");
          const page = { limit: 1, cursor } as NonNullable<AttendanceQuery["page"]>;
          const out = attendanceOf(snap, { key: KEY, page }, identity);
          expect(out.ok ? "taken" : `${out.error.code}:${out.error.field ?? ""}`).toBe("invalid:page.cursor");
        },
      ),
      { numRuns: 100 },
    );
  });

  test("a cursor is taken by the event, filter and search that made it and refused by any other query (fix 872bc4237)", () => {
    const queryArb = fc.record({
      event: fc.constantFrom(data.READING, OTHER),
      filter: fc.constantFrom(...FILTERS),
      query: fc.constantFrom("", "did:zu", "a", "A ", " did:ZU\u0000"),
    });
    const normal = (text: string): string =>
      [...text]
        .filter((c) => !hasControls(c))
        .join("")
        .trim()
        .toLowerCase();
    fc.assert(
      fc.property(
        fc.uniqueArray(didArb, { minLength: 2, maxLength: 6 }),
        queryArb,
        queryArb,
        fc.constantFrom(...STATUSES),
        (whos, made, used, status) => {
          const people = whos.map((who) =>
            data.person(who, status, data.AT, status === "checked" ? { checkAt: data.AT, start: true } : {}),
          );
          const snap = snapOf([eventWith(people), eventWith(people, OTHER)]);
          const ask = (q: typeof made, page: NonNullable<AttendanceQuery["page"]>) =>
            attendanceOf(snap, { key: { city: data.CITY, event: q.event }, filter: q.filter, query: q.query, page }, identity);
          const first = ask(made, { limit: 1 });
          const cursor = first.ok ? first.data.recent.nextCursor : undefined;
          fc.pre(cursor !== undefined);
          const same = made.event === used.event && made.filter === used.filter && normal(made.query) === normal(used.query);
          const out = ask(used, { limit: 1, ...(cursor === undefined ? {} : { cursor }) });
          expect(out.ok ? "taken" : `${out.error.code}:${out.error.field ?? ""}`).toBe(same ? "taken" : "invalid:page.cursor");
        },
      ),
      { numRuns: 200 },
    );
  });
});

const record = (by: string, pending: boolean): OsRecord => ({ ...data.rec("ev/join", by, data.AT), by, pending });

const crowdedArb = fc
  .record({
    me: fc.oneof(fc.constant(""), didArb),
    others: fc.uniqueArray(didArb, { minLength: 1, maxLength: 6 }),
    mineToo: fc.boolean(),
    code: fc.string({ minLength: 1, maxLength: 8 }),
    shown: fc.option(fc.string({ maxLength: 8 }), { nil: undefined }),
    note: fc.string({ minLength: 1, maxLength: 8 }),
    steps: fc.array(fc.record({ i: fc.nat(5), at: fc.nat(1000) }), { maxLength: 4 }),
  })
  .map(({ me, others, mineToo, code, shown, note, steps }) => {
    const strangers = others.filter((who) => who !== me);
    const listed = mineToo && me !== "" ? [...strangers, me] : strangers;
    const actor = strangers[0] ?? "did:zu:actor";
    const e = data.ev(data.READING, data.ME, "读书会", data.AT, {
      crew: listed,
      mods: listed,
      guests: listed,
      going: new Map(listed.map((who) => [who, record(who, false)])),
      here: new Map(listed.map((who) => [who, record(who, false)])),
      seen: new Map(listed.map((who) => [who, record(who, false)])),
      badges: new Map(listed.map((who) => [who, record(who, false)])),
      people: new Map(listed.map((who) => [who, data.person(who, "checked", data.AT, { checkAt: data.AT, checkBy: actor })])),
      checked: new Map(
        listed.map((who) => [who, { at: data.AT, by: actor, kind: "manual", rec: record(actor, false), here: record(who, false) }]),
      ),
      atStart: new Set(listed),
      checkinCode: code,
      why: note,
      reviewBy: actor,
      reviewRec: note,
      reviewAt: data.AT,
      removedBy: actor,
      removedRec: note,
      steps: steps.map((step) => ({ ...step, by: actor })),
      hostLog: [{ at: 0, id: data.READING, by: actor, hosts: [actor] }],
    });
    return { e, me, strangers, listed, code, shown };
  });

describe("an event as someone who does not host it holds it", () => {
  test("only their own entries of every list are kept, and the venue code only when they already show it (fix 4288e4141)", () => {
    fc.assert(
      fc.property(crowdedArb, ({ e, me, listed, code, shown }) => {
        const own = shown === undefined ? publicEvOf(e, me) : publicEvOf(e, me, shown);
        const mine = me !== "" && listed.includes(me) ? [me] : [];
        expect([own.crew, own.mods, own.guests]).toEqual([mine, mine, mine]);
        for (const kept of [own.going, own.here, own.seen, own.badges, own.people, own.checked, own.atStart]) {
          expect([...kept.keys()]).toEqual(mine);
        }
        expect(own.checkinCode).toBe(shown === code ? code : "");
        expect(own.hostLog).toEqual([]);
        expect([own.why, own.reviewBy, own.reviewRec]).toEqual(["", "", ""]);
        expect([own.title, own.start, own.end, own.hosts, own.agenda]).toEqual([e.title, e.start, e.end, e.hosts, e.agenda]);
      }),
      { numRuns: 150 },
    );
  });

  test("no review or removal note and nobody who moved the agenda on is left on the copy, the steps keeping their place and time (fix 6a203d8c2)", () => {
    fc.assert(
      fc.property(crowdedArb, ({ e, me }) => {
        const own = publicEvOf(e, me);
        expect([own.reviewAt, own.removedBy, own.removedRec]).toEqual([0, "", ""]);
        expect(own.steps).toEqual(e.steps.map(({ i, at }) => ({ i, at, by: "" })));
      }),
      { numRuns: 100 },
    );
  });
});

describe("the person's own sign-up on the public page", () => {
  test("it reads as not yet sent exactly when their projected entry is unsent, whatever the sign-up records say (fix c0d3a5989)", () => {
    fc.assert(
      fc.property(
        didArb,
        fc.constantFrom("going", "pending", "rejected", "checked"),
        fc.boolean(),
        fc.option(fc.boolean(), { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        (me, status, unsent, goingPending, checkedPending) => {
          const mine = data.person(me, status, data.AT, {
            ...(status === "checked" ? { checkAt: data.AT } : {}),
            ...(unsent ? { pending: true } : {}),
          });
          const e = data.ev(data.READING, data.ME, "读书会", data.AT, {
            people: new Map([[me, mine]]),
            going: goingPending === undefined ? new Map() : new Map([[me, record(me, goingPending)]]),
            checked:
              checkedPending === undefined
                ? new Map()
                : new Map([
                    [me, { at: data.AT, by: data.ME, kind: "manual", rec: record(data.ME, checkedPending), here: record(me, false) }],
                  ]),
          });
          const view = publicEventOf({ world: new Map([[e.id, e]]), me, city: null }, KEY, data.AT);
          expect(view?.mySync).toBe(unsent ? "pending" : "synced");
        },
      ),
      { numRuns: 150 },
    );
  });
});
