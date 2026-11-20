// The one set of made-up data 回声's screens are drawn with, before the view
// was rewritten (V0.2's view, which came with pol) and after (src/client):
// each screen's HTML is kept in this folder (html.ts says in what form), as
// V0.2's view drew it, and the rewritten view draws the same. Times are UTC; the
// tests that draw these run with TZ=UTC, the clock at NOW and the source
// words (zh-Hans).
//
// It holds more than pol's 回声 hands its page today (no echo service: nothing
// heard, no listening, no word from the service about the city): the heard
// echoes, a listening and the service's word are here so that every part of
// the page is held to what it drew.

import { by7, points, seatsOf, summary } from "../../src/metrics.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const NOW = Date.UTC(2026, 10, 20, 12, 0);
export const CITY = { id: "did:zu:citycitycitycity", name: "测试城" } as const;
export const ME = "did:zu:coordcoordcoordco";
export const ADA = "did:zu:adaadaadaadaadaada";
const HOST = "did:zu:hosthosthosthosthost";

/** Names the device knows; anyone else is called by the end of their DID. */
export const NAMES: Readonly<Record<string, string>> = { [HOST]: "主办方", [ADA]: "阿达", [ME]: "我" };
export const nameOf = (did: string): string => NAMES[did] ?? `…${did.slice(-6)}`;

/** An event as 回声 hands it. */
export interface Ev {
  readonly id: string;
  readonly polis: string;
  readonly host: string;
  readonly title: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string | undefined;
  readonly place: string;
  readonly about: string;
  readonly scope: "" | "link";
  readonly cover: string;
  readonly state: "" | "live" | "ended" | "cancelled";
}

const ev = (over: Partial<Ev> & Pick<Ev, "id" | "title" | "start">): Ev => ({
  polis: CITY.id,
  host: HOST,
  end: over.start + 2 * HOUR,
  tz: undefined,
  place: "",
  about: "",
  scope: "",
  cover: "",
  state: "",
  ...over,
});

export const SALON = ev({
  id: `${HOST}~salon`,
  title: "读书会：城与人",
  start: Date.UTC(2026, 10, 18, 11),
  place: "图书室",
  cover: "bafkreicover",
});
export const TALK = ev({
  id: `${HOST}~talk`,
  title: "城邦夜谈：身份怎么带走",
  start: Date.UTC(2026, 10, 10, 11),
  tz: "Asia/Shanghai",
  place: "大厅",
  about: "报名：https://example.org/talk 欢迎来",
  state: "ended",
});
export const MEETUP = ev({
  id: "did:zu:bobbobbobbobbobbobbo~meet",
  host: "did:zu:bobbobbobbobbobbobbo",
  title: "Polis Meetup",
  start: Date.UTC(2026, 10, 1, 10),
  tz: "UTC",
  place: "Hall",
});
export const FORUM = ev({ id: `${HOST}~forum`, title: "城市论坛", start: Date.UTC(2026, 9, 25, 6), tz: "Asia/Shanghai", place: "广场" });
export const FAIR = ev({
  id: `${ADA}~fair`,
  host: ADA,
  title: "冬季市集",
  start: Date.UTC(2026, 9, 5, 2),
  end: Date.UTC(2026, 9, 5, 8),
  scope: "link",
});
/** An event of another city, found by its address. */
export const ELSEWHERE = ev({
  id: `${HOST}~away`,
  polis: "did:zu:otherotherotherot",
  title: "别城的活动",
  start: Date.UTC(2026, 10, 12, 9),
});

/** The city's started events, newest first. */
export const EVENTS = [SALON, TALK, MEETUP, FORUM, FAIR] as const;

const joins = (start: number, before: readonly string[], after: readonly string[] = []) => [
  ...before.map((by, i) => ({ by, at: start - (i + 1) * HOUR })),
  ...after.map((by, i) => ({ by, at: start + (i + 1) * HOUR })),
];

