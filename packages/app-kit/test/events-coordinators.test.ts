import type { CityView } from "@pol/contract/city";
import { expect, test } from "vitest";
import {
  bodyOf,
  calendar,
  capabilitiesOf,
  checkedIn,
  coordinatorAt,
  type DecisionBody,
  type EventBody,
  type EventCapabilityBody,
  type HostsBody,
  hostAt,
  hostsOf,
  type Item,
  liveRoomOpen,
  reviewersOf,
  runsAt,
  type SeenBody,
} from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const COORD = "did:zu:coord";
const FORMER = "did:zu:former";
const CURATOR = "did:zu:curator";
const GUEST = "did:zu:guest";
const EVENT = `${HOST}~e1`;

const APPOINTED = 1_000;
const LEFT = 5_000;

const city: CityView = {
  did: CITY,
  me: undefined,
  label: "City",
  loaded: true,
  resident: false,
  residents: [HOST, COHOST, COORD, FORMER, CURATOR, GUEST],
  roles: [],
  holders: { coordinator: [COORD], curator: [CURATOR], inviter: [] },
  terms: [
    { who: COORD, role: "coordinator", from: APPOINTED },
    { who: FORMER, role: "coordinator", from: APPOINTED, until: LEFT },
    { who: CURATOR, role: "curator", from: APPOINTED },
  ],
};

const item = <T>(by: string, key: string, at: number, body: T, cid = `cid-${by}-${key}-${at}`): Item<T> => ({
  cid,
  by,
  to: CITY,
  key,
  at,
  body,
  pending: false,
});

const body = (title: string, more: Partial<EventBody> = {}): EventBody => ({
  title,
  start: 100_000,
  end: 200_000,
  place: "Yard",
  about: "",
  ...more,
});
const event = item(HOST, "e1", 2_000, body("Tea"));
const edit = (by: string, at: number, title: string, more: Partial<EventBody> = {}): Item<EventBody> =>
  item(by, EVENT, at, body(title, more));
const turns = hostsOf(event, [], reviewersOf(city));

test("a coordinator is judged by the office held when the record was signed", () => {
  expect(coordinatorAt(city, COORD, APPOINTED - 1)).toBe(false);
  expect(coordinatorAt(city, COORD, APPOINTED)).toBe(true);
  expect(coordinatorAt(city, COORD)).toBe(true);
  expect(coordinatorAt(city, FORMER, LEFT - 1)).toBe(true);
  expect(coordinatorAt(city, FORMER, LEFT)).toBe(false);
  expect(coordinatorAt(city, FORMER)).toBe(false);
  expect(coordinatorAt(city, CURATOR, 3_000)).toBe(false);
});

test("a view made without the chain judges a coordinator by the offices now", () => {
  const { terms: _terms, ...bare } = city;
  expect(coordinatorAt(bare, COORD, 1)).toBe(true);
  expect(coordinatorAt(bare, FORMER, 3_000)).toBe(false);
  expect(coordinatorAt(bare, CURATOR, 3_000)).toBe(false);
});

test("a coordinator runs every event without being on its host list; a curator does not", () => {
  expect(hostAt(turns, COORD, 3_000)).toBe(false);
  expect(runsAt(turns, city, HOST, 3_000)).toBe(true);
  expect(runsAt(turns, city, COORD, 3_000)).toBe(true);
  expect(runsAt(turns, city, COORD)).toBe(true);
  expect(runsAt(turns, city, FORMER)).toBe(false);
  expect(runsAt(turns, city, CURATOR, 3_000)).toBe(false);
  expect(runsAt(turns, city, GUEST, 3_000)).toBe(false);
});

test("a coordinator's edit counts like a host's, and only when signed in office", () => {
  expect(bodyOf(event, [edit(COORD, 3_000, "By the coordinator")], turns, city).body.title).toBe("By the coordinator");
  expect(bodyOf(event, [edit(CURATOR, 3_000, "By a curator")], turns, city).body.title).toBe("Tea");
  expect(bodyOf(event, [edit(GUEST, 3_000, "By a guest")], turns, city).body.title).toBe("Tea");
  const early = item(HOST, "e0", 500, body("Early"));
  const earlyTurns = hostsOf(early, [], reviewersOf(city));
  expect(bodyOf(early, [item(COORD, `${HOST}~e0`, 900, body("Before the appointment"))], earlyTurns, city).body.title).toBe("Early");
});

