import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import {
  ALL_TIME,
  CALENDAR_LIMIT,
  CALENDAR_LIMIT_MAX,
  calendarMatches,
  calendarOf,
  dutiesOf,
  type HomeScope,
  homeRole,
  QUERY_MAX,
  showsDuties,
  signupDuties,
} from "../src/client/lib/home.ts";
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

describe("calendar: search and filters come before paging, in a fixed order", () => {
  test("an empty world gives an empty page and no cursor", () => {
    const page = calendarOf(scopeOf([]), q());
    expect(page.items).toEqual([]);
    expect(page).not.toHaveProperty("nextCursor");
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
    expect(ids(calendarOf(scope, q({ filters: { when: "upcoming" } })).items)).toEqual([`${BEN}~c`, `${ANN}~a`, `${ANN}~b`]);
    expect(ids(calendarOf(scope, q({ filters: { when: "past" } })).items)).toEqual([`${BEN}~old1`, `${BEN}~old2`]);
    expect(ids(calendarOf(scopeOf([...world].reverse()), q({ filters: { when: "upcoming" } })).items)).toEqual([
      `${BEN}~c`,
      `${ANN}~a`,
      `${ANN}~b`,
    ]);
  });

  test("a search finds matches beyond the first page instead of filtering a truncated page", () => {
    const world = Array.from({ length: 120 }, (_, i) => ev(`${ANN}~n${String(i).padStart(3, "0")}`, ANN, `场次${i}`, AT + (i + 1) * HOUR));
    const late = ev(`${BEN}~needle`, BEN, "针", AT + 500 * HOUR);
    const page = calendarOf(scopeOf([...world, late]), q({ filters: { query: "针" }, page: { limit: 10 } }));
    expect(ids(page.items)).toEqual([`${BEN}~needle`]);
    expect(page).not.toHaveProperty("nextCursor");
  });

  test("search reads titles, places and host names, whatever the case, and a leading @", () => {
    const world = [
      ev(`${ANN}~t`, ANN, "Tea Party", AT + DAY),
      ev(`${BEN}~p`, BEN, "跑步", AT + DAY, { place: "Harbour Park" }),
      ev(`${ME}~h`, ME, "读书会", AT + DAY),
    ];
    const scope = scopeOf(world);
    expect(ids(calendarOf(scope, q({ filters: { query: "  tea " } })).items)).toEqual([`${ANN}~t`]);
    expect(ids(calendarOf(scope, q({ filters: { query: "HARBOUR" } })).items)).toEqual([`${BEN}~p`]);
    expect(ids(calendarOf(scope, q({ filters: { query: "@林一" } })).items)).toEqual([`${ME}~h`]);
  });

  test("tags must all match, whatever their case; an unknown tag finds nothing and empty tags are ignored", () => {
    const world = [
      ev(`${ANN}~a`, ANN, "甲", AT + DAY, { tags: ["Music", "Outdoor"] }),
      ev(`${ANN}~b`, ANN, "乙", AT + DAY, { tags: ["music"] }),
    ];
    const scope = scopeOf(world);
    expect(ids(calendarOf(scope, q({ filters: { tags: ["MUSIC"] } })).items)).toEqual([`${ANN}~a`, `${ANN}~b`]);
    expect(ids(calendarOf(scope, q({ filters: { tags: ["music", "outdoor"] } })).items)).toEqual([`${ANN}~a`]);
    expect(calendarOf(scope, q({ filters: { tags: ["nope"] } })).items).toEqual([]);
    expect(ids(calendarOf(scope, q({ filters: { tags: ["", "  "] } })).items)).toEqual([`${ANN}~a`, `${ANN}~b`]);
  });

  test("a query longer than the limit is cut, not refused; an omitted filter is the same as an empty one", () => {
    const scope = scopeOf([ev(`${ANN}~a`, ANN, "甲", AT + DAY)]);
    expect(calendarOf(scope, q({ filters: { query: "x".repeat(QUERY_MAX * 10) } })).items).toEqual([]);
    expect(calendarOf(scope, q()).items).toEqual(calendarOf(scope, q({ filters: {} })).items);
    expect(calendarOf(scope, q()).items).toEqual(calendarOf(scope, q({ filters: { query: "" } })).items);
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
    expect(ids(calendarOf(scopeOf(world), q()).items)).toEqual([`${ANN}~pub`, `${ANN}~res`]);
    const visitor = scopeOf(world, { me: WALK, city: { ...city, member: false } });
    expect(ids(calendarOf(visitor, q()).items)).toEqual([`${ANN}~pub`]);
    expect(calendarOf(scopeOf(world), q({ city: OTHER_CITY })).items).toEqual([]);
  });

  test("the mine tab keeps what the person hosts or signed up for, and is empty with no identity", () => {
    const world = [
      ev(`${ME}~mine`, ME, "我的", AT + DAY, { scope: "link" }),
      going(ev(`${ANN}~in`, ANN, "报了", AT + 2 * DAY), ME),
      ev(`${BEN}~not`, BEN, "无关", AT + DAY),
    ];
    expect(ids(calendarOf(scopeOf(world), q({ tab: "mine" })).items)).toEqual([`${ME}~mine`, `${ANN}~in`]);
    expect(calendarOf(scopeOf(world, { me: "" }), q({ tab: "mine" })).items).toEqual([]);
  });

  test("the range is [from, until) on the start, and a bad range or an unknown tab or phase gives nothing", () => {
    const world = [0, 1, 2, 3].map((d) => ev(`${ANN}~d${d}`, ANN, `第${d}天`, AT + d * DAY));
    const scope = scopeOf(world, { now: AT - DAY });
    expect(ids(calendarOf(scope, q({ range: { from: AT + DAY, until: AT + 3 * DAY } })).items)).toEqual([`${ANN}~d1`, `${ANN}~d2`]);
    expect(calendarOf(scope, q({ range: { from: AT + 3 * DAY, until: AT + DAY } })).items).toEqual([]);
    expect(calendarOf(scope, q({ range: { from: Number.NaN, until: AT } })).items).toEqual([]);
    const bad = JSON.parse('{"tab":"everyone"}') as { tab: CalendarQuery["tab"] };
    expect(calendarOf(scope, q({ tab: bad.tab })).items).toEqual([]);
    const when = JSON.parse('{"when":"soon"}') as { when: "upcoming" };
    expect(calendarOf(scope, q({ filters: { when: when.when } })).items).toEqual([]);
  });

  test("pages: default and largest limits, the last page has no cursor, and walking the cursor visits each once", () => {
    const world = Array.from({ length: 2 * CALENDAR_LIMIT_MAX + 7 }, (_, i) =>
      ev(`${ANN}~e${String(i).padStart(4, "0")}`, ANN, `场${i}`, AT + Math.floor(i / 3) * HOUR),
    );
    const scope = scopeOf(world);
    expect(calendarOf(scope, q()).items).toHaveLength(CALENDAR_LIMIT);
    expect(calendarOf(scope, q({ page: { limit: 10_000 } })).items).toHaveLength(CALENDAR_LIMIT_MAX);
    expect(calendarOf(scope, q({ page: { limit: 0 } })).items).toHaveLength(CALENDAR_LIMIT);
    expect(calendarOf(scope, q({ page: { limit: -3 } })).items).toHaveLength(CALENDAR_LIMIT);
    expect(calendarOf(scope, q({ page: { limit: 2.9 } })).items).toHaveLength(2);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = calendarOf(scope, q({ page: { limit: 64, ...(cursor === undefined ? {} : { cursor }) } }));
      seen.push(...ids(page.items));
      cursor = page.nextCursor;
      pages++;
    } while (cursor !== undefined && pages < 100);
    expect(seen).toEqual(ids(calendarMatches(scope, q())));
    expect(new Set(seen).size).toBe(world.length);
    expect(pages).toBe(Math.ceil(world.length / 64));
  });

  test("an exact last page has no cursor; a cursor is bound to its query and resets when the query changes", () => {
    const world = Array.from({ length: 6 }, (_, i) => ev(`${ANN}~e${i}`, ANN, i % 2 ? "单" : "双", AT + (i + 1) * HOUR));
    const scope = scopeOf(world);
    const first = calendarOf(scope, q({ page: { limit: 3 } }));
    expect(first.nextCursor).toBeTypeOf("string");
    const last = calendarOf(scope, q({ page: { limit: 3, cursor: first.nextCursor ?? "" } }));
    expect(ids(last.items)).toEqual([`${ANN}~e3`, `${ANN}~e4`, `${ANN}~e5`]);
    expect(last).not.toHaveProperty("nextCursor");
    const other = calendarOf(scope, q({ filters: { query: "单" }, page: { limit: 3, cursor: first.nextCursor ?? "" } }));
    expect(ids(other.items)).toEqual([`${ANN}~e1`, `${ANN}~e3`, `${ANN}~e5`]);
    for (const junk of ["", "garbage", "[]", '["x",1,"y"]', "null", "{}"]) {
      expect(ids(calendarOf(scope, q({ page: { limit: 3, cursor: junk } })).items)).toEqual(ids(first.items));
    }
  });

  test("a cursor survives an event added before it: the next page neither repeats nor skips", () => {
    const world = Array.from({ length: 4 }, (_, i) => ev(`${ANN}~e${i}`, ANN, `场${i}`, AT + (i + 1) * HOUR));
    const first = calendarOf(scopeOf(world), q({ page: { limit: 2 } }));
    const grown = [...world, ev(`${BEN}~early`, BEN, "早", AT + 30 * 60_000)];
    const next = calendarOf(scopeOf(grown), q({ page: { limit: 2, cursor: first.nextCursor ?? "" } }));
    expect(ids(next.items)).toEqual([`${ANN}~e2`, `${ANN}~e3`]);
  });

  test("thousands of events with a time bound page quickly and keep to the bound", () => {
    const world = Array.from({ length: 6000 }, (_, i) =>
      ev(`${i % 2 ? ANN : BEN}~k${i}`, i % 2 ? ANN : BEN, `活动${i}`, AT + i * HOUR, { tags: i % 5 ? [] : ["五"] }),
    );
    const scope = scopeOf(world);
    const range = { from: AT + 1000 * HOUR, until: AT + 1000 * HOUR + 7 * DAY };
    const started = performance.now();
    const page = calendarOf(scope, q({ range, filters: { tags: ["五"] }, page: { limit: 20 } }));
    let cursor = page.nextCursor;
    let total = page.items.length;
    while (cursor !== undefined) {
      const more = calendarOf(scope, q({ range, filters: { tags: ["五"] }, page: { limit: 20, cursor } }));
      total += more.items.length;
      cursor = more.nextCursor;
    }
    const took = performance.now() - started;
    expect(total).toBe(34);
    expect(page.items.every((e) => e.start >= range.from && e.start < range.until && e.tags.includes("五"))).toBe(true);
    expect(took).toBeLessThan(1500);
  });
});

