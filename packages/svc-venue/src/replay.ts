import {
  type ArchiveTranslation,
  ArchiveTranslations,
  calendar,
  type DeckFlip,
  DeckFlips,
  type DeckMaterial,
  DeckMaterials,
  Edits,
  type EventBody,
  Events,
  eventSlug,
  type FileMaterial,
  groupBy,
  HostLists,
  type HostsBody,
  IntakeGrants,
  inferPresentationSlides,
  isPublicCalendarEvent,
  LIVE_GRACE_MS,
  Reviews,
  readTranscript,
  readTranslation,
  SourceAccounts,
  Trash,
  type TrashBody,
  VisitorPolicy,
  visitorsAllowed,
} from "@pol/app-kit/kinds";
import { readLive } from "@pol/boot/config";
import { type CityView, citySeatMaps } from "@pol/contract/city";
import { recordSlug } from "@pol/contract/routes";
import type { PublicReplay, ReplayWork } from "@pol/contract/svc/workflow";
import type { Storage } from "@pol/host";
import { Cid } from "@pol/zu";
import type { Context } from "cordis";
import {
  type ActiveRecord,
  collectEventConnections,
  collectHiddenKeys,
  collectMarksByKey,
  isPublicOpen,
  publicSlideState,
  publicTakeSources,
  replayDeckBody,
  replayDeckKey,
  selectRecords,
  sha256Hex,
  venueSourcesPublic,
} from "./archive-editions.ts";
import { isDeckHumanEdited, type VenueEngine, type VenueEngineOptions } from "./pipeline.ts";
import { type ReplayTranscriptions, TranscriptionOffice } from "./transcriptions.ts";
import { CaptionOffice, type CaptionSource, type ReplayTranslations } from "./translations.ts";

declare module "cordis" {
  interface Context {
    venueBoard: ReplayWork & { readonly translations: ReplayTranslations; readonly transcriptions: ReplayTranscriptions };
  }
}

type Source = ReturnType<typeof publicTakeSources>[number];
type Slide = ActiveRecord<FileMaterial>;
interface Candidate {
  source: Source;
  slides: Slide[];
  pendingSlides: Slide[];
  patches: ActiveRecord<ArchiveTranslation>[];
  tracks: ActiveRecord<ArchiveTranslation>[];
  version: string;
  at: number;
  conflict: boolean;
  locked: boolean;
  deck?: ActiveRecord<DeckMaterial>;
  turns?: DeckFlip;
}

function eventsOf(storage: Storage, view: CityView, range?: { since: number; now: number }) {
  const { did } = view;
  const events = calendar(
    view,
    selectRecords(storage, did, Events.type, (v): v is EventBody => Events.fits(v)),
    [],
    [],
    selectRecords(storage, did, Reviews.type, (v): v is { ok: boolean } => Reviews.fits(v)),
    {
      grants: selectRecords(storage, did, IntakeGrants.type, (v): v is { on: boolean; key?: string } => IntakeGrants.fits(v)),
      accounts: selectRecords(storage, did, SourceAccounts.type, SourceAccounts.fits),
      allowVisitors: visitorsAllowed(view, selectRecords(storage, did, VisitorPolicy.type, VisitorPolicy.fits)),
      edits: selectRecords(storage, did, Edits.type, (v): v is EventBody => Edits.fits(v)),
      hosts: selectRecords(storage, did, HostLists.type, (v): v is HostsBody => HostLists.fits(v)),
      trash: selectRecords(storage, did, Trash.type, (v): v is TrashBody => Trash.fits(v)),
    },
  );
  return new Map(
    events
      .filter(
        (e) =>
          e.standing === "on" &&
          isPublicCalendarEvent(e) &&
          (!range ||
            (!e.archived &&
              e.body.end > e.body.start &&
              e.body.end > range.since &&
              e.body.end <= range.now &&
              (e.body.state !== "live" || range.now > Math.max(e.body.end, e.at) + LIVE_GRACE_MS))),
      )
      .map((e) => [e.ref, e.body]),
  );
}

