// The events method (src/pub/events.ts): facts folded from a city's log in
// the city's order, offices judged at each record's place.

import type { CityView } from "@pol/device";
import { describe, expect, test } from "vitest";
import { calendar, checkedIn, type EventBody, hostsOf, type Item, ref } from "../src/index.ts";
import {
  AHEAD_MS,
  allEvents,
  type CityAt,
  compareCid,
  type EventFacts,
  type EventsState,
  effectiveAt,
  eventFacts,
  eventsMethod,
  GRACE_MS,
  happenings,
  type LogRecord,
  type Office,
} from "../src/pub/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const CO = "did:zu:cohost";
const CUR = "did:zu:curator";
const COORD = "did:zu:coordinator";
const [A, B, C, D, E, F] = ["did:zu:a", "did:zu:b", "did:zu:c", "did:zu:d", "did:zu:e", "did:zu:f"] as const;
const T = 1_800_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A city whose offices a test changes between records. */
function cityOf(offices: Record<string, Office[]>): CityAt & { set(did: string, held: Office[]): void } {
  const held = new Map(Object.entries(offices));
  return {
    did: CITY,
    resident: () => true,
    holds: (did, office) => held.get(did)?.includes(office) ?? false,
    set: (did, list) => void held.set(did, list),
  };
}

/** Records with numbers in the order they are made, and CIDs that sort as they are made. */
function log() {
  let n = 0;
  const out: LogRecord[] = [];
  const add = (
    type: string,
    by: string,
    key: string,
    body: Record<string, unknown> | null,
    more: { at?: number; got?: number; prev?: string[]; cid?: string } = {},
  ): LogRecord => {
    n += 1;
    const rec: LogRecord = {
      seq: n,
      cid: more.cid ?? `bcid${String(n).padStart(5, "0")}`,
      by,
      to: CITY,
      type,
      key,
      at: more.at ?? T + n * 1000,
      ...(more.got === undefined ? {} : { got: more.got }),
      prev: more.prev ?? [],
      body,
    };
    out.push(rec);
    return rec;
  };
  return { out, add };
}

const event = (title: string, start: number, more: Partial<EventBody> = {}): EventBody => ({
  title,
  start,
  end: start + 2 * HOUR,
  place: "hall",
  about: "",
  ...more,
});

function run(records: readonly LogRecord[], city: CityAt, between?: (rec: LogRecord) => void): EventsState {
  const state = eventsMethod.init();
  for (const rec of records) {
    between?.(rec);
    eventsMethod.step(state, rec, city);
  }
  return state;
}

const facts = (state: EventsState, id: string): EventFacts => {
  const f = eventFacts(state, id);
  if (!f) throw new Error(`no facts for ${id}`);
  return f;
};

/** The records of a log as kinds/events.ts reads them: what each path refers to (each path has one record here). */
function items<T>(records: readonly LogRecord[], type: string): Item<T>[] {
  return records
    .filter((r) => r.type === type && r.body !== null)
    .map((r) => ({ cid: r.cid, by: r.by, key: r.key, at: r.at, to: r.to, body: r.body as T, pending: false }));
}

