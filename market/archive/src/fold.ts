// The archive as V0.2's view reads it (sibian-os src/lib/arc.js, rewritten):
// channels (events and topics), blocks, the connections between them and
// the comments, folded from the city's records. Pure: the same records and
// offices give the same world.
//
// Offices are judged here, where records are read, from the city as the
// kernel tells it now and from who signed each record:
// - a topic (arc/channel) is its owner's; open ones take anyone's blocks
//   (a topic of the city: its residents'), closed ones only the owner's. A
//   set takes only coordinators', and counts only if a coordinator made it.
// - an event is a channel of its own; its host, those the host saw there,
//   and the city's coordinators add to it, and its residents when the event
//   is the city's (its host lives there and it is on the calendar).
// - a block belongs to the channels its author placed it in, and to those
//   of the city its author lives in (a topic of the city; an event of the
//   city that is on the calendar). Its author, the coordinators of the city
//   of a place it belongs to, and the hosts of events it belongs to may
//   hide it; only its author and those coordinators may delete it or set
//   its sharer; only its author may make it private (mine) or open again.
// - the event a block's own record names, when that places it there, is the
//   one it came from (`event`), for as long as it is in it (taken out, it is
//   none); being placed into another event later is a connection, as into a
//   topic.
// - the newest mark that counts decides; a block made private is seen only
//   by its author and those coordinators; a hidden one only by those who
//   may open it again; a deleted one by no one.

import {
  compareCid,
  type FileMaterial,
  type Happening,
  type Item,
  type Material,
  type Take,
  type TranscriptFile,
  type TranslationFile,
} from "@pol/app-kit";
import type {
  ArcBlock,
  ArcChan,
  ArcComment,
  ArcConn,
  ArcEvent,
  ArcFile,
  ArcKind,
  ArcMarkTo,
  ArcSharer,
  ArcState,
  ArcTape,
  ArcTapePart,
  ArcTapeSeg,
  ArcWorld,
} from "./model.ts";
import type { Edit } from "./records.ts";
import { sha256 } from "./sha.ts";

/** A block's or a channel's id: the SHA-256 of its record's ref. */
export const idOf = (ref: string): string => sha256(ref);
const refOf = (item: { readonly by: string; readonly key: string }): string => `${item.by}~${item.key}`;

export interface CityNow {
  readonly did: string;
  readonly label: string;
  readonly residents: readonly string[];
  readonly coordinators: readonly string[];
}

export interface Records {
  readonly channels: readonly Item<{
    title: string;
    about?: string | undefined;
    status?: "open" | "closed" | undefined;
    set?: boolean | undefined;
  }>[];
  readonly items: readonly Item<Material>[];
  readonly files: readonly Item<FileMaterial>[];
  readonly connects: readonly Item<{ chan: string; to: string; off?: boolean | undefined }>[];
  readonly edits: readonly Item<Edit>[];
  readonly sharers: readonly Item<{ sharer: { by?: string | undefined; who?: string | undefined; url?: string | undefined } }>[];
  readonly marks: readonly Item<{ to: ArcMarkTo }>[];
  /** arc/hide, as the archive wrote it before marks: a hide by its signer. */
  readonly hides: readonly Item<object>[];
  readonly comments: readonly Item<{ item: string; text: string }>[];
  readonly calendar: readonly Happening[];
  /**
   * 录制's takes (kinds/tape.ts): a take put into the archive as its note (arc/item at tape-<take key>) plays here. A
   * take is one record and a few files: its transcript and its translations, as read so far, by the file's CID.
   */
  readonly tapes?: {
    readonly takes: readonly Take[];
    readonly transcripts: ReadonlyMap<string, TranscriptFile>;
    readonly translations: ReadonlyMap<string, TranslationFile>;
  };
}

export interface Fold {
  /** Where the record a ref names is now (kinds/v02.ts V02Archive.here): the record its author signed again. */
  readonly here?: (ref: string) => string;
  /** Whether a file, by content id, is kept on this device and not yet on the city's host. */
  readonly waiting: (cid: string) => boolean;
  /** The IANA zone the person's dates are drawn in. */
  readonly tz: string;
  /** The DID a signer writes as now (kinds/v02.ts V02Links.did): a stand-in's person once they upgraded. */
  readonly who?: (did: string) => string;
  /**
   * The recordings drawn at an earlier reading, kept across readings (`TapeMemo`): a take whose record and files are
   * the same is handed out as the very object it was, so nothing compares its sentences again.
   */
  readonly tapes?: TapeMemo;
}