/** What was heard of each event, before it is placed. */
const heard = {
  [TALK.id]: [
    {
      id: "h1",
      pf: "weibo",
      at: TALK.start + 3 * HOUR,
      eng: 150,
      views: 3200,
      author: "小王",
      url: "https://weibo.com/1",
      text: "昨晚去了城邦夜谈，讲身份怎么带走，讲得很清楚",
      span: "城邦夜谈",
      ai: "y",
      sc: 0.92,
      on: "提到活动名",
      via: "weibo",
      q: "城邦夜谈 身份",
      n: [
        ["repost", 3],
        ["comment", 12],
        ["like", 135],
      ],
    },
    {
      id: "h2",
      pf: "wx",
      at: TALK.start + DAY,
      eng: 1200,
      author: "城市周刊",
      org: true,
      url: "https://mp.weixin.qq.com/s/2",
      title: "一场关于身份的夜谈",
      text: "城市周刊记录了这场夜谈的讨论。",
      ai: "y",
      human: "y",
      via: "wx",
      m: "赞 1200",
    },
    {
      id: "h3",
      pf: "xhs",
      at: TALK.start - DAY,
      eng: 30,
      author: "主办",
      own: true,
      url: "https://xhs.com/3",
      text: "明晚见：城邦夜谈",
      ai: "y",
      sc: 0.99,
    },
    {
      id: "h4",
      pf: "web",
      title: "网页标题",
      text: "身份 夜谈 相关网页",
      ai: "u",
      sc: 0.45,
      on: "同名",
      url: "https://example.com/4",
      q: "城邦夜谈",
      via: "bocha",
    },
    {
      id: "h5",
      pf: "bsky",
      at: TALK.start + 5 * DAY,
      eng: 12,
      author: "alice.bsky",
      url: "https://bsky.app/5",
      text: "Polis night on identity was great",
      ai: "y",
      sc: 0.8,
      via: "hand",
      n: [
        ["like", 10],
        ["repost", 2],
      ],
    },
    { id: "h6", pf: "weibo", at: TALK.start + 2 * DAY, eng: 4, text: "不相关的一条", ai: "n", sc: 0.7, q: "城邦夜谈 身份" },
    { id: "h7", pf: "weibo", at: TALK.start + 3 * DAY, eng: 2, text: "也提到了夜谈", ai: "y", human: "n", q: "城邦夜谈 身份" },
  ],
  [MEETUP.id]: [
    { id: "m1", pf: "x", at: MEETUP.start + DAY, eng: 40, author: "@carol", url: "https://x.com/1", text: "Polis Meetup tonight", ai: "y" },
    {
      id: "m2",
      pf: "youtube",
      at: MEETUP.start + 9 * DAY,
      eng: 2500,
      author: "Polis TV",
      org: true,
      url: "https://youtube.com/2",
      title: "Meetup recap",
      ai: "y",
    },
  ],
  [FORUM.id]: [{ id: "f1", pf: "zhihu", at: FORUM.start + 3 * DAY, eng: 5, author: "知友", text: "城市论坛讨论了很多", ai: "y" }],
} as const;

/** What residents did with an event's material in the city. */
const city = {
  [TALK.id]: [
    {
      id: "c:chan1:b1",
      pf: "city",
      kind: "connect",
      at: TALK.start + 2 * DAY,
      by: ADA,
      href: "/archive/c/chan1",
      city: true,
      ai: "y",
      eng: 0,
    },
  ],
} as const;

const seats = {
  [SALON.id]: seatsOf(SALON.start, joins(SALON.start, ["did:zu:g1", "did:zu:g2", "did:zu:g3"]), [
    { who: "did:zu:g1" },
    { who: "did:zu:g2" },
  ]),
  [TALK.id]: seatsOf(TALK.start, joins(TALK.start, ["did:zu:p1", "did:zu:p2", "did:zu:p3", "did:zu:p4", "did:zu:p5"], ["did:zu:p6"]), [
    { who: "did:zu:p1", how: "scan" },
    { who: "did:zu:p2", how: "scan" },
    { who: "did:zu:p3", how: "manual" },
    { who: "did:zu:walk" },
  ]),
  [MEETUP.id]: seatsOf(MEETUP.start, joins(MEETUP.start, ["did:zu:q1", "did:zu:q2"]), [{ who: "did:zu:q1" }]),
  [FORUM.id]: seatsOf(FORUM.start, [], [{ who: "did:zu:r1" }, { who: "did:zu:r2" }]),
  [FAIR.id]: seatsOf(FAIR.start, [], []),
};

const cats: Readonly<Record<string, string>> = { [SALON.id]: "工作坊", [TALK.id]: "讲座", [MEETUP.id]: "讲座", [FORUM.id]: "讲座" };

/** One event's theatre, as 回声 works it out: the first row, the dots, the numbers, and the numbers as of day 7. */
export function theatreOf(e: Ev, heardOutside = true) {
  const out = heardOutside ? ((heard as Record<string, readonly object[]>)[e.id] ?? []) : [];
  const pts = points(e, ((city as Record<string, readonly object[]>)[e.id] ?? []) as never, out as never, 0);
  return {
    e,
    seats: seats[e.id] ?? seatsOf(e.start, [], []),
    pts,
    sum: summary(pts),
    s7: by7(pts),
    heard: out.length > 0,
    cat: cats[e.id] ?? "",
  };
}

