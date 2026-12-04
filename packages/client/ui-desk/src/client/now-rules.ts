import type { Happening } from "@pol/app-kit/kinds";

/** One item the archive keeps, as 此刻 shows it: what it is called, when it was added, and its kind. */
export interface NowBlock {
  readonly id: string;
  readonly title: string;
  readonly at: number;
  readonly kind: string;
}

/** What 此刻 reads: the city's calendar, the archive's newest items, and the minute it is now. */
export interface NowFeed {
  readonly ready: boolean;
  readonly at: number;
  readonly happenings: readonly Happening[];
  readonly blocks: readonly NowBlock[];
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
}

/** An event the person hosts whose sign-ups wait for an answer. */
export interface NowApproval {
  readonly ref: string;
  readonly title: string;
  readonly start: number;
  readonly waiting: number;
  readonly going: number;
  readonly cap: number | undefined;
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
const RANK: Readonly<Record<Relation, number>> = { host: 0, going: 1, pending: 2, public: 3 };

function relationOf(h: Happening, me: string | undefined): Relation {
  if (me === undefined) return "public";
  if ((h.hosts ?? [h.host]).includes(me)) return "host";
  if (h.pending?.includes(me)) return "pending";
  if ((h.approved ?? h.joined).includes(me)) return "going";
  return "public";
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
    cap: h.body.cap !== undefined && h.body.cap > 0 ? h.body.cap : undefined,
  };
}

const shown = (h: Happening, relation: Relation): boolean =>
  h.standing === "on" && h.archived !== true && !(relation === "public" && h.body.scope === "link");

const byRelationThen =
  (key: (e: NowEvent) => number) =>
  (a: NowEvent, b: NowEvent): number =>
    RANK[a.relation] - RANK[b.relation] || key(a) - key(b);

/**
 * 此刻 for `me` at `now`. Happening: one event under way that lasts under a day (whole-day events and seasons hold no
 * hero), the person's own first, then the one ending soonest. Approvals: events the person hosts, not over, with
 * sign-ups waiting. Reviews: events waiting for a review, counted for a reviewer only. Next: events starting within a
 * week, the person's own first. Fresh: the archive's items of the last week, newest first.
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
    if (relation === "host" && end > now && (h.pending?.length ?? 0) > 0) {
      approvals.push({
        ref: h.ref,
        title: h.body.title,
        start,
        waiting: h.pending?.length ?? 0,
        going: (h.approved ?? h.joined).length,
        cap: h.body.cap !== undefined && h.body.cap > 0 ? h.body.cap : undefined,
      });
    }
    if (start <= now && now < end && h.body.allDay !== true && end - start < DAY) live.push(eventOf(h, relation));
    else if (start > now && start < now + AHEAD) next.push(eventOf(h, relation));
  }
  live.sort(byRelationThen((e) => e.end));
  next.sort(byRelationThen((e) => e.start));
  approvals.sort((a, b) => a.start - b.start);
  const fresh = feed.blocks.filter((b) => b.at <= now && b.at > now - FRESH).sort((a, b) => b.at - a.at);
  return { happening: live[0], approvals, reviews, next, fresh };
}

/** How far through an event `now` is, from 0 to 1. */
export const progressOf = (e: Pick<NowEvent, "start" | "end">, now: number): number =>
  e.end <= e.start ? 1 : Math.min(1, Math.max(0, (now - e.start) / (e.end - e.start)));

const field = (o: object, key: string): unknown => (key in o ? Reflect.get(o, key) : undefined);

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
    const kind = field(block, "kind");
    if (typeof id !== "string" || typeof title !== "string" || title.trim() === "" || typeof at !== "number") continue;
    if (field(block, "state") !== "open" || field(block, "private") === true || field(block, "waiting") === true) continue;
    out.push({ id, title, at, kind: typeof kind === "string" ? kind : "" });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 24);
}