test("what a coordinator signed in office still counts after they leave it, and nothing signed after", () => {
  expect(bodyOf(event, [edit(FORMER, LEFT - 1, "While in office")], turns, city).body.title).toBe("While in office");
  expect(bodyOf(event, [edit(FORMER, LEFT + 1, "After leaving")], turns, city).body.title).toBe("Tea");
  const newest = bodyOf(event, [edit(FORMER, LEFT - 1, "While in office"), edit(HOST, LEFT + 10, "The host again")], turns, city);
  expect(newest.body.title).toBe("The host again");
});

test("the calendar takes a coordinator's cancellation, approvals and check-ins", () => {
  const approving = item(HOST, "e1", 2_000, body("Tea", { approve: true, approveSince: 0 }));
  const joins = [item<object>(GUEST, EVENT, 2_500, {})];
  const decisions = [item<DecisionBody>(COORD, `${EVENT}~${GUEST}`, 3_000, { event: EVENT, who: GUEST, ok: true })];
  const seen = [item<SeenBody>(COORD, `${EVENT}~${GUEST}`, 3_500, { event: EVENT, who: GUEST, how: "manual" })];
  const [open] = calendar(city, [approving], joins, seen, [], { decisions });
  expect(open?.approved).toEqual([GUEST]);
  expect(open?.seen).toEqual([GUEST]);
  expect(open?.hosts).toEqual([HOST]);

  const byCurator = calendar(
    city,
    [approving],
    joins,
    [item<SeenBody>(CURATOR, `${EVENT}~${GUEST}`, 3_500, { event: EVENT, who: GUEST })],
    [],
    {
      decisions: [item<DecisionBody>(CURATOR, `${EVENT}~${GUEST}`, 3_000, { event: EVENT, who: GUEST, ok: true })],
    },
  );
  expect(byCurator[0]?.approved).toEqual([]);
  expect(byCurator[0]?.seen).toEqual([]);

  const [cancelled] = calendar(city, [event], [], [], [], { edits: [edit(COORD, 3_000, "Tea", { state: "cancelled" })] });
  expect(cancelled?.standing).toBe("cancelled");
});

test("a coordinator's check-in and its undo count as a host's do", () => {
  const seen = [
    item<SeenBody>(COORD, `${EVENT}~${GUEST}`, 3_000, { event: EVENT, who: GUEST, how: "scan" }),
    item<SeenBody>(CURATOR, `${EVENT}~${HOST}`, 3_100, { event: EVENT, who: HOST }),
  ];
  expect([...checkedIn(event, seen, turns, city).keys()]).toEqual([GUEST]);
  const undone = [...seen, item<SeenBody>(COORD, `${EVENT}~${GUEST}~undo`, 3_200, { event: EVENT, who: GUEST, undo: true })];
  expect([...checkedIn(event, undone, turns, city).keys()]).toEqual([]);
});

test("a coordinator's capability switch counts while they hold the office, as a co-host's does while on the list", () => {
  const cap = (by: string, at: number, enabled: boolean): Item<EventCapabilityBody> =>
    item(by, `${EVENT}~live`, at, { event: EVENT, capability: "live", enabled });
  const fold = (records: readonly Item<EventCapabilityBody>[]) =>
    capabilitiesOf({ event: EVENT, creator: HOST, turns, city, records, proofs: [] });
  expect(fold([cap(COORD, 3_000, true)]).live.enabled).toBe(true);
  expect(fold([cap(HOST, 2_500, true), cap(COORD, 3_000, false)]).live.enabled).toBe(false);
  expect(fold([cap(FORMER, 3_000, true)]).live.enabled).toBe(false);
  expect(fold([cap(CURATOR, 3_000, true)]).live.enabled).toBe(false);
});

test("the live room follows what a coordinator did to the event", () => {
  const records = { event, hosts: [] as Item<HostsBody>[], trash: [], capabilities: [] };
  const on = item<EventCapabilityBody>(COORD, `${EVENT}~live`, 3_000, { event: EVENT, capability: "live", enabled: true });
  expect(liveRoomOpen({ ...records, edits: [], capabilities: [on] }, city)).toBe(true);
  expect(liveRoomOpen({ ...records, edits: [edit(COORD, 3_500, "Tea", { state: "cancelled" })], capabilities: [on] }, city)).toBe(false);
});

test("a Season is on no app's calendar, nor is an event a coordinator turned into one", () => {
  const season = item(CURATOR, "s1", 2_000, body("Longevity", { kind: "season", place: "" }));
  expect(calendar(city, [season, event], [], [], []).map((h) => h.ref)).toEqual([EVENT]);
  expect(calendar(city, [event], [], [], [], { edits: [edit(COORD, 3_000, "Tea", { kind: "season" })] })).toEqual([]);
});
