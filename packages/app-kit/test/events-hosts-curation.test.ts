import type { CityView } from "@pol/contract/city";
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  calendar,
  type DecisionBody,
  defaultHostApplyDef,
  type EventBody,
  type FoldedFormEntry,
  formDefKey,
  type HostsBody,
  hostsOf,
  type Item,
  isAccountHost,
  latestHostApplyOf,
  type SeenBody,
  type SourceAccountBody,
  verifiedHostSinceOf,
  verifiedHostsOf,
  visitorsAllowed,
} from "../src/index.ts";

const CITY = "did:zu:city";
const CURATOR = "did:zu:curator";
const RESIDENT = "did:zu:resident";
const VISITOR = "did:zu:visitor";
const COHOST = "did:zu:cohost";

const city: CityView = {
  did: CITY,
  me: undefined,
  label: "清迈",
  loaded: true,
  resident: false,
  residents: [CURATOR, RESIDENT],
  roles: [],
  holders: { coordinator: [], curator: [CURATOR], inviter: [] },
};

const eventBody = (title: string): EventBody => ({
  title,
  start: 10_000,
  end: 20_000,
  place: "庭院",
  about: "",
});

const item = <T>(by: string, key: string, at: number, body: T, cid = `cid-${by}-${key}-${at}`): Item<T> => ({
  cid,
  by,
  to: CITY,
  key,
  at,
  body,
  pending: false,
});

