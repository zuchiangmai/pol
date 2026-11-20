// The one set of made-up data Social Layer's screens are drawn with: each
// screen's HTML is kept in this folder. Times are UTC; the tests that draw
// these run with TZ=UTC, the clock stopped at NOW, and the source words
// (zh-Hans).
//
// The city 测试城 sends to its group Our City. Its calendar: the person's own
// talk (not sent yet), a walk whose send failed, last week's class (sent),
// one event waiting for review, and one taken in from the group Builders. It
// follows Builders (taken in automatically since 1 November) and Makers
// (whose events cannot be read). Social Layer's public interface is answered
// by `answer`, from the same data.

import type { SolaAccountRow, SolaBind, SolaEvent, SolaFollow, SolaGrant, SolaRule, SolaStatus } from "@pol/app-kit/views/sola";

export const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const CITY = { id: "did:zu:city", name: "测试城" } as const;
export const ME = "did:zu:mememememememememe";
export const ADA = "did:zu:adaadaadaadaadaada";
export const BOB = "did:zu:bobbobbobbobbobbob";
export const RESIDENTS = [ME, ADA, BOB] as const;
/** Who may review in the city: the person (a coordinator) and Ada (a curator). */
export const REVIEWERS = [ME, ADA] as const;

/** Names the device knows; anyone else is called by the end of their DID. */
export const NAMES: Readonly<Record<string, string>> = { [ME]: "小明", [ADA]: "阿达", [BOB]: "鲍勃" };
export const nameOf = (did: string): string => NAMES[did] ?? `…${did.slice(-6)}`;

export const TALK = `${ME}~talk`;
export const WALK = `${BOB}~walk`;
export const PAST = `${BOB}~past`;
export const WAIT = `${ADA}~wait`;
export const TAKEN = `${CITY.id}~sola-s1`;

const event = (over: Partial<SolaEvent> & Pick<SolaEvent, "id" | "host" | "title" | "start">): SolaEvent => ({
  polis: CITY.id,
  about: "",
  end: over.start + 2 * HOUR,
  tz: "",
  place: "",
  scope: "public",
  review: "ok",
  state: "upcoming",
  stateFrom: "",
  src: null,
  srcHosts: [],
  trash: false,
  plan: null,
  image: "",
  pending: false,
  ...over,
});

export const EVENTS: readonly SolaEvent[] = [
  event({ id: TALK, host: ME, title: "夜谈", start: Date.UTC(2026, 10, 19, 11), tz: "Asia/Bangkok", place: "Hall A" }),
  event({ id: WALK, host: BOB, title: "城墙散步", start: Date.UTC(2026, 10, 20, 1), place: "城墙" }),
  event({ id: PAST, host: BOB, title: "上周的课", start: Date.UTC(2026, 10, 11, 10), place: "Hall A" }),
  event({ id: WAIT, host: ADA, title: "待审的活动", start: Date.UTC(2026, 10, 21, 10), review: "" }),
  event({
    id: TAKEN,
    host: CITY.id,
    title: "Builders night",
    start: Date.UTC(2026, 10, 25, 12),
    end: Date.UTC(2026, 10, 25, 15),
    tz: "Asia/Bangkok",
    place: "Main Hall",
    src: {
      from: "Social Layer",
      id: "s1",
      url: "https://sola.day/event/detail/s1",
      group: "Builders",
      host: "Builder",
      seen: NOW - DAY,
      gid: "77",
      series: "",
    },
    srcHosts: [{ id: "u1", name: "Builder", image: "", url: "https://sola.day/profile/u1", own: true }],
  }),
];

export const BIND: SolaBind = {
  rec: "bind",
  by: ME,
  at: NOW - 30 * DAY,
  group: { id: "42", name: "our-city", nickname: "Our City" },
  account: { id: "9", name: "city-account" },
  via: "",
};

export const RULE: SolaRule = { rec: "rule", policy: "auto", kind: "meetup", venues: { "hall a": "v7" }, names: { v7: "Hall A" } };

export const STATUS: SolaStatus = {
  on: true,
  here: true,
  broken: false,
  account: { id: "9", name: "city-account" },
  host: "",
  events: {
    [WALK]: { state: "failed", at: NOW - HOUR, said: "venue is closed" },
    [PAST]: { state: "sent", id: "5", url: "https://sola.day/event/detail/5", at: NOW - 6 * DAY },
  },
  auto: { key: CITY.id, at: NOW - HOUR / 2, ok: true },
};

