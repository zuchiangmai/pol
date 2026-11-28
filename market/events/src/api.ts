// 活动's model (model.ts EventsModel): every event the device knows of,
// folded as V0.2's views read them (fold.ts), with the city, this device's
// choices for the page and what the person has seen, as one source; and the
// record actions of V0.2's index.js. Read from the records on this device and
// kept in memory, so the page never waits. The compartment has no clock,
// timer or network: time is ctx.clock's.
//
// It reads when the app comes up, and again whenever records change here.
// Only the first reading may ask the city's host for the city's chain, and
// only when the device has none yet (ctx.city.refresh); a reading again reads
// this device alone (ctx.city.settled): bringing it in line with the host is
// the sync service's work. An event that did not change keeps its object, and
// a part of the snapshot that did not change keeps its reference, so a
// component that picks it is not drawn again.
//
// Pictures are kept with ctx.files: the page makes a picked picture small and
// hands its bytes; the app keeps them on this device at once and writes the
// file's reference into the event (coverFile), so the file reaches the city
// with the record. Link cards, place suggestions and taking in a Social Layer
// group's events are the city's services (svc.link, svc.geo, svc.sola); each
// is optional: when the city does not run one, the method rejects in words
// the page shows.
//
// A door ticket (app-kit/ticket.ts) is signed by the person's key on the spot and
// travels only in its QR; the host's device reads it, and checking someone in with
// it writes ev/seen `how: "scan"`. The ticket is checked again in checkIn, from
// its signed header: the page hands back what readTicket gave, but the decision
// is made where the record is written.
//
// Who may do what is judged in each action, as V0.2's rules say (EVENTS.md):
// anyone with an identity makes an event and signs up; a host edits, starts,
// ends, cancels, lets people in and checks them in; the first host or a
// curator or coordinator sets the host list; a curator or coordinator reviews.

import {
  type AppContext,
  Marks as ArchiveMarks,
  cell,
  Decisions,
  defineTable,
  derive,
  Edits,
  type EventBody,
  type EventSource,
  EventsTable,
  FileMaterials,
  type FileRef,
  fileCid,
  type Guest,
  Hidden,
  HostLists,
  hostAt,
  isAccountHost,
  isStandIn,
  Joins,
  newKey,
  type PAGE_SERVICES,
  Reviews,
  ref,
  refusal,
  reviewersOf,
  Seen,
  SelfCheckins,
  s,
  spaceConflict,
  type Tile,
  localReady as unitReady,
} from "@pol/app-kit";
import { checkTicket, mintTicket, readTicketCode, TICKET_CODE, type TicketWhy, verifyTicket } from "@pol/app-kit/ticket";
import { base64urlEncode, encode, type Header } from "@pol/zu";
import { endOf, type Folded } from "./fold.ts";
import { notYet } from "./later.ts";
import {
  type CheckHow,
  CREW_MAX,
  type Ev,
  type EvCity,
  type EventsModel,
  type EventsSnap,
  type EvFields,
  GUESTS_MAX,
  MODS_MAX,
  type Seen as SeenMarks,
  TITLE_MAX,
  WHY_MAX,
} from "./model.ts";
import { eventsUnit } from "./units.ts";

/** The city's services 活动 can do without: link cards, place suggestions, Social Layer. */
export const OPTIONAL = ["svc.link", "svc.geo", "svc.sola"] as const;
export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "pod" | "data" | "files" | "keys", (typeof OPTIONAL)[number]>;

/** Where this device keeps the page's choices and what the person has seen (`ctx.pod` device tables). */
export const PREF = "events/pref";
export const MARKS = "events/marks";

const PrefTable = defineTable({
  type: PREF,
  reach: "device",
  schema: s.record(s.string()),
});

const MarksTable = defineTable({
  type: MARKS,
  reach: "device",
  schema: s.object({
    since: s.int(),
    ids: s.record(s.string()),
  }),
});

const HOUR = 3_600_000;
const LIVE_GRACE = 12 * HOUR;
const DEFAULT_PREF: Readonly<Record<string, string>> = { when: "up", view: "list", f: "all" };
/** The source name of events taken in from Social Layer (V0.2's FROM). */
const SOLA = "Social Layer";
/** The languages the city's geo service names places in; otherwise each place's own. */
const GEO_LANGS = new Set(["en", "de", "fr"]);
/** Why a host's or a reviewer's action refuses an event the city keeps from V0.2 (signing up is open, zumind 0165). */
export const ARCHIVED = "这场活动来自旧版，发起人还没有升级，暂时不能在这里报名或管理。";
/** What a service the city does not run is called in the words the view shows. */
const NOT_RUN = { link: "本城尚未启用链接卡片", geo: "本城尚未启用地点提示", sola: "本城尚未启用 Social Layer" } as const;