describe("parity with calendar() and checkedIn()", () => {
  test("where the old and the new rules agree, the calendar and the check-ins are the same", () => {
    const { out, add } = log();
    const e1 = add("ev/event", HOST, "e1", { ...event("Talk", T + 10 * DAY) });
    const e2 = add("ev/event", CUR, "e2", { ...event("Walk", T + 11 * DAY) });
    const e3 = add("ev/event", HOST, "e3", { ...event("Dinner", T + 12 * DAY) });
    const e4 = add("ev/event", HOST, "e4", { ...event("Film", T + 13 * DAY, { cancelled: true }) });
    const e5 = add("ev/event", HOST, "e5", { ...event("Bin", T + 14 * DAY) });
    const e6 = add("ev/event", HOST, "e6", { ...event("Gone", T + 15 * DAY, { state: "removed" }) });
    const [r1, r2, r3, r4, r5] = [e1, e2, e3, e4, e5].map((e) => ref(e.by, e.key)) as [string, string, string, string, string];
    add("ev/review", CUR, r1, { ok: true });
    add("ev/review", COORD, r3, { ok: false, why: "too late" });
    add("ev/review", CUR, r4, { ok: true });
    add("ev/review", CUR, r5, { ok: true });
    add("ev/hosts", HOST, r1, { hosts: [CO] });
    add("ev/edit", CO, r1, { ...event("Talk, longer", T + 10 * DAY) });
    add("ev/join", A, r1, {});
    add("ev/join", B, r1, {});
    add("ev/join", C, r2, {});
    add("ev/join", D, r5, {});
    add("ev/seen", HOST, `e1~${A}`, { who: A, event: r1, how: "scan" });
    add("ev/seen", CO, `e1~${B}`, { who: B, event: r1 });
    add("ev/seen", CUR, `e2~${C}`, { who: C });
    add("ev/seen", HOST, `e1~${D}`, { who: D, event: r1 });
    add("ev/seen", CO, `e1~${D}`, { who: D, event: r1, undo: true }, { cid: "bcidz" });
    add("ev/seen", HOST, `e5~${D}`, { who: D, event: r5 });
    add("ev/trash", COORD, r5, { on: true });
    expect(e6.key).toBe("e6");

    const view: CityView = {
      did: CITY,
      label: "城",
      me: undefined,
      resident: false,
      roles: [],
      residents: [],
      holders: { coordinator: [COORD], curator: [CUR], inviter: [] },
      loaded: true,
    };
    const state = run(out, cityOf({ [CUR]: ["curator"], [COORD]: ["coordinator"] }));
    const more = {
      edits: items<EventBody>(out, "ev/edit"),
      hosts: items<{ hosts: string[] }>(out, "ev/hosts"),
      trash: items<{ on: boolean }>(out, "ev/trash"),
    };
    const old = (keepBinned: boolean) =>
      calendar(view, items(out, "ev/event"), items(out, "ev/join"), items(out, "ev/seen"), items(out, "ev/review"), {
        ...more,
        keepBinned,
      });
    expect(happenings(state)).toEqual(old(false));
    expect(happenings(state, { keepBinned: true })).toEqual(old(true));
    expect(happenings(state).map((h) => h.standing)).toEqual(["on", "on", "declined", "cancelled"]);

    const reviewers = new Set([CUR, COORD]);
    for (const e of items<EventBody>(out, "ev/event")) {
      const turns = hostsOf(e, more.hosts, reviewers);
      const was = [...checkedIn(e, items(out, "ev/seen"), turns).keys()];
      expect(facts(state, ref(e.by, e.key)).checkins.map((x) => x.who)).toEqual(was);
    }
    expect(facts(state, r1).checkins.map((x) => [x.who, x.by, x.how])).toEqual([
      [A, HOST, "scan"],
      [B, CO, "manual"],
    ]);
  });
});