function inventory(opts: VenueEngineOptions, view: CityView, gaps?: PublicReplay[], publicEvents = eventsOf(opts.storage, view)) {
  const { storage } = opts;
  const city = view.did,
    office = opts.getOfficeDids(city);
  const authorized = new Set([...view.residents, ...office]);
  const hidden = collectHiddenKeys(storage, city, office);
  const marks = collectMarksByKey(storage, city);
  const connected = collectEventConnections(storage, city);
  const publicRows = publicTakeSources(storage, city, office, hidden, marks, connected).filter(
    (row) => authorized.has(row.take.by) && publicEvents.has(row.eventRef),
  );
  const { slidesByEvent: byEvent, pendingByEvent } = publicSlideState(storage, city, office, hidden, marks, connected);
  const decks = groupBy(
    selectRecords(storage, city, DeckMaterials.type, (v): v is DeckMaterial => DeckMaterials.fits(v)),
    (d) => d.body.take ?? "",
  );
  const flips = new Map(
    selectRecords(storage, city, DeckFlips.type, (v): v is DeckFlip => DeckFlips.fits(v))
      .filter((f) => f.by === city)
      .map((f) => [f.key, f.body]),
  );
  const tr = selectRecords(storage, city, ArchiveTranslations.type, (v): v is ArchiveTranslation => ArchiveTranslations.fits(v));
  const tracks = groupBy(tr, (p) => p.body.take);
  const cityPatches = groupBy(
    tr.filter((r) => r.by === city && !r.body.lang.trim()),
    (p) => p.body.take,
  );
  const recordings = groupBy(publicRows, (r) => r.eventRef);
  const result = new Map<string, Candidate>();
  for (const source of publicRows) {
    const { take, eventRef, itemCid } = source;
    const slides = (byEvent.get(eventRef) ?? []).filter((s) => authorized.has(s.by));
    const pendingSlides = (pendingByEvent.get(eventRef) ?? []).filter((s) => authorized.has(s.by));
    const patches = (cityPatches.get(take.ref) ?? []).filter(
      (item) => take.by !== city || !take.key.startsWith("venue-take-") || item.at >= take.at,
    );
    const version = sha256Hex(
      JSON.stringify([
        take.cid,
        itemCid,
        eventRef,
        publicEvents.get(eventRef),
        slides.map((s) => s.cid),
        pendingSlides.map((s) => s.cid),
        patches.map((p) => p.cid),
        recordings.get(eventRef)?.map((r) => r.take.cid),
      ]),
    );
    const deckList = decks.get(take.ref) ?? [];
    const deck = deckList[0];
    const first = slides[0];
    const key = first && replayDeckKey(take.ref, first.ref);
    const ref = key && `${city}~${key}`;
    const turns = ref ? flips.get(ref) : undefined;
    const locked =
      deckList.length > 1 ||
      !!take.body.turns?.length ||
      (!!deck &&
        (deck.by !== city ||
          deck.ref !== ref ||
          deck.body.event !== eventRef ||
          deck.body.files.length !== 1 ||
          deck.body.files[0]?.cid !== first?.body.file.cid ||
          !deck.body.from?.includes(take.ref) ||
          !first ||
          !deck.body.from.includes(first.ref))) ||
      (!!ref && !isPublicOpen([ref, sha256Hex(ref)], new Set([city]), !!deck?.body.private, hidden, marks, office)) ||
      (!!key && (isDeckHumanEdited(storage, city, key) || (!deck && !!storage.existing(city)?.atPath(DeckMaterials.type, key).length))) ||
      (!!turns && turns.src !== "auto");
    const conflict = slides.length > 1 || (recordings.get(eventRef)?.length ?? 0) > 1;
    const at = slides.reduce((at, s) => Math.max(at, s.at), take.at);
    result.set(take.ref, {
      source,
      slides,
      pendingSlides,
      patches,
      tracks: tracks.get(take.ref) ?? [],
      version,
      at,
      conflict,
      locked,
      ...(deck ? { deck } : {}),
      ...(turns ? { turns } : {}),
    });
  }
  if (gaps) {
    const now = opts.now?.() ?? Date.now();
    for (const [id, body] of publicEvents) {
      if (recordings.has(id) || result.has(id) || body.end > now) continue;
      gaps.push({
        id,
        title: body.title,
        at: body.end,
        version: sha256Hex(JSON.stringify([id, body])),
        state: "missing",
        href: `/events/${eventSlug({ ref: id, body })}`,
        slides: [],
        evidence: JSON.stringify({ event: id, missing: ["recording"] }),
      });
    }
  }
  return result;
}