/** Where an event is now (V0.2's phase, without the run sheet's steps). */
export function phase(e: Ev, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (e.state === "live") return now > Math.max(endOf(e), e.stateAt) + LIVE_GRACE ? "past" : "live";
  if (now > endOf(e)) return "past";
  return now >= e.start ? "due" : "upcoming";
}
export const over = (e: Ev, now: number): boolean => {
  const p = phase(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > endOf(e));
};

const clip = (text: string, max: number): string => [...text].slice(0, max).join("");

const cleanTags = (list: readonly string[]): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const tag = clip(x.trim(), 20).trim();
    if (tag === "" || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length === 3) break;
  }
  return out;
};

const people = (list: readonly string[], max: number): string[] => [...new Set(list.filter((x) => x !== ""))].slice(0, max);

const cleanHostEntries = (list: readonly string[]): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const trimmed = raw.trim();
    if (trimmed === "" || isStandIn(trimmed)) continue;
    const entry = isAccountHost(trimmed) ? clip(trimmed, 512) : clip(trimmed, 80);
    const key = isAccountHost(entry) ? entry : entry.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length === 100) break;
  }
  return out;
};

/**
 * The record body for these fields over `base` (the event as it is now, or nothing for a new one). `file` is the
 * picture `fields.cover` names, when it is a file pol keeps: it is written as the cover file; another id is V0.2's.
 */
export function bodyFor(fields: EvFields, base: EventBody | undefined, now: number, file?: FileRef): EventBody {
  const start = fields.start ?? base?.start ?? now;
  const title = clip((fields.title ?? base?.title ?? "").trim(), TITLE_MAX);
  if (title === "") throw new Error("请先填写活动名称");
  const end =
    fields.end === undefined
      ? base?.end !== undefined && base.end > start
        ? base.end
        : start + 3 * HOUR
      : (fields.end ?? start + 3 * HOUR);
  if (!(end > start)) throw new Error("结束时间须晚于开始时间");
  const out: { -readonly [K in keyof EventBody]: EventBody[K] } = {
    ...(base ?? {}),
    title,
    start,
    end,
    place: clip((fields.place ?? base?.place ?? "").trim(), 120),
    about: clip(fields.about ?? base?.about ?? "", 4000),
  };
  if (fields.tz !== undefined) out.tz = clip(fields.tz, 64);
  if (fields.link !== undefined) {
    const v = clip(fields.link.trim(), 500);
    if (v === "") delete out.link;
    else out.link = v;
  }
  if (fields.allDay !== undefined) {
    if (fields.allDay) out.allDay = true;
    else delete out.allDay;
  }
  if (fields.live !== undefined) {
    if (fields.live) out.live = true;
    else delete out.live;
  }
  if (fields.series !== undefined) {
    const v = clip(fields.series.trim(), 120);
    if (v === "") delete out.series;
    else out.series = v;
  }
  if (fields.space !== undefined) {
    if (fields.space === "") delete out.space;
    else out.space = clip(fields.space, 200);
  }
  if (fields.scope !== undefined) out.scope = fields.scope;
  if (fields.agenda !== undefined) {
    out.agenda = fields.agenda.slice(0, 50).map((a) => ({
      at: a.at,
      title: clip(a.title, 120),
      who: clip(a.who, 80),
      ...(a.by === undefined ? {} : { by: a.by }),
      ...(a.use === undefined ? {} : { use: a.use }),
    }));
  }
  if (fields.cover !== undefined) {
    delete out.cover;
    delete out.coverFile;
    if (file) out.coverFile = file;
    else if (fields.cover !== "") out.cover = fields.cover;
  }
  for (const key of ["tint", "motif", "medal"] as const) {
    const value = fields[key];
    if (value !== undefined) {
      if (value === "") delete out[key];
      else out[key] = value;
    }
  }
  if (fields.medal === "") delete out.frame;
  else if (fields.frame !== undefined) out.frame = fields.frame === "badge" ? "badge" : "stamp";
  if (fields.crew !== undefined) out.crew = people(fields.crew, CREW_MAX);
  if (fields.mods !== undefined) out.mods = people(fields.mods, MODS_MAX);
  if (fields.guests !== undefined) {
    const had = new Map((base?.guests ?? []).map((g) => [g.who, g.at]));
    out.guests = people(fields.guests, GUESTS_MAX).map((who): Guest => ({ who, at: had.get(who) ?? now }));
  }
  if (fields.plan !== undefined) {
    if (fields.plan === null) delete out.plan;
    else if (Number.isInteger(fields.plan) && fields.plan >= 1) out.plan = fields.plan;
  }
  if (fields.approve !== undefined) {
    if (fields.approve && base?.approve !== true) out.approveSince = now;
    out.approve = fields.approve;
  }
  if (fields.checkin !== undefined) {
    if (fields.checkin === "off") {
      delete out.checkin;
    } else {
      out.checkin = fields.checkin;
      if (fields.checkin === "self" && !out.checkinCode && !fields.checkinCode) {
        out.checkinCode = newKey(now, title).slice(0, 12);
      }
    }
  }
  if (fields.checkinCode !== undefined) {
    const v = clip(fields.checkinCode.trim(), 64);
    if (v === "") delete out.checkinCode;
    else out.checkinCode = v;
  }
  if (fields.tags !== undefined) out.tags = cleanTags(fields.tags);
  return out;
}