describe("rule 1: offices at the record's place", () => {
  test("a review counts when its reviewer held the office as it came; a later dismissal does not undo it", () => {
    const { out, add } = log();
    const e = add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const id = ref(HOST, "e");
    const early = add("ev/review", CUR, id, { ok: true });
    const city = cityOf({ [CUR]: ["curator"] });
    const dismissedAt = add("ev/join", A, id, {});
    const state = run(out, city, (rec) => {
      if (rec === dismissedAt) city.set(CUR, []);
    });
    expect(facts(state, id).standing).toBe("on");
    expect(facts(state, id).review?.cid).toBe(early.cid);
    // The old rule judged by who holds the office now: dismissed, the event went back to waiting.
    const now: CityView = {
      did: CITY,
      label: "",
      me: undefined,
      resident: false,
      roles: [],
      residents: [],
      holders: { coordinator: [], curator: [], inviter: [] },
      loaded: true,
    };
    expect(calendar(now, items(out, "ev/event"), [], [], items(out, "ev/review"))[0]?.standing).toBe("pending");
    expect(e.by).toBe(HOST);
  });

  test("a review that came before its reviewer was appointed does not count", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const id = ref(HOST, "e");
    add("ev/review", CUR, id, { ok: true });
    const appointed = add("ev/join", A, id, {});
    const city = cityOf({});
    const state = run(out, city, (rec) => {
      if (rec === appointed) city.set(CUR, ["curator"]);
    });
    expect(facts(state, id).standing).toBe("pending");
  });

  test("a check-in counts from someone on the host list at its place, whatever the list says later", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const id = ref(HOST, "e");
    add("ev/seen", CO, `e~${A}`, { who: A, event: id });
    add("ev/hosts", HOST, id, { hosts: [CO] });
    add("ev/seen", CO, `e~${B}`, { who: B, event: id });
    add("ev/hosts", HOST, id, { hosts: [] });
    add("ev/seen", CO, `e~${C}`, { who: C, event: id });
    const state = run(out, cityOf({}));
    const f = facts(state, id);
    expect(f.checkins.map((x) => x.who)).toEqual([B]);
    expect(f.hosts).toEqual([HOST]);
    expect(f.turns.map((t) => t.hosts)).toEqual([[HOST], [HOST, CO], [HOST]]);
  });

  test("an event its host signed while a reviewer is on without a review, after the host leaves the office too", () => {
    const { out, add } = log();
    add("ev/event", CUR, "e", event("Talk", T + 10 * DAY));
    const id = ref(CUR, "e");
    const later = add("ev/event", CUR, "e", event("Talk, moved", T + 11 * DAY), { prev: [out[0]?.cid ?? ""] });
    const city = cityOf({ [CUR]: ["curator"] });
    const state = run(out, city, (rec) => {
      if (rec === later) city.set(CUR, []);
    });
    expect(facts(state, id).standing).toBe("on");
    expect(facts(state, id).content?.title).toBe("Talk, moved");
  });
});

describe("rule 2: facts are not erased by later display decisions", () => {
  test("an event taken off keeps its sign-ups and check-ins; binned is a flag, and putting it back clears it", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const id = ref(HOST, "e");
    add("ev/review", CUR, id, { ok: true });
    add("ev/join", A, id, {});
    add("ev/seen", HOST, `e~${A}`, { who: A, event: id });
    const off = add("ev/trash", CUR, id, { on: true });
    add("ev/seen", HOST, `e~${B}`, { who: B, event: id });
    const city = cityOf({ [CUR]: ["curator"] });
    const state = run(out, city);
    const f = facts(state, id);
    expect(f.binned).toEqual({ by: CUR, at: off.at });
    expect(f.signups.map((x) => [x.who, x.status])).toEqual([[A, "going"]]);
    expect(f.checkins.map((x) => x.who)).toEqual([A, B]);
    expect(happenings(state)).toEqual([]);
    expect(happenings(state, { keepBinned: true })[0]?.seen).toEqual([A, B]);

    add("ev/trash", CUR, id, { on: false }, { prev: [off.cid] });
    const back = run(out, city);
    expect(facts(back, id).binned).toBeUndefined();
    expect(happenings(back).map((h) => h.ref)).toEqual([id]);
  });
});

describe("rule 3: a host's check-in means the person came", () => {
  test("someone who never signed up is checked in; the first check-in is kept", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const id = ref(HOST, "e");
    add("ev/hosts", HOST, id, { hosts: [CO] });
    const first = add("ev/seen", HOST, `e~${A}`, { who: A, event: id, how: "scan" });
    add("ev/seen", CO, `e~${A}`, { who: A, event: id });
    const state = run(out, cityOf({}));
    const f = facts(state, id);
    expect(f.signups).toEqual([]);
    expect(f.checkins).toEqual([{ who: A, at: first.at, by: HOST, how: "scan", cid: first.cid }]);
  });

  test("removing the check-in record takes it back; a legacy undo takes back those before it", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const id = ref(HOST, "e");
    add("ev/hosts", HOST, id, { hosts: [CO] });
    const byHost = add("ev/seen", HOST, `e~${A}`, { who: A, event: id });
    const byCo = add("ev/seen", CO, `e~${A}`, { who: A, event: id });
    add("ev/seen", HOST, `e~${A}`, null, { prev: [byHost.cid] });
    const city = cityOf({});
    expect(facts(run(out, city), id).checkins.map((x) => x.cid)).toEqual([byCo.cid]);
    add("ev/seen", CO, `e~${A}`, { who: A, event: id, undo: true }, { prev: [byCo.cid] });
    expect(facts(run(out, city), id).checkins).toEqual([]);
  });

  test("a check-in written before co-hosts, known by its key alone, counts for its event", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    add("ev/seen", HOST, `e~${A}`, { who: A });
    expect(facts(run(out, cityOf({})), ref(HOST, "e")).checkins.map((x) => x.who)).toEqual([A]);
  });
});

