import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import { ALL_TIME, calendarMatches, type HomeScope, homeRole, QUERY_MAX, showsDuties, signupDuties } from "../src/client/lib/home.ts";
import * as events from "../src/index.ts";
import type { CalendarQuery, Ev, EvCity, EventRole } from "../src/model.ts";
import { modelOn, snapOf } from "./drive.ts";
import { ANN, AT, BEN, CITY, ev, GUEST, ME, NAMES, person, WALK } from "./screens/data.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OTHER_CITY = "did:zu:othercity";
const CURATOR = "did:zu:curator";
const COORD = "did:zu:coordinator";
const RESIDENT = "did:zu:resident";
const OUTSIDER = "did:zu:outsider";

const city: EvCity = {
  id: CITY,
  name: "测试城",
  loaded: true,
  members: new Set([ME, ANN, BEN, GUEST, CURATOR, COORD, RESIDENT]),
  member: true,
  reviewer: false,
  curators: new Set([CURATOR]),
  coordinators: new Set([COORD]),
};

const nameOf = (who: string): string => NAMES[who] ?? who;
const scopeOf = (events: readonly Ev[], over: Partial<HomeScope> = {}): HomeScope => ({
  me: ME,
  city,
  world: new Map(events.map((e) => [e.id, e])),
  now: AT,
  nameOf,
  ...over,
});
const q = (over: Partial<CalendarQuery> = {}): CalendarQuery => ({ city: CITY, tab: "city", range: ALL_TIME, ...over });
const ids = (list: readonly Ev[]): string[] => list.map((e) => e.id);

const pending = (e: Ev, ...who: string[]): Ev => ({
  ...e,
  people: new Map([...e.people, ...who.map((w) => [w, person(w, "pending", AT - HOUR)] as const)]),
});
const going = (e: Ev, who: string): Ev => ({ ...e, people: new Map([...e.people, [who, person(who, "going", AT - HOUR)]]) });