const BUILDERS = { id: "77", name: "builders", nickname: "Builders" } as const;
const MAKERS = { id: "88", name: "makers", nickname: "Makers" } as const;
export const FOLLOWS: readonly SolaFollow[] = [
  { group: BUILDERS, on: true, tags: [], rec: "f77", at: NOW - 20 * DAY },
  { group: MAKERS, on: true, tags: [], rec: "f88", at: NOW - 10 * DAY },
];

export const AUTOS: ReadonlyMap<string, SolaGrant> = new Map([
  [
    "77",
    {
      id: "a77",
      by: ADA,
      at: NOW - 18 * DAY,
      on: true,
      auto: { key: CITY.id, since: "2026-11-01", weekly: true },
      tags: [],
      host: "",
      group: BUILDERS,
    },
  ],
]);

/** The Social Layer ids the city chose not to take in. */
export const SKIPS: ReadonlySet<string> = new Set(["s5"]);

export const ACCOUNTS: readonly SolaAccountRow[] = [
  { id: "u1", name: "Builder", image: "", url: "https://sola.day/profile/u1", n: 1, who: BOB },
  { id: "u2", name: "Maker", image: "", url: "https://sola.day/profile/u2", n: 0, who: "" },
];

/* ---------- Social Layer's public interface (api.sola.day), as it answers ---------- */

const remote = (id: string, title: string, start: string, over: Record<string, unknown> = {}) => ({
  id,
  title,
  start_time: start,
  end_time: null,
  timezone: "UTC",
  venue: { name: "Main Hall" },
  group: { id: 77, name: "builders", nickname: "Builders" },
  owner: { id: "u1", nickname: "Builder" },
  status: "open",
  ...over,
});

/** The Builders' events this month and next: one taken in, one today in a series with one after, one cancelled, one skipped, one the city sent. */
const BUILDERS_EVENTS = [
  remote("s1", "Builders night", "2026-11-25T12:00:00Z", { timezone: "Asia/Bangkok" }),
  remote("s2", "Morning build", "2026-11-18T15:00:00Z", { recurring_id: "r1" }),
  remote("s3", "Morning build", "2026-11-25T15:00:00Z", { recurring_id: "r1" }),
  remote("s4", "Breakfast", "2026-11-18T09:00:00Z", { status: "cancelled" }),
  remote("s5", "Late talk", "2026-11-18T20:00:00Z"),
  remote("5", "上周的课", "2026-11-19T10:00:00Z"),
];

const GROUP = (id: number, name: string, nickname: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  nickname,
  image_url: `https://datastore.sola.day/${name}.png`,
  can_publish_event: "member",
  events_count: 12,
  ...over,
});

/** What api.sola.day answers to `path` (after /api/v1); undefined: it cannot be reached. */
export function answer(path: string): unknown {
  const url = new URL(path, "https://api.sola.day");
  const q = url.searchParams;
  if (url.pathname === "/groups/42")
    return GROUP(42, "our-city", "Our City", {
      venues: [
        { id: "v7", title: "Hall A" },
        { id: "v8", title: "Garden" },
      ],
    });
  if (url.pathname === "/groups/77") return GROUP(77, "builders", "Builders", { event_tag_list: ["ai", "web3"] });
  if (url.pathname === "/events/s1")
    return {
      ...BUILDERS_EVENTS[0],
      event_roles: [{ role: "co_host", item_type: "User", item_id: "u3", display_name: "Co Host" }],
    };
  if (url.pathname === "/events" && q.get("group_id") === "77") {
    if (q.get("collection") === "upcoming") return { data: BUILDERS_EVENTS.slice(1, 3) };
    return { data: BUILDERS_EVENTS };
  }
  if (url.pathname === "/search")
    return { groups: [GROUP(42, "our-city", "Our City"), GROUP(43, "our-town", "Our Town", { can_publish_event: "everyone" })] };
  if (url.pathname === "/users/9/groups")
    return [
      { group: { id: 42, name: "our-city", nickname: "Our City" }, role: "owner", active: true },
      { group: { id: 44, name: "friends", nickname: "Friends" }, role: "member", active: true },
    ];
  return undefined;
}
