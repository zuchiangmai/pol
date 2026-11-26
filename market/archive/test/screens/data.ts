// The one set of made-up data 档案馆's screens are drawn with: each screen's
// HTML is kept in this folder. Times are UTC; the tests that draw these run
// with TZ=UTC, the clock stopped at NOW, and the source words (zh-Hans).
//
// The archive: the city's event 开幕夜 (an evening's talk) with one of each
// kind of material, an event with none yet, the person's own topic with a
// note in it, a picture of the person's in no event or topic, and what the
// city keeps from V0.2 of an author who has not upgraded. Who may do what to each is said here as well (MAY, MAY_CHAN), as
// the app works it out from the city's offices.

import type { ArcBlock, ArcChan, ArcComment, ArcConn, ArcEvent, ArcTape } from "../../src/model.ts";

export const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const CITY = { id: "did:zu:city", name: "测试城" } as const;
export const ME = "did:zu:mememememememememe";
export const ADA = "did:zu:adaadaadaadaadaada";
/** An author the city keeps from V0.2, who has not upgraded yet. */
export const OLD = `did:v02:${"7".repeat(64)}`;
export const RESIDENTS = [ME, ADA] as const;

/** Names the device knows; anyone else is called by the end of their DID. */
export const NAMES: Readonly<Record<string, string>> = { [ME]: "小明", [ADA]: "阿达" };
export const nameOf = (did: string): string => NAMES[did] ?? `…${did.slice(-6)}`;

// Channels and blocks are named by 64 hex digits, as their ids are.
export const EVENT = "1".repeat(64);
export const QUIET = "2".repeat(64);
export const TOPIC = "3".repeat(64);
export const TEXT = "a".repeat(64);
export const LINK = "b".repeat(64);
export const PHOTO = "c".repeat(64);
export const DOC = "d".repeat(64);
export const AUDIO = "e".repeat(64);
export const HIDDEN = "f".repeat(64);
export const NOTE = "0a".repeat(32);
export const KEPT = "0b".repeat(32);
export const MINUTES = "0c".repeat(32);
export const LOOSE = "0d".repeat(32);

const START = Date.UTC(2026, 10, 16, 11, 30);

const event = (id: string, ref: string, title: string, start: number, place: string): ArcEvent => ({
  id,
  ref,
  host: ADA,
  at: start - 10 * DAY,
  title,
  about: "",
  start,
  end: start + 2 * HOUR,
  tz: "Asia/Shanghai",
  place,
  review: "ok",
  state: "",
  polis: CITY.id,
  going: new Set(),
  here: new Set(),
});

export const EVENTS: readonly ArcEvent[] = [
  event(EVENT, `${ADA}~e1`, "城邦夜谈：身份怎么带走", START, "广场"),
  event(QUIET, `${ADA}~e2`, "读书会", START - 3 * DAY, "图书馆"),
];

const conn = (chan: string, block: string, by: string, at: number): ArcConn => ({ chan, block, by, at, own: true });

interface Shape {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly kind: ArcBlock["kind"];
  readonly title: string;
  readonly body?: string;
  /** The channel it is in; "" for none. */
  readonly in: string;
  readonly more?: Partial<ArcBlock>;
}

const block = ({ id, by, at, kind, title, body = "", in: chan, more = {} }: Shape): ArcBlock => ({
  id,
  ref: `${by}~${id.slice(0, 6)}`,
  by,
  at,
  kind,
  title,
  body,
  url: "",
  pic: "",
  picType: "",
  desc: "",
  site: "",
  w: 0,
  h: 0,
  ups: 0,
  done: false,
  take: "",
  dur: 0,
  from: [],
  // What was added to an event came from it: its record names the event.
  ...(chan === EVENT ? { event: EVENT } : {}),
  in: chan ? [conn(chan, id, by, at)] : [],
  state: "open",
  private: false,
  sharer: { by },
  pending: false,
  ...more,
});

export const BLOCKS: readonly ArcBlock[] = [
  block({
    id: TEXT,
    by: ME,
    at: NOW - 20 * HOUR,
    kind: "text",
    title: "会议笔记",
    body: "会议笔记\n第一段讲身份。\n第二段讲迁移。",
    in: EVENT,
    more: { pending: true },
  }),
  block({
    id: LINK,
    by: ADA,
    at: NOW - 30 * HOUR,
    kind: "link",
    title: "开幕回顾",
    body: "一段说明",
    in: EVENT,
    more: { url: "https://example.org/opening-night", site: "Example", desc: "那一晚的照片和讲稿" },
  }),
  block({
    id: PHOTO,
    by: ADA,
    at: NOW - 31 * HOUR,
    kind: "image",
    title: "合影",
    in: EVENT,
    more: { pic: "bafy-photo", picType: "image/jpeg", w: 4, h: 3 },
  }),
  block({
    id: DOC,
    by: ME,
    at: NOW - 32 * HOUR,
    kind: "file",
    title: "讲稿",
    in: EVENT,
    more: {
      pic: "bafy-cover",
      picType: "image/webp",
      pages: 12,
      files: [{ file: "bafy-doc", size: 2_400_000, type: "application/pdf", name: "slides.pdf" }],
    },
  }),
  block({
    id: AUDIO,
    by: ADA,
    at: NOW - 40 * HOUR,
    kind: "audio",
    title: "录音 · 城邦夜谈：身份怎么带走",
    in: EVENT,
    more: { take: `${ADA}~take1`, dur: 125_000 },
  }),
  block({
    id: HIDDEN,
    by: ADA,
    at: NOW - 41 * HOUR,
    kind: "text",
    title: "草稿",
    body: "草稿\n还没写完",
    in: EVENT,
    more: { state: "hide" },
  }),
  block({
    id: MINUTES,
    by: ME,
    at: NOW - 10 * HOUR,
    kind: "text",
    title: "纪要",
    body: "纪要\n一、身份可以带走。",
    in: EVENT,
    more: { from: [TEXT, LINK] },
  }),
  block({ id: NOTE, by: ME, at: NOW - 5 * DAY, kind: "text", title: "城史", body: "城史\n第一年。", in: TOPIC, more: { private: true } }),
  block({
    id: KEPT,
    by: OLD,
    at: NOW - 200 * DAY,
    kind: "link",
    title: "旧版的链接",
    in: TOPIC,
    more: { url: "https://example.org/old", archived: true },
  }),
  block({
    id: LOOSE,
    by: ME,
    at: NOW - 2 * HOUR,
    kind: "image",
    title: "白板",
    in: "",
    more: { pic: "bafy-board", picType: "image/jpeg", w: 3, h: 4 },
  }),
];

