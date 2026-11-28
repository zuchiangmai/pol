import type { CityView } from "@pol/contract/city";
import fc from "fast-check";
import { expect, test } from "vitest";
import { calendar, type EventBody, type HostsBody, hostsOf, type Item, isAccountHost, visitorsAllowed } from "../src/index.ts";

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

test("visitor and resident events are on the calendar by default, vetoed by a curator, and gated when visitor policy is off", () => {
  const resEv = item(RESIDENT, "e1", 100, eventBody("居民夜话"));
  const visEv = item(VISITOR, "e2", 200, eventBody("访客工作坊"));

  const openCal = calendar(city, [resEv, visEv], [], [], []);
  expect(openCal.map((h) => [h.ref, h.standing])).toEqual([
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
  const gatedCal = calendar(city, [resEv, visEv], [], [], [], { allowVisitors: policyOff });
  expect(gatedCal.map((h) => [h.ref, h.standing])).toEqual([
    [`${RESIDENT}~e1`, "on"],
    [`${VISITOR}~e2`, "pending"],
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
