// The one set of made-up data 现场's screens are drawn with, before the view
// was rewritten (V0.2's view, which came with pol) and after (src/client):
// each screen's HTML is kept in this folder (html.ts says in what form), as
// V0.2's view drew it, and the rewritten view draws the same. Times are UTC;
// the tests that draw these run with TZ=UTC, the clock at NOW and the source
// words (zh-Hans).
//
// The city's AI summary of the room, its state (busy, waiting thoughts) and
// the city's line when no summary is made are here so that every part of the
// page is held to what it drew.

import type { LiveEvent, LiveState, Thought, ViewDoc } from "@pol/app-kit/views/live";
import { place } from "../../src/place.ts";

const MIN = 60_000;
const HOUR = 3_600_000;

export const NOW = Date.UTC(2026, 10, 20, 12, 0);
export const CITY = { id: "did:zu:citycitycitycity", name: "测试城" } as const;
/** The person on this device: a resident. */
export const ME = "did:zu:mememememememememe";
export const HOST = "did:zu:hosthosthosthosthost";
export const ADA = "did:zu:adaadaadaadaadaada";
export const BOB = "did:zu:bobbobbobbobbobbobbo";
export const CAROL = "did:zu:carolcarolcarolcaro";

/** Names the device knows; anyone else is called by the end of their DID. */
export const NAMES: Readonly<Record<string, string>> = { [HOST]: "主办方", [ADA]: "阿达", [BOB]: "鲍勃", [ME]: "我" };
export const nameOf = (did: string): string => NAMES[did] ?? `…${did.slice(-6)}`;

const ev = (over: Partial<LiveEvent> & Pick<LiveEvent, "id" | "title" | "start">): LiveEvent => ({
  end: over.start + 2 * HOUR,
  tz: undefined,
  place: "",
  polis: CITY.id,
  scope: "public",
  review: "ok",
  state: "",
  stateAt: 0,
  hosts: [HOST],
  mods: [],
  agenda: [],
  steps: [],
  going: new Set(),
  here: new Set(),
  ...over,
});

/** Under way now, hosted by someone else; the person said they are coming. */
export const TALK = ev({
  id: `${HOST}~talk`,
  title: "圆桌：城的下一年",
  start: NOW - HOUR,
  end: NOW + HOUR,
  tz: "Asia/Bangkok",
  place: "大厅",
  going: new Set([ME, ADA]),
  here: new Set([ADA, BOB, CAROL, HOST, "did:zu:dandandandandandandan", "did:zu:eveeveeveeveeveeveev"]),
});
/** The person's own, an hour from now: for residents only. */
export const MINE = ev({ id: `${ME}~read`, title: "晚间读书会", start: NOW + HOUR, hosts: [ME], scope: "polis", place: "图书室" });
/** Started by its host, with the link only: the person is not coming. */
export const LINKED = ev({ id: `${ADA}~link`, title: "私下小聚", start: NOW - 30 * MIN, hosts: [ADA], scope: "link", state: "live" });
/** Two days from now: not yet on the list. */
export const FAIR = ev({ id: `${BOB}~fair`, title: "城市集市", start: NOW + 48 * HOUR, hosts: [BOB] });
/** Over: the recap, the archive. */
export const PAST = ev({
  id: `${HOST}~past`,
  title: "早市复盘",
  start: NOW - 5 * HOUR,
  end: NOW - 3 * HOUR,
  place: "广场",
  here: new Set([ADA, BOB]),
});
/** Not started, hosted by the person: the thoughts they write before it. */
export const SEEDED = ev({ id: `${ME}~seed`, title: "城的预算怎么定", start: NOW + 6 * HOUR, hosts: [ME] });

export const EVENTS: readonly LiveEvent[] = [TALK, MINE, LINKED, FAIR, PAST, SEEDED];

const thought = (
  e: LiveEvent,
  over: Partial<Thought> & Pick<Thought, "id" | "by" | "at" | "text">,
  likes: readonly string[] = [],
): Thought => ({
  named: true,
  likes: new Set(likes),
  ups: likes.length,
  state: "open",
  anon: !(e.hosts.includes(over.by) || e.mods.includes(over.by)),
  marked: false,
  muted: false,
  pending: false,
  ...over,
});

const T1 = thought(TALK, { id: `${ADA}~t1aaaaaa`, by: ADA, at: NOW - 50 * MIN, text: "先讲问题，再讲方案" }, [BOB, ME]);
const T2 = thought(TALK, { id: `${BOB}~t2bbbbbb`, by: BOB, at: NOW - 40 * MIN, text: "后半场留给提问" }, [ADA]);
const T3 = thought(TALK, { id: `${ME}~t3cccccc`, by: ME, at: NOW - 5 * MIN, text: "能不能把录音放进档案馆", pending: true });
const T4 = thought(TALK, { id: `${HOST}~t4dddddd`, by: HOST, at: NOW - 58 * MIN, text: "欢迎大家，先说说你最关心的事" }, [ADA, BOB, ME]);
const T5 = thought(TALK, {
  id: `${CAROL}~t5eeeeee`,
  by: CAROL,
  at: NOW - 30 * MIN,
  text: "周末二手市集，欢迎来摆摊",
  state: "hide",
  marked: true,
});