const PLAN = {
  terms: ["城邦夜谈：身份怎么带走", "身份怎么带走"],
  accounts: ["polis"],
  links: ["https://example.org/talk"],
  queries: ["城邦夜谈 身份", "Polis identity night"],
  sources: ["weibo", "wx", "xhs", "bsky", "hn", "bocha"],
  from: TALK.start - 14 * DAY,
  to: TALK.start + 31 * DAY,
  cat: "讲座",
};

/** What the echo service and the app's own records say of one event: its plan, the note, what was heard. */
export function detailOf(e: Ev, heardOutside = true) {
  const items = heardOutside ? ((heard as Record<string, readonly object[]>)[e.id] ?? []) : [];
  if (e.id !== TALK.id || !heardOutside) return { view: { note: "", items, runs: [], themes: [], calls: [] } };
  return {
    view: {
      plan: PLAN,
      note: "下次早点发通知",
      items,
      runs: [
        {
          at: TALK.start + DAY,
          by: "auto",
          calls: 8,
          new: 4,
          yes: 3,
          unsure: 1,
          src: { weibo: { st: "done", n: 2 }, wx: { st: "done", n: 1 }, x: { st: "skip", why: "未配置密钥" }, bocha: { st: "done", n: 1 } },
          queries: ["城邦夜谈 身份"],
          snow: ["城邦夜谈"],
        },
        {
          at: TALK.start + 7 * DAY,
          by: ME,
          calls: 4,
          new: 1,
          yes: 1,
          unsure: 0,
          src: { weibo: { st: "done", n: 1 }, x: { st: "skip", why: "未配置密钥" }, bsky: { st: "done", n: 1 } },
        },
      ],
      themes: [
        { name: "身份迁移", ids: ["h1", "h2"], c: 0 },
        { name: "体验不佳", ids: ["h5"], c: 1 },
        { name: "无人提及", ids: ["zz"] },
      ],
      calls: [
        { at: TALK.start + DAY, src: "weibo", code: 0, fee: 0.2 },
        { at: TALK.start + DAY, src: "x", code: 602 },
        { at: TALK.start + 7 * DAY, src: "bsky", code: 500, fee: 0 },
      ],
    },
  };
}

/** What the echo service said of the city: what this month cost, the keys it has, its prices and settings. */
export const SERVICE = {
  view: {
    usage: { calls: 37, fee: 4.25 },
    keys: { justoneapi: true, deepseek: true, bocha: true },
    prices: { weibo: 0.3, wx: 0.5, xhs: 0.4, bili: 0.2, x: 0.25, bocha: 0.04 },
    settings: { auto: true, perEvent: 40, perMonth: 300 },
  },
} as const;

/** A listening in progress. */
export const JOB = {
  state: "running",
  calls: 5,
  found: 12,
  judged: 3,
  todo: 8,
  src: { weibo: { st: "done", n: 3 }, wx: { st: "run" }, x: { st: "skip", why: "未配置密钥" } },
} as const;

/** The archive as 回声 reads it: the talk's channel holds the first post already. */
export const ARCHIVE = {
  chans: new Map([[TALK.id, { list: [{ block: `${ADA}~b1` }] }]]),
  blocks: new Map([[`${ADA}~b1`, { url: "https://weibo.com/1" }]]),
};

export const COVERS = new Map([[SALON.id, { cid: "bafkreicover", type: "image/png" }]]);

/** What a screen shows. */
export interface Shape {
  /** No city read yet. */
  readonly noCity?: boolean;
  /** The person holds no office here. */
  readonly resident?: boolean;
  /** The city has no event that has started. */
  readonly empty?: boolean;
  /** As pol is today: nothing heard outside, no word from the echo service. */
  readonly bare?: boolean;
  /** A listening runs for the talk. */
  readonly listening?: boolean;
  readonly look?: "wall" | "table";
}

/** Everything 回声 hands its page for `shape`. */
export function echoOf(shape: Shape = {}) {
  const events = shape.empty ? [] : EVENTS;
  const out = !shape.bare;
  return {
    city: shape.noCity ? null : CITY,
    steward: !shape.resident,
    events,
    theatres: new Map(events.map((e) => [e.id, theatreOf(e, out)])),
    archive: ARCHIVE,
    service: out ? SERVICE : null,
    details: new Map(events.map((e) => [e.id, detailOf(e, out)])),
    jobs: new Map(shape.listening ? [[TALK.id, JOB]] : []),
    covers: COVERS,
  };
}