/** A Social Layer group's page (sola.day/<group>, …/group/<group>) or its id: the group's id. */
export function groupOfUrl(text: string): string | undefined {
  const s = text.trim();
  if (/^[\w.:-]{1,80}$/.test(s)) return s;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return undefined;
  }
  const parts = url.pathname.split("/").filter((x) => x !== "");
  if (parts[0] === "event") return undefined;
  const id = parts[0] === "group" ? parts[1] : parts.length === 1 ? parts[0] : undefined;
  return id !== undefined && /^[\w.:-]{1,80}$/.test(id) ? id : undefined;
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? clip(v, max) : "");
const https = (v: unknown): string => (typeof v === "string" && /^https:\/\/\S{1,1990}$/.test(v) ? v : "");

/** The ev/event body for an event read from Social Layer's group (svc.sola pull), with where it came from. */
export function takenBody(x: Record<string, unknown>, group: string, now: number): EventBody | undefined {
  const id = text(x.id, 80);
  const start = Number(x.start);
  if (id === "" || !Number.isSafeInteger(start)) return undefined;
  const end = Number.isSafeInteger(Number(x.end)) && Number(x.end) > start ? Number(x.end) : start + 3 * HOUR;
  const src: EventSource = { from: SOLA, id, url: https(x.url), group, seen: now };
  const image = https(x.image);
  const tz = text(x.tz, 64);
  return {
    title: text(x.title, TITLE_MAX).trim() || SOLA,
    start,
    end,
    place: text(x.place, 120),
    about: text(x.about, 4000),
    ...(tz === "" ? {} : { tz }),
    ...(image === "" ? {} : { image }),
    src,
  };
}

/** Why a ticket did not let someone in, in V0.2's words (the view's checkin.tsx says the same). */
const TICKET_WHY: Readonly<Record<Exclude<TicketWhy, "">, string>> = {
  bad: "这不是门票，或者门票被改过",
  city: "这是别场活动的门票",
  event: "这是别场活动的门票",
  who: "门票与出示的人不符",
  old: "门票已过期，可能是截图。请对方打开门票现场出示；仍然无效时请对方校准手机时间",
  early: "对方手机的时间比本机快，请对方校准手机时间后再出示",
};

/** A ticket that does not count. A `stale` one (older than a minute) lets the view offer a manual check-in instead. */
const ticketRefused = (why: Exclude<TicketWhy, "">): Error =>
  Object.assign(new Error(TICKET_WHY[why]), why === "old" ? { stale: true } : {});

/** The signed header a ticket handed back by the view carries; undefined when it carries none. */
const headerOf = (ticket: unknown): Header | undefined => {
  const header = typeof ticket === "object" && ticket !== null ? (ticket as { header?: unknown }).header : undefined;
  return typeof header === "object" && header !== null ? (header as Header) : undefined;
};

/** What a failed service call says to the person: the service's sentence. */
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Marks {
  review: SeenMarks;
  join: SeenMarks;
}

