import { fileCid, type Happening } from "@pol/app-kit/kinds";

/** A picture 此刻 draws: a file the city keeps, by its CID and media type, or the address of one taken in from elsewhere. */
export type NowPicture = { readonly cid: string; readonly type: string } | { readonly url: string };

/** One item the archive keeps, as 此刻 shows it: what it is called, who added it and when, its kind and its picture. */
export interface NowBlock {
  readonly id: string;
  readonly title: string;
  readonly by: string;
  readonly at: number;
  readonly kind: string;
  readonly picture: NowPicture | undefined;
}

/** A notice on the city's bulletin board: its words and when it was put up. */
export interface NowNotice {
  readonly id: string;
  readonly text: string;
  readonly at: number;
}

/** What 此刻 reads: the city's calendar, the archive's newest items, the board's newest notices, and the minute it is now. */
export interface NowFeed {
  readonly ready: boolean;
  readonly at: number;
  readonly happenings: readonly Happening[];
  readonly blocks: readonly NowBlock[];
  readonly notices: readonly NowNotice[];
}

/** What the person is to an event: a host of it, going, waiting for a host's answer, or nobody in particular. */
export type Relation = "host" | "going" | "pending" | "public";

/** One event as 此刻 draws it. `going` counts the approved when the event asks for approval, everyone who joined otherwise. */
export interface NowEvent {
  readonly ref: string;
  readonly title: string;
  readonly place: string;
  readonly start: number;
  readonly end: number;
  readonly relation: Relation;
  readonly going: number;
  readonly seen: number;
  readonly cap: number | undefined;
  readonly cover: NowPicture | undefined;
}

/** An event the person hosts whose sign-ups wait for an answer: how many wait, and the first few of them. */
export interface NowApproval {
  readonly ref: string;
  readonly title: string;
  readonly start: number;
  readonly waiting: number;
  readonly people: readonly string[];
  readonly going: number;
  readonly cap: number | undefined;
}

/** The seats of an event with a cap: taken by the approved, the free ones, and how many waiting would not fit. */
export interface NowSeats {
  readonly going: number;
  readonly waiting: number;
  readonly free: number;
  readonly over: number;
}

interface NowView {
  readonly happening: NowEvent | undefined;
  readonly approvals: readonly NowApproval[];
  readonly reviews: number;
  readonly next: readonly NowEvent[];
  readonly fresh: readonly NowBlock[];
}

const DAY = 86_400_000;
const AHEAD = 7 * DAY;
const FRESH = 7 * DAY;
const FACES = 3;
const RANK: Readonly<Record<Relation, number>> = { host: 0, going: 1, pending: 2, public: 3 };

function relationOf(h: Happening, me: string | undefined): Relation {
  if (me === undefined) return "public";
  if ((h.hosts ?? [h.host]).includes(me)) return "host";
  if (h.pending?.includes(me)) return "pending";
  if ((h.approved ?? h.joined).includes(me)) return "going";
  return "public";
}

const capOf = (h: Happening): number | undefined => (h.body.cap !== undefined && h.body.cap > 0 ? h.body.cap : undefined);

function coverOf(h: Happening): NowPicture | undefined {
  const { coverFile, src, image } = h.body;
  if (coverFile) return { cid: fileCid(coverFile), type: coverFile.mime };
  return src !== undefined && image !== undefined && image !== "" ? { url: image } : undefined;
}

function eventOf(h: Happening, relation: Relation): NowEvent {
  return {
    ref: h.ref,
    title: h.body.title,
    place: h.body.place,
    start: h.body.start,
    end: h.body.end,
    relation,
    going: (h.approved ?? h.joined).length,
    seen: h.seen.length,
    cap: capOf(h),
    cover: coverOf(h),
  };
}

const shown = (h: Happening, relation: Relation): boolean =>
  h.standing === "on" && h.archived !== true && !(relation === "public" && h.body.scope === "link");

const byRelationThen =
  (key: (e: NowEvent) => number) =>
  (a: NowEvent, b: NowEvent): number =>
    RANK[a.relation] - RANK[b.relation] || key(a) - key(b);

/**
 * 此刻 for `me` at `now`; each event shows in one place only. Happening: one event under way that lasts under a day
 * (whole-day events and seasons hold no hero), the person's own first, then the one ending soonest. Approvals: events
 * the person hosts, not under way and not over, with sign-ups waiting. Reviews: events waiting for a review, counted for
 * a reviewer only. Next: the other events starting within a week, the person's own first. Fresh: the archive's items of
 * the last week, newest first.
 */