const P1 = thought(PAST, { id: `${ADA}~p1ffffff`, by: ADA, at: NOW - 4 * HOUR, text: "早市可以改到周六" }, [BOB]);
const P2 = thought(PAST, { id: `${BOB}~p2gggggg`, by: BOB, at: NOW - 4 * HOUR + 10 * MIN, text: "摊位费要公开" }, [ADA, ME]);

const S1 = thought(SEEDED, { id: `${ME}~s1hhhhhh`, by: ME, at: NOW - 2 * HOUR, text: "预算先公开草案" });
const S2 = thought(SEEDED, { id: `${ME}~s2iiiiii`, by: ME, at: NOW - HOUR, text: "每一项都写清楚谁来花" });
const S3 = thought(SEEDED, { id: `${ADA}~s3jjjjjj`, by: ADA, at: NOW - 30 * MIN, text: "要留一笔应急的钱" });

const tail = (id: string): string => id.slice(-8);

/** The room's summary, as a moderator's device signed it ten minutes ago. */
export const TALK_VIEW: ViewDoc = {
  t: NOW - 10 * MIN,
  n: 4,
  views: [
    { id: 0, name: "先定问题", say: "先把问题讲清楚，再谈方案", slot: 0, of: [tail(T1.id), tail(T4.id)] },
    { id: 1, name: "多留提问", say: "把时间留给现场提问", slot: 1, of: [tail(T2.id), tail(T3.id)] },
  ],
  agree: tail(T4.id),
};
export const PAST_VIEW: ViewDoc = {
  t: NOW - 3 * HOUR,
  n: 2,
  views: [{ id: 0, name: "公开透明", say: "早市的钱要说清楚", slot: 0, of: [tail(P2.id)] }],
  agree: tail(P2.id),
};

/** Each event's thoughts, by its id. */
export const SAYS: ReadonlyMap<string, readonly Thought[]> = new Map([
  [TALK.id, [T1, T2, T3, T4, T5]],
  [PAST.id, [P1, P2]],
  [SEEDED.id, [S1, S2, S3]],
]);

/** How a screen's data is shaped. */
export interface Shape {
  /** Who is on this device (ME). */
  readonly me?: string;
  /** Lives in the city (true). */
  readonly resident?: boolean;
  /** Holds the coordinator's office (false). */
  readonly coordinator?: boolean;
  /** The city's AI summarises the room here (true). */
  readonly ai?: boolean;
  /** What the city's AI last said ("idle"; "off" without the AI). */
  readonly heard?: "off" | "idle" | "busy";
  /** How many new thoughts wait to be summarised (0). */
  readonly pending?: number;
  /** No summary of any room (false). */
  readonly bare?: boolean;
  /** No thoughts anywhere (false). */
  readonly quiet?: boolean;
  /** The city's events have been read (true). */
  readonly read?: boolean;
  /** No event at all is in the city's calendar (false). */
  readonly none?: boolean;
}

/** One event's thoughts, as V0.2's fold gave them. */
export function stateOf(e: LiveEvent, shape: Shape = {}): LiveState {
  const says = shape.quiet ? [] : (SAYS.get(e.id) ?? []);
  return { says: new Map(says.map((x) => [x.id, x])) };
}

/** One event's thoughts, hidden or not. */
export const thoughtsOf = (e: LiveEvent, shape: Shape = {}): readonly Thought[] => (shape.quiet ? [] : (SAYS.get(e.id) ?? []));

/** The checked summary of the room; null when there is none. */
export function viewOf(e: LiveEvent, shape: Shape = {}): ViewDoc | null {
  if (shape.bare || shape.quiet) return null;
  return e.id === TALK.id ? TALK_VIEW : e.id === PAST.id ? PAST_VIEW : null;
}

/** Who sits where, from the likes, at once (the app's place.ts). */
export const placedOf = (e: LiveEvent, s: LiveState, shape: Shape = {}) =>
  place(
    [...s.says.values()].filter((x) => x.state === "open"),
    viewOf(e, shape),
    { here: e.here.size, me: shape.me ?? ME },
  );

/** The events of the city, by id. */
export const worldOf = (shape: Shape = {}): ReadonlyMap<string, LiveEvent> =>
  new Map(shape.none || shape.read === false ? [] : EVENTS.map((e) => [e.id, e]));
