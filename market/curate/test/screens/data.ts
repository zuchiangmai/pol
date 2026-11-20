// The one set of made-up data 策展's screens are drawn with, before the view
// was rewritten (V0.2's view, packages/ui/src/views/curate) and after
// (src/client): each screen's HTML is kept in this folder, and the rewritten
// view must draw the same. The person on this device (ME) is a curator of
// the city; the clock is fixed at AT. Times are UTC; the tests run with
// TZ=UTC and the source words (zh-Hans).

import type { CurateCity, CurateEvent, CurateLog } from "@pol/app-kit/views/curate";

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

/** The city as 策展 sees it: its usual places, and who lives there. */
export const CITY_OF: CurateCity = {
  id: CITY,
  name: CITY_NAME,
  logo: "",
  places: ["一楼客厅", "屋顶"],
  members: new Set(RESIDENTS),
};

/** One event as the app's fold gives it. */
export function ev(host: string, title: string, start: number, over: Partial<CurateEvent> = {}): CurateEvent {
  return {
    id: `${host}~${title}`,
    host,
    by: host,
    at: AT - 5 * DAY,
    title,
    about: "",
    place: "",
    start,
    end: start + 2 * HOUR,
    tz: "",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    agenda: [],
    steps: [],
    cover: "",
    coverType: "",
    image: "",
    tint: "",
    review: "ok",
    why: "",
    reviewBy: "",
    reviewAt: 0,
    everListed: true,
    trash: null,
    src: null,
    autoBy: "",
    hosts: [host],
    going: new Map(),
    pending: false,
    ...over,
  };
}

/** Waiting: a reading tomorrow, with a guest and a usual place. */
export const READING = ev(ANN, "读书会", AT + DAY + 8 * HOUR, {
  about: "带上一本书。\n读一段，聊一段。",
  place: "一楼客厅",
  review: "wait",
  everListed: false,
  going: new Map([[BEN, AT - DAY]]),
  scope: "polis",
});
/** Waiting, and over already. */
export const TEA = ev(BEN, "旧茶会", AT - 3 * DAY, { place: "咖啡馆", review: "wait", everListed: false });
/** Waiting, the day after next, by a guest, hosted with another. */
export const RUN = ev(GUEST, "夜跑", AT + 2 * DAY + 10 * HOUR, {
  place: "咖啡馆",
  review: "wait",
  everListed: false,
  hosts: [GUEST, WALK],
});
/** On the calendar: the curator's own, needing no review. */
export const DINNER = ev(ME, "晚餐", AT + 2 * DAY + 6 * HOUR, { place: "屋顶", tint: "teal" });
/** On the calendar: let in by the curator, its cover a file the city keeps. */
export const MARKET = ev(BEN, "市集", AT + 5 * DAY, {
  place: "广场",
  about: "带上要换的东西。",
  reviewBy: ME,
  reviewAt: AT - DAY,
  cover: "bafkreicover",
  coverType: "image/jpeg",
  going: new Map([
    [ANN, AT - 2 * DAY],
    [WALK, AT - DAY],
  ]),
});
/** On the calendar, called off by its host. */
export const PARTY = ev(ANN, "聚会", AT + 3 * DAY, { place: "屋顶", state: "cancelled", reviewBy: ME, reviewAt: AT - 2 * DAY });
/** On the calendar, under way now. */
export const OPEN = ev(ANN, "开放日", AT - HOUR, { end: AT + 3 * HOUR, place: "一楼客厅", reviewBy: ME, reviewAt: AT - 4 * DAY });
/** Over, this month and last. */
export const TALK = ev(ANN, "讲座", AT - 10 * DAY, { place: "https://meet.example/talk", reviewBy: ME, reviewAt: AT - 12 * DAY });
export const SHOP = ev(BEN, "工作坊", AT - 40 * DAY, { place: "咖啡馆", reviewBy: ME, reviewAt: AT - 41 * DAY });
/** Taken in from Social Layer by the curator. */
export const SOLA = ev(ME, "Demo day", AT + 4 * DAY, {
  image: "https://datastore.sola.day/demo.png",
  src: { from: "Social Layer", id: "101", url: "https://sola.day/event/detail/101", group: "zuzalu", host: "Vitalik", series: "" },
});
/** Sent back with a reason. */
export const JOG = ev(GUEST, "晨跑", AT + 6 * DAY, {
  review: "no",
  why: "和晚餐撞了",
  reviewBy: ME,
  reviewAt: AT - 2 * HOUR,
  everListed: false,
});
/** Taken off the calendar after it had been on it. */
export const SHOW = ev(BEN, "画展", AT + 7 * DAY, { place: "一楼客厅", review: "no", reviewBy: ME, reviewAt: AT - 3 * HOUR });
/** Taken off every app by the curator. */
export const GONE = ev(ANN, "删掉的", AT + 8 * DAY, { review: "wait", everListed: false, trash: { by: ME, at: AT - DAY } });
/** Kept by the city from V0.2 for a host who has not upgraded. */
export const ARCHIVED = ev(OLD_HOST, "旧版活动", AT + 9 * DAY, { place: "屋顶", archived: true });
/** Shown only to those with its link: not 策展's. */
export const SECRET = ev(BEN, "私下的", AT + DAY, { scope: "link" });

export const EVENTS: readonly CurateEvent[] = [
  READING,
  TEA,
  RUN,
  DINNER,
  MARKET,
  PARTY,
  OPEN,
  TALK,
  SHOP,
  SOLA,
  JOG,
  SHOW,
  GONE,
  ARCHIVED,
  SECRET,
];

/** What was signed with the office, newest first. */
export const LOG: readonly CurateLog[] = [
  { kind: "review", id: "r3", at: AT - 2 * HOUR, by: ME, ok: false, off: false, ev: JOG.id, title: JOG.title, why: "和晚餐撞了" },
  { kind: "review", id: "r2", at: AT - 3 * HOUR, by: ME, ok: false, off: true, ev: SHOW.id, title: SHOW.title, why: "" },
  { kind: "trash", id: "t1", at: AT - DAY, by: ME, on: true, ev: GONE.id, title: GONE.title },
  { kind: "review", id: "r1", at: AT - DAY, by: ANN, ok: true, off: false, ev: MARKET.id, title: MARKET.title, why: "" },
  { kind: "place", id: "p1", at: AT - 20 * DAY, by: ME, n: 2 },
];

/** A picture's id: the file the city keeps (by its CID), or the picture of an event brought in. */
export const coverOf = (e: CurateEvent): { cid: string; type: string } | { url: string } | null =>
  e.cover !== "" && e.coverType !== "" ? { cid: e.cover, type: e.coverType } : e.src !== null && e.image !== "" ? { url: e.image } : null;
