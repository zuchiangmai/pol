// The made-up data 录制's screens are drawn under (screens/*.html): a city,
// three events on its calendar and one past, the person's takes, and what
// the recorder holds while a take runs. The same for V0.2's view and for the
// page rewritten after DeepSeek Harness, so that the two can be held to the
// same HTML.

export const NOW = Date.UTC(2026, 10, 20, 12, 0);
export const CITY = "did:zu:city";
export const CITY_NAME = "测试城";
export const ME = "did:zu:me";
export const HOST = "did:zu:host";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** One step of an event's running order. */
export interface Step {
  readonly at: number;
  readonly title: string;
  readonly who: string;
}

/** An event, in the fields both pages read. */
export interface Ev {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly place: string;
  readonly tz: string | undefined;
  readonly host: string;
  readonly hosts: readonly string[];
  readonly crew: readonly string[];
  readonly mods: readonly string[];
  readonly agenda: readonly Step[];
  readonly state: "" | "live" | "ended" | "cancelled";
  readonly polis: string;
}

const event = (id: string, title: string, start: number, over: Partial<Ev> = {}): Ev => ({
  id,
  title,
  start,
  end: start + 2 * HOUR,
  place: "广场",
  tz: "UTC",
  host: HOST,
  hosts: [HOST],
  crew: [],
  mods: [],
  agenda: [],
  state: "",
  polis: CITY,
  ...over,
});

/** Under way for half an hour, on its second step. */
export const OPEN = event(`${HOST}~open`, "开幕夜", NOW - 30 * MIN, {
  agenda: [
    { at: NOW - 30 * MIN, title: "开场", who: "主持人" },
    { at: NOW - 10 * MIN, title: "圆桌：城邦与网络", who: "安娜" },
    { at: NOW + 20 * MIN, title: "自由交流", who: "" },
  ],
});
/** Tomorrow, with no place. */
export const CLOSE = event(`${HOST}~close`, "闭幕", NOW + DAY, { place: "" });
/** In three hours, hosted by the person. */
export const TALK = event(`${ME}~talk`, "读书会", NOW + 3 * HOUR, { host: ME, hosts: [ME], place: "图书馆" });
/** In two days; the person records it. */
export const NIGHT = event(`${HOST}~night`, "夜谈", NOW + 2 * DAY, { place: "屋顶", crew: [ME] });
/** Last week's: only the takes point at it. */
export const WEEK = event(`${HOST}~week`, "周会", NOW - 7 * DAY);

export const EVENTS: readonly Ev[] = [OPEN, CLOSE, TALK, NIGHT, WEEK];

/** A take as the list of what the person recorded shows it. */
export interface Take {
  readonly id: string;
  readonly event: string;
  readonly at: number;
  readonly dur: number;
  readonly left: number;
  readonly block: string;
  readonly pending: boolean;
  readonly sent: number;
}

export const TAKES: readonly Take[] = [
  // Two files have not reached the city.
  { id: `${ME}~t1`, event: WEEK.id, at: NOW - 7 * DAY + 10 * MIN, dur: 125_000, left: 2, block: "", pending: false, sent: 0 },
  // Ended and put into the archive.
  {
    id: `${ME}~t2`,
    event: WEEK.id,
    at: NOW - 7 * DAY,
    dur: 3_725_000,
    left: 0,
    block: `${ME}~tape-t2`,
    pending: false,
    sent: 3_725_000,
  },
  // Of an event no longer on the calendar; every file there.
  { id: `${ME}~t3`, event: `${HOST}~gone`, at: NOW - 9 * DAY, dur: 59_000, left: 0, block: "", pending: false, sent: 59_000 },
];

/** One sentence of a transcript. */
export interface Seg {
  readonly t: number;
  readonly d: number;
  readonly sp: string;
  readonly text: string;
}

export const SEGS: readonly Seg[] = [
  { t: 1_000, d: 4_000, sp: "1-1", text: "大家晚上好，欢迎来到开幕夜。" },
  { t: 6_000, d: 3_000, sp: "1-2", text: "先请安娜讲讲城邦和网络。" },
  { t: 310_000, d: 5_000, sp: "2-1", text: "谢谢。我们从一个问题开始。" },
  { t: 316_000, d: 2_000, sp: "", text: "没人知道是谁说的这一句。" },
];

/** What the recorder holds while a take runs. */
export interface Rec {
  readonly e: Ev;
  readonly take: string;
  readonly started: number;
  readonly marks: number;
  /** How much of the take, in milliseconds, is in files the city's host holds. */
  readonly sent: number;
  readonly shown: readonly Seg[];
  readonly levels: readonly number[];
  readonly stt: "" | "on" | "retry" | "failed";
  readonly why: string;
  readonly closing: boolean;
  readonly photos: readonly string[];
}

export const TAKE = `${ME}~t9`;

/** A take of 开幕夜 an hour and a bit in, with nothing transcribed. */
export const REC: Rec = {
  e: OPEN,
  take: TAKE,
  started: NOW - 3_725_000,
  marks: 0,
  sent: 0,
  shown: [],
  levels: [],
  stt: "",
  why: "",
  closing: false,
  photos: [],
};

/** The level of the last 48 readings: rising, then falling. */
export const LEVELS: readonly number[] = Array.from({ length: 48 }, (_, i) => Math.round(Math.abs(Math.sin(i / 5)) * 100) / 100);

/** Two photos, as the page shows a picture made small (a data: address). */
export const PHOTOS: readonly string[] = ["data:image/jpeg;base64,AAAA", "data:image/jpeg;base64,BBBB"];