export function nowOf(feed: NowFeed, me: string | undefined, reviewer: boolean): NowView {
  const now = feed.at;
  const live: NowEvent[] = [];
  const next: NowEvent[] = [];
  const approvals: NowApproval[] = [];
  let reviews = 0;
  for (const h of feed.happenings) {
    const { start, end } = h.body;
    if (reviewer && h.standing === "pending" && end > now) reviews++;
    const relation = relationOf(h, me);
    if (!shown(h, relation)) continue;
    const pending = h.pending ?? [];
    if (start <= now && now < end && h.body.allDay !== true && end - start < DAY) live.push(eventOf(h, relation));
    else if (relation === "host" && end > now && pending.length > 0) {
      approvals.push({
        ref: h.ref,
        title: h.body.title,
        start,
        waiting: pending.length,
        people: pending.slice(0, FACES),
        going: (h.approved ?? h.joined).length,
        cap: capOf(h),
      });
    } else if (start > now && start < now + AHEAD) next.push(eventOf(h, relation));
  }
  live.sort(byRelationThen((e) => e.end));
  next.sort(byRelationThen((e) => e.start));
  approvals.sort((a, b) => a.start - b.start);
  const fresh = feed.blocks.filter((b) => b.at <= now && b.at > now - FRESH).sort((a, b) => b.at - a.at);
  return { happening: live[0], approvals, reviews, next, fresh };
}

/** The seats of an event with `cap` of them: the approved hold theirs, the waiting hold none until a host lets them in. */
export function seatsOf(going: number, waiting: number, cap: number): NowSeats {
  const free = Math.max(0, cap - going);
  return { going, waiting: Math.min(waiting, free), free, over: Math.max(0, waiting - free) };
}

/** How far through an event `now` is, from 0 to 1. */
export const progressOf = (e: Pick<NowEvent, "start" | "end">, now: number): number =>
  e.end <= e.start ? 1 : Math.min(1, Math.max(0, (now - e.start) / (e.end - e.start)));

const field = (o: object, key: string): unknown => (key in o ? Reflect.get(o, key) : undefined);
const text = (o: object, key: string): string => {
  const v = field(o, key);
  return typeof v === "string" ? v : "";
};

/**
 * The archive's items 此刻 may show, from what `domain.archive` holds (its `archive` source's snapshot): open, public,
 * taken in, with a title. Anything not shaped like the archive gives none.
 */
export function blocksOf(archive: unknown): NowBlock[] {
  if (archive === null || typeof archive !== "object") return [];
  const blocks = field(archive, "blocks");
  if (!(blocks instanceof Map)) return [];
  const out: NowBlock[] = [];
  for (const block of blocks.values()) {
    if (block === null || typeof block !== "object") continue;
    const id = field(block, "id");
    const title = field(block, "title");
    const at = field(block, "at");
    if (typeof id !== "string" || typeof title !== "string" || title.trim() === "" || typeof at !== "number") continue;
    if (field(block, "state") !== "open" || field(block, "private") === true || field(block, "waiting") === true) continue;
    const pic = text(block, "pic");
    const type = text(block, "picType");
    out.push({
      id,
      title,
      by: text(block, "by"),
      at,
      kind: text(block, "kind"),
      picture: pic !== "" && type.startsWith("image/") ? { cid: pic, type } : undefined,
    });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 24);
}

const NOTICES = 3;

/**
 * The bulletin board's newest notices with words, at most three, from what `model.bulletin` shows (its `board`
 * source's snapshot, newest first). A board with no notices, or anything not shaped like one, gives none.
 */
export function noticesOf(board: unknown): NowNotice[] {
  if (board === null || typeof board !== "object") return [];
  const notices = field(board, "notices");
  if (!Array.isArray(notices)) return [];
  const out: NowNotice[] = [];
  for (const notice of notices) {
    if (out.length === NOTICES) break;
    if (notice === null || typeof notice !== "object") continue;
    const id = field(notice, "id");
    const at = field(notice, "at");
    const body = field(notice, "body");
    const words = body !== null && typeof body === "object" ? text(body, "text").trim() : "";
    if (typeof id === "string" && typeof at === "number" && words !== "") out.push({ id, text: words, at });
  }
  return out;
}

/** Whether two lists of notices say the same: the same notices, in the same order, with the same words. */
export const sameNotices = (a: readonly NowNotice[], b: readonly NowNotice[]): boolean =>
  a.length === b.length && a.every((n, i) => n.id === b[i]?.id && n.text === b[i]?.text);