async function read(opts: VenueEngineOptions, cid: string) {
  try {
    return await opts.readBlob(Cid.parse(cid));
  } catch {
    return undefined;
  }
}

async function transcriptOf(opts: VenueEngineOptions, row: Candidate) {
  const lines = new Map<number, string>();
  const { text } = row.source.take.body;
  if (text) {
    const bytes = await read(opts, text.file);
    if (!bytes || bytes.length !== text.size) return [];
    for (const s of readTranscript(bytes)?.segs ?? []) if (s.text.trim()) lines.set(s.t, s.text);
  }
  for (const patch of row.patches) {
    const bytes = await read(opts, patch.body.file);
    if (!bytes || bytes.length !== patch.body.size) return [];
    for (const s of readTranslation(bytes)?.segs ?? []) if (s.text.trim() && !lines.has(s.t)) lines.set(s.t, s.text);
  }
  return [...lines].sort(([a], [b]) => a - b).map(([t, text]) => ({ t, text: text.slice(0, 320) }));
}

async function slideText(opts: VenueEngineOptions, row: Slide) {
  const { file } = row.body;
  if (file.size < 1 || file.size > 32 * 1024 * 1024) return;
  const bytes = await read(opts, file.cid);
  if (!bytes || bytes.length !== file.size) return;
  const found = inferPresentationSlides(bytes, { type: file.type, ...(file.name ? { name: file.name } : {}) });
  if (!found || found.texts.length !== found.pages || found.pages > 2000 || (row.body.pages && found.pages !== row.body.pages)) return;
  return found.texts.map((text, i) => ({ page: i + 1, text: text.slice(0, 320) }));
}

function align(transcript: { t: number; text: string }[], pages: { page: number; text: string }[], duration: number) {
  const turns: { page: number; t: number; quote: string }[] = [];
  let index = 0;
  for (const { page, text } of pages) {
    if (text.trim().length < 8) return [];
    while (index < transcript.length) {
      const line = transcript[index++];
      if (!line || line.t < 0 || line.t >= duration || line.text.trim().length < 8) continue;
      if (!line.text.includes(text) && !text.includes(line.text)) continue;
      turns.push({ page, t: page === 1 ? 0 : line.t, quote: text.length <= line.text.length ? text : line.text });
      break;
    }
    if (turns.length !== page) return [];
  }
  return turns;
}

function attachmentSummary(title: string, matches: ReturnType<typeof align>) {
  const pages = matches.length === 1 ? "1 page" : `${matches.length} pages`;
  const excerpts = matches.slice(0, 3).map(({ page, t, quote }) => {
    const seconds = Math.floor(t / 1000);
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    const line = quote.trim().replace(/\s+/g, " ");
    const excerpt = line.length > 76 ? `${line.slice(0, 75)}…` : line;
    return `Page ${page} at ${clock} · “${excerpt}”`;
  });
  return [`${title} · ${pages}`, ...excerpts].join("\n");
}

function replayHref(row: Candidate) {
  const { synthItemRef, title } = row.source;
  return `/archive/b/${recordSlug(sha256Hex(row.deck && !row.locked ? row.deck.ref : synthItemRef), title)}`;
}

async function inspect(opts: VenueEngineOptions, row: Candidate) {
  const { take, eventRef, title } = row.source;
  const transcript = await transcriptOf(opts, row);
  const candidates = [];
  let present = true;
  for (const slide of row.slides.slice(0, 6)) {
    const pages = await slideText(opts, slide);
    if (!pages) present = false;
    candidates.push({ title: slide.body.title, ref: slide.ref, pages: pages ?? [] });
  }
  const duration =
    take.body.parts?.reduce((end, part) => Math.max(end, part.t0 + part.dur), 0) || (take.body.end ?? take.body.start) - take.body.start;
  const matches = align(transcript, candidates[0]?.pages ?? [], duration);
  const deck = row.deck;
  const attached = deck && row.turns?.flips.length;
  const state = row.locked
    ? "locked"
    : attached
      ? "attached"
      : !transcript.length || !candidates.length || !present || row.pendingSlides.length > 0
        ? "missing"
        : row.conflict || !matches.length
          ? "conflict"
          : "ready";
  const item: PublicReplay = {
    id: take.ref,
    title,
    at: row.at,
    version: row.version,
    state,
    slides: candidates.map((c) => `${c.title} · ${c.ref}`),
    href: replayHref(row),
    evidence: JSON.stringify({
      event: eventRef,
      transcript: transcript.slice(0, 8),
      candidates: candidates.map((c) => ({ ...c, pages: c.pages.slice(0, Math.max(1, Math.floor(8 / candidates.length))) })),
    }),
  };
  return { item, duration, matches };
}

