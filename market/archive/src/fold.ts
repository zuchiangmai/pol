import {
  type ArchiveChannel,
  type ArchiveCreditUpdate,
  type ArchiveItem,
  type ArticleWorkKind,
  archiveCreditsOf,
  archiveCreditUpdates,
  articleWorkGroupKey,
  type CityView,
  CREATOR_ROLE_LABELS,
  type Creator,
  type CreatorCredits,
  catalogCredits,
  classifyCreatorRole,
  compareCid,
  defaultVenueReelTitle,
  type EventConnectionCandidate,
  type FileMaterial,
  formatLiveReportSummary,
  type Happening,
  type Item,
  isArchiveText,
  isCreatorDid,
  isManuscript,
  type LivePackFile,
  type LiveReport,
  liveReportArchiveKey,
  type Manuscript,
  type Material,
  normalizeLegacyCompilerRole,
  type PostNoteItem,
  postNoteArchiveKey,
  postNoteTitle,
  postPlatformLabel,
  presentationFile,
  pruneAgentCollaborators,
  type Reel,
  resolveArchiveChannels,
  resolveCityDid,
  resolveEffectiveEventRef,
  type SpaceItemBody,
  stillTranslates,
  type Take,
  type TranscriptFile,
  type TranslationFile,
  translationLang,
  turnsForDeck,
  withoutCityCreators,
} from "@pol/app-kit";
import type { ArticleFile } from "./article.ts";
import { legacyCityPair, manuscriptLang } from "./article-languages.ts";
import type {
  ArcAuto,
  ArcBlock,
  ArcChan,
  ArcComment,
  ArcConn,
  ArcEvent,
  ArcFile,
  ArcFlip,
  ArcFlipSet,
  ArcKind,
  ArcLiveReport,
  ArcMarkTo,
  ArcPostMedia,
  ArcPostReceipt,
  ArcReelMeta,
  ArcSharer,
  ArcState,
  ArcTape,
  ArcTapePart,
  ArcTapeSeg,
  ArcWorld,
} from "./model.ts";
import { isCommunityCollection, isSlidePreview, PREVIEW_PAGES } from "./model.ts";
import type { ArtRecord, AutoRecord, DeckRecord, Edit, FlipRecord, OrderRecord, TrRecord } from "./records.ts";
import { sha256 } from "./sha.ts";
import { manuscriptSources } from "./sources.ts";

export const idOf = (ref: string): string => sha256(ref);
const refOf = (item: { readonly by: string; readonly key: string }): string => `${item.by}~${item.key}`;

export function pairedArticleBlockOf<B extends Pick<ArcBlock, "kind" | "ref" | "pairedRecapId">>(
  blocks: ReadonlyMap<string, B>,
  b: B,
): B | undefined {
  if (b.kind !== "deck") return b;
  return (b.pairedRecapId ? blocks.get(b.pairedRecapId) : undefined) ?? blocks.get(idOf(`deck:${b.ref}`));
}

export interface CityNow extends Pick<CityView, "seatDids"> {
  readonly did: string;
  readonly label: string;
  readonly residents: readonly string[];
  readonly coordinators: readonly string[];
  readonly reviewers?: readonly string[];
}

export interface Records {
  readonly channels: readonly Item<ArchiveChannel>[];
  readonly items: readonly ArchiveItem[];
  readonly files: readonly Item<FileMaterial>[];
  readonly decks?: readonly Item<DeckRecord>[];
  readonly flips?: readonly Item<FlipRecord>[];
  readonly trs?: readonly Item<TrRecord>[];
  readonly arts?: readonly Item<ArtRecord>[];
  readonly articles?: ReadonlyMap<string, ArticleFile>;
  readonly connects: readonly Item<{ chan: string; to: string; off?: boolean | undefined }>[];
  readonly autos?: readonly Item<AutoRecord>[];
  readonly orders?: readonly Item<OrderRecord>[];
  readonly edits: readonly Item<Edit>[];
  readonly credits?: readonly ArchiveCreditUpdate[];
  readonly sharers: readonly Item<{ sharer: { by?: string | undefined; who?: string | undefined; url?: string | undefined } }>[];
  readonly marks: readonly Item<{ to: ArcMarkTo }>[];
  readonly hides: readonly Item<object>[];
  readonly comments: readonly Item<{ item: string; text: string }>[];
  readonly calendar: readonly Happening[];
  readonly seasons?: ReadonlySet<string>;
  readonly reels?: readonly Reel[];
  readonly spaces?: readonly Item<SpaceItemBody>[];
  readonly tapes?: {
    readonly takes: readonly Take[];
    readonly transcripts: ReadonlyMap<string, TranscriptFile>;
    readonly translations: ReadonlyMap<string, TranslationFile>;
  };
  readonly reports?: {
    readonly reports: readonly LiveReport[];
    readonly packs: ReadonlyMap<string, LivePackFile>;
    readonly liveHides: readonly Item<object>[];
  };
  readonly postNotes?: readonly PostNoteItem[];
  readonly linkCaches?: ReadonlyMap<string, { readonly text: string; readonly author?: string }>;
}

interface Fold {
  readonly coordinatorAt?: (did: string, at: number) => boolean;
  readonly here?: (ref: string) => string;
  readonly waiting: (cid: string) => boolean;
  readonly tz: string;
  readonly who?: (did: string) => string;
  readonly tapes?: TapeMemo;
}

export type TapeMemo = Map<string, { readonly from: string; readonly tape: ArcTape }>;

type Chan = { -readonly [K in keyof ArcChan]: ArcChan[K] } & { list: ArcConn[]; in: ArcConn[] };
type Block = { -readonly [K in keyof ArcBlock]: ArcBlock[K] } & { revision: string; in: ArcConn[]; markedBy?: string; markedAt?: number };
type Conn = { -readonly [K in keyof ArcConn]: ArcConn[K] };

export interface World extends ArcWorld {
  readonly chans: ReadonlyMap<string, ArcChan>;
  readonly blocks: ReadonlyMap<string, ArcBlock>;
  readonly city: CityNow;
  readonly byRef: ReadonlyMap<string, string>;
  readonly tapes: ReadonlyMap<string, ArcTape>;
  readonly reports: ReadonlyMap<string, ArcLiveReport>;
}

const SAFE = /^https?:\/\//i;
const safe = (u: string | undefined): string => (u !== undefined && SAFE.test(u) ? u : "");
const HTTP = /^https?:\/\/\S+$/i;

export function cleanSharer(v: unknown): ArcSharer | null {
  if (v === null || typeof v !== "object") return null;
  const x = v as { by?: unknown; who?: unknown; url?: unknown };
  if (typeof x.by === "string" && x.by.startsWith("did:")) return { by: x.by };
  const who = typeof x.who === "string" ? x.who.trim().slice(0, 40) : "";
  const raw = typeof x.url === "string" ? x.url.trim() : "";
  const url = raw.length <= 500 && HTTP.test(raw) ? raw : "";
  return who !== "" ? { who, ...(url !== "" ? { url } : {}) } : null;
}