const inEvent = BLOCKS.filter((b) => b.in[0]?.chan === EVENT);

export const CHANS: readonly ArcChan[] = [
  {
    id: EVENT,
    ref: `${ADA}~e1`,
    kind: "event",
    by: ADA,
    at: START - 10 * DAY,
    updated: NOW - 10 * HOUR,
    title: "城邦夜谈：身份怎么带走",
    about: "",
    status: "event",
    city: CITY.id,
    list: inEvent.map((b) => conn(EVENT, b.id, b.by, b.at)),
    in: [],
    ev: EVENTS[0] as ArcEvent,
    pending: false,
  },
  {
    id: QUIET,
    ref: `${ADA}~e2`,
    kind: "event",
    by: ADA,
    at: START - 13 * DAY,
    updated: START - 13 * DAY,
    title: "读书会",
    about: "",
    status: "event",
    city: CITY.id,
    list: [],
    in: [],
    ev: EVENTS[1] as ArcEvent,
    pending: false,
  },
  {
    id: TOPIC,
    ref: `${ME}~t1`,
    kind: "channel",
    by: ME,
    at: NOW - 6 * DAY,
    updated: NOW - 5 * DAY,
    title: "城史",
    about: "这座城的大事",
    status: "open",
    city: CITY.id,
    list: BLOCKS.filter((b) => b.in[0]?.chan === TOPIC).map((b) => conn(TOPIC, b.id, b.by, b.at)),
    in: [],
    pending: false,
  },
];

export const COMMENTS: ReadonlyMap<string, readonly ArcComment[]> = new Map([
  [
    LINK,
    [
      { id: "c0", by: OLD, at: NOW - 100 * DAY, body: { text: "旧版的评论" }, pending: false, archived: true },
      { id: "c1", by: ADA, at: NOW - 3 * HOUR, body: { text: "拍得真好" }, pending: false },
      { id: "c2", by: ME, at: NOW - 10 * 60_000, body: { text: "补一张" }, pending: true },
    ],
  ],
]);

export const TAPE: ArcTape = {
  id: `${ADA}~take1`,
  by: ADA,
  event: `${ADA}~e1`,
  at: START,
  dur: 125_000,
  parts: [{ n: 0, file: "bafy-audio", size: 900_000, t0: 0, dur: 125_000, mime: "audio/webm", lv: "0123456789".repeat(13) }],
  marks: [30_000],
  segs: [
    { t: 1000, d: 3000, sp: "1", text: "大家好，今天讲身份。" },
    { t: 6000, d: 2000, sp: "", text: "先从迁移说起。" },
  ],
  names: new Map(),
  langs: new Map(),
  tr: "en",
  trText: [{ t: 6000, text: "Hello everyone, today is about identity." }],
};

/** What the person may do to each block: see it, comment, set its sharer, mark it so. */
export interface May {
  readonly see: boolean;
  readonly talk: boolean;
  readonly share: boolean;
  readonly open: boolean;
  readonly hide: boolean;
  readonly drop: boolean;
  readonly mine: boolean;
}
const own: May = { see: true, talk: true, share: true, open: true, hide: true, drop: true, mine: true };
const others: May = { see: true, talk: true, share: false, open: false, hide: false, drop: false, mine: false };
export const MAY: Readonly<Record<string, May>> = {
  [TEXT]: own,
  [LINK]: others,
  [PHOTO]: others,
  [DOC]: own,
  [AUDIO]: others,
  [HIDDEN]: { ...others, see: true },
  [MINUTES]: own,
  [NOTE]: own,
  [KEPT]: { ...others, talk: false },
  [LOOSE]: own,
};
/** Where the person may add, and where documents may go. */
export const MAY_CHAN: Readonly<Record<string, { readonly add: boolean; readonly file: boolean }>> = {
  [EVENT]: { add: true, file: true },
  [QUIET]: { add: true, file: true },
  [TOPIC]: { add: true, file: false },
};