/** The recordings drawn so far, by the take's ref: what each was drawn from, and the recording. */
export type TapeMemo = Map<string, { readonly from: string; readonly tape: ArcTape }>;

/** The writable shapes the fold fills in; handed out as the read-only ones. */
type Chan = { -readonly [K in keyof ArcChan]: ArcChan[K] } & { list: ArcConn[]; in: ArcConn[] };
type Block = { -readonly [K in keyof ArcBlock]: ArcBlock[K] } & { in: ArcConn[]; markedBy?: string; markedAt?: number };
type Conn = { -readonly [K in keyof ArcConn]: ArcConn[K] };

export interface World extends ArcWorld {
  readonly chans: ReadonlyMap<string, ArcChan>;
  readonly blocks: ReadonlyMap<string, ArcBlock>;
  /** The city the archive is read in. */
  readonly city: CityNow;
  /** Channel and block ids by their record's ref. */
  readonly byRef: ReadonlyMap<string, string>;
  /** The recordings, by their take's ref. */
  readonly tapes: ReadonlyMap<string, ArcTape>;
}

const SAFE = /^https?:\/\//i;
const safe = (u: string | undefined): string => (u !== undefined && SAFE.test(u) ? u : "");
const HTTP = /^https?:\/\/\S+$/i;

/** A sharer as written, cleaned: a person, or a name of 40 characters with an http(s) link maybe; null when neither. */
export function cleanSharer(v: unknown): ArcSharer | null {
  if (v === null || typeof v !== "object") return null;
  const x = v as { by?: unknown; who?: unknown; url?: unknown };
  if (typeof x.by === "string" && x.by.startsWith("did:")) return { by: x.by };
  const who = typeof x.who === "string" ? x.who.trim().slice(0, 40) : "";
  const raw = typeof x.url === "string" ? x.url.trim() : "";
  const url = raw.length <= 500 && HTTP.test(raw) ? raw : "";
  return who !== "" ? { who, ...(url !== "" ? { url } : {}) } : null;
}