describe("rule 4: ties by time, then CID", () => {
  test("two reviews at the same time: the greater CID decides, whichever came first", () => {
    const base = (order: "yes-first" | "no-first") => {
      const { out, add } = log();
      add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
      const id = ref(HOST, "e");
      const yes = () => add("ev/review", CUR, id, { ok: true }, { at: T, cid: "bcidyes" });
      const no = () => add("ev/review", COORD, id, { ok: false }, { at: T, cid: "bcidno2" });
      if (order === "yes-first") {
        yes();
        no();
      } else {
        no();
        yes();
      }
      return facts(run(out, cityOf({ [CUR]: ["curator"], [COORD]: ["coordinator"] })), id);
    };
    // "bcidyes" is the greater CID.
    expect(base("yes-first").standing).toBe("on");
    expect(base("no-first").standing).toBe("on");
  });

  test("CIDs order as their bytes: base32's digits come after its letters", () => {
    expect(compareCid("bz", "b2")).toBeLessThan(0);
    expect(compareCid("ba", "bb")).toBeLessThan(0);
    expect(compareCid("b7", "b7")).toBe(0);
  });

  test("two edits at the same time: the greater CID is the content", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY), { at: T });
    const id = ref(HOST, "e");
    add("ev/hosts", HOST, id, { hosts: [CO, D] }, { at: T + 1 });
    add("ev/edit", D, id, event("By D", T + 10 * DAY), { at: T + 5, cid: "bcidzz" });
    add("ev/edit", CO, id, event("By CO", T + 10 * DAY), { at: T + 5, cid: "bcidaa" });
    expect(facts(run(out, cityOf({})), id).content?.title).toBe("By D");
  });
});

describe("rule 5: effective time", () => {
  test("at, unless the city's time of receipt is known and at is over 3 days before it or over 60 s after", () => {
    const got = T;
    expect(effectiveAt({ at: T - DAY })).toBe(T - DAY);
    expect(effectiveAt({ at: T - 2 * DAY, got })).toBe(T - 2 * DAY);
    expect(effectiveAt({ at: T - GRACE_MS, got })).toBe(T - GRACE_MS);
    expect(effectiveAt({ at: T - GRACE_MS - 1, got })).toBe(got);
    expect(effectiveAt({ at: T + AHEAD_MS, got })).toBe(T + AHEAD_MS);
    expect(effectiveAt({ at: T + AHEAD_MS + 1, got })).toBe(got);
  });

  test("a sign-up sent late from offline keeps its time; one written back further is late", () => {
    const { out, add } = log();
    const start = T + DAY;
    add("ev/event", HOST, "e", event("Talk", start), { at: T });
    const id = ref(HOST, "e");
    add("ev/join", A, id, {}, { at: start - HOUR, got: start + 2 * DAY });
    add("ev/join", B, id, {}, { at: start - HOUR, got: start + 4 * DAY });
    add("ev/seen", HOST, `e~${C}`, { who: C, event: id }, { at: start + 10 * DAY, got: start + HOUR });
    const f = facts(run(out, cityOf({})), id);
    expect(f.signups.map((x) => [x.who, x.status, x.at])).toEqual([
      [A, "going", start - HOUR],
      [B, "late", start + 4 * DAY],
    ]);
    expect(f.checkins.map((x) => x.at)).toEqual([start + HOUR]);
  });
});

