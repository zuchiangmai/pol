// pub's core: the city's log folded in the city's order, the city's offices
// kept as the log goes, and records the city has not numbered applied last.

import { allEvents, type EventFacts, eventFacts, eventsMethod, type LogRecord } from "@pol/app-kit/pub";
import {
  bodyCid,
  type Cid,
  cityState,
  type GovernanceRecord,
  orderChain,
  parseRoleBody,
  ROLE_TYPE,
  type RoleBody,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  signRecord,
} from "@pol/zu";
import { describe, expect, test } from "vitest";
import { fold, logRecord, Pub } from "../src/core.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const COORD = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const CUR = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const HOST = "did:zu:dddddddddddddddddddddddd";
const CO = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
const [A, B, C] = ["did:zu:a1", "did:zu:b2", "did:zu:c3"] as const;
const signer = secretKeySigner(randomSecretKey());
const T = 1_800_000_000_000;
const DAY = 86_400_000;

/** A city's log: governance records signed for real (their CIDs are parsed), the rest as the fold reads them. */
function cityLog() {
  const records: LogRecord[] = [];
  const chain: GovernanceRecord[] = [];
  let seq = 0;
  let n = 0;
  return {
    records,
    chain,
    async role(by: string, body: RoleBody, acts: readonly Cid[] = []): Promise<LogRecord> {
      const last = chain.at(-1)?.cid;
      const header = await signRecord(
        {
          by,
          to: CITY,
          type: ROLE_TYPE,
          key: `r${n++}`,
          at: T + n * 1000,
          prev: [...(last ? [last] : []), ...acts],
          body: bodyCid({ ...body }),
        },
        signer,
      );
      const rec = logRecord({ header, body: { ...body }, seq: ++seq });
      chain.push({ cid: recordCid(header), header, body: parseRoleBody({ ...body }) });
      records.push(rec);
      return rec;
    },
    add(
      type: string,
      by: string,
      key: string,
      body: Record<string, unknown> | null,
      more: { prev?: string[]; at?: number } = {},
    ): LogRecord {
      n += 1;
      seq += 1;
      const rec: LogRecord = {
        seq,
        cid: `bev${String(seq).padStart(5, "0")}`,
        by,
        to: CITY,
        type,
        key,
        at: more.at ?? T + n * 1000,
        prev: more.prev ?? [],
        body,
      };
      records.push(rec);
      return rec;
    },
  };
}

/** A city whose coordinator is COORD, with CUR, HOST and CO residents. */
async function city() {
  const log = cityLog();
  const lastCid = (): Cid => log.chain.at(-1)?.cid as Cid;
  await log.role(COORD, { who: COORD, kind: "resident", ok: true });
  await log.role(CITY, { who: COORD, kind: "resident", ok: true }, [lastCid()]);
  await log.role(CITY, { who: COORD, kind: "coordinator", ok: true });
  for (const who of [CUR, HOST, CO]) {
    await log.role(who, { who, kind: "resident", ok: true });
    await log.role(COORD, { who, kind: "resident", ok: true }, [lastCid()]);
  }
  return log;
}

const event = (title: string, start: number) => ({ title, start, end: start + 7_200_000, place: "hall", about: "" });
const ref = (by: string, key: string) => `${by}~${key}`;

const factsOf = (pub: Pub): EventFacts[] => allEvents(pub.facts(eventsMethod));
const one = (pub: Pub, id: string): EventFacts => eventFacts(pub.facts(eventsMethod), id) as EventFacts;

describe("governance", () => {
  test("the city's offices follow its chain as the log goes, the same as working the whole chain out", async () => {
    const log = await city();
    await log.role(COORD, { who: CUR, kind: "curator", ok: true });
    const pub = fold(CITY, [eventsMethod], log.records);
    const whole = cityState(CITY, orderChain(log.chain).chain);
    for (const who of [COORD, CUR, HOST, CO]) {
      expect(pub.now.resident(who)).toBe(whole.residents.has(who));
      for (const office of ["coordinator", "curator", "inviter"] as const) {
        expect(pub.now.holds(who, office)).toBe(whole.roles.get(who)?.has(office) ?? false);
      }
    }
    expect(pub.now.holds(CUR, "curator")).toBe(true);
    expect(pub.head).toBe(log.records.length);
  });
});

describe("governance out of order", () => {
  test("a record that comes before one it lists sends the chain back through orderChain, as the host orders it", async () => {
    const log = await city();
    await log.role(A, { who: A, kind: "resident", ok: true });
    await log.role(COORD, { who: A, kind: "resident", ok: true }, [log.chain.at(-1)?.cid as Cid]);
    const [join, admit] = log.records.slice(-2) as [LogRecord, LogRecord];
    const swapped = [...log.records.slice(0, -2), { ...admit, seq: join.seq as number }, { ...join, seq: admit.seq as number }];
    const pub = new Pub(CITY, [eventsMethod]);
    for (const rec of swapped) pub.push(rec);
    expect(pub.now.resident(A)).toBe(true);
    expect(cityState(CITY, orderChain(log.chain).chain).residents.has(A)).toBe(true);
  });
});

describe("rule 1: offices at the record's place in the city's order", () => {
  test("a curator's review stands after the curator is dismissed; one signed before the appointment never counts", async () => {
    const log = await city();
    log.add("ev/event", HOST, "early", event("Early", T + 10 * DAY));
    log.add("ev/event", HOST, "late", event("Late", T + 11 * DAY));
    log.add("ev/review", CUR, ref(HOST, "early"), { ok: true });
    await log.role(COORD, { who: CUR, kind: "curator", ok: true });
    log.add("ev/review", CUR, ref(HOST, "late"), { ok: true });
    await log.role(COORD, { who: CUR, kind: "curator", ok: false });
    const pub = fold(CITY, [eventsMethod], log.records);
    expect(pub.now.holds(CUR, "curator")).toBe(false);
    expect(one(pub, ref(HOST, "early")).standing).toBe("pending");
    expect(one(pub, ref(HOST, "late")).standing).toBe("on");
  });
});