export class VenueBoard implements ReplayWork {
  readonly translations: CaptionOffice;
  readonly transcriptions: TranscriptionOffice;
  private readonly ctx: Context;
  private readonly options: VenueEngineOptions;
  private readonly engine: VenueEngine;
  private managed: { token: symbol; owns: (id: string) => boolean } | undefined;
  private closed = false;
  private readonly writes = new Set<string>();
  constructor(ctx: Context, engine: VenueEngine, options: VenueEngineOptions) {
    this.ctx = ctx;
    this.options = options;
    this.engine = engine;
    const open = () => !this.closed && readLive(options.enabled) && this.ctx.cities.card()?.closed === undefined;
    const sources = () => {
      const rows = new Map<string, CaptionSource>();
      for (const [id, row] of this.current()) {
        const aliases = [sha256Hex(row.source.synthItemRef)];
        if (row.deck && !row.locked) aliases.unshift(sha256Hex(row.deck.ref));
        rows.set(id, { take: row.source.take, tracks: row.tracks, title: row.source.title, aliases });
      }
      return rows;
    };
    this.translations = new CaptionOffice(engine, options, open, sources);
    this.transcriptions = new TranscriptionOffice(engine, options, open, sources);
    ctx.effect(
      () => () => {
        this.closed = true;
      },
      "venue board",
    );
  }
  owns(id: string) {
    if (this.closed) return true;
    return this.managed ? this.managed.owns(id) : this.engine.store.boardActive(this.options.getCityDid() ?? "");
  }
  manage(owns: (id: string) => boolean) {
    const city = this.options.getCityDid();
    if (!city || this.closed || this.managed) throw new Error("Replay management is unavailable.");
    this.engine.store.registerBoard(city);
    const token = Symbol();
    this.managed = { token, owns };
    return () => {
      if (this.managed?.token === token) this.managed = undefined;
    };
  }
  private view(): CityView | undefined {
    const opts = this.options,
      city = opts.getCityDid();
    if (!city || !readLive(opts.enabled) || this.closed || this.ctx.cities.card()?.closed !== undefined) return undefined;
    const state = this.ctx.cities.state(city);
    const members = (role: "coordinator" | "curator" | "inviter") =>
      [...state.roles].filter(([, roles]) => roles.has(role)).map(([did]) => did);
    return {
      did: city,
      label: "",
      loaded: true,
      roles: [],
      me: undefined,
      resident: false,
      residents: [...state.residents],
      holders: { coordinator: members("coordinator"), curator: members("curator"), inviter: members("inviter") },
      terms: this.ctx.cities.terms(city),
      ...citySeatMaps(state),
    };
  }
  private current(gaps?: PublicReplay[]) {
    const view = this.view();
    return view ? inventory(this.options, view, gaps) : new Map<string, Candidate>();
  }
  editorial(since: number) {
    const view = this.view();
    if (!view) return [];
    const { storage } = this.options;
    const now = this.options.now?.() ?? storage.now();
    const events = new Map(
      [...eventsOf(storage, view, { since, now })].sort((a, b) => b[1].end - a[1].end || a[0].localeCompare(b[0])).slice(0, 100),
    );
    if (!events.size) return [];
    const recordings = new Map<string, Candidate>();
    for (const row of inventory(this.options, view, undefined, events).values()) {
      const { eventRef, take } = row.source;
      if (!take.body.parts?.some((part) => part.size > 0 && part.dur > 0)) continue;
      const previous = recordings.get(eventRef);
      if (!previous || take.at > previous.source.take.at) recordings.set(eventRef, row);
    }
    const active = this.engine.activeReplay(view.did);
    const held = new Map<string, number>();
    const unresolved = [...events.keys()].filter((ref) => !recordings.has(ref) && ref !== active?.event);
    const office = this.options.getOfficeDids(view.did);
    for (const row of this.engine.store.heldReplays(unresolved)) {
      if (!held.has(row.event) && venueSourcesPublic(storage, view.did, office, this.engine.store, row.refs))
        held.set(row.event, row.updatedAt);
    }
    return [...events].map(([event, body]) => {
      const recording = recordings.get(event);
      const pending = active?.event === event ? active : undefined;
      const hold = held.get(event);
      const replay: "ready" | "processing" | "quality_hold" | "waiting" = recording
        ? "ready"
        : pending
          ? "processing"
          : hold !== undefined
            ? "quality_hold"
            : "waiting";
      return {
        event,
        title: body.title,
        href: recording ? replayHref(recording) : "",
        replay,
        updatedAt: Math.max(body.end, recording?.at ?? pending?.updatedAt ?? hold ?? 0),
      };
    });
  }
  async scan(since: number) {
    const items: PublicReplay[] = [];
    const rows = [...this.current().values()]
      .filter((r) => r.at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, 100);
    for (const row of rows) items.push((await inspect(this.options, row)).item);
    const gaps: PublicReplay[] = [];
    const check = this.current(gaps);
    const checked = items.filter((m) => {
      const now = check.get(m.id);
      return (
        now?.version === m.version &&
        now.locked === (m.state === "locked") &&
        (now.locked || !!(now.deck && now.turns?.flips.length) === (m.state === "attached"))
      );
    });
    return checked.concat(gaps.filter((g) => g.at >= since).sort((a, b) => b.at - a.at)).slice(0, 100);
  }
  async attach(id: string, version: string, allowed: () => boolean) {
    const opts = this.options;
    const city = opts.getCityDid();
    if (!city || this.writes.has(id)) throw new Error("Replay is unavailable or in progress.");
    const verify = () => {
      const row = this.current().get(id);
      if (
        !row ||
        row.version !== version ||
        row.locked ||
        row.conflict ||
        row.pendingSlides.length > 0 ||
        row.slides.length !== 1 ||
        city !== opts.getCityDid() ||
        !this.managed?.owns(id) ||
        !allowed()
      )
        throw new Error("Review the current public materials and permission.");
      return row;
    };
    this.writes.add(id);
    try {
      const row = verify();
      const { item, duration, matches } = await inspect(opts, row);
      const flips = matches.map(({ page, t }) => ({ page, t }));
      const slide = row.slides[0];
      if (!slide || !flips.length || (item.state !== "ready" && item.state !== "attached"))
        throw new Error("Verify the public slide text and recording.");
      const key = replayDeckKey(id, slide.ref),
        ref = `${city}~${key}`;
      const body = replayDeckBody({ record: row.source.take, ...row.source }, slide, flips.length);
      if (!body) throw new Error("Check the slide file.");
      if (!verify().deck && (await opts.putCityRecord(DeckMaterials.type, key, body)) !== "ok") throw new Error("Could not attach slides.");
      const saved = verify();
      if (saved.deck?.ref !== ref || saved.deck.body.pages !== flips.length) throw new Error("Could not verify the public replay.");
      if (!saved.turns && (await opts.putCityRecord(DeckFlips.type, ref, { flips, end: duration, src: "auto" })) !== "ok")
        throw new Error("Could not save page times.");
      const result = verify();
      if (
        !result.deck ||
        result.deck.body.take !== id ||
        result.turns?.src !== "auto" ||
        result.turns.end !== duration ||
        result.turns.flips.length !== flips.length ||
        result.turns.flips.some((f, i) => flips[i]?.t !== f.t || flips[i]?.page !== f.page)
      )
        throw new Error("Could not verify the page times.");
      return {
        href: `/archive/b/${recordSlug(sha256Hex(ref), result.deck.body.title)}`,
        evidence: attachmentSummary(slide.body.title, matches),
      };
    } finally {
      this.writes.delete(id);
    }
  }
}