describe("duties: only for the roles allowed to act on them", () => {
  const hosted = pending(ev(`${ME}~read`, ME, "读书会", AT + DAY, { approve: true }), GUEST, WALK);
  const cohosted = pending(ev(`${ANN}~tea`, ANN, "茶会", AT + 2 * DAY, { hosts: [ANN, ME], approve: true }), BEN);
  const crewed = pending(ev(`${BEN}~run`, BEN, "晨跑", AT + DAY, { crew: [ME], approve: true }), GUEST);
  const world = [hosted, cohosted, crewed];

  test("a host and co-host see one signup duty that counts every pending sign-up in the events they run", () => {
    const duties = dutiesOf(scopeOf(world), { city: CITY });
    expect(duties).toEqual([{ kind: "signup", count: 3, target: `/events/${ME}~read/manage/guests/pending` }]);
    expect(signupDuties(scopeOf(world), CITY).map((x) => [x.e.id, x.n])).toEqual([
      [`${ME}~read`, 2],
      [`${ANN}~tea`, 1],
    ]);
    expect(dutiesOf(scopeOf(world, { me: ANN }), { city: CITY })).toEqual([
      { kind: "signup", count: 1, target: `/events/${ANN}~tea/manage/guests/pending` },
    ]);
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
    expect(dutiesOf(scopeOf(world, { me, ...over }), { city: CITY })).toEqual([]);
  });

  test("over, cancelled, archived and other cities' events, and a city mismatch, bring no duty", () => {
    const quiet = [
      pending(ev(`${ME}~past`, ME, "过去", AT - 2 * DAY), GUEST),
      pending(ev(`${ME}~off`, ME, "取消", AT + DAY, { state: "cancelled" }), GUEST),
      pending(ev(`${ME}~old`, ME, "旧版", AT + DAY, { archived: true }), GUEST),
      pending(ev(`${ME}~far`, ME, "外城", AT + DAY, { polis: OTHER_CITY }), GUEST),
      ev(`${ME}~none`, ME, "无人", AT + DAY),
    ];
    expect(dutiesOf(scopeOf(quiet), { city: CITY })).toEqual([]);
    expect(dutiesOf(scopeOf(world), { city: OTHER_CITY })).toEqual([]);
  });

  test("with no city on the device, every event the person runs counts", () => {
    expect(dutiesOf(scopeOf(world, { city: null }), { city: "" })).toEqual([
      { kind: "signup", count: 3, target: `/events/${ME}~read/manage/guests/pending` },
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
    const id = await api.create({ title: "离线读书会", place: "天台", start: AT + DAY, end: AT + DAY + 2 * HOUR, tz: "UTC" });
    await api.setPref("tab", "mine");
    await api.setPref("view", "compact");
    const snap = snapOf(api);
    expect(snap.pref).toMatchObject({ tab: "mine", view: "compact" });
    const scope: HomeScope = { me: snap.me, city: snap.city, world: snap.world, now: AT, nameOf };
    const page = calendarOf(scope, { city: snap.city?.id ?? "", tab: "mine", range: ALL_TIME, filters: { query: "离线" } });
    expect(page.items.map((e) => e.id)).toEqual([id]);
    device.dispose();
  });
});