describe("push", () => {
  test("pushing one record at a time gives, after each, what folding that much from scratch gives", async () => {
    const log = await city();
    const id = ref(HOST, "e");
    const first = log.add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    await log.role(COORD, { who: CUR, kind: "curator", ok: true });
    log.add("ev/review", CUR, id, { ok: true });
    log.add("ev/hosts", HOST, id, { hosts: [CO] });
    const joined = log.add("ev/join", A, id, {});
    log.add("ev/seen", CO, `e~${A}`, { who: A, event: id });
    log.add("ev/seen", CO, `e~${B}`, { who: B, event: id });
    const trash = log.add("ev/trash", CUR, id, { on: true });
    await log.role(COORD, { who: CUR, kind: "curator", ok: false });
    log.add("ev/trash", CUR, id, { on: false }, { prev: [trash.cid] });
    log.add("ev/edit", CO, id, event("Talk, edited", T + 10 * DAY));
    log.add("ev/event", HOST, "e", event("Talk, again", T + 10 * DAY), { prev: [first.cid] });
    log.add("ev/join", A, id, null, { prev: [joined.cid] });
    log.add("ev/join", B, id, {});

    const pub = new Pub(CITY, [eventsMethod]);
    log.records.forEach((rec, i) => {
      pub.push(rec);
      expect(factsOf(pub)).toEqual(factsOf(fold(CITY, [eventsMethod], log.records.slice(0, i + 1))));
    });
    const f = one(pub, id);
    // The curator's later record replaced the taking-off at its path; signed after the dismissal, it does not
    // count itself: neither does, so the event is not off.
    expect(f.binned).toBeUndefined();
    expect(one(fold(CITY, [eventsMethod], log.records.slice(0, log.records.indexOf(trash) + 1)), id).binned).toEqual({
      by: CUR,
      at: trash.at,
    });
    // A took the sign-up back; the check-in stays: A came.
    expect(f.checkins.map((x) => x.who)).toEqual([A, B]);
    expect(f.signups.map((x) => x.who)).toEqual([B]);
    expect(f.content?.title).toBe("Talk, again");
  });

  test("a number at or below the head is left alone", async () => {
    const log = await city();
    const rec = log.add("ev/event", HOST, "e", event("Talk", T + DAY));
    const pub = fold(CITY, [eventsMethod], log.records);
    pub.push({ ...rec, body: { ...event("Other", T + DAY) } });
    expect(one(pub, ref(HOST, "e")).content?.title).toBe("Talk");
  });

  test("two methods may not share a name", () => {
    expect(() => new Pub(CITY, [eventsMethod, { ...eventsMethod }])).toThrow(/two methods/);
  });
});

describe("pending: written on this device, not numbered by the city yet", () => {
  test("applied after the numbered records, while offline; once numbered, the same as folding the city's log", async () => {
    const log = await city();
    const id = ref(HOST, "e");
    log.add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    log.add("ev/join", A, id, {});
    const pub = fold(CITY, [eventsMethod], log.records);
    const numbered = factsOf(pub);

    // Offline: the host checks someone in; it shows at once.
    const mine: LogRecord = {
      cid: "bmine0001",
      by: HOST,
      to: CITY,
      type: "ev/seen",
      key: `e~${C}`,
      at: T + 50_000,
      prev: [],
      body: { who: C, event: id },
    };
    pub.pend(mine);
    expect(one(pub, id).checkins.map((x) => x.who)).toEqual([C]);
    expect(pub.unnumbered).toHaveLength(1);

    // Others' records come in meanwhile; the pending one stays last.
    log.add("ev/join", B, id, {});
    pub.push(log.records.at(-1) as LogRecord);
    expect(one(pub, id).signups.map((x) => x.who)).toEqual([A, B]);
    expect(one(pub, id).checkins.map((x) => x.who)).toEqual([C]);
    expect(numbered).not.toEqual(factsOf(pub));

    // The city numbers it: it comes in at its place, and is no longer pending.
    const placed = { ...mine, seq: (log.records.at(-1)?.seq ?? 0) + 1 };
    log.records.push(placed);
    pub.push(placed);
    expect(pub.unnumbered).toHaveLength(0);
    expect(factsOf(pub)).toEqual(factsOf(fold(CITY, [eventsMethod], log.records)));
  });

  test("a pending record is judged by the city as the numbered records leave it", async () => {
    const log = await city();
    const id = ref(HOST, "e");
    log.add("ev/event", HOST, "e", event("Talk", T + 10 * DAY));
    const pub = fold(CITY, [eventsMethod], log.records, [
      { cid: "bmine0002", by: CUR, to: CITY, type: "ev/review", key: id, at: T + 60_000, prev: [], body: { ok: true } },
    ]);
    expect(one(pub, id).standing).toBe("pending");
    const appoint = await log.role(COORD, { who: CUR, kind: "curator", ok: true });
    pub.push(appoint);
    expect(one(pub, id).standing).toBe("on");
  });

  test("a numbered record must be pushed and a pending one pended", () => {
    const pub = new Pub(CITY, [eventsMethod]);
    const rec: LogRecord = { cid: "bx", by: A, to: CITY, type: "ev/join", key: ref(HOST, "e"), at: T, prev: [], body: {} };
    expect(() => pub.push(rec)).toThrow(/pend/);
    expect(() => pub.pend({ ...rec, seq: 1 })).toThrow(/push/);
  });
});