/** A link's site: its host without www. */
export const hostOf = (u: string): string => {
  const m = /^https?:\/\/([^/?#:]+)/i.exec(u);
  return m?.[1] ? m[1].replace(/^www\./i, "") : u;
};

/** A link's title for people: its own title, else the last part of its address, else its site (V0.2's linkParts). */
export function linkTitle(url: string, title = ""): string {
  const host = hostOf(url);
  if (title !== "" && title !== host) return title;
  const path = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(url)?.[1] ?? "";
  let tail = path.split("/").filter(Boolean).pop() ?? "";
  try {
    tail = decodeURIComponent(tail);
  } catch {
    // Left as written.
  }
  return tail.replace(/[-_]+/g, " ").trim() || host;
}

/** An IANA zone for a zone `minutes` ahead of UTC, in whole hours; UTC otherwise. */
export function zoneName(minutes: number): string {
  if (minutes === 0 || minutes % 60 !== 0) return "UTC";
  const h = minutes / 60;
  // Etc/GMT zones are named with the sign turned around.
  return `Etc/GMT${h > 0 ? "-" : "+"}${Math.abs(h)}`;
}

const byTime = <T extends { readonly at: number; readonly cid: string }>(a: T, b: T): number => a.at - b.at || compareCid(a.cid, b.cid);

/**
 * The recordings, by their take's ref: each take's files, marks, speakers and sentences from its record, and its
 * transcript and translations from their files as far as they have been read (none yet: no sentences yet).
 */
export function tapesOf(r: Records["tapes"], here: (ref: string) => string, memo?: TapeMemo): Map<string, ArcTape> {
  const out = new Map<string, ArcTape>();
  if (!r) return out;
  for (const take of r.takes) {
    const ref = refOf(take);
    const b = take.body;
    // What this recording is drawn from: its record, where its event is now, and which of its files have been read
    // (a file's bytes never change). The same as last time: the recording drawn then.
    const from = [
      take.cid,
      here(b.event),
      take.archived === true ? "a" : "",
      b.text !== undefined && r.transcripts.has(b.text.file) ? "t" : "",
      ...(b.translations ?? []).map((x) => (r.translations.has(x.file) ? x.file : "")),
    ].join("\u0000");
    const had = memo?.get(ref);
    if (had !== undefined && had.from === from) {
      out.set(ref, had.tape);
      continue;
    }
    // The first of each number, as V0.2's player took them.
    const files = new Map<number, ArcTapePart>();
    for (const p of b.parts ?? [])
      if (!files.has(p.n)) files.set(p.n, { n: p.n, file: p.file, size: p.size, t0: p.t0, dur: p.dur, mime: p.mime, lv: p.lv });
    const transcript = b.text === undefined ? undefined : r.transcripts.get(b.text.file);
    const segs = new Map<number, ArcTapeSeg>();
    for (const s of transcript?.segs ?? []) if (s.text.trim() !== "") segs.set(s.t, { t: s.t, d: s.d, sp: s.sp, text: s.text });
    const langs = new Map<string, Map<number, { text: string; of: string }>>();
    for (const x of b.translations ?? []) {
      const file = r.translations.get(x.file);
      if (!file) continue;
      const lang = langs.get(x.lang) ?? new Map<number, { text: string; of: string }>();
      for (const s of file.segs) lang.set(s.t, { text: s.text, of: s.of ?? "" });
      langs.set(x.lang, lang);
    }
    const list = [...files.values()].sort((a, c) => a.n - c.n);
    const dur = list.reduce((m, p) => Math.max(m, p.t0 + p.dur), 0);
    const tape: ArcTape = {
      id: ref,
      by: take.by,
      event: here(b.event),
      at: b.start,
      dur: dur > 0 ? dur : Math.max(0, (b.end ?? b.start) - b.start),
      parts: list,
      marks: (b.marks ?? []).map((m) => m.at).sort((a, c) => a - c),
      segs: [...segs.values()].sort((a, c) => a.t - c.t),
      names: new Map((b.speakers ?? []).filter((x) => x.name.trim() !== "").map((x) => [x.sp, x.name])),
      langs,
      tr: b.tr ?? "",
      trText: [...(transcript?.tr ?? [])].sort((a, c) => a.t - c.t),
      ...(take.archived === true ? { archived: true } : {}),
    };
    out.set(ref, tape);
    memo?.set(ref, { from, tape });
  }
  return out;
}

export function fold(city: CityNow, r: Records, how: Fold): World {
  const residents = new Set(city.residents);
  const coordinators = new Set(city.coordinators);
  const chans = new Map<string, Chan>();
  const blocks = new Map<string, Block>();
  const events = new Map<string, ArcEvent>();
  const byRef = new Map<string, string>();
  const tapes = tapesOf(r.tapes, how.here ?? ((ref) => ref), how.tapes);

  // Topics and sets.
  for (const c of r.channels) {
    const ref = refOf(c);
    const id = idOf(ref);
    const base = {
      id,
      ref,
      by: c.by,
      at: c.at,
      updated: c.at,
      title: c.body.title,
      about: c.body.about ?? "",
      list: [],
      in: [],
      pending: c.pending,
    };
    if (c.body.set === true) {
      if (!coordinators.has(c.by)) continue;
      chans.set(id, { ...base, kind: "set", status: "closed", city: city.did });
    } else {
      chans.set(id, {
        ...base,
        kind: "channel",
        status: c.body.status === "closed" ? "closed" : "open",
        city: residents.has(c.by) ? city.did : "",
      });
    }
    byRef.set(ref, id);
  }
  // Each event of the calendar is a channel of its own.
  for (const e of r.calendar) {
    const id = idOf(e.ref);
    const ev: ArcEvent = {
      id,
      ref: e.ref,
      host: e.host,
      ...(e.hosts ? { hosts: e.hosts } : {}),
      at: e.at,
      title: e.body.title,
      about: e.body.about,
      start: e.body.start,
      end: e.body.end,
      // The event's own zone, as 活动 draws it; the person's when its host named none.
      tz: e.body.tz || how.tz,
      place: e.body.place,
      review: e.standing === "on" || e.standing === "cancelled" ? "ok" : e.standing === "pending" ? "pending" : "no",
      state: e.standing === "cancelled" ? "cancelled" : "",
      polis: city.did,
      going: new Set(e.joined),
      here: new Set(e.seen),
    };
    events.set(id, ev);
    chans.set(id, {
      id,
      ref: e.ref,
      kind: "event",
      by: e.host,
      at: e.at,
      updated: e.at,
      title: e.body.title,
      about: e.body.about,
      status: "event",
      // What the city keeps from V0.2 is the city's own event, whoever hosted it then.
      city: residents.has(e.host) || e.archived === true ? city.did : "",
      ev,
      list: [],
      in: [],
      pending: false,
    });
    byRef.set(e.ref, id);
  }

  // Blocks: links and notes, pictures and documents.
  const common = (item: Item<Material> | Item<FileMaterial>, kind: ArcKind): Block => {
    const ref = refOf(item);
    const id = idOf(ref);
    byRef.set(ref, id);
    return {
      id,
      ref,
      by: item.by,
      at: item.at,
      kind,
      title: item.body.title,
      body: "",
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
      in: [],
      state: "open",
      private: item.body.private === true,
      sharer: cleanSharer(item.body.sharer) ?? { by: item.by },
      pending: item.pending,
      ...(item.archived === true ? { archived: true } : {}),
    };
  };
  const fromOf: [Block, readonly string[]][] = [];
  for (const item of r.items) {
    const b = common(item, item.body.kind === "link" ? "link" : "text");
    if (item.body.kind === "link") {
      b.url = safe(item.body.url);
      b.body = item.body.about ?? "";
      b.desc = (item.body.desc ?? "").slice(0, 400);
      b.site = (item.body.site ?? "").slice(0, 80);
      if (item.body.pic) {
        b.pic = item.body.pic.cid;
        b.picType = item.body.pic.type;
        b.pending ||= how.waiting(b.pic);
        b.w = item.body.pic.w;
        b.h = item.body.pic.h;
      }
    } else {
      b.body = item.body.text ?? "";
      // The note 录制 writes for a finished take plays it, as V0.2's recording did.
      const take = item.key.startsWith("tape-")
        ? tapes.get((how.here ?? ((x: string) => x))(`${item.by}~${item.key.slice(5)}`))
        : undefined;
      if (take) {
        b.kind = "audio";
        b.take = take.id;
        b.dur = take.dur;
      }
    }
    blocks.set(b.id, b);
    fromOf.push([b, item.body.from ?? []]);
  }
  for (const item of r.files) {
    const b = common(item, item.body.kind);
    b.body = item.body.about ?? "";
    // A picture or a document is shown from this device at once, and is unsent until the city's host has the file too.
    b.pending ||= how.waiting(item.body.file.cid) || (item.body.cover !== undefined && how.waiting(item.body.cover.cid));
    if (item.body.kind === "image") {
      b.pic = item.body.file.cid;
      b.picType = item.body.file.type;
      b.w = item.body.w ?? 0;
      b.h = item.body.h ?? 0;
    } else {
      const file: ArcFile = {
        file: item.body.file.cid,
        size: item.body.file.size,
        type: item.body.file.type,
        name: item.body.file.name ?? "",
      };
      b.files = [file];
      b.pages = Math.min(Math.max(item.body.pages ?? 0, 0), 2000);
      if (item.body.cover) {
        b.pic = item.body.cover.cid;
        b.picType = item.body.cover.type;
        b.w = item.body.cover.w;
        b.h = item.body.cover.h;
      }
    }
    blocks.set(b.id, b);
    fromOf.push([b, item.body.from ?? []]);
  }
  for (const [b, from] of fromOf)
    b.from = from.map((ref) => byRef.get(how.here?.(ref) ?? ref)).filter((id): id is string => id !== undefined && blocks.has(id));

  // An author's own edits: title, caption or text, a link's card.
  for (const e of [...r.edits].sort(byTime)) {
    const id = byRef.get(e.key);
    const b = id === undefined ? undefined : blocks.get(id);
    if (!b || b.by !== e.by) continue;
    if (e.body.title !== undefined && e.body.title.trim() !== "") b.title = e.body.title;
    if (e.body.body !== undefined) b.body = e.body.body;
    if (b.kind === "link") {
      if (e.body.desc !== undefined) b.desc = e.body.desc.slice(0, 400);
      if (e.body.site !== undefined) b.site = e.body.site.slice(0, 80);
      if (e.body.pic) {
        b.pic = e.body.pic.cid;
        b.picType = e.body.pic.type;
        b.pending ||= how.waiting(b.pic);
        b.w = e.body.pic.w;
        b.h = e.body.pic.h;
      } else if (e.body.bare === true) {
        b.pic = "";
        b.picType = "";
        b.w = 0;
        b.h = 0;
      }
    }
  }

  // Connections, in the order they were signed: the first that may put a thing somewhere places it; an "off" from
  // the one who placed it, the channel's owner, an event's host or (in a set) a coordinator takes it out.
  const conns = new Map<string, Conn>();
  type Placing = {
    readonly chan: string;
    readonly to: string;
    readonly by: string;
    readonly at: number;
    readonly cid: string;
    readonly off: boolean;
    /** What the city keeps from V0.2 is in the event V0.2 put it in, whoever may add to that event now. */
    readonly kept?: boolean;
    /** Made from the item's own `event`: the event it places the item into is the one it came from. */
    readonly named?: boolean;
  };
  const here = how.here ?? ((ref: string) => ref);
  const placings: Placing[] = [];
  /** The event each block's own record places it into, when that placing counts. */
  const origins = new Map<Block, string>();
  for (const c of r.connects)
    placings.push({ chan: here(c.body.chan), to: here(c.body.to), by: c.by, at: c.at, cid: c.cid, off: c.body.off === true });
  // An item written for an event is placed into it by its author.
  for (const item of [...r.items, ...r.files]) {
    if (item.body.event !== undefined)
      placings.push({
        chan: here(item.body.event),
        to: refOf(item),
        by: item.by,
        at: item.at,
        cid: item.cid,
        off: false,
        named: true,
        ...(item.archived === true ? { kept: true } : {}),
      });
  }
  for (const p of placings.sort(byTime)) {
    const chanId = byRef.get(p.chan);
    const toId = byRef.get(p.to);
    const c = chanId === undefined ? undefined : chans.get(chanId);
    if (!c || toId === undefined) continue;
    const b = blocks.get(toId);
    const sub = b ? undefined : chans.get(toId);
    if (!b && !sub) continue;
    if (sub && (c.kind !== "set" || sub.kind === "set")) continue;
    const k = `${c.id}|${toId}`;
    if (p.off) {
      const was = conns.get(k);
      if (was && (was.by === p.by || c.by === p.by || (c.kind === "set" && coordinators.has(p.by)))) conns.delete(k);
      continue;
    }
    if (!p.kept && !mayPut(c, p.by, residents, coordinators)) continue;
    if (p.named && b && c.kind === "event") origins.set(b, c.id);
    const had = conns.get(k);
    if (!had) conns.set(k, { chan: c.id, ...(b ? { block: toId } : { sub: toId }), by: p.by, at: p.at, own: !!b && p.by === b.by });
    else if (b && p.by === b.by) had.own = true;
  }
  // The event a block came from is the one its own record names, while it is still in it: taken out (an "off"), it is
  // not shown as where the block came from; put back, it is again.
  for (const [b, chanId] of origins) if (conns.has(`${chanId}|${b.id}`)) b.event = chanId;
  for (const x of conns.values()) {
    const c = chans.get(x.chan);
    if (!c) continue;
    c.list.push(x);
    c.updated = Math.max(c.updated, x.at);
    const target = x.block !== undefined ? blocks.get(x.block) : x.sub !== undefined ? chans.get(x.sub) : undefined;
    target?.in.push(x);
  }
  for (const c of chans.values()) c.list.sort((a, b) => b.at - a.at);

  const w = { chans, blocks, conns, comments: new Map<string, ArcComment[]>(), cities: new Map(), events, city, byRef, tapes };
  w.cities.set(city.did, { id: city.did, name: city.label, members: residents, coordinators });

  // Sharers: the author's, or a coordinator's of a city the block belongs to; the newest that counts.
  for (const s of [...r.sharers].sort(byTime)) {
    const id = byRef.get(s.key);
    const b = id === undefined ? undefined : blocks.get(id);
    const sharer = cleanSharer(s.body.sharer);
    if (b && !b.archived && sharer && (s.by === b.by || steers(w, b, s.by))) b.sharer = sharer;
  }

  // Marks, with the hides written before them: the newest that counts decides how a block stands.
  type Marking = { readonly key: string; readonly by: string; readonly at: number; readonly cid: string; readonly to: ArcMarkTo };
  const marking: Marking[] = [
    ...r.marks.map((m) => ({ key: m.key, by: m.by, at: m.at, cid: m.cid, to: m.body.to })),
    ...r.hides.map((h) => ({ key: h.key, by: h.by, at: h.at, cid: h.cid, to: "hide" as const })),
  ];
  for (const m of marking.sort(byTime)) {
    const id = byRef.get(m.key);
    const b = id === undefined ? undefined : blocks.get(id);
    if (!b || b.archived) continue;
    if (m.by === b.by && (m.to === "mine" || m.to === "open")) b.private = m.to === "mine";
    if (m.to === "mine") continue;
    if (markable(w, b, m.by, m.to)) {
      b.state = m.to as ArcState;
      b.markedBy = m.by;
      b.markedAt = m.at;
    }
  }

  // Comments, from those who may talk about the block.
  for (const c of [...r.comments].sort(byTime)) {
    const id = byRef.get(here(c.body.item));
    const b = id === undefined ? undefined : blocks.get(id);
    // What the city keeps from V0.2 was said where V0.2 let it be said.
    if (!b || c.body.text.trim() === "" || (c.archived !== true && !mayTalk(w, b, c.by))) continue;
    const list = w.comments.get(b.id) ?? [];
    list.push({
      id: idOf(refOf(c)),
      by: c.by,
      at: c.at,
      body: { text: c.body.text },
      pending: c.pending,
      ...(c.archived === true ? { archived: true } : {}),
    });
    w.comments.set(b.id, list);
  }
  return w;
}

/** Who may put a thing into a channel. */
export function mayPut(c: ArcChan, who: string, residents: ReadonlySet<string>, coordinators: ReadonlySet<string>): boolean {
  if (who === "") return false;
  if (c.kind === "set") return coordinators.has(who);
  if (c.kind === "event") {
    const e = c.ev;
    if (!e) return false;
    if (e.host === who || e.hosts?.includes(who) || e.here.has(who) || coordinators.has(who)) return true;
    // The city's own event: its host lives here and it is on the calendar.
    return inCity(c, residents) && residents.has(who);
  }
  return c.by === who || (c.status === "open" && (c.city === "" || residents.has(who)));
}

const inCity = (c: ArcChan, residents: ReadonlySet<string>): boolean =>
  c.kind === "event" && !!c.ev && residents.has(c.ev.host) && (c.ev.review === "" || c.ev.review === "ok");

const cityOf = (w: World): { residents: ReadonlySet<string>; coordinators: ReadonlySet<string> } => {
  const c = w.cities.get(w.city.did);
  return { residents: c?.members ?? new Set(), coordinators: c?.coordinators ?? new Set() };
};

export const canAdd = (w: World, c: ArcChan, who: string): boolean => {
  const { residents, coordinators } = cityOf(w);
  return mayPut(c, who, residents, coordinators);
};

/** The channels a block belongs to: those its author placed it in, and those of the city its author lives in. */
export function homes(w: World, b: ArcBlock): ArcChan[] {
  const { residents } = cityOf(w);
  const out: ArcChan[] = [];
  for (const x of b.in) {
    const c = w.chans.get(x.chan);
    if (c && (x.own || (c.city !== "" && (c.kind !== "event" || c.ev?.review === "ok") && residents.has(b.by)))) out.push(c);
  }
  return out;
}

/** A coordinator of the city of a channel the block belongs to. */
export function steers(w: World, b: ArcBlock, who: string): boolean {
  const { coordinators } = cityOf(w);
  return who !== "" && coordinators.has(who) && homes(w, b).some((c) => c.city !== "" || c.kind === "event");
}

/** Whether `who` may set the block to open, hide, drop (delete) or mine (private). */
export function markable(w: World, b: ArcBlock, who: string, what: ArcMarkTo): boolean {
  // What the city keeps from V0.2 is nobody's to hide or delete until its author signs it again.
  if (who === "" || b.archived === true) return false;
  if (b.by === who) return true;
  if (what === "mine") return false;
  if (steers(w, b, who)) return true;
  return what !== "drop" && homes(w, b).some((c) => c.kind === "event" && c.ev?.host === who);
}

export const canShare = (w: World, b: ArcBlock, who: string): boolean =>
  who !== "" && b.archived !== true && (b.by === who || steers(w, b, who));

/** What the person is shown: nothing deleted; private ones to the author and coordinators; hidden ones to those who may open them. */
export const visible = (w: World, b: ArcBlock, who: string): boolean =>
  b.state !== "drop" &&
  (!b.private || (who !== "" && (b.by === who || steers(w, b, who)))) &&
  (b.state !== "hide" || markable(w, b, who, "open"));

/** Who may comment on a block: the residents, and anyone who may add to a channel it is in. */
export function mayTalk(w: World, b: ArcBlock, who: string): boolean {
  const { residents } = cityOf(w);
  if (who === "") return false;
  if (residents.has(who)) return true;
  return b.in.some((x) => {
    const c = w.chans.get(x.chan);
    return !!c && canAdd(w, c, who);
  });
}
