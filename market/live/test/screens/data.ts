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

const T1 = thought(TALK, { id: `${ADA}~t1aaaaaa`, by: ADA, at: NOW - 50 * MIN, text: "先讲问题，再讲方案", anon: true }, [BOB, ME]);
const T2 = thought(TALK, { id: `${BOB}~t2bbbbbb`, by: BOB, at: NOW - 40 * MIN, text: "后半场留给提问", anon: false }, [ADA]);
const T3 = thought(TALK, { id: `${ME}~t3cccccc`, by: ME, at: NOW - 5 * MIN, text: "能不能把录音放进档案馆", pending: true });
const T4 = thought(TALK, { id: `${HOST}~t4dddddd`, by: HOST, at: NOW - 58 * MIN, text: "欢迎大家，先说说你最关心的事" }, [ADA, BOB, ME]);
const T5 = thought(TALK, {
  id: `${CAROL}~t5eeeeee`,
  by: CAROL,
  at: NOW - 30 * MIN,
  text: "周末二手市集，欢迎来摆摊",
  state: "hide",
  anon: true,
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
/** What the device calls `did`. */
export const nameOf = (did: string): string => NAMES[did] ?? RICH_NAMES[did] ?? `…${did.slice(-6)}`;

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

const who = (key: string): string => `did:zu:${key.repeat(8).slice(0, 20)}`;
const LIN = who("lin");
const CHEN = who("chen");
const SHU = who("shu");
const AN = who("an");
const YI = who("yi");
const YOU = who("you");
const HE = who("he");
const KIKI = who("kiki");
const FENG = who("feng");
const TU = who("tu");
const ZHOU = who("zhou");
const SHI = who("shi");
const CHUAN = who("chuan");
const MI = who("mi");
const DOU = who("dou");

const RICH_NAMES: Readonly<Record<string, string>> = {
  [LIN]: "林溪",
  [CHEN]: "老陈",
  [SHU]: "大树",
  [AN]: "安安",
  [YI]: "一一",
  [YOU]: "青柚",
  [HE]: "小禾",
  [KIKI]: "Kiki",
  [FENG]: "南风",
  [TU]: "阿土",
  [ZHOU]: "周末",
  [SHI]: "石头",
  [CHUAN]: "晴川",
  [MI]: "米粒",
  [DOU]: "豆豆",
};

const rich = (by: string, key: string, min: number, text: string, likes: readonly string[] = [], re?: Thought): Thought =>
  thought(TALK, { id: `${by}~${key.repeat(8).slice(0, 8)}`, by, at: NOW - min * MIN, text, ...(re ? { re: re.id } : {}) }, likes);

const R0 = rich(HOST, "h", 59, "今天想听听大家：明年城里最想先做成哪一件事？");
const A1 = rich(LIN, "a1", 56, "图书室那间每周三晚上都空着，能不能先租下来试三个月？", [CHEN, SHU, AN, YI, YOU, BOB, ZHOU]);
const A2 = rich(CHEN, "a2", 54, "没有固定的地方，每次光找场地就花掉一半精力。", [LIN, SHU, AN, YI, YOU]);
const A3 = rich(SHU, "a3", 50, "场地定了，海报上的地址就不用每次都改了。", [LIN, CHEN, AN]);
const A4 = rich(AN, "a4", 47, "可以先和社区中心谈个长期价，比自己租便宜。", [LIN, YI]);
const A5 = rich(YI, "a5", 44, "地方固定下来，也方便放共享的书和工具。", [CHEN, YOU]);
const B1 = rich(HE, "b1", 55, "大会上总是那几个人在说，小组里每个人都能开口。", [ME, KIKI, FENG, TU, BOB, MI, LIN, ADA]);
const B2 = rich(ME, "b2", 49, "按兴趣分成四五个小组，每组自己定见面时间。", [HE, KIKI, FENG, TU]);
const B3 = rich(KIKI, "b3", 43, "小组多了也要有人串起来，每组派一位联络人就好。", [HE, ME, FENG]);
const B4 = rich(FENG, "b4", 40, "场地重要，不过先有小组，人多了自然知道要多大的地方。", [TU], A1);
const C1 = rich(ZHOU, "c1", 52, "去年的会费花在哪了，我到现在也不太清楚。", [SHI, CHUAN, ADA, DOU, AN, YI]);
const C2 = rich(SHI, "c2", 46, "每月贴一张简单的账单就好，不用很复杂。", [ZHOU, CHUAN, HE, KIKI]);
const C3 = rich(CHUAN, "c3", 38, "账目清楚了，大家才更愿意多出一份力。", [], C1);
const D1 = rich(MI, "d1", 48, "我上个月才来，第一次来真不知道该找谁说话。", [DOU, LIN, SHU, FENG, CHEN]);
const D2 = rich(DOU, "d2", 42, "办个新人茶话会吧，老成员轮流来接待。", [MI, TU, YOU]);
const L1 = rich(YOU, "l1", 36, "要不要试试和隔壁城合办一次市集？", [MI]);
const O1 = rich(BOB, "o1", 34, "请问今天的茶点是谁准备的？太好吃了", [KIKI, DOU]);
const O2 = rich(ADA, "o2", 30, "后排有点听不清，麦克风能再大声一点吗？", [SHI]);
const E1 = rich(TU, "e1", 45, "不管先做哪件，希望明年的活动都能提前一个月公布。", [LIN, CHEN, SHU, AN, YI, HE, ME, KIKI, ZHOU, MI, BOB]);

const RICH: readonly Thought[] = [R0, A1, A2, A3, A4, A5, B1, B2, B3, B4, C1, C2, C3, D1, D2, L1, O1, O2, E1];
const RICH_ONE: readonly Thought[] = [R0, A1, A2, A3, A4, A5, O1];

const tails = (...says: readonly Thought[]): string[] => says.map((x) => tail(x.id));

const RICH_VIEW: ViewDoc = {
  t: NOW - 24 * MIN,
  n: RICH.length,
  views: [
    { id: 0, name: "先把场地定下来", say: "有个固定的地方，其他活动才排得开。", slot: 0, of: tails(R0, A1, A2, A3, A4, A5) },
    { id: 1, name: "多办小组，少开大会", say: "小组里每个人都能开口，比大会有用。", slot: 1, of: tails(B1, B2, B3, B4) },
    { id: 2, name: "账目先摊开", say: "钱花在哪里说清楚，大家才愿意出力。", slot: 2, of: tails(C1, C2, C3) },
    { id: 3, name: "照顾好新来的人", say: "新来的人不知道该找谁，先把这件事接住。", slot: 3, of: tails(D1, D2) },
  ],
  agree: tail(E1.id),
  loose: tails(L1),
  off: tails(O1, O2),
};
const RICH_ONE_VIEW: ViewDoc = {
  t: NOW - 40 * MIN,
  n: RICH_ONE.length,
  views: [{ id: 0, name: "先把场地定下来", say: "有个固定的地方，其他活动才排得开。", slot: 0, of: tails(R0, A1, A2, A3, A4, A5) }],
  agree: "",
  loose: [],
  off: tails(O1),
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
  /** The city's blind-signature anonymous Live service is enabled here (true). */
  readonly anon?: boolean;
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
  /**
   * TALK's room is a fuller one: eighteen people in four views, replies across them, a thought that fits no view,
   * questions set aside, and what all agree on ("all"); or everyone with a stance in one view ("one").
   */
  readonly rich?: "all" | "one";
  /** FAY is on this device, let in to TALK and checked in, and has neither written nor liked there yet (false). */
  readonly newcomer?: boolean;
}

/** One event's thoughts, hidden or not. */
export const thoughtsOf = (e: LiveEvent, shape: Shape = {}): readonly Thought[] =>
  shape.quiet
    ? []
    : shape.rich && e.id === TALK.id
      ? shape.rich === "one"
        ? RICH_ONE
        : RICH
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
  if (shape.rich && e.id === TALK.id) return shape.rich === "one" ? RICH_ONE_VIEW : RICH_VIEW;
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