describe("calendar: searched and filtered in a fixed order", () => {
  test("an empty world finds nothing", () => {
    expect(calendarMatches(scopeOf([]), q())).toEqual([]);
  });

  test("events on one date are ordered by their reference, upcoming first by date, past newest first", () => {
    const s = AT + DAY;
    const world = [
      ev(`${ANN}~b`, ANN, "乙", s),
      ev(`${ANN}~a`, ANN, "甲", s),
      ev(`${BEN}~c`, BEN, "丙", s - HOUR),
      ev(`${BEN}~old2`, BEN, "旧二", AT - 3 * DAY),
      ev(`${BEN}~old1`, BEN, "旧一", AT - 2 * DAY),
    ];
    const scope = scopeOf(world);
    expect(ids(calendarMatches(scope, q({ filters: { when: "upcoming" } })))).toEqual([`${BEN}~c`, `${ANN}~a`, `${ANN}~b`]);
    expect(ids(calendarMatches(scope, q({ filters: { when: "past" } })))).toEqual([`${BEN}~old1`, `${BEN}~old2`]);
    expect(ids(calendarMatches(scopeOf([...world].reverse()), q({ filters: { when: "upcoming" } })))).toEqual([
      `${BEN}~c`,
      `${ANN}~a`,
      `${ANN}~b`,
    ]);
  });

  test("a search reaches every event, however many come before the match", () => {
    const world = Array.from({ length: 120 }, (_, i) => ev(`${ANN}~n${String(i).padStart(3, "0")}`, ANN, `场次${i}`, AT + (i + 1) * HOUR));
    const late = ev(`${BEN}~needle`, BEN, "针", AT + 500 * HOUR);
    expect(ids(calendarMatches(scopeOf([...world, late]), q({ filters: { query: "针" } })))).toEqual([`${BEN}~needle`]);
  });

  test("search reads titles, places and host names, whatever the case, and a leading @", () => {
    const world = [
      ev(`${ANN}~t`, ANN, "Tea Party", AT + DAY),
      ev(`${BEN}~p`, BEN, "跑步", AT + DAY, { place: "Harbour Park" }),
      ev(`${ME}~h`, ME, "读书会", AT + DAY),
    ];
    const scope = scopeOf(world);
    expect(ids(calendarMatches(scope, q({ filters: { query: "  tea " } })))).toEqual([`${ANN}~t`]);
    expect(ids(calendarMatches(scope, q({ filters: { query: "HARBOUR" } })))).toEqual([`${BEN}~p`]);
    expect(ids(calendarMatches(scope, q({ filters: { query: "@林一" } })))).toEqual([`${ME}~h`]);
  });

  test("tags must all match, whatever their case; an unknown tag finds nothing and empty tags are ignored", () => {
    const world = [
      ev(`${ANN}~a`, ANN, "甲", AT + DAY, { tags: ["Music", "Outdoor"] }),
      ev(`${ANN}~b`, ANN, "乙", AT + DAY, { tags: ["music"] }),
    ];
    const scope = scopeOf(world);
    expect(ids(calendarMatches(scope, q({ filters: { tags: ["MUSIC"] } })))).toEqual([`${ANN}~a`, `${ANN}~b`]);
    expect(ids(calendarMatches(scope, q({ filters: { tags: ["music", "outdoor"] } })))).toEqual([`${ANN}~a`]);
    expect(calendarMatches(scope, q({ filters: { tags: ["nope"] } }))).toEqual([]);
    expect(ids(calendarMatches(scope, q({ filters: { tags: ["", "  "] } })))).toEqual([`${ANN}~a`, `${ANN}~b`]);
  });

  test("a query longer than the limit is cut, not refused; an omitted filter is the same as an empty one", () => {
    const scope = scopeOf([ev(`${ANN}~a`, ANN, "甲", AT + DAY)]);
    expect(calendarMatches(scope, q({ filters: { query: "x".repeat(QUERY_MAX * 10) } }))).toEqual([]);
    expect(calendarMatches(scope, q())).toEqual(calendarMatches(scope, q({ filters: {} })));
    expect(calendarMatches(scope, q())).toEqual(calendarMatches(scope, q({ filters: { query: "" } })));
  });

  test("the city tab keeps the city's own listed events the person may see, and leaves out cancelled ones", () => {
    const world = [
      ev(`${ANN}~pub`, ANN, "公开", AT + DAY),
      ev(`${ANN}~res`, ANN, "居民", AT + DAY, { scope: "polis" }),
      ev(`${ANN}~link`, ANN, "链接", AT + DAY, { scope: "link" }),
      ev(`${ANN}~wait`, ANN, "待审", AT + DAY, { review: "wait" }),
      ev(`${ANN}~off`, ANN, "取消", AT + DAY, { state: "cancelled" }),
      ev(`${ANN}~far`, ANN, "外城", AT + DAY, { polis: OTHER_CITY }),
    ];
    expect(ids(calendarMatches(scopeOf(world), q()))).toEqual([`${ANN}~pub`, `${ANN}~res`]);
    const visitor = scopeOf(world, { me: WALK, city: { ...city, member: false } });
    expect(ids(calendarMatches(visitor, q()))).toEqual([`${ANN}~pub`]);
    expect(calendarMatches(scopeOf(world), q({ city: OTHER_CITY }))).toEqual([]);
  });

  test("the mine tab keeps what the person hosts or signed up for, and is empty with no identity", () => {
    const world = [
      ev(`${ME}~mine`, ME, "我的", AT + DAY, { scope: "link" }),
      going(ev(`${ANN}~in`, ANN, "报了", AT + 2 * DAY), ME),
      ev(`${BEN}~not`, BEN, "无关", AT + DAY),
    ];
    expect(ids(calendarMatches(scopeOf(world), q({ tab: "mine" })))).toEqual([`${ME}~mine`, `${ANN}~in`]);
    expect(calendarMatches(scopeOf(world, { me: "" }), q({ tab: "mine" }))).toEqual([]);
  });

  test("the range is [from, until) on the start, and a bad range or an unknown tab or phase gives nothing", () => {
    const world = [0, 1, 2, 3].map((d) => ev(`${ANN}~d${d}`, ANN, `第${d}天`, AT + d * DAY));
    const scope = scopeOf(world, { now: AT - DAY });
    expect(ids(calendarMatches(scope, q({ range: { from: AT + DAY, until: AT + 3 * DAY } })))).toEqual([`${ANN}~d1`, `${ANN}~d2`]);
    expect(calendarMatches(scope, q({ range: { from: AT + 3 * DAY, until: AT + DAY } }))).toEqual([]);
    expect(calendarMatches(scope, q({ range: { from: Number.NaN, until: AT } }))).toEqual([]);
    const bad = JSON.parse('{"tab":"everyone"}') as { tab: CalendarQuery["tab"] };
    expect(calendarMatches(scope, q({ tab: bad.tab }))).toEqual([]);
    const when = JSON.parse('{"when":"soon"}') as { when: "upcoming" };
    expect(calendarMatches(scope, q({ filters: { when: when.when } }))).toEqual([]);
  });

  test("thousands of events with a time bound are found quickly and keep to the bound", () => {
    const world = Array.from({ length: 6000 }, (_, i) =>
      ev(`${i % 2 ? ANN : BEN}~k${i}`, i % 2 ? ANN : BEN, `活动${i}`, AT + i * HOUR, { tags: i % 5 ? [] : ["五"] }),
    );
    const scope = scopeOf(world);
    const range = { from: AT + 1000 * HOUR, until: AT + 1000 * HOUR + 7 * DAY };
    const started = performance.now();
    const found = calendarMatches(scope, q({ range, filters: { tags: ["五"] } }));
    const took = performance.now() - started;
    expect(found).toHaveLength(34);
    expect(found.every((e) => e.start >= range.from && e.start < range.until && e.tags.includes("五"))).toBe(true);
    expect(took).toBeLessThan(1500);
  });
});

