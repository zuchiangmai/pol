// The one set of made-up data 活动's screens are drawn with, before the view
// was rewritten (the V0.2 view pol carried until then) and after
// (src/client): each screen's HTML is kept in this folder, and the rewritten
// view must draw the same. The person on this device (ME) lives in the city
// and hosts some of the events; the clock is fixed at AT. Times are UTC; the
// tests run with TZ=UTC and the source words (zh-Hans).

import type { Ev, OsRecord, Person, PersonLog } from "../../src/model.ts";

export const AT = Date.UTC(2026, 10, 18, 4, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const CITY_NAME = "测试城";
export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const ANN = "did:zu:ann4k2mlq8w3zx7ypd5rtv0b";
export const BEN = "did:zu:ben7c3np2xq9wl4mzr8ks6ty";
export const GUEST = "did:zu:gst5h8vm1zp3qk7wn2rx4cj0";
export const WALK = "did:zu:wlk2q9xn5vb7mz3pk8rt4hc1";
const OLD_HOST = `did:v02:${"a".repeat(64)}`;

/** What each person is called on this device. */
export const NAMES: Readonly<Record<string, string>> = {
  [ME]: "林一",
  [ANN]: "安娜",
  [BEN]: "本",
  [GUEST]: "顾客",
  [WALK]: "路人",
};

/** Who lives in the city. */
export const RESIDENTS: readonly string[] = [ME, ANN, BEN, GUEST, WALK];

export const rec = (type: string, by: string, at: number): OsRecord => ({
  id: `${type}-${by.slice(-4)}-${at}`,
  type,
  by,
  key: "",
  links: [],
  body: {},
  at,
  deps: 0,
  path: "",
  pending: false,
});

/** Someone on an event's list, as the app's fold gives them. */
export function person(who: string, status: string, at: number, over: Partial<Person> = {}): Person {
  const log: PersonLog[] = [{ k: "join", at, by: who }];
  return {
    who,
    status,
    signup: status === "pending" ? "pending" : status === "rejected" ? "rejected" : "going",
    joinAt: at,
    okAt: null,
    okBy: "",
    noAt: null,
    noBy: "",
    why: "",
    checkAt: null,
    checkBy: "",
    kind: "",
    start: false,
    recs: [],
    log,
    ...over,
  };
}

/** One event as the app's fold gives it. */
export function ev(id: string, host: string, title: string, start: number, over: Partial<Ev> = {}): Ev {
  return {
    id,
    host,
    by: host,
    at: AT - 5 * DAY,
    title,
    about: "",
    place: "",
    start,
    end: start + 2 * HOUR,
    tz: "UTC",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    stateFrom: "",
    sequence: 0,
    updated: AT - 5 * DAY,
    agenda: [],
    steps: [],
    cover: "",
    coverType: "",
    image: "",
    srcHosts: [],
    tint: "teal",
    motif: "rings",
    crew: [],
    mods: [],
    guests: [],
    medal: "",
    frame: "stamp",
    going: new Map(),
    here: new Map(),
    seen: new Map(),
    badges: new Map(),
    review: "ok",
    why: "",
    reviewRec: "",
    reviewBy: "",
    reviewAt: 0,
    leads: [],
    lead: "",
    src: null,
    hosts: [host],
    hostLog: [{ at: Number.NEGATIVE_INFINITY, id, by: host, hosts: [host] }],
    plan: null,
    approve: false,
    checkin: "off",
    checkinCode: "",
    tags: [],
    people: new Map(),
    checked: new Map(),
    atStart: new Set(),
    removed: false,
    removedBy: "",
    removedRec: "",
    everListed: true,
    key: id.split("~")[1] ?? "",
    cap: null,
    pending: false,
    ...over,
  };
}

/** The people of an event, with the records that put the going and the checked in there. */
function listOf(people: readonly Person[]): Pick<Ev, "people" | "going" | "here" | "seen" | "checked"> {
  const going = new Map<string, OsRecord>();
  const here = new Map<string, OsRecord>();
  for (const p of people) {
    if (p.status === "going" || p.status === "checked") going.set(p.who, rec("ev/join", p.who, p.joinAt ?? AT));
    if (p.status === "checked") here.set(p.who, rec("ev/seen", ME, p.checkAt ?? AT));
  }
  return {
    people: new Map(people.map((p) => [p.who, p])),
    going,
    here,
    seen: here,
    checked: new Map([...here].map(([who, r]) => [who, { at: r.at, by: r.by, kind: "manual", rec: r, here: r }])),
  };
}

// The person's own reading group, two days on: sign-ups wait for them, it has a run sheet, and the city let it on.
export const READING = `${ME}~read`;
// Today, by Ann: the person is going.
export const TEA = `${ANN}~tea`;
// Next month, by Ben, in Bangkok's time.
export const RUN = `${BEN}~run`;
// The person's, ended last week, with people checked in.
export const MARKET = `${ME}~market`;
// The person's, waiting for review.
export const TALK = `${ME}~talk`;
// The person's, sent back by the city.
export const SHARE = `${ME}~share`;
// Kept by the city from V0.2 for a host who has not upgraded.
export const ARCHIVED = `${OLD_HOST}~v02-talk`;
// Cancelled by Ben; the person had signed up.
export const PICNIC = `${BEN}~picnic`;
// Taken in from Social Layer.
export const SOLA = `${CITY}~sola-42`;
// The person's, starting in two hours: the door is open.
export const OPEN = `${ME}~open`;
// Ann's, under way since an hour ago.
export const LIVE = `${ANN}~live`;

export const EVENTS: readonly Ev[] = [
  ev(READING, ME, "读书会：城市与记忆", AT + 2 * DAY + 7 * HOUR, {
    place: "天台",
    about: "带一本书，分享一段。",
    tags: ["读书", "夜聊"],
    approve: true,
    plan: 12,
    reviewRec: "rev-read",
    reviewBy: ANN,
    reviewAt: AT - DAY,
    agenda: [
      { at: AT + 2 * DAY + 7 * HOUR, title: "开场", who: "主持人" },
      { at: AT + 2 * DAY + 8 * HOUR, title: "分享", who: "安娜", by: ANN },
    ],
    crew: [BEN],
    ...listOf([
      person(GUEST, "pending", AT - 3 * HOUR),
      person(ANN, "going", AT - 2 * DAY),
      person(WALK, "rejected", AT - DAY, { why: "名额已满", noAt: AT - HOUR, noBy: ME }),
    ]),
  }),
  ev(TEA, ANN, "茶会", AT + 6 * HOUR, {
    place: "图书室",
    about: "一起喝茶。",
    plan: 20,
    ...listOf([person(ME, "going", AT - DAY)]),
  }),
  ev(RUN, BEN, "夜跑", Date.UTC(2026, 11, 3, 12, 0), { tz: "Asia/Bangkok", place: "河边", tags: ["运动"] }),
  ev(MARKET, ME, "旧书市", AT - 8 * DAY, {
    place: "广场",
    atStart: new Set([ANN, GUEST]),
    ...listOf([
      person(ANN, "checked", AT - 10 * DAY, { checkAt: AT - 8 * DAY + HOUR, checkBy: ME, kind: "scan", start: true }),
      person(GUEST, "going", AT - 10 * DAY, { start: true }),
      person(WALK, "checked", AT - 8 * DAY + HOUR, { checkAt: AT - 8 * DAY + HOUR, checkBy: ME, kind: "manual" }),
    ]),
  }),
  ev(TALK, ME, "城市规划讲座", AT + 4 * DAY, { place: "会议室", review: "wait", everListed: false }),
  ev(SHARE, ME, "被驳回的分享", AT + 5 * DAY, { place: "某处", review: "no", why: "地点不对", everListed: false }),
  ev(ARCHIVED, OLD_HOST, "旧版的分享会", AT + 3 * DAY, {
    archived: true,
    place: "老地方",
    going: new Map([[ANN, rec("ev/join", ANN, AT - 20 * DAY)]]),
    src: {
      from: "Social Layer",
      id: "41",
      url: "https://app.sola.day/event/detail/41",
      group: "zu",
      host: "",
      seen: 0,
      gid: "",
      series: "",
    },
  }),
  ev(PICNIC, BEN, "野餐", AT + 3 * DAY, {
    state: "cancelled",
    stateAt: AT - DAY,
    place: "草地",
    ...listOf([person(ME, "going", AT - 2 * DAY)]),
  }),
  ev(SOLA, CITY, "Sola 黑客松", AT + 9 * DAY, {
    place: "创客空间",
    about: "从 Social Layer 收进来的。",
    src: {
      from: "Social Layer",
      id: "42",
      url: "https://app.sola.day/event/detail/42",
      group: "zu",
      host: "",
      seen: AT - DAY,
      gid: "",
      series: "",
    },
    srcHosts: [{ id: "77", name: "Sola Host", image: "", url: "https://app.sola.day/profile/77", own: true }],
    hosts: [CITY],
  }),
  ev(OPEN, ME, "开放日", AT + 2 * HOUR, {
    place: "大厅",
    atStart: new Set(),
    ...listOf([
      person(ANN, "checked", AT - DAY, { checkAt: AT - 10 * 60_000, checkBy: ME, kind: "scan" }),
      person(BEN, "going", AT - DAY),
      person(GUEST, "pending", AT - 2 * HOUR),
    ]),
  }),
  ev(LIVE, ANN, "工作坊", AT - HOUR, { state: "live", stateAt: AT - HOUR, place: "二楼", live: true }),
];