describe("rule 6: as the events app folds", () => {
  test("cap, approval and the hosts' decisions decide who is going; signing up closes when it begins", () => {
    const { out, add } = log();
    const start = T + 10 * DAY;
    add("ev/event", HOST, "e", event("Talk", start, { cap: 3, guests: [{ who: F, at: T }] }), { at: T });
    const id = ref(HOST, "e");
    add("ev/join", A, id, {});
    add("ev/join", B, id, {});
    add("ev/join", C, id, {}, { at: start + 1 });
    add("ev/ok", HOST, `${id}~${B}`, { event: id, who: B, ok: false, why: " no room " });
    add("ev/join", D, id, {});
    add("ev/join", E, id, {});
    const f = facts(run(out, cityOf({})), id);
    expect(f.signups.map((x) => [x.who, x.status])).toEqual([
      [F, "going"],
      [A, "going"],
      [B, "rejected"],
      [D, "going"],
      [E, "full"],
      [C, "late"],
    ]);
    expect(f.decisions.map((x) => [x.who, x.ok, x.why])).toEqual([[B, false, "no room"]]);
  });

  test("an event only for those with the link needs no review", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY, { scope: "link" }));
    expect(facts(run(out, cityOf({})), ref(HOST, "e")).standing).toBe("on");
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

describe("order", () => {
  test("records not related by order give the same sign-ups, check-ins and content in any order", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY), { at: T });
    const id = ref(HOST, "e");
    add("ev/hosts", HOST, id, { hosts: [CO] }, { at: T + 1 });
    const head = out.length;
    for (const [i, who] of [A, B, C, D, E, F].entries()) add("ev/join", who, id, {}, { at: T + 100 + i * 7 });
    for (const [i, who] of [A, C, E].entries()) add("ev/seen", HOST, `e~${who}`, { who, event: id }, { at: T + 500 + i });
    for (const [i, who] of [B, C, F].entries()) add("ev/seen", CO, `e~${who}`, { who, event: id }, { at: T + 400 + i * 50 });
    add("ev/edit", CO, id, event("Talk, edited", T + 10 * DAY), { at: T + 300 });
    add("ev/event", HOST, "e", event("Talk, rewritten", T + 10 * DAY), { at: T + 200, prev: [out[0]?.cid ?? ""] });

    const city = cityOf({});
    const pick = (state: EventsState) => {
      const f = facts(state, id);
      return {
        signups: f.signups.map((x) => [x.who, x.at, x.cid]),
        checkins: f.checkins.map((x) => [x.who, x.at, x.by, x.cid]),
        content: f.content,
      };
    };
    const want = pick(run(out, city));
    expect(want.content?.title).toBe("Talk, edited");
    expect(want.checkins.map((x) => x[0])).toEqual([B, C, A, F, E]);
    for (let seed = 1; seed <= 25; seed++) {
      const tail = shuffled(out.slice(head), seed).map((r, i) => ({ ...r, seq: head + i + 1 }));
      expect(pick(run([...out.slice(0, head), ...tail], city))).toEqual(want);
    }
  });

  test("a removal that comes before the record it removes still removes it", () => {
    const { out, add } = log();
    add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const id = ref(HOST, "e");
    const join = { seq: 0, cid: "bcidjoin", by: A, to: CITY, type: "ev/join", key: id, at: T + 50, prev: [], body: {} };
    add("ev/join", A, id, null, { prev: [join.cid], at: T + 60 });
    out.push({ ...join, seq: 99 });
    expect(facts(run(out, cityOf({})), id).signups).toEqual([]);
  });
});

test("cloned state goes on by itself", () => {
  const { out, add } = log();
  add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
  const id = ref(HOST, "e");
  const state = run(out, cityOf({}));
  const copy = eventsMethod.clone(state);
  eventsMethod.step(copy, { seq: 9, cid: "bcidx", by: A, to: CITY, type: "ev/join", key: id, at: T, prev: [], body: {} }, cityOf({}));
  expect(facts(copy, id).signups.map((x) => x.who)).toEqual([A]);
  expect(facts(state, id).signups).toEqual([]);
  expect(allEvents(state)).toHaveLength(1);
});