const hostOf = (u: string): string => {
  const m = /^https?:\/\/([^/?#:]+)/i.exec(u);
  return m?.[1] ? m[1].replace(/^www\./i, "") : u;
};

export function linkTitle(url: string, title = ""): string {
  const host = hostOf(url);
  if (title !== "" && title !== host) return title;
  const path = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(url)?.[1] ?? "";
  let tail = path.split("/").filter(Boolean).pop() ?? "";
  try {
    tail = decodeURIComponent(tail);
  } catch {}
  return tail.replace(/[-_]+/g, " ").trim() || host;
}

export function zoneName(minutes: number): string {
  if (minutes === 0 || minutes % 60 !== 0) return "UTC";
  const h = minutes / 60;
  return `Etc/GMT${h > 0 ? "-" : "+"}${Math.abs(h)}`;
}

const byTime = <T extends { readonly at: number; readonly cid: string }>(a: T, b: T): number => a.at - b.at || compareCid(a.cid, b.cid);

export function cleanFlipSet(
  raw: readonly { readonly t: number; readonly page: number }[],
  pages: number,
  end: number,
  src: "auto" | "hand" | "live" = "hand",
): ArcFlipSet | undefined {
  const maxPages = Math.max(0, Math.min(pages, 2000));
  const out: ArcFlip[] = [];
  for (const f of raw.slice(0, 2000)) {
    if (!Number.isInteger(f.t) || f.t < 0 || !Number.isInteger(f.page) || f.page < 0 || f.page > maxPages) continue;
    const prev = out[out.length - 1];
    if (prev && (f.t <= prev.t || f.page === prev.page)) continue;
    out.push({ t: f.t, page: f.page });
  }
  const last = out[out.length - 1];
  if (!last || !Number.isInteger(end) || end <= last.t) return undefined;
  return { flips: out, end, src };
}

export function tapesOf(
  r: Records["tapes"],
  here: (ref: string) => string,
  memo?: TapeMemo,
  extraTrs?: readonly Item<TrRecord>[],
): Map<string, ArcTape> {
  const out = new Map<string, ArcTape>();
  if (!r) return out;
  const trByTake = new Map<string, Item<TrRecord>[]>();
  for (const tr of [...(extraTrs ?? [])].sort(byTime)) {
    const takeRef = here(tr.body.take);
    if (!takeRef) continue;
    const list = trByTake.get(takeRef) ?? [];
    list.push(tr);
    trByTake.set(takeRef, list);
  }
  for (const take of r.takes) {
    const ref = refOf(take);
    const b = take.body;
    const addedTrs = trByTake.get(ref) ?? [];
    const from = [
      take.cid,
      here(b.event),
      take.archived === true ? "a" : "",
      b.text !== undefined && r.transcripts.has(b.text.file) ? "t" : "",
      ...(b.translations ?? []).map((x) => (r.translations.has(x.file) ? x.file : "")),
      ...addedTrs.map((x) => `${x.cid}:${r.translations.has(x.body.file) ? x.body.file : ""}`),
    ].join("\u0000");
    const had = memo?.get(ref);
    if (had !== undefined && had.from === from) {
      out.set(ref, had.tape);
      continue;
    }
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
      const code = translationLang(x.lang);
      const lang = langs.get(code) ?? new Map<number, { text: string; of: string }>();
      for (const s of file.segs) {
        const line = segs.get(s.t);
        if (line && stillTranslates(s.of, line.text)) lang.set(s.t, { text: s.text, of: s.of ?? "" });
      }
      if (lang.size) langs.set(code, lang);
    }
    for (const tr of addedTrs) {
      const file = r.translations.get(tr.body.file);
      if (!file) continue;
      const rawLang = tr.body.lang.trim();
      if (rawLang === "") {
        for (const s of file.segs) {
          if (s.text.trim() !== "" && !segs.has(s.t)) {
            segs.set(s.t, { t: s.t, d: 2000, sp: "1", text: s.text });
          }
        }
        continue;
      }
      const code = translationLang(rawLang);
      const lang = langs.get(code) ?? new Map<number, { text: string; of: string }>();
      for (const s of file.segs) {
        const line = segs.get(s.t);
        if (!s.of && tr.at < take.at) continue;
        if (line && stillTranslates(s.of, line.text)) lang.set(s.t, { text: s.text, of: s.of ?? "" });
      }
      if (lang.size) langs.set(code, lang);
    }
    const list = [...files.values()].sort((a, c) => a.n - c.n);
    const dur = list.reduce((m, p) => Math.max(m, p.t0 + p.dur), 0);
    const tape: ArcTape = {
      id: ref,
      source: take.cid,
      revision: addedTrs.length === 0 ? take.cid : sha256([take.cid, ...addedTrs.map((tr) => tr.cid)].join(":")),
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
      ...(b.text !== undefined || segs.size > 0 ? { text: true as const } : {}),
    };
    out.set(ref, tape);
    memo?.set(ref, { from, tape });
  }
  return out;
}

interface ValidReport {
  readonly item: LiveReport;
  readonly ref: string;
  readonly eventRef: string;
  readonly report: ArcLiveReport;
  readonly searchText: string;
}

function reportsOf(
  src: Records["reports"],
  calendar: readonly Happening[],
  city: CityNow,
  here: (ref: string) => string,
): { readonly byRef: ReadonlyMap<string, ArcLiveReport>; readonly valid: readonly ValidReport[] } {
  const byRef = new Map<string, ArcLiveReport>();
  const valid: ValidReport[] = [];
  if (!src || src.reports.length === 0) return { byRef, valid };

  const calByRef = new Map(calendar.map((e) => [e.ref, e]));
  const reviewers = new Set([...city.coordinators, ...(city.reviewers ?? [])]);
  const modsOf = (ev: Happening): Set<string> => {
    const out = new Set<string>(ev.hosts ?? [ev.host]);
    for (const m of ev.body.mods ?? []) out.add(m);
    for (const r of reviewers) out.add(r);
    return out;
  };

  const sorted = [...src.reports].sort((a, b) => b.body.archivedAt - a.body.archivedAt || b.at - a.at || compareCid(b.cid, a.cid));
  const seenEvent = new Set<string>();

  for (const rep of sorted) {
    const eventRef = here(rep.body.event);
    if (!eventRef || seenEvent.has(eventRef)) continue;
    const ev = calByRef.get(eventRef);
    if (!ev) continue;
    const mods = modsOf(ev);
    if (!mods.has(rep.by)) continue;
    seenEvent.add(eventRef);

    const hiddenIds = new Set(src.liveHides.filter((h) => mods.has(h.by)).map((h) => h.key));
    const pack = src.packs.get(rep.body.pack.file);
    const agreeHidden = pack?.agreeId !== undefined && hiddenIds.has(pack.agreeId);
    const agree = agreeHidden ? "" : (rep.body.agree ?? "");
    const id = refOf(rep);
    const arcRep: ArcLiveReport = {
      id,
      by: rep.by,
      event: eventRef,
      title: rep.body.title,
      about: rep.body.about ?? "",
      archivedAt: rep.body.archivedAt,
      people: rep.body.people,
      says: rep.body.says,
      undecided: rep.body.undecided ?? 0,
      agree,
      views: rep.body.views ?? [],
      packCid: rep.body.pack.file,
      ...(pack ? { pack } : {}),
      hiddenIds,
    };
    const quoteWords = pack
      ? pack.quotes
          .filter((q) => !hiddenIds.has(q.id))
          .map((q) => q.text)
          .join("\n")
      : "";
    const searchText = [formatLiveReportSummary({ ...rep.body, agree }), quoteWords].filter(Boolean).join("\n");
    byRef.set(id, arcRep);
    valid.push({ item: rep, ref: id, eventRef, report: arcRep, searchText });
  }
  return { byRef, valid };
}

const cityOwns = (e: Happening, city: string, residents: ReadonlySet<string>): boolean =>
  residents.has(e.host) || e.host === city || e.archived === true || e.standing === "on" || e.standing === "cancelled";

const onCalendar = (e: ArcEvent): boolean => (e.review === "ok" || e.review === "") && e.state !== "cancelled";

type CoordinatorAt = (did: string, at: number) => boolean;

const leads = (c: ArcChan, who: string, coordinator: boolean): boolean =>
  who !== "" && c.kind !== "event" && (isCommunityCollection(c) || c.kind === "set" ? coordinator : c.by === who);

interface Rule extends ArcAuto {
  readonly by: string;
}

function rulesOf(
  autos: readonly Item<AutoRecord>[],
  chans: ReadonlyMap<string, ArcChan>,
  byRef: ReadonlyMap<string, string>,
  here: (ref: string) => string,
  coordinatorAt: CoordinatorAt,
): Map<string, Rule> {
  const out = new Map<string, Rule>();
  for (const a of [...autos].sort(byTime)) {
    const id = byRef.get(here(a.key));
    const c = id === undefined ? undefined : chans.get(id);
    if (!c || !leads(c, a.by, coordinatorAt(a.by, a.at))) continue;
    const events = new Set<string>();
    for (const ref of a.body.events) {
      const ev = byRef.get(here(ref));
      if (ev !== undefined && chans.get(ev)?.kind === "event") events.add(ev);
    }
    const tags = new Map<string, string>();
    for (const raw of a.body.tags) {
      const tag = raw.trim();
      if (tag !== "" && !tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
    }
    out.set(c.id, { by: a.by, events: [...events], tags: [...tags.values()] });
  }
  for (const [id, rule] of out) if (rule.events.length === 0 && rule.tags.length === 0) out.delete(id);
  return out;
}

function ordersOf(
  orders: readonly Item<OrderRecord>[],
  chans: ReadonlyMap<string, ArcChan>,
  byRef: ReadonlyMap<string, string>,
  here: (ref: string) => string,
  coordinatorAt: CoordinatorAt,
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const o of [...orders].sort(byTime)) {
    const id = byRef.get(here(o.key));
    const c = id === undefined ? undefined : chans.get(id);
    if (!c || !leads(c, o.by, coordinatorAt(o.by, o.at))) continue;
    const place = new Map<string, number>();
    for (const ref of o.body.items) {
      const x = byRef.get(here(ref));
      if (x !== undefined && !place.has(x)) place.set(x, place.size);
    }
    out.set(c.id, place);
  }
  return out;
}

export function fold(city: CityNow, r: Records, how: Fold): World {
  const residents = new Set(city.residents);
  const coordinators = new Set(city.coordinators);
  const reviewers = new Set([...city.coordinators, ...(city.reviewers ?? [])]);
  const office = new Set([city.did, ...reviewers]);
  const chans = new Map<string, Chan>();
  const blocks = new Map<string, Block>();
  const events = new Map<string, ArcEvent>();
  const byRef = new Map<string, string>();
  const hereFn = how.here ?? ((ref: string) => ref);
  const tapes = tapesOf(r.tapes, hereFn, how.tapes, r.trs);
  const spaceNameByRef = new Map<string, string>();
  for (const sp of r.spaces ?? []) {
    if (!office.has(sp.by)) continue;
    const nm = sp.body.name.trim();
    if (!nm) continue;
    spaceNameByRef.set(refOf(sp), nm);
    if (!spaceNameByRef.has(sp.key)) spaceNameByRef.set(sp.key, nm);
  }
  const validReels = (r.reels ?? []).filter((rl) => office.has(rl.by));
  for (const reel of validReels) {
    const reelRef = refOf(reel);
    const synthRef = `${reel.by}~reel-${reel.key}`;
    const spaceName = (reel.body.spaceName ?? "").trim() || spaceNameByRef.get(reel.body.space) || "";
    const reelMeta: ArcReelMeta = {
      ref: reelRef,
      space: reel.body.space,
      spaceName,
      state: reel.body.state,
    };
    const from = [reel.cid, spaceName, reel.body.state].join("\u0000");
    const had = how.tapes?.get(synthRef);
    if (had !== undefined && had.from === from) {
      tapes.set(synthRef, had.tape);
      continue;
    }
    const files = new Map<number, ArcTapePart>();
    for (const p of reel.body.parts) {
      if (!files.has(p.n)) {
        files.set(p.n, { n: p.n, file: p.file, size: p.size, t0: p.t0, dur: p.dur, mime: p.mime, lv: p.lv });
      }
    }
    const list = [...files.values()].sort((a, c) => a.n - c.n || a.t0 - c.t0);
    const partsDur = list.reduce((m, p) => Math.max(m, p.t0 + p.dur), 0);
    const dur = partsDur > 0 ? partsDur : Math.max(0, reel.body.end - reel.body.start);
    const tape: ArcTape = {
      id: synthRef,
      revision: reel.cid,
      by: reel.by,
      event: "",
      at: reel.body.start,
      dur,
      parts: list,
      marks: [],
      segs: [],
      names: new Map(),
      langs: new Map(),
      tr: "",
      trText: [],
      reel: reelMeta,
    };
    tapes.set(synthRef, tape);
    how.tapes?.set(synthRef, { from, tape });
  }
  const { byRef: reports, valid: validReports } = reportsOf(r.reports, r.calendar, city, hereFn);

  const coordinatorAt = how.coordinatorAt ?? ((did: string) => coordinators.has(did));
  for (const c of resolveArchiveChannels(r.channels, r.edits, city.did, coordinatorAt)) {
    const ref = refOf(c);
    const id = idOf(ref);
    const base = {
      ...archiveCreditsOf(c.body),
      id,
      ref,
      by: c.by,
      owner: c.body.owner,
      at: c.at,
      updated: c.at,
      title: c.body.title,
      about: c.body.about ?? "",
      list: [],
      in: [],
      pending: c.pending,
    };
    if (c.body.set === true) {
      chans.set(id, { ...base, kind: "set", status: "closed", city: city.did });
    } else {
      chans.set(id, {
        ...base,
        kind: "channel",
        status: c.body.status === "closed" ? "closed" : "open",
        city: c.body.owner === city.did || residents.has(c.by) ? city.did : "",
      });
    }
    byRef.set(ref, id);
  }
  const eventPerformersByChanId = new Map<string, readonly Creator[]>();
  for (const e of r.calendar) {
    const id = idOf(e.ref);
    const seenPerformers = new Set<string>();
    const performers: Creator[] = [];
    for (const entry of e.body.agenda ?? []) {
      const rawDid = entry.by?.trim();
      const did = rawDid && isCreatorDid(rawDid) ? resolveCityDid(city, rawDid) : undefined;
      const name = entry.who?.trim();
      if ((!did && !name) || (did && seenPerformers.has(did))) continue;
      if (did) seenPerformers.add(did);
      performers.push({ ...(did ? { did } : {}), ...(name ? { name } : {}) });
    }
    if (performers.length > 0) eventPerformersByChanId.set(id, performers);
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
      tz: e.body.tz || how.tz,
      place: e.body.place,
      ...(e.body.tags && e.body.tags.length > 0 ? { tags: e.body.tags } : {}),
      review: e.standing === "on" || e.standing === "cancelled" ? "ok" : e.standing === "pending" ? "pending" : "no",
      state: e.standing === "cancelled" ? "cancelled" : "",
      polis: city.did,
      going: new Set(e.approved ?? e.joined),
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
      city: cityOwns(e, city.did, residents) ? city.did : "",
      ev,
      list: [],
      in: [],
      pending: false,
    });
    byRef.set(e.ref, id);
  }

  const normalizeCreators = (list: readonly Creator[] | undefined): readonly Creator[] | undefined => {
    const filtered = withoutCityCreators(list, city);
    if (!filtered?.length) return undefined;
    return filtered.map((person) => {
      const role = normalizeLegacyCompilerRole(person.roleName);
      return role === person.roleName || role === undefined ? person : { ...person, roleName: role };
    });
  };
  const normalizedCreditsOf = (body: unknown): CreatorCredits => {
    const { creator: original, ...rest } = archiveCreditsOf(body);
    const creator = normalizeCreators(original);
    return pruneAgentCollaborators({ ...rest, ...(creator ? { creator } : {}) });
  };

  const common = (item: Item<Material> | Item<FileMaterial> | Item<DeckRecord>, kind: ArcKind): Block => {
    const ref = refOf(item);
    const id = idOf(ref);
    byRef.set(ref, id);
    return {
      id,
      ref,
      revision: item.cid,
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
      sharer: cleanSharer(item.body.sharer),
      ...normalizedCreditsOf(item.body),
      pending: item.pending,
      ...(item.archived === true ? { archived: true } : {}),
    };
  };
  const here = how.here ?? ((ref: string) => ref);
  const fromOf: [Block, readonly string[]][] = [];
  const boundTakes = new Set<string>();
  const boundReports = new Set<string>();
  const validBySynth = new Map(validReports.map((v) => [`${v.item.by}~${liveReportArchiveKey(v.item.key)}`, v]));
  for (const item of r.items) {
    const b = common(item, item.body.kind === "note" ? "text" : item.body.kind);
    if (item.textSource) b.revision = sha256(`${item.cid}:${item.textSource}`);
    if (item.incomplete) b.incomplete = true;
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
      const take = item.key.startsWith("tape-") ? tapes.get(here(`${item.by}~${item.key.slice(5)}`)) : undefined;
      const rep = item.key.startsWith("live-") ? validBySynth.get(`${item.by}~${item.key}`) : undefined;
      if (take) {
        b.kind = "audio";
        b.take = take.id;
        b.dur = take.dur;
        if (!take.reel && (take.text === true || take.segs.length > 0)) b.transcribed = true;
        boundTakes.add(take.id);
      } else if (rep) {
        b.kind = "report";
        b.report = rep.ref;
        b.revision = sha256(`${b.revision}:${rep.item.cid}`);
        b.body = rep.report.about;
        b.desc = rep.searchText;
        b.pending ||= how.waiting(rep.report.packCid);
        boundReports.add(rep.ref);
      } else if (item.body.kind === "text" && item.body.publication) {
        b.publication = item.body.publication;
        b.pending ||= b.publication.figures.some((f) => how.waiting(f.cid));
      }
    }
    blocks.set(b.id, b);
    fromOf.push([b, item.body.from ?? []]);
  }
  const standaloneTakes: { readonly take: Take; readonly ref: string }[] = [];
  for (const take of r.tapes?.takes ?? []) {
    const takeRef = refOf(take);
    const tape = tapes.get(takeRef);
    if (!tape || boundTakes.has(tape.id) || tape.event === "") continue;
    const synthRef = `${take.by}~tape-${take.key}`;
    if (byRef.has(synthRef)) continue;
    const id = idOf(synthRef);
    byRef.set(synthRef, id);
    if (!byRef.has(takeRef)) byRef.set(takeRef, id);
    blocks.set(id, {
      id,
      ref: synthRef,
      revision: take.cid,
      by: take.by,
      at: take.at,
      kind: "audio",
      title: take.body.title.trim() || "录音",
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
      take: tape.id,
      dur: tape.dur,
      ...(!tape.reel && (tape.text === true || tape.segs.length > 0) ? { transcribed: true as const } : {}),
      from: [],
      in: [],
      state: "open",
      private: false,
      sharer: null,
      pending: take.pending,
      ...(take.archived === true ? { archived: true } : {}),
    });
    standaloneTakes.push({ take, ref: synthRef });
  }
  for (const reel of validReels) {
    const reelRef = refOf(reel);
    const synthRef = `${reel.by}~reel-${reel.key}`;
    const tape = tapes.get(synthRef);
    if (!tape?.reel || byRef.has(synthRef)) continue;
    const id = idOf(synthRef);
    byRef.set(synthRef, id);
    if (!byRef.has(reelRef)) byRef.set(reelRef, id);
    const pendingParts = tape.parts.some((p) => how.waiting(p.file));
    const spaceName = tape.reel.spaceName;
    blocks.set(id, {
      id,
      ref: synthRef,
      revision: reel.cid,
      by: reel.by,
      at: reel.at,
      kind: "audio",
      title: defaultVenueReelTitle(spaceName),
      body: "",
      url: "",
      pic: "",
      picType: "",
      desc: [spaceName, "Venue Recording", reel.body.state === "recording" ? "Recording live" : ""].filter(Boolean).join(" · "),
      site: "",
      w: 0,
      h: 0,
      ups: 0,
      done: false,
      take: tape.id,
      dur: tape.dur,
      ...(!tape.reel && (tape.text === true || tape.segs.length > 0) ? { transcribed: true as const } : {}),
      from: [],
      in: [],
      state: "open",
      private: false,
      sharer: null,
      pending: reel.pending || pendingParts,
      reel: tape.reel,
    });
  }
  const standaloneReports: { readonly entry: ValidReport; readonly ref: string }[] = [];
  for (const entry of validReports) {
    if (boundReports.has(entry.ref) || entry.eventRef === "") continue;
    const synthRef = `${entry.item.by}~${liveReportArchiveKey(entry.item.key)}`;
    if (byRef.has(synthRef)) continue;
    const id = idOf(synthRef);
    byRef.set(synthRef, id);
    blocks.set(id, {
      id,
      ref: synthRef,
      revision: entry.item.cid,
      by: entry.item.by,
      at: entry.item.at,
      kind: "report",
      title: entry.report.title.trim() || "现场讨论",
      body: entry.report.about,
      url: "",
      pic: "",
      picType: "",
      desc: entry.searchText,
      site: "",
      w: 0,
      h: 0,
      ups: 0,
      done: false,
      take: "",
      report: entry.ref,
      dur: 0,
      from: [],
      in: [],
      state: "open",
      private: false,
      sharer: null,
      pending: entry.item.pending || how.waiting(entry.report.packCid),
      ...(entry.item.archived === true ? { archived: true } : {}),
    });
    standaloneReports.push({ entry, ref: synthRef });
  }
  const standalonePosts: { readonly note: PostNoteItem; readonly ref: string; readonly eventRef: string }[] = [];
  for (const note of r.postNotes ?? []) {
    if (note.archived !== true && note.by !== city.did && !residents.has(note.by) && !coordinators.has(note.by)) continue;
    const receipts: ArcPostReceipt[] = (note.body.receipts ?? [])
      .map((rc) => ({
        platform: rc.platform,
        label: postPlatformLabel(rc.platform),
        id: rc.id,
        url: safe(rc.url),
        ...(rc.handle ? { handle: rc.handle } : {}),
      }))
      .filter((rc) => rc.url !== "");
    if (receipts.length === 0) continue;
    const synthRef = `${note.by}~${postNoteArchiveKey(note.key)}`;
    if (byRef.has(synthRef)) continue;
    const id = idOf(synthRef);
    byRef.set(synthRef, id);
    const rawNoteRef = refOf(note);
    if (!byRef.has(rawNoteRef)) byRef.set(rawNoteRef, id);
    const segments = note.body.segments.map((seg) => seg.trim()).filter((seg) => seg !== "");
    const fullText = (note.body.text?.trim() || segments.join("\n\n")).trim();
    const media: ArcPostMedia[] = (note.body.media ?? [])
      .filter((m) => m.cid.trim() !== "")
      .map((m) => ({
        cid: m.cid,
        mime: m.mime || "image/jpeg",
        alt: m.alt ?? "",
        ...(m.posterCid ? { posterCid: m.posterCid } : {}),
        ...(m.posterMime ? { posterMime: m.posterMime } : {}),
        width: m.width && m.width > 0 ? m.width : 0,
        height: m.height && m.height > 0 ? m.height : 0,
        size: m.size && m.size > 0 ? m.size : 0,
      }));
    const cover = media.find((m) => m.mime.startsWith("image/")) ?? media.find((m) => m.posterCid !== undefined);
    const pic = cover ? (cover.mime.startsWith("image/") ? cover.cid : (cover.posterCid ?? "")) : "";
    const picType = cover ? (cover.mime.startsWith("image/") ? cover.mime : (cover.posterMime ?? "image/jpeg")) : "";
    const site = [...new Set(receipts.map((rc) => rc.label))].join(" · ").slice(0, 80);
    const title = postNoteTitle(note.body) || site || "Post";
    const mediaWaiting = media.some((m) => how.waiting(m.cid) || (m.posterCid !== undefined && how.waiting(m.posterCid)));
    const postBlock: Block = {
      ...archiveCreditsOf(note.body),
      id,
      ref: synthRef,
      revision: note.cid,
      by: note.by,
      at: note.at,
      kind: "post",
      title,
      body: fullText,
      url: receipts[0]?.url ?? "",
      pic,
      picType,
      desc: fullText.slice(0, 400),
      site,
      w: cover?.width ?? 0,
      h: cover?.height ?? 0,
      ups: 0,
      done: false,
      take: "",
      post: {
        noteRef: rawNoteRef,
        segments: segments.length > 0 ? segments : fullText !== "" ? [fullText] : [],
        media,
        receipts,
      },
      dur: 0,
      from: [],
      in: [],
      state: "open",
      private: false,
      sharer: null,
      pending: note.pending || mediaWaiting,
      ...(note.archived === true ? { archived: true } : {}),
    };
    blocks.set(id, postBlock);
    fromOf.push([postBlock, note.body.from ?? []]);
    const eventRef = note.body.event !== undefined ? here(note.body.event) : "";
    if (eventRef !== "") standalonePosts.push({ note, ref: synthRef, eventRef });
  }
  for (const item of r.files) {
    const b = common(item, item.body.kind);
    b.body = item.body.about ?? "";
    b.pending ||= how.waiting(item.body.file.cid) || (item.body.cover !== undefined && how.waiting(item.body.cover.cid));
    if (item.body.kind === "image") {
      b.pic = item.body.file.cid;
      b.picType = item.body.file.type;
      b.w = item.body.w ?? 0;
      b.h = item.body.h ?? 0;
    } else if (item.body.kind === "video") {
      const file: ArcFile = {
        file: item.body.file.cid,
        size: item.body.file.size,
        type: item.body.file.type,
        name: item.body.file.name ?? "",
      };
      b.files = [file];
      b.dur = Math.max(0, item.body.dur ?? 0);
      b.w = item.body.w ?? item.body.cover?.w ?? 0;
      b.h = item.body.h ?? item.body.cover?.h ?? 0;
      if (item.body.cover) {
        b.pic = item.body.cover.cid;
        b.picType = item.body.cover.type;
      }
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
  const rawTakesByRef = new Map<string, Take>();
  for (const take of r.tapes?.takes ?? []) rawTakesByRef.set(refOf(take), take);
  const rawDecksByRef = new Map<string, Item<DeckRecord>>();
  const deckPlacings: { readonly deck: Item<DeckRecord>; readonly eventRef: string }[] = [];
  for (const item of r.decks ?? []) {
    rawDecksByRef.set(refOf(item), item);
    const b = common(item, "deck");
    b.body = item.body.about ?? "";
    const files: ArcFile[] = item.body.files.map((f) => ({
      file: f.cid,
      size: f.size,
      type: f.type,
      name: f.name ?? "",
    }));
    b.files = files;
    b.pages = Math.min(Math.max(item.body.pages ?? 0, 0), 2000);
    for (const f of files) b.pending ||= how.waiting(f.file);
    if (item.body.cover) {
      b.pic = item.body.cover.cid;
      b.picType = item.body.cover.type;
      b.w = item.body.cover.w;
      b.h = item.body.cover.h;
      b.pending ||= how.waiting(item.body.cover.cid);
    }
    const takeRef = item.body.take !== undefined ? here(item.body.take) : "";
    const tape = takeRef !== "" ? tapes.get(takeRef) : undefined;
    b.take = tape?.id ?? takeRef;
    b.dur = tape?.dur ?? 0;
    const rawTake = takeRef !== "" ? rawTakesByRef.get(takeRef) : undefined;
    const matchedTurn = turnsForDeck(rawTake?.body.turns, files[0]?.file, (ref) => here(ref) === b.ref);
    if (matchedTurn) {
      const end = matchedTurn.end ?? (tape && tape.dur > 0 ? tape.dur : (matchedTurn.flips.at(-1)?.t ?? 0) + 1000);
      const src = matchedTurn.src === "hand" || matchedTurn.src === "live" ? matchedTurn.src : "auto";
      const cleaned = cleanFlipSet(matchedTurn.flips, b.pages, end, src);
      if (cleaned) b.flip = cleaned;
    }
    const eventRef = item.body.event !== undefined ? here(item.body.event) : (tape?.event ?? "");
    if (eventRef !== "") deckPlacings.push({ deck: item, eventRef });
    blocks.set(b.id, b);
    fromOf.push([b, item.body.from ?? []]);
  }

  const sortedArts = [...(r.arts ?? [])].sort(byTime);
  const artGroups = new Map<string, Item<ArtRecord>[]>();
  for (const a of sortedArts) {
    const workKey = articleWorkGroupKey(a, here);
    const list = artGroups.get(workKey);
    if (list) list.push(a);
    else artGroups.set(workKey, [a]);
  }
  const articleBlockByMemberRef = new Map<string, string>();
  const splitRecapKeyByDeckRef = new Map<string, string>();
  const splitOwnersById = new Map<string, Set<string>>();
  const articleMetaById = new Map<
    string,
    {
      readonly workKey: string;
      readonly group: readonly Item<ArtRecord>[];
      readonly explicitKind: ArticleWorkKind | undefined;
      readonly hasExplicitWork: boolean;
      readonly hasExplicitTitle: boolean;
      readonly hasExplicitAbout: boolean;
      readonly hasExplicitCover: boolean;
      readonly hasExplicitPrivate: boolean;
      readonly editedTitle?: boolean;
    }
  >();
  const articlePlacings: {
    readonly workKey: string;
    readonly by: string;
    readonly at: number;
    readonly cid: string;
    readonly eventRef: string;
    readonly kept: boolean;
  }[] = [];
  const isEventHostForRef = (rawEvRef: string | undefined, who: string): boolean => {
    if (!rawEvRef) return false;
    const ev = events.get(idOf(here(rawEvRef)));
    return !!ev && (ev.host === who || (ev.hosts?.some((h) => resolveCityDid(city, h) === who) ?? false));
  };
  for (const [workKey, group] of artGroups) {
    const first = group[0];
    if (!first || byRef.has(workKey)) continue;
    const hasExplicitWork = group.some((a) => Boolean(a.body.work?.trim()));
    const rawDeckRef = group.map((a) => a.body.deck?.trim()).find((d) => d && d !== "");
    const linkedDeckRef = rawDeckRef ? here(rawDeckRef) : undefined;
    const linkedDeckItem = linkedDeckRef ? rawDecksByRef.get(linkedDeckRef) : undefined;
    const linkedDeckBlock = linkedDeckRef ? blocks.get(idOf(linkedDeckRef)) : undefined;
    if (!hasExplicitWork && rawDeckRef && !linkedDeckBlock) continue;
    if (!hasExplicitWork && linkedDeckBlock?.archived && !group.some((a) => a.by === city.did)) continue;
    const trustedOwner =
      !hasExplicitWork && linkedDeckBlock
        ? linkedDeckBlock.by
        : (group.find((a) => a.by === city.did || residents.has(a.by) || coordinators.has(a.by) || isEventHostForRef(a.body.event, a.by))
            ?.by ?? first.by);
    const seedRec = group.find((a) => a.by === trustedOwner) ?? first;
    const explicitKind = group.map((a) => a.body.kind).find((k) => k !== undefined);
    const rawEvent =
      group.map((a) => a.body.event?.trim()).find((ev) => ev && ev !== "") ??
      linkedDeckItem?.body.event ??
      (linkedDeckBlock?.take ? tapes.get(linkedDeckBlock.take)?.event : undefined);
    const eventRef = rawEvent ? here(rawEvent) : "";
    const initialKind: ArticleWorkKind = explicitKind ?? (linkedDeckRef || eventRef ? "recap" : "article");
    const rawSlides = group.map((a) => a.body.slides).find((sl) => sl !== undefined) ?? linkedDeckItem?.body.files[0];
    const files: ArcFile[] | undefined = rawSlides
      ? [{ file: rawSlides.cid, size: rawSlides.size, type: rawSlides.type, name: rawSlides.name ?? "" }]
      : undefined;
    const rawPages = group.map((a) => a.body.pages).find((p) => p !== undefined) ?? linkedDeckItem?.body.pages;
    const pages = rawPages !== undefined ? Math.min(Math.max(rawPages, 0), 2000) : undefined;
    const explicitCover = group.map((a) => a.body.cover).find((c) => c !== undefined);
    const rawCover = explicitCover ?? linkedDeckItem?.body.cover;
    const titleFromArts = group.map((a) => a.body.title?.trim()).find((t) => t && t !== "");
    const aboutFromArts = group.map((a) => a.body.about?.trim()).find((ab) => ab !== undefined);
    const eventTitle = eventRef ? chans.get(idOf(eventRef))?.title : undefined;
    const fallbackTitle = linkedDeckBlock?.title || eventTitle || (initialKind === "recap" ? "Recap" : "Article");
    const id = idOf(workKey);
    const latestAt = group.reduce((m, a) => Math.max(m, a.at), seedRec.at);
    const explicitPrivate = group.map((a) => a.body.private).find((p) => p !== undefined);
    const artBlock: Block = {
      id,
      ref: workKey,
      revision: seedRec.cid,
      by: trustedOwner,
      at: latestAt,
      kind: initialKind,
      title: titleFromArts || fallbackTitle,
      body: aboutFromArts ?? "",
      url: "",
      pic: rawCover?.cid ?? "",
      picType: rawCover?.type ?? "",
      ...(explicitCover?.cid ? { coverCid: explicitCover.cid } : {}),
      desc: "",
      site: "",
      w: rawCover?.w ?? 0,
      h: rawCover?.h ?? 0,
      ups: 0,
      done: false,
      take: linkedDeckBlock?.take ?? "",
      dur: linkedDeckBlock?.dur ?? 0,
      ...(files ? { files } : {}),
      ...(pages !== undefined ? { pages } : {}),
      ...(linkedDeckRef ? { deckRef: linkedDeckRef } : {}),
      from: [],
      in: [],
      state: "open",
      private: explicitPrivate !== undefined ? explicitPrivate === true : !hasExplicitWork && linkedDeckBlock?.private === true,
      sharer: cleanSharer(seedRec.body.sharer) ?? linkedDeckBlock?.sharer ?? null,
      pending: seedRec.pending || (files?.[0] ? how.waiting(files[0].file) : false) || (rawCover ? how.waiting(rawCover.cid) : false),
      ...(seedRec.archived === true ? { archived: true } : {}),
    };
    byRef.set(workKey, id);
    blocks.set(id, artBlock);
    for (const a of group) articleBlockByMemberRef.set(refOf(a), id);
    if (!hasExplicitWork && linkedDeckRef) {
      if (linkedDeckBlock) splitRecapKeyByDeckRef.set(linkedDeckRef, workKey);
      const owners = new Set<string>([trustedOwner, ...(linkedDeckBlock ? [linkedDeckBlock.by] : [])]);
      for (const a of group) {
        if (a.by === first.by || a.by === city.did || residents.has(a.by) || coordinators.has(a.by) || isEventHostForRef(rawEvent, a.by)) {
          owners.add(a.by);
        }
      }
      splitOwnersById.set(id, owners);
    }
    articleMetaById.set(id, {
      workKey,
      group,
      explicitKind,
      hasExplicitWork,
      hasExplicitTitle: Boolean(titleFromArts),
      hasExplicitAbout: aboutFromArts !== undefined,
      hasExplicitCover: explicitCover !== undefined,
      hasExplicitPrivate: explicitPrivate !== undefined,
    });
    const collectedFrom: string[] = [];
    if (linkedDeckRef) collectedFrom.push(linkedDeckRef);
    for (const a of group) {
      for (const f of a.body.from ?? []) {
        if (!collectedFrom.includes(f)) collectedFrom.push(f);
      }
    }
    fromOf.push([artBlock, collectedFrom]);
    if (eventRef !== "") {
      articlePlacings.push({
        workKey,
        by: trustedOwner,
        at: seedRec.at,
        cid: seedRec.cid,
        eventRef,
        kept: seedRec.archived === true || linkedDeckItem?.archived === true,
      });
    }
  }
  const blockIdOfKey = (rawKey: string): string | undefined => {
    const resolved = here(rawKey);
    return byRef.get(resolved) ?? byRef.get(rawKey) ?? articleBlockByMemberRef.get(resolved) ?? articleBlockByMemberRef.get(rawKey);
  };
  const editedTitleBlocks = new Set<string>();
  const editedBodyBlocks = new Set<string>();
  const editedCoverBlocks = new Set<string>();
  const isFoldBlockOwner = (b: Block, who: string): boolean => b.by === who || splitOwnersById.get(b.id)?.has(who) === true;

  for (const e of [...r.edits].sort(byTime)) {
    const id = blockIdOfKey(e.key);
    const b = id === undefined ? undefined : blocks.get(id);
    if (!b) continue;
    const own = isFoldBlockOwner(b, e.by);
    if (!own && (b.archived === true || !coordinators.has(e.by))) continue;
    b.revision = sha256(`${b.revision}:${e.cid}`);
    if (e.body.title !== undefined && e.body.title.trim() !== "") {
      b.title = e.body.title;
      b.titleEdited = true;
      editedTitleBlocks.add(b.id);
    }
    const validPic =
      e.body.pic !== undefined &&
      e.body.pic.cid.length > 0 &&
      e.body.pic.type.startsWith("image/") &&
      e.body.pic.size > 0 &&
      e.body.pic.w > 0 &&
      e.body.pic.h > 0
        ? e.body.pic
        : undefined;
    if (
      (own || !b.private) &&
      (b.kind === "video" || b.kind === "file" || b.kind === "deck" || b.kind === "recap" || b.kind === "article") &&
      e.at >= b.at
    ) {
      if (validPic) {
        b.pic = validPic.cid;
        b.picType = validPic.type;
        if (!b.w || !b.h || b.kind === "deck" || b.kind === "file" || b.kind === "recap" || b.kind === "article") {
          b.w = validPic.w;
          b.h = validPic.h;
        }
        if (b.kind === "recap" || b.kind === "article") {
          const hasImageBlock = [...blocks.values()].some((x) => x.kind === "image" && x.pic === validPic.cid);
          if (hasImageBlock) delete b.coverCid;
          else b.coverCid = validPic.cid;
        }
        b.pending ||= how.waiting(b.pic);
        editedCoverBlocks.add(b.id);
      } else if (own && e.body.bare === true) {
        b.pic = "";
        b.picType = "";
        delete b.coverCid;
        if (b.kind === "deck" || b.kind === "file" || b.kind === "recap" || b.kind === "article") {
          b.w = 0;
          b.h = 0;
        }
        editedCoverBlocks.add(b.id);
      }
    }
    if (b.kind === "file" && (e.body.docRole === "slides" || e.body.docRole === "file") && (own || !b.private) && e.at >= b.at) {
      b.docRole = e.body.docRole;
    }
    if (!own) {
      if (!b.private && b.kind === "link" && validPic && e.at >= b.at) {
        b.pic = validPic.cid;
        b.picType = validPic.type;
        b.pending ||= how.waiting(b.pic);
        b.w = validPic.w;
        b.h = validPic.h;
      }
      continue;
    }
    if (e.body.body !== undefined) {
      b.body = e.body.body;
      b.bodyEdited = true;
      editedBodyBlocks.add(b.id);
      delete b.incomplete;
    }
    if (e.body.catalog && !b.private && (b.kind === "file" || b.kind === "link" || b.kind === "image" || isArchiveText(b.kind))) {
      b.catalog = e.body.catalog;
      Object.assign(b, catalogCredits(b, b.catalog));
    }
    if (b.kind === "file" && b.files?.[0] && presentationFile(b.files[0]) === "pptx" && e.body.pics?.length) {
      const pages = e.body.pics.slice(0, Math.min(PREVIEW_PAGES, b.pages ?? 0));
      if (pages.length && pages.every(isSlidePreview)) {
        b.previewPages = pages.map(({ cid, type, size, w, h }) => ({ cid, type, size, w, h }));
        b.pending ||= e.pending || pages.some((p) => how.waiting(p.cid));
      }
    }
    if (b.kind === "link") {
      if (e.body.desc !== undefined) b.desc = e.body.desc.slice(0, 400);
      if (e.body.site !== undefined) b.site = e.body.site.slice(0, 80);
      if (e.body.cache) {
        const hydrated = r.linkCaches?.get(e.body.cache.file);
        const author = e.body.cache.author ?? hydrated?.author;
        b.linkCache = {
          file: e.body.cache.file,
          size: e.body.cache.size,
          chars: e.body.cache.chars,
          ...(author !== undefined ? { author } : {}),
        };
        if (hydrated?.text) b.cachedText = hydrated.text;
        b.pending ||= how.waiting(e.body.cache.file);
      }
      if (e.body.pics && e.body.pics.length > 0 && e.body.bare !== true) {
        b.linkPics = e.body.pics.map((p) => ({
          cid: p.cid,
          type: p.type,
          size: p.size,
          w: p.w,
          h: p.h,
        }));
        for (const p of e.body.pics) b.pending ||= how.waiting(p.cid);
      }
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
        delete b.linkPics;
      } else if (!b.pic && e.body.pics && e.body.pics[0]) {
        const firstPic = e.body.pics[0];
        b.pic = firstPic.cid;
        b.picType = firstPic.type;
        b.pending ||= how.waiting(b.pic);
        b.w = firstPic.w;
        b.h = firstPic.h;
      }
    }
  }

  const conns = new Map<string, Conn>();
  type Placing = {
    readonly chan: string;
    readonly to: string;
    readonly by: string;
    readonly at: number;
    readonly cid: string;
    readonly off: boolean;
    readonly kept?: boolean;
    readonly named?: boolean;
  };
  const placings: Placing[] = [];
  const namedEventRefs = new Map<Block, string>();
  const takenOut = new Map<string, Set<string>>();
  for (const c of r.connects) {
    const chan = here(c.body.chan);
    const to = here(c.body.to);
    placings.push({ chan, to, by: c.by, at: c.at, cid: c.cid, off: c.body.off === true });
    const chanId = byRef.get(chan);
    const chanObj = chanId !== undefined ? chans.get(chanId) : undefined;
    const splitKey = `deck:${to}`;
    if (chanObj?.kind === "event" && byRef.has(splitKey)) {
      placings.push({ chan, to: splitKey, by: c.by, at: c.at, cid: c.cid, off: c.body.off === true });
    }
  }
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
  for (const { take, ref: synthRef } of standaloneTakes) {
    const eventRef = here(take.body.event);
    if (eventRef !== "")
      placings.push({
        chan: eventRef,
        to: synthRef,
        by: take.by,
        at: take.at,
        cid: take.cid,
        off: false,
        named: true,
        ...(take.archived === true ? { kept: true } : {}),
      });
  }
  for (const { deck, eventRef } of deckPlacings) {
    placings.push({
      chan: eventRef,
      to: refOf(deck),
      by: deck.by,
      at: deck.at,
      cid: deck.cid,
      off: false,
      named: true,
      ...(deck.archived === true ? { kept: true } : {}),
    });
  }
  for (const { entry, ref: synthRef } of standaloneReports) {
    placings.push({
      chan: entry.eventRef,
      to: synthRef,
      by: entry.item.by,
      at: entry.item.at,
      cid: entry.item.cid,
      off: false,
      named: true,
      ...(entry.item.archived === true ? { kept: true } : {}),
    });
  }
  for (const { note, ref: synthRef, eventRef } of standalonePosts) {
    placings.push({
      chan: eventRef,
      to: synthRef,
      by: note.by,
      at: note.at,
      cid: note.cid,
      off: false,
      named: true,
      ...(note.archived === true ? { kept: true } : {}),
    });
  }
  for (const ap of articlePlacings) {
    placings.push({
      chan: ap.eventRef,
      to: ap.workKey,
      by: ap.by,
      at: ap.at,
      cid: ap.cid,
      off: false,
      named: true,
      ...(ap.kept ? { kept: true } : {}),
    });
  }
  for (const p of placings.sort(byTime)) {
    const chanId = byRef.get(p.chan);
    const toId = byRef.get(p.to) ?? articleBlockByMemberRef.get(p.to);
    const c = chanId === undefined ? undefined : chans.get(chanId);
    if (toId === undefined) continue;
    const b = blocks.get(toId);
    if (p.named && b) namedEventRefs.set(b, p.chan);
    if (!c) continue;
    const sub = b ? undefined : chans.get(toId);
    if (!b && !sub) continue;
    if (sub && (c.kind !== "set" || sub.kind === "set")) continue;
    const k = `${c.id}|${toId}`;
    const manages = isCommunityCollection(c) || c.kind === "set" ? coordinatorAt(p.by, p.at) : coordinators.has(p.by);
    if (p.off) {
      const was = conns.get(k);
      if (was && (was.by === p.by || (c.kind === "event" ? c.by === p.by : leads(c, p.by, manages)))) conns.delete(k);
      if (b && leads(c, p.by, manages)) takenOut.set(c.id, (takenOut.get(c.id) ?? new Set()).add(toId));
      continue;
    }
    if (!p.kept && !mayPut(c, p.by, city.did, residents, manages)) continue;
    if (b) takenOut.get(c.id)?.delete(toId);
    const had = conns.get(k);
    if (!had) conns.set(k, { chan: c.id, ...(b ? { block: toId } : { sub: toId }), by: p.by, at: p.at, own: !!b && p.by === b.by });
    else if (b && p.by === b.by) had.own = true;
  }
  const validEventChanIds = new Set(events.keys());
  const seasons = r.seasons ?? new Set<string>();
  const eventConnsByBlock = new Map<string, EventConnectionCandidate[]>();
  for (const conn of conns.values()) {
    if (conn.block === undefined || !validEventChanIds.has(conn.chan)) continue;
    const cand: EventConnectionCandidate = { chan: conn.chan, by: conn.by, at: conn.at };
    const list = eventConnsByBlock.get(conn.block);
    if (list) list.push(cand);
    else eventConnsByBlock.set(conn.block, [cand]);
  }
  for (const [b, namedRef] of namedEventRefs) {
    const namedChanId = byRef.get(namedRef);
    if (namedChanId !== undefined && validEventChanIds.has(namedChanId)) {
      if (conns.has(`${namedChanId}|${b.id}`)) b.event = namedChanId;
      continue;
    }
    if (namedChanId !== undefined) continue;
    const resolved = resolveEffectiveEventRef({
      directEventRef: namedRef,
      itemBy: b.by,
      validEvents: validEventChanIds,
      seasonRefs: seasons,
      coordinators,
      cityDid: city.did,
      connections: eventConnsByBlock.get(b.id) ?? [],
    });
    if (resolved.missingEvent) b.missingEvent = true;
    else if (resolved.eventRef) b.event = resolved.eventRef;
  }
  const rules = rulesOf(r.autos ?? [], chans, byRef, here, coordinatorAt);
  if (rules.size > 0) {
    const inEvent = new Map<string, { readonly block: string; readonly at: number }[]>();
    for (const x of conns.values()) {
      if (x.block === undefined || !events.has(x.chan)) continue;
      const list = inEvent.get(x.chan) ?? [];
      list.push({ block: x.block, at: x.at });
      inEvent.set(x.chan, list);
    }
    const tagged = new Map<string, string[]>();
    for (const c of chans.values()) {
      if (c.kind !== "event" || !c.ev || c.city !== city.did || !onCalendar(c.ev)) continue;
      for (const raw of c.ev.tags ?? []) {
        const tag = raw.trim().toLowerCase();
        if (tag !== "") tagged.set(tag, [...(tagged.get(tag) ?? []), c.id]);
      }
    }
    for (const [chanId, rule] of rules) {
      const c = chans.get(chanId);
      if (!c) continue;
      c.auto = { events: rule.events, tags: rule.tags };
      const from = new Set(rule.events);
      for (const tag of rule.tags) for (const id of tagged.get(tag.toLowerCase()) ?? []) from.add(id);
      const out = takenOut.get(chanId);
      const got = new Map<string, Conn>();
      for (const ev of from)
        for (const x of inEvent.get(ev) ?? []) {
          if (conns.has(`${chanId}|${x.block}`) || out?.has(x.block)) continue;
          const had = got.get(x.block);
          if (!had || x.at < had.at) got.set(x.block, { chan: chanId, block: x.block, by: rule.by, at: x.at, own: false, auto: true });
        }
      for (const [block, x] of got) conns.set(`${chanId}|${block}`, x);
    }
  }
  for (const x of conns.values()) {
    const c = chans.get(x.chan);
    if (!c) continue;
    c.list.push(x);
    c.updated = Math.max(c.updated, x.at);
    const target = x.block !== undefined ? blocks.get(x.block) : x.sub !== undefined ? chans.get(x.sub) : undefined;
    target?.in.push(x);
  }
  const orders = ordersOf(r.orders ?? [], chans, byRef, here, coordinatorAt);
  for (const c of chans.values()) {
    c.list.sort((a, b) => b.at - a.at);
    const place = orders.get(c.id);
    if (!place) continue;
    c.ordered = true;
    const at = (x: ArcConn): number => place.get(x.block ?? x.sub ?? "") ?? -1;
    c.list.sort((a, b) => at(a) - at(b));
  }

  const w = { chans, blocks, conns, comments: new Map<string, ArcComment[]>(), cities: new Map(), events, city, byRef, tapes, reports };
  w.cities.set(city.did, { id: city.did, name: city.label, members: residents, coordinators, reviewers });

  for (const s of [...r.sharers].sort(byTime)) {
    const id = blockIdOfKey(s.key);
    const b = id === undefined ? undefined : blocks.get(id);
    if (b && !b.archived && (isFoldBlockOwner(b, s.by) || steers(w, b, s.by))) b.sharer = cleanSharer(s.body.sharer);
  }

  const corrections = archiveCreditUpdates(r.credits ?? []);
  for (const f of [...(r.flips ?? [])].sort(byTime)) {
    const id = byRef.get(here(f.key));
    const b = id === undefined ? undefined : blocks.get(id);
    if (b?.kind !== "deck" || b.archived || !canFlip(w, b, f.by)) continue;
    const cleaned = cleanFlipSet(f.body.flips, b.pages ?? 0, f.body.end, f.body.src ?? "hand");
    if (cleaned) b.flip = cleaned;
  }

  const langPriority = (lang: string): number => (lang === "en" ? 0 : lang === "zh-Hans" ? 1 : lang !== "" ? 2 : 3);
  const normCreditName = (raw: string | undefined): string => (raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const resolveEditionCredits = (options: {
    readonly baseCredits: CreatorCredits;
    readonly cleared: boolean;
    readonly workKind: ArticleWorkKind;
    readonly signerBy: string;
    readonly sharerDid?: string | undefined;
    readonly parentDeckCredits?: CreatorCredits | undefined;
    readonly eventPerformers?: readonly Creator[] | undefined;
  }): CreatorCredits => {
    const { baseCredits, cleared, workKind, signerBy, sharerDid, parentDeckCredits, eventPerformers } = options;
    if (cleared) return {};
    const rawOwnCreators = normalizeCreators(baseCredits.creator);
    if (workKind === "recap") {
      const didByName = new Map<string, string | null>();
      for (const cand of [...(parentDeckCredits?.creator ?? []), ...(eventPerformers ?? [])]) {
        if (!cand.did) continue;
        const key = normCreditName(cand.name);
        if (!key) continue;
        const had = didByName.get(key);
        if (had === undefined) {
          didByName.set(key, cand.did);
        } else if (had !== null && resolveCityDid(city, had) !== resolveCityDid(city, cand.did)) {
          didByName.set(key, null);
        }
      }
      const ownCreators = rawOwnCreators?.map((person) => {
        if (person.did || !person.name) return person;
        const matchedDid = didByName.get(normCreditName(person.name));
        return matchedDid ? { ...person, did: matchedDid } : person;
      });
      const hasAnySpeakerOrAuthor =
        ownCreators?.some((c) => {
          const role = classifyCreatorRole(c.roleName);
          return role === "speaker" || role === "author";
        }) === true;
      const hasDidSpeakerOrAuthor =
        ownCreators?.some((c) => {
          if (!c.did) return false;
          const role = classifyCreatorRole(c.roleName);
          return role === "speaker" || role === "author";
        }) === true;
      const fallback: Creator[] = [];
      if (!hasDidSpeakerOrAuthor) {
        if (parentDeckCredits?.creator?.length) {
          for (const c of parentDeckCredits.creator) {
            if (hasAnySpeakerOrAuthor && !c.did) continue;
            const role = classifyCreatorRole(c.roleName);
            if (role === "speaker" || role === "author") {
              fallback.push({
                ...c,
                roleName: c.roleName ? (normalizeLegacyCompilerRole(c.roleName) ?? c.roleName) : CREATOR_ROLE_LABELS.speaker,
              });
            } else if (!ownCreators?.length) {
              const norm = normalizeLegacyCompilerRole(c.roleName);
              fallback.push(norm && norm !== c.roleName ? { ...c, roleName: norm } : c);
            }
          }
        }
        if (
          !fallback.some((c) => Boolean(c.did)) &&
          eventPerformers?.length &&
          (!parentDeckCredits || eventPerformers.length === 1 || !ownCreators?.length || hasAnySpeakerOrAuthor)
        ) {
          for (const p of eventPerformers) {
            if (hasAnySpeakerOrAuthor && !p.did) continue;
            if (!p.did && !p.name) continue;
            fallback.push({
              ...(p.did ? { did: p.did } : {}),
              ...(p.name ? { name: p.name } : {}),
              roleName: CREATOR_ROLE_LABELS.speaker,
            });
          }
        }
      }
      const merged: Creator[] = [];
      const seenSubjects = new Set<string>();
      const seenNames = new Set<string>();
      const orderedCandidates = hasAnySpeakerOrAuthor ? [...(ownCreators ?? []), ...fallback] : [...fallback, ...(ownCreators ?? [])];
      for (const person of orderedCandidates) {
        const roleBucket = classifyCreatorRole(person.roleName);
        const nameKey = person.name ? `${normCreditName(person.name)}\0${roleBucket}` : "";
        if (person.did) {
          const subject = resolveCityDid(city, person.did);
          const key = `${subject}\0${roleBucket}`;
          if (seenSubjects.has(key)) continue;
          seenSubjects.add(key);
          if (nameKey) seenNames.add(nameKey);
        } else if (person.name) {
          if (seenNames.has(nameKey)) continue;
          seenNames.add(nameKey);
        }
        merged.push(person);
      }
      const creditText = baseCredits.creditText ?? parentDeckCredits?.creditText;
      return pruneAgentCollaborators({
        ...baseCredits,
        ...(merged.length > 0 ? { creator: merged } : {}),
        ...(creditText ? { creditText } : {}),
      });
    }
    if (rawOwnCreators?.length || baseCredits.creditText || baseCredits.agent || baseCredits.contributor || baseCredits.translator)
      return baseCredits;
    const candidateDid = sharerDid && isCreatorDid(sharerDid) ? sharerDid : signerBy;
    const humanPublisher =
      candidateDid !== city.did &&
      (residents.has(signerBy) || coordinators.has(signerBy) || residents.has(candidateDid) || coordinators.has(candidateDid));
    if (humanPublisher && isCreatorDid(candidateDid)) {
      return { creator: [{ did: candidateDid, roleName: CREATOR_ROLE_LABELS.author }] };
    }
    return {};
  };

  interface AcceptedArticleGroup {
    readonly artBlock: Block;
    readonly workKey: string;
    readonly linkedDeck: Block | undefined;
    readonly accepted: ReadonlyMap<
      string,
      {
        readonly art: Item<ArtRecord>;
        readonly lang: string;
        readonly at: number;
        readonly pending: boolean;
        readonly baseCredits: CreatorCredits;
        readonly cleared: boolean;
      }
    >;
  }
  const acceptedArticleById = new Map<string, AcceptedArticleGroup>();

  for (const [id, meta] of articleMetaById) {
    const artBlock = blocks.get(id);
    if (!artBlock) continue;
    if (!meta.explicitKind) {
      artBlock.kind = artBlock.deckRef || artBlock.event || artBlock.in.some((x) => events.has(x.chan)) ? "recap" : "article";
    }
    const linkedDeck = artBlock.deckRef ? blocks.get(idOf(artBlock.deckRef)) : undefined;
    if (linkedDeck) {
      if (!meta.hasExplicitTitle && !editedTitleBlocks.has(artBlock.id)) artBlock.title = linkedDeck.title;
      if (!meta.hasExplicitAbout && !artBlock.body && linkedDeck.body) artBlock.body = linkedDeck.body;
      if (!meta.hasExplicitCover && !editedCoverBlocks.has(artBlock.id)) {
        artBlock.pic = linkedDeck.pic;
        artBlock.picType = linkedDeck.picType;
        artBlock.w = linkedDeck.w;
        artBlock.h = linkedDeck.h;
      }
    }
    const canEditGroup = (who: string): boolean => who === city.did || canEditArticle(w, artBlock, who);
    const accepted = new Map<
      string,
      {
        readonly art: Item<ArtRecord>;
        readonly lang: string;
        readonly at: number;
        readonly pending: boolean;
        readonly baseCredits: CreatorCredits;
        readonly cleared: boolean;
      }
    >();
    const loadedArticles = new Map<string, ArticleFile>();
    for (const a of meta.group) {
      if (linkedDeck?.archived && a.by !== city.did) continue;
      if (!canEditGroup(a.by) && !residents.has(a.by)) continue;
      const lang = a.body.lang === "" ? "" : translationLang(a.body.lang.trim());
      const file = r.articles?.get(a.body.file);
      const had = loadedArticles.get(lang);
      const may = canEditGroup(a.by) || (!accepted.has(lang) && residents.has(a.by));
      if (!may || (file && newerArticle(had, file) !== file)) continue;
      artBlock.revision = sha256(`${artBlock.revision}:${a.cid}`);
      const update = artBlock.archived
        ? undefined
        : corrections(
            refOf(a),
            (by) => canCreditArticle(w, artBlock, by, a.by) || (linkedDeck ? canCreditArticle(w, linkedDeck, by, a.by) : false),
            a,
          );
      if (update) artBlock.revision = sha256(`${artBlock.revision}:${update.cid}`);
      const rawUpdateCredits = update?.credits;
      const cleared = rawUpdateCredits !== undefined && Object.keys(rawUpdateCredits).length === 0;
      const baseCredits = normalizedCreditsOf(rawUpdateCredits ?? a.body);
      const at = accepted.get(lang)?.at ?? a.at;
      const pending = a.pending || how.waiting(a.body.file);
      accepted.set(lang, { art: a, lang, at, pending, baseCredits, cleared });
      if (file) {
        const { supplement, ...text } = file;
        loadedArticles.set(lang, supplement && canEditGroup(a.by) ? file : text);
      } else if (had) {
        loadedArticles.delete(lang);
      }
    }
    if (accepted.size === 0) {
      blocks.delete(id);
      byRef.delete(meta.workKey);
      for (const x of artBlock.in) {
        conns.delete(`${x.chan}|${id}`);
        const c = chans.get(x.chan);
        if (c) c.list = c.list.filter((item) => item.block !== id);
      }
      continue;
    }
    if (loadedArticles.size > 0) {
      artBlock.articles = loadedArticles;
      const primaryKeys = [...new Set(["en", "", "zh-Hans", ...[...loadedArticles.keys()].sort()])];
      if (!meta.hasExplicitTitle && !editedTitleBlocks.has(artBlock.id)) {
        for (const k of primaryKeys) {
          const msTitle = loadedArticles.get(k)?.title?.trim();
          if (msTitle) {
            artBlock.title = msTitle;
            break;
          }
        }
      }
      if (!meta.hasExplicitAbout && !editedBodyBlocks.has(artBlock.id) && !artBlock.body) {
        for (const k of primaryKeys) {
          const msLead = loadedArticles.get(k)?.lead?.trim();
          if (msLead) {
            artBlock.body = msLead;
            break;
          }
        }
      }
    }
    acceptedArticleById.set(id, { artBlock, workKey: meta.workKey, linkedDeck, accepted });
  }

  type Marking = { readonly key: string; readonly by: string; readonly at: number; readonly cid: string; readonly to: ArcMarkTo };
  const marking: Marking[] = [
    ...r.marks.map((m) => ({ key: m.key, by: m.by, at: m.at, cid: m.cid, to: m.body.to })),
    ...r.hides.map((h) => ({ key: h.key, by: h.by, at: h.at, cid: h.cid, to: "hide" as const })),
  ];
  const whoFn = how.who ?? ((d: string) => d);
  const archivedByLinkedRef = new Map<string, Block>();
  for (const b of blocks.values()) {
    if (!b.archived) continue;
    const linked = whoFn(b.by);
    if (linked !== b.by) archivedByLinkedRef.set(`${linked}~${b.ref.slice(b.by.length + 1)}`, b);
  }
  const taken = new Set<string>();
  const explicitlyOpenedBlocks = new Set<string>();
  for (const m of marking.sort(byTime)) {
    const id = blockIdOfKey(m.key);
    const b = id === undefined ? undefined : blocks.get(id);
    if (!b) {
      const archived = m.to === "drop" ? archivedByLinkedRef.get(m.key) : undefined;
      if (archived && whoFn(archived.by) === m.by) {
        archived.state = "drop";
        archived.markedBy = m.by;
        archived.markedAt = m.at;
      }
      continue;
    }
    if (b.archived) continue;
    const own = isFoldBlockOwner(b, m.by);
    if (own && (m.to === "mine" || m.to === "open")) {
      b.private = m.to === "mine";
      if (m.to === "mine") explicitlyOpenedBlocks.delete(b.id);
    }
    if (m.to === "mine") continue;
    if (own || markable(w, b, m.by, m.to)) {
      b.state = m.to as ArcState;
      b.markedBy = m.by;
      b.markedAt = m.at;
      if (m.to === "open") explicitlyOpenedBlocks.add(b.id);
      else explicitlyOpenedBlocks.delete(b.id);
      if (!own) taken.add(b.id);
    }
  }
  for (const [id, meta] of articleMetaById) {
    if (meta.hasExplicitWork) continue;
    const artBlock = blocks.get(id);
    const linkedDeck = artBlock?.deckRef ? blocks.get(idOf(artBlock.deckRef)) : undefined;
    if (!artBlock || !linkedDeck) continue;
    if (linkedDeck.state === "drop") {
      artBlock.state = "drop";
      if (linkedDeck.markedBy !== undefined) artBlock.markedBy = linkedDeck.markedBy;
      if (linkedDeck.markedAt !== undefined) artBlock.markedAt = linkedDeck.markedAt;
    } else if (linkedDeck.state === "hide" && !artBlock.markedBy && !explicitlyOpenedBlocks.has(artBlock.id)) {
      artBlock.state = "hide";
      if (linkedDeck.markedBy !== undefined) artBlock.markedBy = linkedDeck.markedBy;
      if (linkedDeck.markedAt !== undefined) artBlock.markedAt = linkedDeck.markedAt;
    }
    if (linkedDeck.private && !meta.hasExplicitPrivate && !explicitlyOpenedBlocks.has(artBlock.id)) {
      artBlock.private = true;
    }
  }
  for (const b of blocks.values()) {
    if (!taken.has(b.id) && submits(w, b)) b.waiting = true;
    if (b.private || b.state !== "open") delete b.previewPages;
  }

  for (const { artBlock, workKey, linkedDeck } of acceptedArticleById.values()) {
    if (artBlock.state !== "open" || artBlock.private) continue;
    if (linkedDeck && splitRecapKeyByDeckRef.get(linkedDeck.ref) === workKey) {
      linkedDeck.pairedRecapId = artBlock.id;
      if (linkedDeck.state === "open" && !linkedDeck.private) artBlock.pairedReplayId = linkedDeck.id;
    }
  }
  const canonicalDeckByTake = new Map<string, Block>();
  for (const b of blocks.values()) {
    if (b.kind !== "deck" || !b.take || b.state === "drop") continue;
    const prev = canonicalDeckByTake.get(b.take);
    const rank = (x: Block) => (x.state === "open" && !x.private ? 2 : x.state === "open" ? 1 : 0);
    if (!prev || rank(b) > rank(prev) || (rank(b) === rank(prev) && b.at >= prev.at)) {
      canonicalDeckByTake.set(b.take, b);
    }
  }
  for (const b of blocks.values()) {
    if (b.kind !== "audio" || b.reel !== undefined || !b.take || b.state === "drop") continue;
    const deck = canonicalDeckByTake.get(b.take);
    if (!deck) continue;
    if (b.state === "open" && !b.private && (deck.state !== "open" || deck.private)) continue;
    b.supersededBy = deck.id;
  }
  for (const replayBlock of blocks.values()) {
    const isReplay = replayBlock.kind === "deck" || (replayBlock.kind === "audio" && replayBlock.transcribed === true && !replayBlock.reel);
    if (!isReplay || replayBlock.supersededBy || replayBlock.pairedRecapId) continue;
    const slideCid = replayBlock.files?.[0]?.file;
    for (const { artBlock, accepted } of acceptedArticleById.values()) {
      if (artBlock.kind !== "recap" || artBlock.state !== "open" || artBlock.private) continue;
      if (artBlock.deckRef === replayBlock.ref) {
        replayBlock.pairedRecapId = artBlock.id;
        if (replayBlock.state === "open" && !replayBlock.private && !artBlock.pairedReplayId) artBlock.pairedReplayId = replayBlock.id;
        break;
      }
      if (!replayBlock.event || artBlock.event !== replayBlock.event) continue;
      const groupFrom = new Set<string>();
      for (const entry of accepted.values()) {
        for (const f of entry.art.body.from ?? []) groupFrom.add(here(f));
      }
      if (
        (replayBlock.take !== "" && groupFrom.has(replayBlock.take)) ||
        (slideCid !== undefined && artBlock.files?.[0]?.file === slideCid) ||
        groupFrom.has(replayBlock.ref)
      ) {
        replayBlock.pairedRecapId = artBlock.id;
        if (replayBlock.state === "open" && !replayBlock.private && !artBlock.pairedReplayId) artBlock.pairedReplayId = replayBlock.id;
        break;
      }
    }
  }
  for (const { artBlock } of acceptedArticleById.values()) {
    if (artBlock.kind !== "recap" || artBlock.state !== "open" || artBlock.private || artBlock.pairedReplayId || !artBlock.event) continue;
    const sameEventReplays = [...blocks.values()].filter(
      (x) =>
        !x.supersededBy &&
        x.event === artBlock.event &&
        x.state === "open" &&
        !x.private &&
        (x.kind === "deck" || (x.kind === "audio" && x.transcribed === true && !x.reel)),
    );
    const preferred = sameEventReplays.find((x) => x.kind === "deck") ?? sameEventReplays[0];
    if (preferred) {
      artBlock.pairedReplayId = preferred.id;
      if (!preferred.pairedRecapId) preferred.pairedRecapId = artBlock.id;
    }
  }

  const blockCreditUpdateCids = new Map<string, string>();
  const applyBlockCreditUpdate = (b: Block): void => {
    if (b.kind === "post" || b.archived) return;
    const update = corrections(b.ref, (by) => canShare(w, b, by), undefined, { original: b, hosts: eventCreditHosts(w, b) });
    if (!update) return;
    delete b.declaredCredits;
    delete b.creator;
    delete b.creditText;
    delete b.contributor;
    delete b.translator;
    delete b.agent;
    if (b.catalog?.byline) {
      const { byline: _byline, ...catalog } = b.catalog;
      b.catalog = catalog;
    }
    Object.assign(b, normalizedCreditsOf(update.credits));
    b.revision = sha256(`${b.revision}:${update.cid}`);
    blockCreditUpdateCids.set(b.id, update.cid);
  };

  if (r.credits?.length) {
    for (const b of blocks.values()) {
      if (acceptedArticleById.has(b.id)) continue;
      applyBlockCreditUpdate(b);
    }
  }
  for (const b of blocks.values()) {
    if (!b.supersededBy) continue;
    const deck = blocks.get(b.supersededBy);
    if (deck && !deck.creator && !deck.creditText && (b.creator || b.creditText)) {
      deck.declaredCredits = archiveCreditsOf(deck);
      if (b.creator) deck.creator = b.creator;
      if (b.creditText) deck.creditText = b.creditText;
    }
  }

  for (const { artBlock, linkedDeck, accepted } of acceptedArticleById.values()) {
    const linkedUpdateCid = linkedDeck ? blockCreditUpdateCids.get(linkedDeck.id) : undefined;
    if (linkedUpdateCid) artBlock.revision = sha256(`${artBlock.revision}:${linkedUpdateCid}`);
    const workKind: ArticleWorkKind = artBlock.kind === "article" ? "article" : "recap";
    const parentDeckCredits = linkedDeck ? normalizedCreditsOf(linkedDeck) : undefined;
    const performers = artBlock.event ? eventPerformersByChanId.get(artBlock.event) : undefined;
    const sharerDid = artBlock.sharer && "by" in artBlock.sharer ? resolveCityDid(city, artBlock.sharer.by) : undefined;
    const creditEntries = new Map<string, NonNullable<ArcBlock["articleCredits"]> extends ReadonlyMap<string, infer V> ? V : never>();
    for (const [lang, entry] of accepted) {
      const enriched = resolveEditionCredits({
        baseCredits: entry.baseCredits,
        cleared: entry.cleared,
        workKind,
        signerBy: entry.art.by,
        sharerDid,
        parentDeckCredits,
        eventPerformers: performers,
      });
      creditEntries.set(lang, {
        declaredCredits: entry.baseCredits,
        by: entry.art.by,
        key: entry.art.key,
        lang,
        file: entry.art.body.file,
        at: entry.at,
        ...(entry.pending ? { pending: true as const } : {}),
        ...(entry.cleared ? { creditsCleared: true as const } : {}),
        ...enriched,
      });
    }
    artBlock.articleCredits = creditEntries;
    const orderedCredits = [...creditEntries.values()].sort(
      (a, b) => langPriority(a.lang) - langPriority(b.lang) || (a.lang < b.lang ? -1 : a.lang > b.lang ? 1 : 0),
    );
    const primaryCredits = orderedCredits[0];
    if (primaryCredits?.declaredCredits) artBlock.declaredCredits = primaryCredits.declaredCredits;
    Object.assign(artBlock, archiveCreditsOf(primaryCredits));
    if (r.credits?.length) applyBlockCreditUpdate(artBlock);
  }

  for (const b of blocks.values()) {
    const orig = b.articleCredits?.get("");
    if (orig && legacyCityPair(b, city.did)) {
      const display = b.articles?.has("") ? { language: manuscriptLang(b, "", city.did) } : { legacyPending: true as const };
      b.articleCredits = new Map(b.articleCredits).set("", { ...orig, ...display });
    }
  }

  const articlesByRef = manuscriptSources(blocks.values());
  for (const [b, from] of fromOf) {
    const sources: string[] = [];
    const sourceArticles = new Map<number, { ref: string; lang: string }>();
    for (const ref of new Set(from.map(here))) {
      const article = articlesByRef.get(ref);
      const id = byRef.get(ref) ?? article?.block.id;
      if (!id || !blocks.has(id) || id === b.id) continue;
      if (article) {
        if (byRef.has(ref)) continue;
        sourceArticles.set(sources.length, { ref, lang: article.lang });
      }
      sources.push(id);
    }
    b.from = sources;
    if (sourceArticles.size) b.sourceArticles = sourceArticles;
  }

  for (const c of [...r.comments].sort(byTime)) {
    const id = blockIdOfKey(c.body.item);
    const b = id === undefined ? undefined : blocks.get(id);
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

function mayPut(c: ArcChan, who: string, cityDid: string, residents: ReadonlySet<string>, coordinator: boolean): boolean {
  if (who === "") return false;
  if (who === cityDid) return true;
  if (c.kind === "set") return coordinator;
  if (c.kind === "event") {
    const e = c.ev;
    if (!e) return false;
    if ((e.hosts ?? [e.host]).includes(who) || e.going.has(who) || e.here.has(who) || coordinator) return true;
    return residents.has(who);
  }
  return leads(c, who, coordinator) || (c.status === "open" && (c.city === "" || residents.has(who)));
}

function submits(w: World, b: ArcBlock): boolean {
  if (b.archived === true || b.by === "" || b.by === w.city.did) return false;
  const { residents, coordinators } = cityOf(w);
  if (residents.has(b.by) || coordinators.has(b.by)) return false;
  return b.in.some((x) => {
    const c = w.chans.get(x.chan);
    return x.own && c?.kind === "event" && !hostsChan(c, b.by);
  });
}

const hostsChan = (c: ArcChan, who: string): boolean => !!c.ev && (c.ev.hosts ?? [c.ev.host]).includes(who);

const cityOf = (w: World): { residents: ReadonlySet<string>; coordinators: ReadonlySet<string>; reviewers: ReadonlySet<string> } => {
  const c = w.cities.get(w.city.did);
  return {
    residents: c?.members ?? new Set(),
    coordinators: c?.coordinators ?? new Set(),
    reviewers: c?.reviewers ?? c?.coordinators ?? new Set(),
  };
};

export const canAdd = (w: World, c: ArcChan, who: string): boolean => {
  const { residents, coordinators } = cityOf(w);
  return mayPut(c, who, w.city.did, residents, coordinators.has(who));
};

export const mayAuto = (w: World, c: ArcChan, who: string): boolean => leads(c, who, cityOf(w).coordinators.has(who));

export const mayOrder = mayAuto;

export const mayDropChan = (w: World, c: ArcChan, who: string): boolean =>
  c.kind !== "event" && (isCommunityCollection(c) ? cityOf(w).coordinators.has(who) : c.by === who);

export function homes(w: World, b: ArcBlock): ArcChan[] {
  const { residents } = cityOf(w);
  const out: ArcChan[] = [];
  for (const x of b.in) {
    const c = x.auto ? undefined : w.chans.get(x.chan);
    if (c && (x.own || (c.city !== "" && (c.kind !== "event" || c.ev?.review === "ok") && (residents.has(b.by) || b.by === w.city.did))))
      out.push(c);
  }
  return out;
}

function steers(w: World, b: ArcBlock, who: string): boolean {
  const { coordinators } = cityOf(w);
  if (who === "" || !coordinators.has(who)) return false;
  if (b.by === w.city.did || b.kind === "post" || b.reel !== undefined || homes(w, b).some((c) => c.city !== "" || c.kind === "event"))
    return true;
  if (b.ref.startsWith("deck:") && b.deckRef) {
    const dk = w.blocks.get(idOf(b.deckRef));
    if (dk && homes(w, dk).some((c) => c.city !== "" || c.kind === "event")) return true;
  }
  return false;
}

export function isBlockOwner(w: World, b: ArcBlock, who: string): boolean {
  if (who === "") return false;
  if (b.by === who) return true;
  if (!b.ref.startsWith("deck:")) return false;
  if (b.deckRef && w.blocks.get(idOf(b.deckRef))?.by === who) return true;
  for (const credit of b.articleCredits?.values() ?? []) {
    if (credit.by === who) return true;
  }
  return false;
}

export function markable(w: World, b: ArcBlock, who: string, what: ArcMarkTo): boolean {
  if (who === "" || b.archived === true) return false;
  if (b.reel !== undefined) {
    if (what === "mine") return false;
    const { coordinators, reviewers } = cityOf(w);
    if (b.by === who || coordinators.has(who)) return true;
    return (what === "hide" || what === "open") && reviewers.has(who);
  }
  if (isBlockOwner(w, b, who)) return true;
  if (what === "mine") return false;
  if (steers(w, b, who)) return true;
  return what !== "drop" && homes(w, b).some((c) => c.kind === "event" && hostsChan(c, who));
}

export const mayRename = (w: World, b: ArcBlock, who: string): boolean =>
  who !== "" && b.archived !== true && (isBlockOwner(w, b, who) || cityOf(w).coordinators.has(who));

export const canShare = (w: World, b: ArcBlock, who: string): boolean =>
  who !== "" && b.archived !== true && (isBlockOwner(w, b, who) || steers(w, b, who));

function eventCreditHosts(w: World, b: ArcBlock): readonly string[] | undefined {
  if (!b.event || b.archived || b.private || b.waiting || b.state !== "open") return;
  if (b.kind !== "image" && b.kind !== "file" && b.kind !== "video" && b.kind !== "link" && !isArchiveText(b.kind)) return;
  const event = w.events.get(b.event);
  if (event?.review === "ok" && !event.state) return event.hosts ?? [event.host];
}

export const canAddCreator = (w: World, b: ArcBlock, who: string): boolean =>
  !!who && !b.creator && !b.creditText && !!eventCreditHosts(w, b)?.includes(who);

export const canCreditArticle = (w: World, b: ArcBlock, who: string, writer: string): boolean =>
  who !== "" &&
  b.archived !== true &&
  (writer === who || ((b.kind === "recap" || b.kind === "article") && b.by === who) || steers(w, b, who));

export const newerArticle = (had: Manuscript | undefined, next: Manuscript): Manuscript =>
  had && isManuscript(had) && !isManuscript(next) ? had : next;

export function canFlip(w: World, b: ArcBlock, who: string): boolean {
  if (who === "" || b.kind !== "deck" || b.archived === true) return false;
  if (b.by === who) return true;
  if (b.take !== "" && w.tapes.get(b.take)?.by === who) return true;
  if (steers(w, b, who)) return true;
  return homes(w, b).some((c) => c.kind === "event" && hostsChan(c, who));
}

export function canEditArticle(w: World, b: ArcBlock, who: string): boolean {
  if (who === "" || b.archived === true) return false;
  if (b.kind === "deck") return canFlip(w, b, who);
  if (b.kind !== "recap" && b.kind !== "article") return false;
  if (b.by === who) return true;
  if (b.sharer && "by" in b.sharer && b.sharer.by === who) return true;
  if (b.deckRef) {
    const dk = w.blocks.get(idOf(b.deckRef));
    if (dk && canFlip(w, dk, who)) return true;
  }
  if (steers(w, b, who)) return true;
  return homes(w, b).some((c) => c.kind === "event" && hostsChan(c, who));
}

export const visible = (w: World, b: ArcBlock, who: string): boolean =>
  b.state !== "drop" &&
  (!b.private || (who !== "" && (isBlockOwner(w, b, who) || steers(w, b, who)))) &&
  (b.state !== "hide" || markable(w, b, who, "open")) &&
  (b.waiting !== true || markable(w, b, who, "open"));

export function mayTalk(w: World, b: ArcBlock, who: string): boolean {
  const { residents } = cityOf(w);
  if (who === "") return false;
  if (residents.has(who)) return true;
  return b.in.some((x) => {
    const c = x.auto ? undefined : w.chans.get(x.chan);
    return !!c && canAdd(w, c, who);
  });
}