test("unverified visitor events wait for curation even when visitors are allowed; verified hosts go live unless allowVisitors is off", () => {
  const resEv = item(RESIDENT, "e1", 100, eventBody("居民夜话"));
  const visEv = item(VISITOR, "e2", 200, eventBody("访客工作坊"));

  const unvettedCal = calendar(city, [resEv, visEv], [], [], []);
  expect(unvettedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${RESIDENT}~e1`, "on"],
    [`${VISITOR}~e2`, "pending"],
  ]);

  const approvedCal = calendar(city, [resEv, visEv], [], [], [item(CURATOR, `${VISITOR}~e2`, 300, { ok: true })]);
  expect(approvedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${RESIDENT}~e1`, "on"],
    [`${VISITOR}~e2`, "on"],
  ]);

  const nextEv = item(VISITOR, "e3", 400, eventBody("访客二场"));
  const verifiedCal = calendar(city, [resEv, visEv, nextEv], [], [], [item(CURATOR, `${VISITOR}~e2`, 300, { ok: true })]);
  expect(verifiedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${RESIDENT}~e1`, "on"],
    [`${VISITOR}~e2`, "on"],
    [`${VISITOR}~e3`, "on"],
  ]);

  const preVerifiedCal = calendar(city, [resEv, visEv], [], [], [], { verifiedHosts: new Set([VISITOR]) });
  expect(preVerifiedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${RESIDENT}~e1`, "on"],
    [`${VISITOR}~e2`, "on"],
  ]);

  const vetoed = calendar(city, [resEv, visEv], [], [], [item(CURATOR, `${VISITOR}~e2`, 300, { ok: false, why: "时间冲突" })]);
  expect(vetoed.map((h) => [h.ref, h.standing, h.why])).toEqual([
    [`${RESIDENT}~e1`, "on", undefined],
    [`${VISITOR}~e2`, "declined", "时间冲突"],
  ]);

  const policyOff = visitorsAllowed(city, [item(CURATOR, "policy", 250, { allowVisitors: false })]);
  expect(policyOff).toBe(false);
  const gatedCal = calendar(city, [resEv, visEv], [], [], [], { allowVisitors: policyOff, verifiedHosts: new Set([VISITOR]) });
  expect(gatedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${RESIDENT}~e1`, "on"],
    [`${VISITOR}~e2`, "pending"],
  ]);
});

test("verifiedHostsOf and latestHostApplyOf track host-apply status and event-linked approvals deterministically", () => {
  const hostA = "did:zu:hosta";
  const hostB = "did:zu:hostb";
  const entry = (
    by: string,
    key: string,
    at: number,
    status: FoldedFormEntry["status"],
    over: Partial<FoldedFormEntry> = {},
  ): FoldedFormEntry => ({
    id: `${by}~${key}`,
    by,
    key,
    at,
    form: formDefKey("host-apply", CITY),
    target: CITY,
    scope: "host-apply",
    answers: { name: by },
    pending: false,
    status,
    note: "",
    reviewBy: status === "wait" ? "" : CURATOR,
    reviewAt: status === "wait" ? 0 : at + 10,
    reviewRec: status === "wait" ? "" : `rev-${key}`,
    ...over,
  });

  const aOld = entry(hostA, "a1", 100, "no", { reviewAt: 150 });
  const aLinked = entry(hostA, "a2", 200, "ok", { ref: `${hostA}~ev2`, reviewAt: 250 });
  const bWait = entry(hostB, "b1", 300, "wait");

  expect(latestHostApplyOf([aOld, bWait, aLinked], hostA, `${hostA}~ev2`)?.id).toBe(aLinked.id);
  expect(latestHostApplyOf([aOld, bWait, aLinked], hostA, `${hostA}~other`)?.id).toBe(aLinked.id);
  expect(latestHostApplyOf([bWait], hostA)?.id).toBeUndefined();

  const verified = verifiedHostsOf([aLinked, aOld, bWait], [{ by: hostB, approved: true, at: 350 }]);
  expect(verified.has(hostA)).toBe(true);
  expect(verified.has(hostB)).toBe(true);

  const bRevoked = entry(hostB, "b2", 400, "no", { reviewAt: 500 });
  const afterRevoked = verifiedHostsOf([bRevoked, aLinked], [{ by: hostB, approved: true, at: 350 }]);
  expect(afterRevoked.has(hostB)).toBe(false);

  const sinceMap = verifiedHostSinceOf([aLinked, aOld], []);
  expect(sinceMap.get(hostA)).toBe(250);

  const beforeEv = item(hostA, "early", 180, eventBody("核验前已提待审活动"));
  const afterEv = item(hostA, "later", 300, eventBody("核验后新发活动"));
  const timedCal = calendar(city, [beforeEv, afterEv], [], [], [], { verifiedHostSince: sinceMap });
  expect(timedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${hostA}~early`, "pending"],
    [`${hostA}~later`, "on"],
  ]);

  const bEvApproved = item(hostB, "ok1", 300, eventBody("首场通过"));
  const bEvAfterRevoke = item(hostB, "after-revoke", 600, eventBody("被取消免审后新发"));
  const revokedSince = verifiedHostSinceOf([bRevoked], [{ by: hostB, approved: true, at: 350 }]);
  const revokedCal = calendar(city, [bEvApproved, bEvAfterRevoke], [], [], [item(CURATOR, `${hostB}~ok1`, 350, { ok: true })], {
    verifiedHostSince: revokedSince,
  });
  expect(revokedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${hostB}~ok1`, "on"],
    [`${hostB}~after-revoke`, "pending"],
  ]);

  const def = defaultHostApplyDef(CITY);
  expect(def.title).toBe("申请发起活动");
  expect(def.fields.map((f) => [f.id, f.label])).toEqual([
    ["name", "称呼"],
    ["contact", "联系方式"],
    ["background", "简介"],
    ["topic", "活动设想"],
    ["link", "链接"],
  ]);
});

test("any account host on the list has equal permission to update hosts and include custom display names", () => {
  const ev = item(VISITOR, "e1", 100, eventBody("茶会"));
  const reviewers = new Set([CURATOR]);
  const turns = hostsOf(
    ev,
    [
      item<HostsBody>(VISITOR, `${VISITOR}~e1`, 200, { hosts: [VISITOR, COHOST, "清迈老城茶馆"] }),
      item<HostsBody>(COHOST, `${VISITOR}~e1`, 300, { hosts: [COHOST, RESIDENT, "清迈老城茶馆"] }),
    ],
    reviewers,
  );
  expect(isAccountHost(COHOST)).toBe(true);
  expect(isAccountHost("清迈老城茶馆")).toBe(false);
  expect(turns.at(-1)?.hosts).toEqual([COHOST, RESIDENT, "清迈老城茶馆"]);

  const afterRemoved = hostsOf(
    ev,
    [
      item<HostsBody>(VISITOR, `${VISITOR}~e1`, 200, { hosts: [VISITOR, COHOST] }),
      item<HostsBody>(COHOST, `${VISITOR}~e1`, 300, { hosts: [COHOST] }),
      item<HostsBody>(VISITOR, `${VISITOR}~e1`, 400, { hosts: [VISITOR] }),
    ],
    reviewers,
  );
  expect(afterRemoved.at(-1)?.hosts).toEqual([COHOST]);
});

test("hostsOf fold is order-invariant across arbitrary permutations of host list records", () => {
  const ev = item(RESIDENT, "e1", 100, eventBody("共学"));
  const reviewers = new Set([CURATOR]);
  const actorArb = fc.constantFrom(RESIDENT, COHOST, VISITOR, CURATOR, "did:zu:stranger");
  const entryArb = fc.constantFrom(RESIDENT, COHOST, VISITOR, "清迈茶馆", "独立书店");
  const recArb = fc.record({
    by: actorArb,
    at: fc.integer({ min: 101, max: 500 }),
    hosts: fc.array(entryArb, { minLength: 0, maxLength: 4 }),
    salt: fc.integer({ min: 1, max: 9999 }),
  });

  fc.assert(
    fc.property(fc.array(recArb, { minLength: 1, maxLength: 8 }), (specs) => {
      const records = specs.map((s, idx) =>
        item<HostsBody>(s.by, `${RESIDENT}~e1`, s.at, { hosts: s.hosts }, `cid-${s.at}-${s.by}-${s.salt}-${idx}`),
      );
      const forward = hostsOf(ev, records, reviewers);
      const reversed = hostsOf(ev, [...records].reverse(), reviewers);
      expect(reversed).toEqual(forward);
    }),
  );
});

test("imported events omit the importer from hosts and resolve linked sola/account residents", () => {
  const imported = item<EventBody>(CURATOR, "sola-42", 100, {
    ...eventBody("4Seas Jam"),
    src: { from: "Social Layer", id: "42", group: "4Seas", host: "4Seas" },
    srcHosts: [{ id: "u42", name: "4Seas", image: "", url: "https://app.sola.day/profile/u42", own: true }],
  });
  const unlinked = calendar(city, [imported], [], [], []);
  expect(unlinked[0]?.hosts).toEqual([]);

  const accounts: Item<SourceAccountBody>[] = [
    item(VISITOR, "u42", 110, { from: "Social Layer", who: VISITOR, on: true }),
    item(CURATOR, "u42", 120, { from: "Social Layer", who: RESIDENT, on: true }),
  ];
  const linked = calendar(city, [imported], [], [], [], { accounts });
  expect(linked[0]?.hosts).toEqual([RESIDENT]);

  const unlinkedAgain = calendar(city, [imported], [], [], [], {
    accounts: [...accounts, item(CURATOR, "u42", 130, { from: "Social Layer", who: "", on: false })],
  });
  expect(unlinkedAgain[0]?.hosts).toEqual([]);
});

test("hostsOf and calendar keep unsettled did:seat stand-ins and resolve them to personDid once city.seatDids settles", () => {
  const seatDid = "did:seat:visa-42";
  const personDid = "did:zu:settled-alice";
  const ev = item<EventBody>(RESIDENT, "e-seat", 100, {
    ...eventBody("Seated Gathering"),
    approve: true,
    approveSince: 0,
    agenda: [
      { at: 10_000, title: "Opening", who: "Alice", by: seatDid },
      { at: 12_000, title: "Panel", who: "Guest" },
    ],
    guests: [{ who: seatDid, at: 110 }],
  });
  const hostLists: Item<HostsBody>[] = [item(RESIDENT, `${RESIDENT}~e-seat`, 120, { hosts: [RESIDENT, seatDid] })];
  const decisions: Item<DecisionBody>[] = [
    item(RESIDENT, `${RESIDENT}~e-seat~${seatDid}`, 130, { event: `${RESIDENT}~e-seat`, who: seatDid, ok: true }),
  ];
  const seen: Item<SeenBody>[] = [item(RESIDENT, `e-seat~${seatDid}`, 140, { who: seatDid, event: `${RESIDENT}~e-seat`, how: "manual" })];

  expect(hostsOf(ev, hostLists, new Set([CURATOR])).at(-1)?.hosts).toEqual([RESIDENT, seatDid]);
  const [unsettled] = calendar(city, [ev], [], seen, [], { hosts: hostLists, decisions });
  expect(unsettled?.hosts).toEqual([RESIDENT, seatDid]);
  expect(unsettled?.approved).toEqual([seatDid]);
  expect(unsettled?.body.guests).toEqual([{ who: seatDid, at: 110 }]);
  expect(unsettled?.body.agenda?.[0]?.by).toBe(seatDid);
  expect(unsettled?.seen).toEqual([seatDid]);

  const [unsettledNoDecisions] = calendar(city, [ev], [], seen, [], { hosts: hostLists });
  expect(unsettledNoDecisions?.approved).toBeUndefined();
  expect(unsettledNoDecisions?.body.guests).toEqual([{ who: seatDid, at: 110 }]);

  const settledCity: CityView = {
    ...city,
    residents: [...city.residents, personDid],
    seatDids: { [seatDid]: personDid },
  };
  expect(hostsOf(ev, hostLists, new Set([CURATOR]), undefined, settledCity.did, settledCity.seatDids).at(-1)?.hosts).toEqual([
    RESIDENT,
    personDid,
  ]);
  const [settled] = calendar(settledCity, [ev], [], seen, [], { hosts: hostLists, decisions });
  expect(settled?.hosts).toEqual([RESIDENT, personDid]);
  expect(settled?.approved).toEqual([personDid]);
  expect(settled?.body.guests).toEqual([{ who: personDid, at: 110 }]);
  expect(settled?.body.agenda?.[0]?.by).toBe(personDid);
  expect(settled?.seen).toEqual([personDid]);

  const [settledNoDecisions] = calendar(settledCity, [ev], [], seen, [], { hosts: hostLists });
  expect(settledNoDecisions?.approved).toBeUndefined();
  expect(settledNoDecisions?.body.guests).toEqual([{ who: personDid, at: 110 }]);

  const afterPersonReplaces = hostsOf(
    ev,
    [...hostLists, item<HostsBody>(personDid, `${RESIDENT}~e-seat`, 150, { hosts: [personDid] })],
    new Set([CURATOR]),
    undefined,
    settledCity.did,
    settledCity.seatDids,
  );
  expect(afterPersonReplaces.at(-1)?.hosts).toEqual([personDid]);

  const seenUndone = [
    ...seen,
    item<SeenBody>(RESIDENT, `e-seat~${personDid}~undo`, 150, { who: personDid, event: `${RESIDENT}~e-seat`, undo: true }),
  ];
  const [afterUndo] = calendar(settledCity, [ev], [], seenUndone, [], { hosts: hostLists, decisions });
  expect(afterUndo?.seen).toEqual([]);
});
