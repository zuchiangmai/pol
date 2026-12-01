import type { LiveEvent, RoomReport, Thought, ViewDoc } from "../../src/model.ts";

const MIN = 60_000;
const HOUR = 3_600_000;

export const NOW = Date.UTC(2026, 11, 8, 12, 0);
export const CITY = { id: "did:zu:citycitycitycity", name: "测试城" } as const;
/** The person on this device: a resident. */
export const ME = "did:zu:mememememememememe";
export const HOST = "did:zu:hosthosthosthosthost";
export const ADA = "did:zu:adaadaadaadaadaada";
export const BOB = "did:zu:bobbobbobbobbobbobbo";
export const CAROL = "did:zu:carolcarolcarolcaro";
/** Checked in, never signed up: may read the room, not write in it. */
export const DAN = "did:zu:dandandandandandandan";
/** Not on the list of TALK until a screen lets her in (`newcomer`): then approved and checked in, she has neither written nor liked there. */
export const FAY = "did:zu:fayfayfayfayfayfayfay";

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
  hosts: [HOST],
  mods: [],
  going: 0,
  approved: 0,
  here: 0,
  amGoing: false,
  amApproved: false,
  amHere: false,
  canWrite: false,
  checkin: true,
  live: true,
  ...over,
});

/** Under way now, hosted by someone else; the person said they are coming, was let in, and is checked in. */
export const TALK = ev({
  id: `${HOST}~talk`,
  title: "圆桌：城的下一年",
  start: NOW - HOUR,
  end: NOW + HOUR,
  tz: "Asia/Bangkok",
  place: "大厅",
  going: 2,
  approved: 4,
  here: 7,
  amGoing: true,
  amApproved: true,
  amHere: true,
  canWrite: true,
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
  here: 2,
});
/** Not started, hosted by the person: the thoughts they write before it. */
export const SEEDED = ev({ id: `${ME}~seed`, title: "城的预算怎么定", start: NOW + 6 * HOUR, hosts: [ME] });

export const EVENTS: readonly LiveEvent[] = [TALK, MINE, LINKED, FAIR, PAST, SEEDED];

const thought = (
  e: LiveEvent,
  over: Partial<Thought> & Pick<Thought, "id" | "by" | "at" | "text">,
  likes: readonly string[] = [],
): Thought => ({
  likes: new Set(likes),
  ups: likes.length,
  state: "open",
  own: !e.hosts.includes(over.by),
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
});

const P1 = thought(PAST, { id: `${ADA}~p1ffffff`, by: ADA, at: NOW - 4 * HOUR, text: "早市可以改到周六" }, [BOB]);
const P2 = thought(PAST, { id: `${BOB}~p2gggggg`, by: BOB, at: NOW - 4 * HOUR + 10 * MIN, text: "摊位费要公开" }, [ADA, ME]);

const S1 = thought(SEEDED, { id: `${ME}~s1hhhhhh`, by: ME, at: NOW - 2 * HOUR, text: "预算先公开草案" });
const S2 = thought(SEEDED, { id: `${ME}~s2iiiiii`, by: ME, at: NOW - HOUR, text: "每一项都写清楚谁来花" });
const S3 = thought(SEEDED, { id: `${ADA}~s3jjjjjj`, by: ADA, at: NOW - 30 * MIN, text: "要留一笔应急的钱" });

/** Two replies in TALK's room: one to an open thought, one to the thought a host hid. */
export const REPLIES: readonly Thought[] = [
  thought(TALK, { id: `${CAROL}~r1mmmmmm`, by: CAROL, at: NOW - 20 * MIN, text: "提问留到最后，先走的人就问不上了", re: T2.id }),
  thought(TALK, { id: `${BOB}~r2nnnnnn`, by: BOB, at: NOW - 15 * MIN, text: "市集的事散会后再说吧", re: T5.id }),
];

/** Two thoughts that come into TALK's room after it was drawn. */
export const LATE: readonly Thought[] = [
  thought(TALK, { id: `${BOB}~l1kkkkkk`, by: BOB, at: NOW - 2 * MIN, text: "录音要征得讲者同意" }),
  thought(TALK, { id: `${CAROL}~l2llllll`, by: CAROL, at: NOW - MIN, text: "可以先放文字纪要" }),
];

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
  /** The live capability is off for every event: their rooms keep only what was said (false). */
  readonly off?: boolean;
  /** The room of PAST was sealed: kept by the city, or still only on this device (not sealed). */
  readonly sealed?: "kept" | "pending";
  /** The first reading from the city's host is under way (false). */
  readonly syncing?: boolean;
  /** TALK's room has REPLIES too (false). */
  readonly replies?: boolean;
  /** In TALK's room a host marked 后半场留给提问 a repeat of 先讲问题，再讲方案, and the person's own off the point (false). */
  readonly marked?: boolean;
  /** The tab 全场 opens on (its own: 动态). */
  readonly tab?: "flow" | "views";
  /** FAY is on this device, let in to TALK and checked in, and has neither written nor liked there yet (false). */
  readonly newcomer?: boolean;
}

/** One event's thoughts, hidden or not. */
export const thoughtsOf = (e: LiveEvent, shape: Shape = {}): readonly Thought[] =>
  shape.quiet
    ? []
    : [
        ...(SAYS.get(e.id) ?? []).map((x) =>
          !shape.marked
            ? x
            : x.id === T2.id
              ? { ...x, mark: "dup" as const, dupOf: T1.id }
              : x.id === T3.id
                ? { ...x, mark: "off" as const }
                : x,
        ),
        ...(shape.replies && e.id === TALK.id ? REPLIES : []),
      ];

/** The checked summary of the room; null when there is none. */
export function viewOf(e: LiveEvent, shape: Shape = {}): ViewDoc | null {
  if (shape.bare || shape.quiet) return null;
  return e.id === TALK.id ? TALK_VIEW : e.id === PAST.id ? PAST_VIEW : null;
}

const letIn = (e: LiveEvent, shape: Shape): LiveEvent => {
  const me = shape.me ?? (shape.newcomer ? FAY : ME);
  if (e.id === TALK.id && shape.newcomer) {
    return { ...e, approved: e.approved + 1, here: e.here + 1, amGoing: false, amApproved: true, amHere: true, canWrite: true };
  }
  if (me === ME) return e;
  return { ...e, amGoing: false, amApproved: false, amHere: me === HOST || me === DAN, canWrite: e.hosts.includes(me) };
};

/** The events of the city, by id. */
export const worldOf = (shape: Shape = {}): ReadonlyMap<string, LiveEvent> =>
  new Map(
    shape.none || shape.read === false ? [] : EVENTS.map((e) => [e.id, shape.off ? { ...letIn(e, shape), live: false } : letIn(e, shape)]),
  );

/** The sealed report of `e`'s room, as `shape` says; null when unsealed. */
export const reportOf = (e: LiveEvent, shape: Shape = {}): RoomReport | null =>
  shape.sealed && e.id === PAST.id
    ? {
        by: HOST,
        key: "past",
        title: "早市现场讨论",
        about: "摊位费公开，早市改到周六。",
        archivedAt: NOW - 2 * HOUR,
        pending: shape.sealed === "pending",
      }
    : null;
