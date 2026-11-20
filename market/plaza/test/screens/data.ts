// The one set of made-up data 广场's screens are drawn with, before the view
// was rewritten (V0.2's wall, packages/ui/src/views/plaza) and after
// (src/client): each screen's HTML is kept in this folder, in the form
// html.ts says, and the rewritten page must draw the same. Times are UTC;
// the tests that draw these run with TZ=UTC, the source words (zh-Hans), and
// the clock at NOW.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Wednesday 18 November 2026, noon UTC. */
export const NOW = Date.UTC(2026, 10, 18, 12, 0);

export const ME = "did:zu:mememememememememe";

export const CITY = { id: "did:zu:city", name: "测试城", count: 12 } as const;

/** What a host pressed on an event; "" for nothing. */
export type State = "" | "live" | "ended" | "cancelled" | "removed";

export interface Ev {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly place: string;
  readonly state: State;
  readonly href: string;
}

export interface Mat {
  readonly id: string;
  readonly kind: "image" | "file" | "audio" | "link" | "text";
  readonly title: string;
  readonly body: string;
  readonly pic: string;
  readonly picType: string;
  readonly w: number;
  readonly h: number;
  readonly dur: number;
  readonly pages: number;
  readonly site: string;
  readonly url: string;
  readonly n: number;
  readonly at: number;
}

export interface Bnd extends Ev {
  readonly count: number;
  readonly mats: readonly Mat[];
  /** Whether it is presented. */
  readonly shown: boolean;
}

const ev = (key: string, title: string, start: number, more: Partial<Ev> = {}): Ev => ({
  id: `did:zu:host~${key}`,
  title,
  start,
  end: start + 2 * HOUR,
  tz: "",
  place: "",
  state: "",
  href: `/events/did:zu:host~${key}`,
  ...more,
});

const mat = (id: string, kind: Mat["kind"], title: string, more: Partial<Mat> = {}): Mat => ({
  id: `did:zu:res~${id}`,
  kind,
  title,
  body: "",
  pic: "",
  picType: "",
  w: 0,
  h: 0,
  dur: 0,
  pages: 0,
  site: "",
  url: "",
  n: 1,
  at: NOW - DAY,
  ...more,
});

/** The events on the city's calendar that had not ended at NOW, soonest first; the last is more than three weeks away. */
export const COMING: readonly Ev[] = [
  ev("now", "正在开", NOW - HOUR, { tz: "Asia/Shanghai", place: "屋顶" }),
  ev("tmr", "", NOW + DAY - 2 * HOUR, { tz: "UTC", place: "图书馆" }),
  ev("next", "下周的读书会", NOW + 7 * DAY),
  ev("far", "太远的", NOW + 30 * DAY, { place: "海边" }),
];

/** The events with material, latest start first: one going on, one with every kind of piece and more than fit, one quiet, one not presented. */
export const BANDS: readonly Bnd[] = [
  {
    ...ev("now", "正在开", NOW - HOUR, { tz: "Asia/Shanghai", place: "屋顶" }),
    count: 1,
    mats: [mat("p0", "image", "现场", { pic: "bafkreinow", picType: "image/jpeg", w: 1200, h: 800, at: NOW - 30 * 60_000 })],
    shown: true,
  },
  {
    ...ev("stars", "观星夜", NOW - DAY, { tz: "Asia/Shanghai", place: "天台", state: "ended" }),
    count: 30,
    mats: [
      mat("p1", "image", "合影", { pic: "bafkreistars", picType: "image/jpeg", w: 800, h: 600 }),
      mat("d1", "file", "介绍", { pic: "bafkreipage", picType: "image/webp", w: 640, h: 360, pages: 12 }),
      mat("d2", "file", "讲义", { at: NOW - DAY - HOUR }),
      mat("tape-t1", "audio", "录音 · 观星夜", { dur: 360_000 }),
      mat("l1", "link", "星图", { pic: "bafkreicard", picType: "image/png", w: 1200, h: 630, site: "例报", url: "https://example.org/n" }),
      mat("l2", "link", "星图合集", { pic: "bafkreicards", picType: "image/png", w: 1200, h: 630, url: "https://example.org/m", n: 2 }),
      mat("l3", "link", "坏天气", { url: "https://www.example.org/sky" }),
      mat("l4", "link", "报道", { site: "例报", url: "https://news.example.com/x", n: 3 }),
      mat("n1", "text", "观后感", { body: "第三章讲公地。草地属于所有人，也就没人照看。" }),
      mat("n2", "text", "", { body: "没有标题的笔记" }),
    ],
    shown: true,
  },
  {
    ...ev("books", "读书会", NOW - 3 * DAY),
    count: 1,
    mats: [mat("n3", "text", "读书笔记", { body: "第三章 讲公地。" })],
    shown: true,
  },
  {
    ...ev("off", "没呈现的", NOW - 5 * DAY, { tz: "UTC", place: "广场" }),
    count: 1,
    mats: [mat("p2", "image", "海报", { pic: "bafkreioff", picType: "image/png", w: 600, h: 900 })],
    shown: false,
  },
];

/** A picture's address on the page, as the test hands it out for a CID. */
export const fileUrl = (cid: string): string => `blob:${cid}`;

/** Widths the wall is drawn at: a desktop window, a phone, and not measured yet. */
export const WIDE = 1000;
export const PHONE = 390;