describe("duties: only for the roles allowed to act on them", () => {
  const hosted = pending(ev(`${ME}~read`, ME, "读书会", AT + DAY, { approve: true }), GUEST, WALK);
  const cohosted = pending(ev(`${ANN}~tea`, ANN, "茶会", AT + 2 * DAY, { hosts: [ANN, ME], approve: true }), BEN);
  const crewed = pending(ev(`${BEN}~run`, BEN, "晨跑", AT + DAY, { crew: [ME], approve: true }), GUEST);
  const world = [hosted, cohosted, crewed];

  test("a host and co-host see one signup duty that counts every pending sign-up in the events they run", () => {
    expect(signupDuties(scopeOf(world), CITY).map((x) => [x.e.id, x.n])).toEqual([
      [`${ME}~read`, 2],
      [`${ANN}~tea`, 1],
    ]);
    expect(signupDuties(scopeOf(world, { me: ANN }), CITY).map((x) => [x.e.id, x.n])).toEqual([[`${ANN}~tea`, 1]]);
  });

  test.each<[string, string, Partial<HomeScope>]>([
    ["crew", ME, { world: new Map([[crewed.id, crewed]]) }],
    ["attendee", GUEST, {}],
    ["resident", RESIDENT, {}],
    ["visitor", OUTSIDER, {}],
    ["nobody", "", {}],
    ["curator", CURATOR, {}],
    ["coordinator", COORD, {}],
  ])("a %s gets no signup duty", (_, me, over) => {
    expect(signupDuties(scopeOf(world, { me, ...over }), CITY)).toEqual([]);
  });

  test("over, cancelled, archived and other cities' events, and a city mismatch, bring no duty", () => {
    const quiet = [
      pending(ev(`${ME}~past`, ME, "过去", AT - 2 * DAY), GUEST),
      pending(ev(`${ME}~off`, ME, "取消", AT + DAY, { state: "cancelled" }), GUEST),
      pending(ev(`${ME}~old`, ME, "旧版", AT + DAY, { archived: true }), GUEST),
      pending(ev(`${ME}~far`, ME, "外城", AT + DAY, { polis: OTHER_CITY }), GUEST),
      ev(`${ME}~none`, ME, "无人", AT + DAY),
    ];
    expect(signupDuties(scopeOf(quiet), CITY)).toEqual([]);
    expect(signupDuties(scopeOf(world), OTHER_CITY)).toEqual([]);
  });

  test("with no city on the device, every event the person runs counts", () => {
    expect(signupDuties(scopeOf(world, { city: null }), "").map((x) => [x.e.id, x.n])).toEqual([
      [`${ME}~read`, 2],
      [`${ANN}~tea`, 1],
    ]);
  });

  test.each<[string, string, Partial<HomeScope>, EventRole, boolean]>([
    ["a host", ME, {}, "host", true],
    ["a curator", CURATOR, {}, "curator", true],
    ["a coordinator", COORD, {}, "space-admin", true],
    [
      "a reviewer the city names neither way",
      ANN,
      { city: { ...city, reviewer: true, curators: new Set(), coordinators: new Set() } },
      "curator",
      true,
    ],
    ["a resident", RESIDENT, {}, "attendee", false],
    ["crew", ME, { world: new Map([[crewed.id, crewed]]) }, "attendee", false],
    ["a visitor", OUTSIDER, {}, "visitor", false],
    ["nobody", "", {}, "visitor", false],
  ])("on the home page, %s", (_, me, over, role, shows) => {
    const scope = scopeOf(world, { me, ...over });
    expect(homeRole(scope)).toBe(role);
    expect(showsDuties(homeRole(scope))).toBe(shows);
  });
});

describe("offline: the home page reads this device and keeps its choices here", () => {
  test.each([
    ["offline", { offline: true }],
    ["with a host that never answers", { hangHost: true }],
  ])("%s, an event written here is listed and list preferences are kept at once", async (_, how) => {
    const device = start(events, { me: ME, residents: [ME], now: AT, ...how });
    const api = await modelOn(device);
    const { id } = await api.create({ title: "离线读书会", place: "天台", start: AT + DAY, end: AT + DAY + 2 * HOUR, tz: "UTC" });
    await api.commands.setPref.run({ key: "tab", value: "mine" });
    await api.commands.setPref.run({ key: "view", value: "compact" });
    const snap = snapOf(api);
    expect(snap.pref).toMatchObject({ tab: "mine", view: "compact" });
    const scope: HomeScope = { me: snap.me, city: snap.city, world: snap.world, now: AT, nameOf };
    const found = calendarMatches(scope, { city: snap.city?.id ?? "", tab: "mine", range: ALL_TIME, filters: { query: "离线" } });
    expect(found.map((e) => e.id)).toEqual([id]);
    device.dispose();
  });
});