/** Whether two readings say the same: maps and sets entry by entry in their order, arrays, plain objects, the rest as they are. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const [k, v] of a) {
      const [k2, v2] = there[i++] ?? [];
      if (!Object.is(k, k2) || !same(v, v2)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const v of a) if (!same(v, there[i++])) return false;
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!(Array.isArray(a) && Array.isArray(b)) || a.length !== b.length) return false;
    return a.every((x, i) => same(x, b[i]));
  }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `next`, with each event that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function keptWorld(was: ReadonlyMap<string, Ev>, next: ReadonlyMap<string, Ev>): ReadonlyMap<string, Ev> {
  const out = new Map<string, Ev>();
  const order = [...was.keys()];
  let changed = was.size !== next.size;
  let i = 0;
  for (const [id, e] of next) {
    const old = was.get(id);
    const kept = old !== undefined && same(old, e) ? old : e;
    if (kept !== old || order[i] !== id) changed = true;
    out.set(id, kept);
    i += 1;
  }
  return changed ? out : was;
}

const NOTHING_SEEN: SeenMarks = { since: 0, ids: {} };

export function eventsOf(ctx: Ctx): EventsModel {
  const initialCity = ctx.city.now();
  const cityDid = initialCity.did;
  const slice = ctx.projections.register(eventsUnit(cityDid));
  // Only ask the host for the city's chain when this device has never folded it yet.
  if (!initialCity.loaded) void ctx.city.refresh().catch(() => undefined);

  let read: Folded | undefined;
  /** The events as last handed to the page, and the reading they were kept from. */
  let world: ReadonlyMap<string, Ev> = new Map();
  let keptFrom: Folded | undefined;
  let pref: Readonly<Record<string, string>> = DEFAULT_PREF;
  let marks: Marks | undefined;
  const localTick = cell(0);
  const publish = (): void => localTick.set(localTick.getSnapshot() + 1);
  /** The files pol keeps that events point at, by CID: what a cover id is written as. */
  const files = new Map<string, FileRef>();
  /** The archive's pictures offered as covers, by CID, with their media types. */
  const offered = new Map<string, string>();

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  const to = (): string => ctx.city.source.getSnapshot().did;
  const now = (): number => ctx.clock.now();
  const reviewer = (who = me()): boolean => who !== "" && reviewersOf(ctx.city.source.getSnapshot()).has(who);
  const isHost = (e: Ev, who = me()): boolean => who !== "" && hostAt(read?.turns.get(e.id) ?? [], who);
  /** A host named on the list; an event taken in from elsewhere is managed by the reviewers, who are not its hosts. */
  const namedHost = (e: Ev, who: string): boolean => who !== "" && (e.src ? e.hosts.includes(who) : isHost(e, who));

  const decisionMark = (e: Ev, who: string): { at: number; mark: string } | null => {
    if (namedHost(e, who)) return null;
    const p = e.people.get(who);
    if (p?.status === "going" && p.okAt !== null && p.okBy !== who) return { at: p.okAt, mark: `ok:${p.okAt}` };
    if (p?.status === "rejected" && p.noAt !== null && p.noBy !== who) return { at: p.noAt, mark: `no:${p.noAt}` };
    return null;
  };

  /** What the desktop's tile says: the sign-ups waiting in the events the person hosts that are not over, and a dot for what they have not seen. */
  const tileOf = (s: EventsSnap): Tile => {
    const who = s.me;
    if (who === "" || !read) return {};
    const at = now();
    let waiting = 0;
    let unread = false;
    for (const e of read.world.values()) {
      if (isHost(e, who) && !over(e, at) && e.state !== "cancelled")
        for (const p of e.people.values()) if (p.status === "pending") waiting += 1;
      if (!e.src && e.reviewRec !== "" && isHost(e, who) && e.reviewAt >= s.reviewSeen.since && s.reviewSeen.ids[e.id] !== e.reviewRec)
        unread = true;
      const d = decisionMark(e, who);
      if (d && d.at >= s.joinSeen.since && s.joinSeen.ids[e.id] !== d.mark) unread = true;
    }
    return { waiting, ...(waiting > 0 ? { label: "{n} 人待审批" } : {}), unread };
  };

  const localReady = Promise.resolve()
    .then(() => Promise.all([PrefTable.get(ctx.pod, "pref"), MarksTable.query(ctx.pod)]))
    .then(([mine, kept]) => {
      if (mine) pref = { ...DEFAULT_PREF, ...mine.body };
      const at = now();
      const of = (key: string): SeenMarks => kept.find((x) => x.key === key)?.body ?? { since: at, ids: {} };
      marks = { review: of("review"), join: of("join") };
      publish();
    })
    .catch(() => undefined);

  let lastSnap: EventsSnap = {
    loaded: false,
    me: "",
    world,
    gone: new Set(),
    city: null,
    pref,
    reviewSeen: NOTHING_SEEN,
    joinSeen: NOTHING_SEEN,
  };
  let lastTile: Tile = {};

  const snap = derive([slice, slice.status, ctx.city.source, localTick], (data, status, view): EventsSnap => {
    const foldedSpaces = status.ready ? data.spaces(view) : undefined;
    if (status.ready) {
      read = data.fold(view);
      for (const body of read.bodies.values()) if (body.coverFile) files.set(fileCid(body.coverFile), body.coverFile);
      if (keptFrom !== read) {
        world = keptWorld(world, read.world);
        keptFrom = read;
      }
    }
    const was = lastSnap;
    const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
    const who = view.me ?? "";
    const city: EvCity | null =
      view.did === ""
        ? null
        : {
            id: view.did,
            name: view.label,
            loaded: view.loaded,
            members: new Set(view.residents),
            member: view.resident,
            reviewer: who !== "" && reviewersOf(view).has(who),
            allowVisitors: status.ready ? data.allowVisitors(view) : true,
            ...(foldedSpaces && foldedSpaces.spaces.length > 0 ? { spaces: foldedSpaces.spaces, spaceHolds: foldedSpaces.holds } : {}),
          };
    const next: EventsSnap = {
      loaded: read !== undefined,
      me: who,
      world,
      gone: read ? keep(was.gone, read.gone) : was.gone,
      city: keep(was.city, city),
      pref,
      reviewSeen: marks?.review ?? NOTHING_SEEN,
      joinSeen: marks?.join ?? NOTHING_SEEN,
    };
    const changed = (Object.keys(next) as (keyof EventsSnap)[]).some((k) => next[k] !== was[k]);
    if (changed) lastSnap = next;
    return lastSnap;
  });

  const tile = derive([snap], (shown): Tile => {
    const said = tileOf(shown);
    if (!same(said, lastTile)) lastTile = said;
    return lastTile;
  });

  const load = async (): Promise<void> => {
    await Promise.all([unitReady(slice), localReady]);
    snap.getSnapshot();
  };

  /** The event as it is now, read again from what was folded (the page may hold an older copy). */
  const fresh = (e: Ev): Ev => {
    const x = read?.world.get(e.id);
    if (!x) throw new Error("未找到活动");
    return x;
  };
  /** The event as it is now, when its hosts or reviewers may act on it: not one the city keeps from V0.2 for its host. */
  const open = (e: Ev): Ev => {
    const x = fresh(e);
    if (x.archived === true) throw new Error(ARCHIVED);
    return x;
  };
  const mustHost = (e: Ev): Ev => {
    const x = open(e);
    if (!isHost(x)) throw new Error("仅发起人可执行此操作");
    return x;
  };
  /** Writes the event as a host leaves it: the first host rewrites the event, a co-host signs their own edit. */
  const write = async (e: Ev, body: EventBody): Promise<void> => {
    if (me() === e.host) await EventsTable.put(ctx.pod, { key: e.key, to: e.polis, body });
    else await Edits.put(ctx.store, { key: e.id, to: e.polis, body });
  };
  /** The file a cover id names: one kept here or pointed at already, or an archive picture, kept here now. */
  const coverFile = async (id: string | undefined): Promise<FileRef | undefined> => {
    if (id === undefined || id === "") return undefined;
    const known = files.get(id);
    if (known) return known;
    const type = offered.get(id);
    if (type === undefined) return undefined;
    const bytes = await ctx.files.read(id);
    if (!bytes) throw new Error("暂时无法读取这张图片，请稍后重试");
    const kept = await ctx.files.put(bytes, type);
    const refFile: FileRef = kept.ref;
    files.set(kept.cid, refFile);
    return refFile;
  };
  const checkSpaceSlot = (body: EventBody, eventRef?: string): void => {
    if (!body.space) return;
    const holds = snap.getSnapshot().city?.spaceHolds ?? [];
    if (spaceConflict(holds, body.space, body.start, body.end, eventRef ? { eventRef } : undefined)) {
      throw new Error("该时段已有安排");
    }
  };
  const change = async (e: Ev, patch: EvFields): Promise<void> => {
    const x = mustHost(e);
    const base = read?.bodies.get(x.id);
    const file = await coverFile(patch.cover);
    const body = bodyFor(patch, base, now(), file);
    checkSpaceSlot(body, x.id);
    await write(x, body);
  };
  const keepMarks = (key: "review" | "join"): void => {
    if (!marks) return;
    void MarksTable.put(ctx.pod, { key, body: marks[key] }).catch(() => undefined);
  };

  // Written with no check of who is here first: with no identity the store asks the person for one, then refuses
  // (store/no-identity, docs/前端质量标准.md 12), and that refusal is what the page is given.
  const make = async (fields: EvFields): Promise<{ id: string; key: string }> => {
    const at = now();
    const body = bodyFor(fields, undefined, at, await coverFile(fields.cover));
    checkSpaceSlot(body);
    const key = newKey(at, body.title);
    await EventsTable.put(ctx.pod, { key, to: to(), body });
    return { id: ref(me(), key), key };
  };

  const check = async (e: Ev, who: string, undo: boolean, how: "manual" | "scan" = "manual"): Promise<void> => {
    await Seen.put(ctx.store, {
      key: `${e.key}~${who}`,
      to: e.polis,
      body: undo ? { who, event: e.id, undo: true } : { who, event: e.id, how },
    });
  };
  /** Whether `ticket` lets `who` into `e` now: read again from its signed header, checked, and its signature verified. */
  const admit = async (e: Ev, who: string, ticket: unknown): Promise<void> => {
    const header = headerOf(ticket);
    let read: ReturnType<typeof readTicketCode>;
    try {
      read = header ? readTicketCode(TICKET_CODE + base64urlEncode(encode(header))) : undefined;
    } catch {
      read = undefined;
    }
    if (!read) throw ticketRefused("bad");
    const why = checkTicket(read, { city: e.polis, event: e.id, who, now: now() });
    if (why !== "") throw ticketRefused(why);
    if (!(await ctx.store.verify(read.header).catch(() => false))) throw ticketRefused("bad");
  };

  return {
    sources: { events: snap },
    tile,

    async inRange(from, until, limit) {
      await load();
      const indexed = await EventsTable.query(ctx.pod, {
        where: { index: "start", gte: from, lt: until },
        order: "asc",
      });
      const seenIds = new Set<string>();
      const out: Ev[] = [];
      for (const row of indexed) {
        const id = ref(row.by, row.key);
        const ev = world.get(id);
        if (ev && ev.start >= from && ev.start < until) {
          seenIds.add(id);
          out.push(ev);
        }
      }
      // Include co-host `ev/edit` or V0.2 archived events whose effective `start` moved into `[from, until)`.
      for (const [id, ev] of world) {
        if (!seenIds.has(id) && (ev.hosts.length > 1 || ev.archived === true) && ev.start >= from && ev.start < until) {
          seenIds.add(id);
          out.push(ev);
        }
      }
      out.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
      return limit !== undefined ? out.slice(0, Math.max(0, Math.trunc(limit))) : out;
    },

    async setPref(key, value) {
      pref = { ...pref, [key]: value };
      publish();
      await PrefTable.put(ctx.pod, { key: "pref", body: pref }).catch(() => undefined);
    },
    async look(id) {
      const e = read?.world.get(id);
      if (id === "" || !e || !marks) return;
      const who = me();
      let moved = false;
      if (e.reviewRec !== "" && isHost(e) && e.reviewAt >= marks.review.since && marks.review.ids[id] !== e.reviewRec) {
        marks.review = { ...marks.review, ids: { ...marks.review.ids, [id]: e.reviewRec } };
        keepMarks("review");
        moved = true;
      }
      const mark = decisionMark(e, who)?.mark ?? null;
      if (mark !== null && marks.join.ids[id] !== mark) {
        marks.join = { ...marks.join, ids: { ...marks.join.ids, [id]: mark } };
        keepMarks("join");
        moved = true;
      }
      if (moved) publish();
    },

    async create(fields) {
      const { id } = await make(fields);
      if (fields.hosts !== undefined) {
        const clean = cleanHostEntries(fields.hosts);
        const desired = clean.some(isAccountHost) ? clean : [me(), ...clean];
        if (desired.length > 0 && (desired.length !== 1 || desired[0] !== me())) {
          await HostLists.put(ctx.store, { key: id, to: to(), body: { hosts: desired } });
        }
      }
      await load();
      return id;
    },
    async copy(e, fields) {
      const like = fresh(e);
      const start = fields.start ?? like.start;
      const shift = start - like.start;
      const { id } = await make({
        ...(like.agenda.length ? { agenda: like.agenda.map((a) => ({ ...a, at: a.at + shift })) } : {}),
        ...(like.tint ? { tint: like.tint } : {}),
        ...(like.motif ? { motif: like.motif } : {}),
        ...(like.plan !== null ? { plan: like.plan } : {}),
        ...(like.approve ? { approve: true } : {}),
        ...(like.checkin !== "off" ? { checkin: like.checkin } : {}),
        ...(like.tags.length ? { tags: like.tags } : {}),
        ...(like.link ? { link: like.link } : {}),
        ...(like.allDay ? { allDay: true } : {}),
        ...(like.live ? { live: true } : {}),
        scope: like.scope,
        ...fields,
      });
      const raw =
        fields.hosts !== undefined ? cleanHostEntries(fields.hosts) : cleanHostEntries([me(), ...like.hosts.filter((x) => x !== me())]);
      const desired = raw.some(isAccountHost) ? raw : [me(), ...raw];
      if (desired.length !== 1 || desired[0] !== me()) await HostLists.put(ctx.store, { key: id, to: to(), body: { hosts: desired } });
      await load();
      return id;
    },
    async edit(e, patch) {
      await change(e, patch);
      if (patch.hosts !== undefined) {
        const x = fresh(e);
        const clean = cleanHostEntries(patch.hosts);
        const desired = clean.some(isAccountHost) ? clean : [me(), ...clean];
        if (!same(desired, x.hosts)) await HostLists.put(ctx.store, { key: x.id, to: x.polis, body: { hosts: desired } });
      }
      await load();
    },
    async state(e, target) {
      const x = mustHost(e);
      const base = read?.bodies.get(x.id);
      if (!base) throw new Error("未找到活动");
      const rest: { -readonly [K in keyof EventBody]: EventBody[K] } = { ...base };
      delete rest.state;
      delete rest.cancelled;
      if (target === "cancelled") Object.assign(rest, { state: "cancelled", cancelled: true });
      else if (target === "live" || target === "ended" || target === "removed") rest.state = target;
      else if (target !== "upcoming") throw new Error(`no such state: ${target}`);
      await write(x, rest);
      await load();
    },
    async setHosts(e, hosts) {
      const x = open(e);
      const byReviewer = reviewer();
      if (!isHost(x) && !byReviewer) throw new Error("仅发起人、本城策展人和协调者可修改发起人名单");
      const clean = cleanHostEntries(hosts);
      const desired = byReviewer ? clean : clean.some(isAccountHost) ? clean : [me(), ...clean];
      await HostLists.put(ctx.store, { key: x.id, to: x.polis, body: { hosts: desired } });
      await load();
    },
    async hostNow(e) {
      // Asked before signing up on a host-only address: what the host holds is fetched first, then read.
      await ctx.city.refresh({ force: true });
      await load();
      const x = read?.world.get(e.id);
      return x !== undefined && isHost(x);
    },
    async join(e) {
      const x = fresh(e);
      const at = now();
      if (x.state === "cancelled") throw new Error("活动已取消");
      if (over(x, at)) throw new Error("活动已结束");
      const p = x.people.get(me());
      if (p && (p.status === "going" || p.status === "pending" || p.status === "checked")) return;
      if (x.cap !== null && x.going.size >= x.cap && !x.approve) throw new Error("名单已满");
      await Joins.put(ctx.store, { key: x.id, to: x.polis, body: {} });
      await load();
    },
    async leave(e) {
      fresh(e);
      await Joins.remove(ctx.store, { key: e.id, to: e.polis });
      await load();
    },
    async decide(e, whos, ok, why = "") {
      const x = mustHost(e);
      const said = ok ? "" : clip(why.trim(), WHY_MAX);
      for (const who of whos) {
        await Decisions.put(ctx.store, {
          key: `${x.id}~${who}`,
          to: x.polis,
          body: { event: x.id, who, ok, ...(said === "" ? {} : { why: said }) },
        });
      }
      await load();
    },
    async checkIn(e, who, how: CheckHow = {}) {
      let x = mustHost(e);
      if (how.ticket !== undefined) await admit(x, who, how.ticket);
      if (how.add && !x.going.has(who)) {
        if (x.guests.length >= GUESTS_MAX) throw refusal("没有报名。直接加的人已满 {n} 个，不能再加入并签到", { n: GUESTS_MAX });
        await change(x, { guests: [...x.guests, who] });
        await load();
        x = fresh(x);
      }
      if (how.ok) {
        await Decisions.put(ctx.store, { key: `${x.id}~${who}`, to: x.polis, body: { event: x.id, who, ok: true } });
      }
      await check(x, who, false, how.ticket === undefined ? "manual" : "scan");
      await load();
      return true;
    },
    async selfCheckIn(e, code) {
      const x = fresh(e);
      const at = now();
      if (x.state === "cancelled") throw new Error("活动已取消");
      if (over(x, at)) throw new Error("活动已结束");
      if (x.checkin !== "self" || x.checkinCode === "") throw new Error("本场未开启自助签到");
      if (code.trim() !== x.checkinCode) throw new Error("签到二维码无效");
      const who = me();
      const p = who ? x.people.get(who) : undefined;
      if (p?.status === "checked") return true;
      if (p?.status === "rejected") throw new Error("未通过审批，不能签到");
      if (x.approve && p?.status !== "going") throw new Error("需要主办审批通过后才能签到");
      if (!p && !x.approve) {
        if (x.cap !== null && x.going.size >= x.cap) throw new Error("名单已满");
        await Joins.put(ctx.store, { key: x.id, to: x.polis, body: {} });
      }
      await SelfCheckins.put(ctx.store, { key: x.id, to: x.polis, body: { code: x.checkinCode } });
      await load();
      return true;
    },
    async checkInMany(e, whos) {
      const x = mustHost(e);
      for (const who of whos) await check(x, who, false);
      await load();
      return true;
    },
    async undoCheck(e, who) {
      await check(mustHost(e), who, true);
      await load();
      return true;
    },
    async uncheck(e, who) {
      await check(mustHost(e), who, true);
      await load();
    },
    async uncheckMany(e, whos) {
      const x = mustHost(e);
      for (const who of whos) await check(x, who, true);
      await load();
    },
    async review(e, ok, why = "") {
      if (!reviewer()) throw new Error("仅本城策展人和协调者可审核活动");
      open(e);
      const said = ok ? "" : clip(why.trim(), 400);
      await Reviews.put(ctx.store, { key: e.id, to: e.polis, body: { ok, ...(said === "" ? {} : { why: said }) } });
      await load();
    },

    async ticket(e) {
      fresh(e);
      return mintTicket((input, body) => ctx.keys.sign(input, body), me(), e.polis, e.id, now());
    },
    async readTicket(e, code) {
      return verifyTicket(code, { city: e.polis, event: e.id, now: now() }, (header) => ctx.store.verify(header));
    },
    async uploadCover(e, picture) {
      if (!/^image\//.test(picture.type)) throw new Error("仅支持图片");
      if (e !== null) mustHost(e);
      const kept = await ctx.files.put(picture.bytes, picture.type);
      files.set(kept.cid, kept.ref);
      if (e !== null) {
        await change(e, { cover: kept.cid });
        await load();
      }
      return kept.cid;
    },
    async covers(e) {
      // The archive's pictures that belong to the event, as everyone sees them: not those kept to their author,
      // nor those a curator or coordinator hid, nor those their author or a coordinator put away.
      const city = ctx.city.now();
      const q = { to: e.polis };
      const [pictures, hidden, put] = await Promise.all([
        FileMaterials.list(ctx.store, q),
        Hidden.list(ctx.store, q),
        ArchiveMarks.list(ctx.store, q),
      ]);
      const office = reviewersOf(city);
      const coordinators = new Set(city.holders.coordinator);
      const gone = new Set(hidden.filter((h) => office.has(h.by)).map((h) => h.key));
      const authors = new Map(pictures.map((p) => [ref(p.by, p.key), p.by]));
      const newest = new Map<string, string>();
      for (const m of put) {
        const k = `${m.key}\u0000${m.by}`;
        if (newest.has(k)) continue;
        newest.set(k, m.body.to);
        if (m.body.to !== "open" && (authors.get(m.key) === m.by || (coordinators.has(m.by) && m.body.to !== "mine"))) gone.add(m.key);
      }
      const out: { id: string; type: string; title: string }[] = [];
      for (const p of pictures) {
        const file: Record<string, unknown> = { ...p.body.file };
        const cid = typeof file.cid === "string" ? file.cid : file.ref !== undefined ? String(file.ref) : "";
        const type = typeof file.type === "string" ? file.type : typeof file.mime === "string" ? file.mime : "";
        if (p.body.event !== e.id || p.body.kind !== "image" || p.body.private === true || gone.has(ref(p.by, p.key))) continue;
        if (cid === "" || !type.startsWith("image/")) continue;
        offered.set(cid, type);
        out.push({ id: cid, type, title: p.body.title });
      }
      return out;
    },
    medals: async () => notYet("ai"),
    badge: async () => notYet("badges"),
    async linkCard(url) {
      const link = ctx["svc.link"];
      if (!link) throw new Error(NOT_RUN.link);
      const card = await link.call("card", { url });
      return { title: text(card.title, 300), image: https(card.image), site: text(card.site, 120) };
    },
    async places(q, lang) {
      const geo = ctx["svc.geo"];
      if (!geo) throw new Error(NOT_RUN.geo);
      const query = q.trim().replace(/\s+/g, " ");
      if ([...query].length < 2) return [];
      const got = await geo.call("find", { q: clip(query, 100), ...(GEO_LANGS.has(lang) ? { lang } : {}) });
      const items = Array.isArray(got.items) ? got.items : [];
      return items
        .map((x) => x as Record<string, unknown>)
        .filter((x) => typeof x.label === "string" && typeof x.place === "string")
        .map((x) => ({ label: x.label as string, place: x.place as string }));
    },
    async importFrom(source, url) {
      if (source !== "sola") notYet("calendars");
      const sola = ctx["svc.sola"];
      if (!sola) throw new Error(NOT_RUN.sola);
      const group = groupOfUrl(url);
      if (group === undefined) throw new Error("请先填写 Social Layer 群组链接");
      let got: Record<string, unknown>;
      try {
        got = await sola.call("pull", { group });
      } catch (err) {
        throw new Error(said(err));
      }
      const at = now();
      const city = to();
      // The same Social Layer event is taken in once: by its id, whoever took it in.
      const have = new Set([...(read?.world.values() ?? [])].filter((x) => x.src?.from === SOLA).map((x) => x.src?.id ?? ""));
      const taken: string[] = [];
      for (const x of Array.isArray(got.events) ? got.events : []) {
        const body = takenBody(x as Record<string, unknown>, group, at);
        if (!body?.src || have.has(body.src.id)) continue;
        const key = `sola-${body.src.id}`;
        await EventsTable.put(ctx.pod, { key, to: city, body });
        have.add(body.src.id);
        taken.push(ref(me(), key));
      }
      await load();
      return taken;
    },
    pushTo: async () => notYet("cities"),
  };
}
