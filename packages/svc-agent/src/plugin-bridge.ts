import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  BadgeDefs,
  BadgeGrants,
  buildDeckChapters,
  CohortDefs,
  calendarFromHeld,
  cardsUnit,
  citySpacesUnit,
  DEFAULT_SPACE_HOLD_MS,
  type DeckArticleContent,
  DeckArticles,
  type DeckFlipPoint,
  DeckFlips,
  foldCohorts,
  foldDraft,
  isReading,
  LiveHides,
  LiveReports,
  PoapClaimFacts,
  PoapDropFacts,
  PoapGrantFacts,
  parseHeld,
  readDeckArticle,
  readTranscript,
  record,
  s,
  spaceConflict,
  Takes,
  translationLang,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { type CityReader, type CityView, citySeatMaps, readCityCardLocal, readCityLocal, resolveCityDid } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import type { Storage } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import { Cid, DRISL, decode, isHeldBack, isValueMap, type Role, resolvePath, toHex, type ValueMap } from "@pol/zu";
import type { SessionTaintTracker } from "./taint.ts";

export const QUERYABLE_PLUGINS = ["events", "spaces", "archive", "bulletin", "who", "embassy", "post", "role", "live"] as const;

export type QueryablePluginId = (typeof QUERYABLE_PLUGINS)[number];

export interface PluginQueryInput {
  readonly plugin: string;
  readonly query?: string;
  readonly limit?: number;
  readonly fromMs?: number;
  readonly toMs?: number;
}

export interface PluginBridgeContext {
  readonly storage?: Storage;
  readonly city: string;
  readonly asker: string;
  readonly owner?: string;
  readonly jobId: string;
  readonly taint: SessionTaintTracker;
  readonly allowedPlugins?: readonly string[];
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly now?: () => number;
}

const Notices = record(
  "notice/post",
  s.object({
    title: s.optional(s.text(80)),
    text: s.string(4000),
    pinned: s.optional(s.boolean()),
  }),
);

const PostMediaItem = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  origin: s.optional(s.oneOf("archive", "pod", "local")),
  fromRef: s.optional(s.string(600)),
});

const PostReceipt = s.object({
  platform: s.string(32),
  id: s.string(300),
  url: s.string(2000),
  handle: s.optional(s.string(200)),
});

const PostNotes = record(
  "post/note",
  s.object({
    text: s.optional(s.string(20_000)),
    segments: s.array(s.string(5000), 25),
    media: s.optional(s.array(PostMediaItem, 20)),
    receipts: s.optional(s.array(PostReceipt, 30)),
    event: s.optional(s.string(600)),
    from: s.optional(s.array(s.string(600), 40)),
  }),
);

const LiveSays = record(
  "live/say",
  s.object({
    event: s.string(600),
    text: s.text(280),
    re: s.optional(s.string(600)),
    anon: s.optional(s.boolean()),
    seat: s.optional(s.string(128)),
    named: s.optional(s.boolean()),
  }),
);

const LiveLeans = record(
  "live/lean",
  s.object({
    event: s.optional(s.string(600)),
    thought: s.optional(s.string(600)),
    seat: s.optional(s.string(128)),
    at: s.optional(s.int()),
    off: s.optional(s.boolean()),
  }),
);

const LiveMarks = record(
  "live/mark",
  s.object({
    as: s.oneOf("off", "dup"),
    of: s.optional(s.string(600)),
  }),
);

const LiveViewPart = s.object({
  id: s.int(),
  name: s.text(16),
  say: s.string(80),
  slot: s.int(),
  of: s.array(s.string(600), 200),
});

const LiveViews = record(
  "live/view",
  s.object({
    event: s.string(600),
    t: s.int(),
    n: s.int(),
    views: s.array(LiveViewPart, 5),
    agree: s.optional(s.string(600)),
    off: s.optional(s.array(s.string(600), 200)),
    loose: s.optional(s.array(s.string(600), 200)),
  }),
);

function isPrivateType(type: string): boolean {
  return type === "me" || type.startsWith("me/");
}

function matchesSearch(value: unknown, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  try {
    return JSON.stringify(value).toLowerCase().includes(needle);
  } catch {
    return false;
  }
}

function clampLimit(raw: number | undefined): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : 20;
  return Math.max(1, Math.min(50, n));
}

function parseOptionalEpoch(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return Math.trunc(raw);
}

export function createStorageCityReader(
  storage: Storage,
  asker: string,
  jobId: string,
  taint: SessionTaintTracker,
  nowMs: number,
): {
  readonly reader: CityReader;
  queryMany(queries: readonly RecordQuery[]): Promise<HeldRecord[]>;
} {
  const nowInt = Math.trunc(nowMs);
  const activeLookup = (id: string) => storage.activeLookup(id, nowInt);

  const decodeHeldBody = (did: string, bodyCid: HeldRecord["cid"] | null): ValueMap | undefined => {
    if (!bodyCid) return undefined;
    const store = storage.existing(did);
    if (!store) return undefined;
    const bytes = store.getBody(bodyCid);
    if (!bytes) return undefined;
    try {
      const decoded = decode(bytes);
      return isValueMap(decoded) ? decoded : undefined;
    } catch {
      return undefined;
    }
  };

  const observeHeld = (rec: HeldRecord): void => {
    taint.observe(jobId, {
      by: rec.header.by,
      type: rec.header.type,
      ...(rec.body ? { body: rec.body as Record<string, unknown> } : {}),
    });
  };

  const querySingle = async (filter: RecordQuery): Promise<HeldRecord[]> => {
    if (filter.type !== undefined && isPrivateType(filter.type) && filter.by !== asker) {
      return [];
    }

    const stores =
      filter.by !== undefined
        ? [storage.existing(filter.by)].filter((s): s is NonNullable<typeof s> => s !== undefined)
        : storage.holders({
            ...(filter.to !== undefined ? { to: filter.to } : {}),
            ...(filter.type !== undefined ? { type: filter.type } : {}),
            ...(filter.key !== undefined ? { key: filter.key } : {}),
            ...(filter.since !== undefined ? { since: filter.since } : {}),
            ...(filter.until !== undefined ? { until: filter.until } : {}),
            includePrivate: false,
          });

    const out: HeldRecord[] = [];
    const seenCids = new Set<string>();

    for (const store of stores) {
      const allowPrivate = store.did === asker;
      const rows = store.select({
        ...(filter.to !== undefined ? { to: filter.to } : {}),
        ...(filter.type !== undefined ? { type: filter.type } : {}),
        ...(filter.key !== undefined ? { key: filter.key } : {}),
        ...(filter.since !== undefined ? { since: filter.since } : {}),
        ...(filter.until !== undefined ? { until: filter.until } : {}),
        includePrivate: allowPrivate,
      });

      if (filter.all === true) {
        for (const row of rows) {
          if (isHeldBack(row.header.at, nowInt)) continue;
          if (!allowPrivate && isPrivateType(row.header.type)) continue;
          if (filter.to !== undefined && row.header.to !== filter.to) continue;
          const cidStr = row.cid.toString();
          if (seenCids.has(cidStr)) continue;
          seenCids.add(cidStr);
          const body = decodeHeldBody(store.did, row.header.body);
          const held: HeldRecord = { cid: row.cid, header: row.header, body };
          observeHeld(held);
          out.push(held);
        }
        continue;
      }

      const paths = new Set<string>();
      for (const row of rows) {
        if (!allowPrivate && isPrivateType(row.header.type)) continue;
        paths.add(`${row.header.type}\u0000${row.header.key}`);
      }

      for (const composite of paths) {
        const sep = composite.indexOf("\u0000");
        const recType = composite.slice(0, sep);
        const recKey = composite.slice(sep + 1);
        const candidates = store.atPath(recType, recKey).filter((r) => !isHeldBack(r.header.at, nowInt));
        if (candidates.length === 0) continue;
        const winner = resolvePath(candidates, activeLookup).refersTo;
        if (!winner || winner.header.body === null) continue;
        if (filter.to !== undefined && winner.header.to !== filter.to) continue;
        if (filter.since !== undefined && BigInt(winner.header.at) < BigInt(filter.since)) continue;
        if (filter.until !== undefined && BigInt(winner.header.at) >= BigInt(filter.until)) continue;
        const cidStr = winner.cid.toString();
        if (seenCids.has(cidStr)) continue;
        seenCids.add(cidStr);
        const body = decodeHeldBody(store.did, winner.header.body);
        const held: HeldRecord = { cid: winner.cid, header: winner.header, body };
        observeHeld(held);
        out.push(held);
      }
    }

    out.sort((a, b) => Number(b.header.at) - Number(a.header.at) || compareCid(b.cid, a.cid));
    if (filter.limit !== undefined && filter.limit >= 0) {
      return out.slice(0, filter.limit);
    }
    return out;
  };

  const queryMany = async (queries: readonly RecordQuery[]): Promise<HeldRecord[]> => {
    const byCid = new Map<string, HeldRecord>();
    for (const q of queries) {
      const batch = await querySingle(q);
      for (const rec of batch) {
        byCid.set(rec.cid.toString(), rec);
      }
    }
    return [...byCid.values()].sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
  };

  return {
    reader: {
      query: querySingle,
      localQuery: querySingle,
    },
    queryMany,
  };
}

async function evaluateUnit<S, V>(unit: Unit<S, V>, queryMany: (queries: readonly RecordQuery[]) => Promise<HeldRecord[]>): Promise<V> {
  const held = await queryMany(unit.reads);
  const draft = foldDraft();
  let state = unit.init();
  for (const rec of held) {
    state = unit.apply(state, rec, draft);
  }
  return unit.view(state);
}

export async function loadFoldedCityView(
  storage: Storage,
  reader: CityReader,
  cityDid: string,
  asker: string,
  ownerDid: string,
  is?: (did: string | undefined, who: Who) => boolean,
): Promise<{ readonly view: CityView; readonly admit: "open" | "manual"; readonly tagline?: string; readonly about?: string }> {
  const [folded, card] = await Promise.all([readCityLocal(reader, cityDid), readCityCardLocal(reader, cityDid)]);

  const coordinators = new Set<string>();
  const curators = new Set<string>();
  const inviters = new Set<string>();
  const residents = new Set<string>(folded.state.residents);

  for (const [did, held] of folded.state.roles) {
    if (held.has("coordinator")) coordinators.add(did);
    if (held.has("curator")) curators.add(did);
    if (held.has("inviter")) inviters.add(did);
  }

  if (is) {
    const candidateDids = new Set<string>([...storage.dids(), asker, ownerDid]);
    for (const step of folded.chain) {
      if (step.body?.who) candidateDids.add(step.body.who);
    }
    candidateDids.delete("");
    candidateDids.delete(cityDid);
    for (const did of candidateDids) {
      if (is(did, "coordinator")) coordinators.add(did);
      if (is(did, "curator")) curators.add(did);
      if (is(did, "inviter")) inviters.add(did);
      if (is(did, "resident")) residents.add(did);
    }
  }

  const myRoles: Role[] = [];
  if (coordinators.has(asker)) myRoles.push("coordinator");
  if (curators.has(asker)) myRoles.push("curator");
  if (inviters.has(asker)) myRoles.push("inviter");

  const seats = citySeatMaps(folded.state);
  const hasGovernanceChain = folded.chain.length > 0;

  const view: CityView = {
    did: cityDid,
    label: card?.name ?? cityDid,
    me: asker,
    resident: residents.has(asker),
    roles: myRoles,
    residents: [...residents].sort(),
    holders: {
      coordinator: [...coordinators].sort(),
      curator: [...curators].sort(),
      inviter: [...inviters].sort(),
    },
    ...(hasGovernanceChain ? { terms: folded.terms } : {}),
    ...seats,
    loaded: true,
    ...(card?.closed !== undefined ? { closed: card.closed } : {}),
  };

  return {
    view,
    admit: card?.admit ?? "manual",
    ...(card?.tagline ? { tagline: card.tagline } : {}),
    ...(card?.about ? { about: card.about } : {}),
  };
}

export async function queryCityPlugin(ctx: PluginBridgeContext, rawInput: Record<string, unknown>): Promise<Record<string, unknown>> {
  const plugin = typeof rawInput.plugin === "string" ? rawInput.plugin.trim().toLowerCase() : "";
  if (!plugin) {
    throw new Error("query_plugin requires a non-empty plugin name");
  }

  if (ctx.allowedPlugins !== undefined) {
    const allowed = new Set(ctx.allowedPlugins.map((p) => p.trim().toLowerCase()).filter((p) => p !== ""));
    if (!allowed.has(plugin)) {
      return {
        blocked: true,
        error: `plugin ${plugin} is not granted to this Demos bot`,
      };
    }
  }

  if (!(QUERYABLE_PLUGINS as readonly string[]).includes(plugin)) {
    throw new Error(`unsupported plugin "${plugin}"; expected one of ${QUERYABLE_PLUGINS.join(", ")}`);
  }

  if (!ctx.storage) {
    return { plugin, items: [], count: 0 };
  }

  const query = typeof rawInput.query === "string" ? rawInput.query.trim() : "";
  const limit = clampLimit(typeof rawInput.limit === "number" ? rawInput.limit : undefined);
  const fromMs = parseOptionalEpoch(rawInput.fromMs);
  const toMs = parseOptionalEpoch(rawInput.toMs);
  const nowMs = ctx.now ? ctx.now() : ctx.storage.now();
  const ownerDid = (ctx.owner ?? ctx.asker).trim() || ctx.asker;

  const { reader, queryMany } = createStorageCityReader(ctx.storage, ctx.asker, ctx.jobId, ctx.taint, nowMs);
  const { view, admit, tagline, about } = await loadFoldedCityView(ctx.storage, reader, ctx.city, ctx.asker, ownerDid, ctx.is);

  if (plugin === "events") {
    const held = await queryMany([
      { to: ctx.city, type: "ev/*" },
      { to: ctx.city, type: "sola/*" },
      { to: ctx.city, by: ctx.city, type: "v02/link" },
    ]);
    const happenings = calendarFromHeld(held, view);
    const includeDeclined = query.toLowerCase().includes("declined");
    const mapped = happenings
      .filter((ev) => includeDeclined || ev.standing !== "declined")
      .map((ev) => {
        const start = ev.body.start;
        const end = ev.body.end && ev.body.end > start ? ev.body.end : start + DEFAULT_SPACE_HOLD_MS;
        return {
          ref: ev.ref,
          key: ev.key,
          title: ev.body.title,
          start,
          end,
          ...(ev.body.tz ? { tz: ev.body.tz } : {}),
          location: ev.body.place ?? ev.body.space ?? "",
          ...(ev.body.space ? { room: ev.body.space } : {}),
          ...(ev.body.place ? { place: ev.body.place } : {}),
          ...(ev.body.about ? { about: ev.body.about } : {}),
          host: resolveCityDid(view, ev.host),
          hosts: (ev.hosts ?? [ev.host]).map((h) => resolveCityDid(view, h)),
          standing: ev.standing,
          rsvpCount: (ev.approved ?? ev.joined).length,
          joinedCount: ev.joined.length,
          ...(ev.pending ? { pendingCount: ev.pending.length } : {}),
          checkedInCount: ev.seen.length,
        };
      })
      .filter((ev) => {
        if (fromMs !== undefined && ev.end <= fromMs && ev.start < fromMs) return false;
        if (toMs !== undefined && ev.start >= toMs) return false;
        return matchesSearch(ev, query);
      });

    const events = mapped.slice(0, limit);
    return {
      plugin: "events",
      events,
      count: events.length,
      totalMatched: mapped.length,
    };
  }

  if (plugin === "spaces") {
    const slice = await evaluateUnit(citySpacesUnit(ctx.city), queryMany);
    const folded = slice.fold(view, nowMs);
    const spaceNameById = new Map(folded.spaces.map((sp) => [sp.id, sp.name]));
    const checkStart = fromMs;
    const checkEnd =
      checkStart !== undefined ? (toMs !== undefined && toMs > checkStart ? toMs : checkStart + DEFAULT_SPACE_HOLD_MS) : undefined;

    const allRooms = folded.spaces
      .map((sp) => {
        const conflict =
          checkStart !== undefined && checkEnd !== undefined ? spaceConflict(folded.holds, sp.id, checkStart, checkEnd) : undefined;
        return {
          id: sp.id,
          name: sp.name,
          place: sp.place,
          kind: sp.kind,
          ...(sp.category ? { category: sp.category } : {}),
          capacity: sp.cap,
          hours: sp.hours,
          rule: sp.rule,
          about: sp.about,
          ...(checkStart !== undefined
            ? {
                available: conflict === undefined,
                ...(conflict
                  ? {
                      conflict: {
                        id: conflict.id,
                        title: conflict.title,
                        start: conflict.start,
                        end: conflict.end,
                        by: conflict.by,
                      },
                    }
                  : {}),
              }
            : {}),
        };
      })
      .filter((room) => matchesSearch(room, query));

    const matchingRoomIds = new Set(allRooms.map((r) => r.id));
    const allBookings = folded.holds
      .filter((h) => h.standing !== "no")
      .filter((h) => {
        if (checkStart !== undefined && checkEnd !== undefined) {
          if (!(h.start < checkEnd && h.end > checkStart)) return false;
        } else {
          if (fromMs !== undefined && h.end <= fromMs) return false;
          if (toMs !== undefined && h.start >= toMs) return false;
        }
        if (!query) return true;
        return matchingRoomIds.has(h.space) || matchesSearch(h, query);
      })
      .map((h) => ({
        id: h.id,
        space: h.space,
        spaceName: spaceNameById.get(h.space) ?? h.space,
        title: h.title,
        start: h.start,
        end: h.end,
        ...(h.tz ? { tz: h.tz } : {}),
        by: resolveCityDid(view, h.by),
        standing: h.standing,
        eventHold: h.eventHold,
        ...(h.ref ? { eventRef: h.ref } : {}),
      }));

    const rooms = allRooms.slice(0, limit);
    const bookings = allBookings.slice(0, limit);
    return {
      plugin: "spaces",
      rooms,
      bookings,
      count: rooms.length,
      ...(checkStart !== undefined && checkEnd !== undefined
        ? {
            window: {
              fromMs: checkStart,
              toMs: checkEnd,
              availableRooms: rooms.filter((r) => r.available !== false).map((r) => r.id),
              conflictingRooms: rooms.filter((r) => r.available === false).map((r) => r.id),
            },
          }
        : {}),
    };
  }

  if (plugin === "archive") {
    const held = await queryMany([
      { to: ctx.city, type: "arc/*" },
      { to: ctx.city, type: "tape/*" },
      { to: ctx.city, by: ctx.city, type: "v02/link" },
    ]);
    const v02 = v02FromHeld(held, ctx.city);
    const withinWindow = (at: number): boolean => {
      if (fromMs !== undefined && at < fromMs) return false;
      if (toMs !== undefined && at >= toMs) return false;
      return true;
    };

    const readStoredBlobBytes = (rawCid: string | undefined): Uint8Array | undefined => {
      if (!rawCid || !ctx.storage) return undefined;
      let parsedCid: Cid;
      try {
        parsedCid = Cid.parse(rawCid.trim());
      } catch {
        return undefined;
      }
      if (parsedCid.codec === DRISL) {
        return ctx.storage.block(parsedCid);
      }
      try {
        const blobFile = join(ctx.storage.root, "blobs", toHex(parsedCid.digest.subarray(0, 1)), parsedCid.toString());
        return new Uint8Array(readFileSync(blobFile));
      } catch {
        return undefined;
      }
    };

    const items = archiveFromHeld(held, view, v02)
      .filter((item) => withinWindow(item.at))
      .map((item) => ({
        ref: `${item.by}~${item.key}`,
        key: item.key,
        by: resolveCityDid(view, item.by),
        at: item.at,
        kind: item.body.kind,
        title: item.body.title,
        ...(item.body.url ? { url: item.body.url } : {}),
        ...(item.body.text ? { text: item.body.text } : {}),
        ...(item.body.about ? { about: item.body.about } : {}),
        ...(item.body.tags && item.body.tags.length > 0 ? { tags: item.body.tags } : {}),
        ...(item.body.event ? { event: item.body.event } : {}),
      }))
      .filter((item) => matchesSearch(item, query))
      .sort((a, b) => b.at - a.at)
      .slice(0, limit);

    const files = archiveFilesFromHeld(held, view, v02)
      .filter((f) => withinWindow(f.at))
      .map((f) => ({
        ref: `${f.by}~${f.key}`,
        key: f.key,
        by: resolveCityDid(view, f.by),
        at: f.at,
        kind: f.body.kind,
        title: f.body.title,
        ...(f.body.about ? { about: f.body.about } : {}),
        cid: f.body.file.cid,
        mime: f.body.file.type,
        size: f.body.file.size,
        ...(f.body.event ? { event: f.body.event } : {}),
      }))
      .filter((f) => matchesSearch(f, query))
      .sort((a, b) => b.at - a.at)
      .slice(0, limit);

    const byChrono = <T extends { readonly at: number; readonly cid: string }>(a: T, b: T): number =>
      a.at - b.at || compareCid(a.cid, b.cid);
    const chronoArticles = [...parseHeld(held, DeckArticles, ctx.city)].sort(byChrono);
    const chronoFlips = [...parseHeld(held, DeckFlips, ctx.city)].sort(byChrono);
    const takes = v02.with(Takes, parseHeld(held, Takes, ctx.city));
    const takesByRef = new Map<string, (typeof takes)[number]>();
    for (const tk of takes) {
      takesByRef.set(`${tk.by}~${tk.key}`, tk);
      takesByRef.set(`${resolveCityDid(view, tk.by)}~${tk.key}`, tk);
    }

    const decks = archiveDecksFromHeld(held, view, v02)
      .filter((d) => withinWindow(d.at))
      .map((d) => {
        const rawRef = `${d.by}~${d.key}`;
        const resolvedBy = resolveCityDid(view, d.by);
        const resolvedRef = `${resolvedBy}~${d.key}`;
        const firstFile = d.body.files[0];
        const docCid = firstFile?.cid;
        const docMime = firstFile?.type;
        const coverCid = d.body.cover?.cid;
        const takeRef = d.body.take ? v02.here(d.body.take) : undefined;
        const matchedTake = takeRef ? takesByRef.get(takeRef) : undefined;

        let flips: readonly DeckFlipPoint[] | undefined;
        let flipEnd: number | undefined;
        if (matchedTake?.body.turns && matchedTake.body.turns.length > 0) {
          const turn =
            matchedTake.body.turns.find(
              (tr) => tr.deck !== undefined && (v02.here(tr.deck) === rawRef || v02.here(tr.deck) === resolvedRef),
            ) ??
            (docCid ? matchedTake.body.turns.find((tr) => tr.src === docCid) : undefined) ??
            (matchedTake.body.turns.length === 1 ? matchedTake.body.turns[0] : undefined);
          if (turn && turn.flips.length > 0) {
            flips = turn.flips;
            flipEnd = turn.end;
          }
        }
        for (const fl of chronoFlips) {
          const flKey = v02.here(fl.key);
          if (flKey === rawRef || flKey === resolvedRef || fl.key === rawRef) {
            flips = fl.body.flips;
            flipEnd = fl.body.end;
          }
        }

        const articleByLang = new Map<string, { readonly lang: string; readonly cid: string; readonly size: number }>();
        for (const art of chronoArticles) {
          const targetDeck = v02.here(art.body.deck);
          if (targetDeck !== rawRef && targetDeck !== resolvedRef && art.body.deck !== rawRef) continue;
          const lang = art.body.lang.trim() === "" ? "" : translationLang(art.body.lang.trim());
          articleByLang.set(lang, {
            lang,
            cid: art.body.file,
            size: art.body.size,
          });
        }

        let parsedArticle: DeckArticleContent | undefined;
        for (const artRef of [...articleByLang.values()].reverse()) {
          const bytes = readStoredBlobBytes(artRef.cid);
          if (!bytes) continue;
          const decodedArticle = readDeckArticle(bytes);
          if (decodedArticle) {
            parsedArticle = decodedArticle;
            break;
          }
        }

        const transcriptBytes = matchedTake?.body.text?.file ? readStoredBlobBytes(matchedTake.body.text.file) : undefined;
        const parsedTranscript = transcriptBytes ? readTranscript(transcriptBytes) : undefined;
        const chapters =
          parsedArticle || parsedTranscript
            ? buildDeckChapters({
                title: d.body.title,
                ...(d.body.about ? { about: d.body.about } : {}),
                pages: d.body.pages,
                ...(parsedArticle ? { article: parsedArticle } : {}),
                ...(flips ? { flips } : {}),
                ...(flipEnd !== undefined ? { flipEnd } : {}),
                ...(matchedTake ? { take: matchedTake } : {}),
                ...(parsedTranscript ? { transcript: parsedTranscript } : {}),
              })
            : undefined;

        return {
          ref: rawRef,
          key: d.key,
          by: resolvedBy,
          at: d.at,
          title: d.body.title,
          pages: d.body.pages,
          ...(d.body.about ? { about: d.body.about } : {}),
          ...(d.body.event ? { event: d.body.event } : {}),
          ...(docCid ? { docCid } : {}),
          ...(docMime ? { docMime } : {}),
          ...(coverCid ? { coverCid } : {}),
          ...(takeRef ? { take: takeRef } : {}),
          ...(articleByLang.size > 0 ? { articles: [...articleByLang.values()] } : {}),
          ...(parsedArticle ? { article: parsedArticle } : {}),
          ...(chapters && chapters.length > 0 ? { chapters } : {}),
        };
      })
      .filter((d) => matchesSearch(d, query))
      .sort((a, b) => b.at - a.at)
      .slice(0, limit);

    return {
      plugin: "archive",
      items,
      files,
      decks,
      count: items.length + files.length + decks.length,
    };
  }

  if (plugin === "bulletin") {
    const held = await queryMany([
      { to: ctx.city, type: "notice/post" },
      { to: ctx.city, by: ctx.city, type: "v02/link" },
    ]);
    const v02 = v02FromHeld(held, ctx.city);
    const coordinators = new Set(view.holders.coordinator);
    const parsed = v02.with(Notices, parseHeld(held, Notices, ctx.city));

    const latestByAuthorKey = new Map<string, (typeof parsed)[number]>();
    for (const n of parsed) {
      const id = `${resolveCityDid(view, n.by)}~${n.key}`;
      const prev = latestByAuthorKey.get(id);
      if (!prev || n.at > prev.at || (n.at === prev.at && compareCid(n.cid, prev.cid) > 0)) {
        latestByAuthorKey.set(id, n);
      }
    }

    const notices = [...latestByAuthorKey.values()]
      .filter((n) => {
        const combined = `${n.body.title ?? ""}\n${n.body.text}`.trim();
        if (!combined) return false;
        if (fromMs !== undefined && n.at < fromMs) return false;
        if (toMs !== undefined && n.at >= toMs) return false;
        return true;
      })
      .sort((a, b) => {
        const ap = a.body.pinned === true ? 1 : 0;
        const bp = b.body.pinned === true ? 1 : 0;
        if (bp !== ap) return bp - ap;
        return b.at - a.at || compareCid(b.cid, a.cid);
      })
      .map((n) => {
        const author = resolveCityDid(view, n.by);
        return {
          ref: `${author}~${n.key}`,
          key: n.key,
          by: author,
          at: n.at,
          ...(n.body.title ? { title: n.body.title } : {}),
          text: n.body.text,
          pinned: n.body.pinned === true,
          official: coordinators.has(author),
        };
      })
      .filter((n) => matchesSearch(n, query))
      .slice(0, limit);

    return {
      plugin: "bulletin",
      notices,
      count: notices.length,
    };
  }

  if (plugin === "who" || plugin === "embassy") {
    const cardsSnap = await evaluateUnit(cardsUnit(ctx.city), queryMany);
    const handlesObj: Record<string, string> = {};
    for (const [did, handle] of cardsSnap.handles) {
      handlesObj[did] = handle;
    }

    const allDids = new Set<string>([
      ...view.residents,
      ...view.holders.coordinator,
      ...view.holders.curator,
      ...view.holders.inviter,
      ...cardsSnap.people.keys(),
      ...cardsSnap.handles.keys(),
    ]);

    const residentSet = new Set(view.residents);
    const coordSet = new Set(view.holders.coordinator);
    const curatorSet = new Set(view.holders.curator);
    const inviterSet = new Set(view.holders.inviter);

    const people = [...allDids]
      .sort()
      .map((did) => {
        const card = cardsSnap.people.get(did);
        const handle = cardsSnap.handles.get(did) ?? card?.handle ?? "";
        const roles: string[] = [];
        if (coordSet.has(did)) roles.push("coordinator");
        if (curatorSet.has(did)) roles.push("curator");
        if (inviterSet.has(did)) roles.push("inviter");
        return {
          did,
          ...(handle ? { handle } : {}),
          ...(card?.name ? { name: card.name } : {}),
          ...(card?.bio ? { bio: card.bio } : {}),
          resident: residentSet.has(did),
          roles,
        };
      })
      .filter((p) => matchesSearch(p, query))
      .slice(0, limit);

    return {
      plugin,
      city: {
        did: view.did,
        name: view.label,
        admit,
        ...(tagline ? { tagline } : {}),
        ...(about ? { about } : {}),
        ...(view.closed !== undefined ? { closed: view.closed } : {}),
      },
      residents: view.residents,
      coordinators: view.holders.coordinator,
      curators: view.holders.curator,
      inviters: view.holders.inviter,
      handles: handlesObj,
      people,
      count: people.length,
    };
  }

  if (plugin === "post") {
    const held = await queryMany([{ to: ctx.city, type: "post/note" }]);
    const notes = held
      .filter((r) => !isReading({ by: r.header.by, body: r.body }, ctx.city))
      .map((r) => PostNotes.parse(r))
      .filter((item): item is NonNullable<typeof item> => item !== undefined)
      .filter((item) => {
        if (fromMs !== undefined && item.at < fromMs) return false;
        if (toMs !== undefined && item.at >= toMs) return false;
        return true;
      })
      .sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid))
      .map((item) => {
        const author = resolveCityDid(view, item.by);
        return {
          ref: `${author}~${item.key}`,
          key: item.key,
          by: author,
          at: item.at,
          text: item.body.text ?? item.body.segments.join("\n\n"),
          segments: item.body.segments,
          mediaCount: item.body.media?.length ?? 0,
          ...(item.body.receipts && item.body.receipts.length > 0 ? { receipts: item.body.receipts } : {}),
          ...(item.body.event ? { event: item.body.event } : {}),
        };
      })
      .filter((n) => matchesSearch(n, query))
      .slice(0, limit);

    return {
      plugin: "post",
      notes,
      count: notes.length,
    };
  }

  if (plugin === "role") {
    const held = await queryMany([
      { to: ctx.city, type: "id/*" },
      { to: ctx.city, type: "poap/*" },
      { to: ctx.city, type: "ev/*" },
      { to: ctx.city, type: "sola/*" },
      { to: ctx.city, by: ctx.city, type: "v02/link" },
    ]);
    const happenings = calendarFromHeld(held, view);
    const folded = foldCohorts(view, {
      badges: parseHeld(held, BadgeDefs, ctx.city),
      grants: parseHeld(held, BadgeGrants, ctx.city),
      cohorts: parseHeld(held, CohortDefs, ctx.city),
      poapDrops: parseHeld(held, PoapDropFacts, ctx.city),
      poapClaims: parseHeld(held, PoapClaimFacts, ctx.city),
      poapGrants: parseHeld(held, PoapGrantFacts, ctx.city),
      events: happenings,
      now: nowMs,
    });

    const cohorts = (folded.cohortList ?? [])
      .map((c) => ({
        slug: c.slug,
        title: c.title,
        about: c.about,
        expr: c.expr,
        by: c.by,
        at: c.at,
      }))
      .filter((c) => matchesSearch(c, query))
      .slice(0, limit);

    const badges = folded.badges
      .map((b) => ({
        slug: b.slug,
        title: b.title,
        about: b.about,
        holderCount: b.holders.length,
        holders: b.holders.map((h) => h.subject),
      }))
      .filter((b) => matchesSearch(b, query))
      .slice(0, limit);

    const poaps = folded.poaps
      .map((p) => ({
        id: p.id,
        title: p.title,
        holderCount: p.holders.size,
      }))
      .filter((p) => matchesSearch(p, query))
      .slice(0, limit);

    return {
      plugin: "role",
      offices: view.holders,
      cohorts,
      badges,
      poaps,
      count: cohorts.length + badges.length,
    };
  }

  const held = await queryMany([{ to: ctx.city, type: "live/*" }]);
  const inOffice = new Set([ctx.city, ...view.holders.coordinator, ...view.holders.curator]);
  const hiddenRefs = new Set(
    parseHeld(held, LiveHides, ctx.city)
      .filter((h) => inOffice.has(h.by))
      .map((h) => h.key),
  );
  for (const m of parseHeld(held, LiveMarks, ctx.city)) {
    if (inOffice.has(m.by)) hiddenRefs.add(m.key);
  }

  const upsByThought = new Map<string, Set<string>>();
  for (const lean of parseHeld(held, LiveLeans, ctx.city)) {
    const target = lean.body.thought ?? lean.key;
    if (!target) continue;
    const voters = upsByThought.get(target) ?? new Set<string>();
    const voter = resolveCityDid(view, lean.by);
    if (lean.body.off === true) voters.delete(voter);
    else voters.add(voter);
    upsByThought.set(target, voters);
  }

  const questions = parseHeld(held, LiveSays, ctx.city)
    .filter((item) => {
      const id = `${item.by}~${item.key}`;
      if (hiddenRefs.has(id)) return false;
      if (fromMs !== undefined && item.at < fromMs) return false;
      if (toMs !== undefined && item.at >= toMs) return false;
      return true;
    })
    .map((item) => {
      const id = `${item.by}~${item.key}`;
      const anon = item.body.anon === true && item.body.named !== true;
      return {
        ref: id,
        event: item.body.event,
        text: item.body.text,
        by: anon ? "anonymous" : resolveCityDid(view, item.by),
        anon,
        at: item.at,
        ups: upsByThought.get(id)?.size ?? 0,
        ...(item.body.re ? { replyTo: item.body.re } : {}),
      };
    })
    .filter((q) => matchesSearch(q, query))
    .sort((a, b) => b.ups - a.ups || b.at - a.at)
    .slice(0, limit);

  const latestViewByEvent = new Map<string, ReturnType<typeof parseHeld>[number]>();
  const parsedViews = parseHeld(held, LiveViews, ctx.city);
  for (const v of parsedViews) {
    if (!inOffice.has(v.by)) continue;
    const prev = latestViewByEvent.get(v.body.event);
    if (!prev || v.at > prev.at) latestViewByEvent.set(v.body.event, v);
  }

  const polls = [...latestViewByEvent.values()]
    .map((v) => {
      const typed = v as (typeof parsedViews)[number];
      return {
        event: typed.body.event,
        participants: typed.body.n,
        updatedAt: typed.body.t,
        ...(typed.body.agree ? { agreeRef: typed.body.agree } : {}),
        stances: typed.body.views.map((st) => ({
          id: st.id,
          name: st.name,
          summary: st.say,
          count: st.of.length,
        })),
      };
    })
    .filter((p) => matchesSearch(p, query))
    .slice(0, limit);

  const reports = parseHeld(held, LiveReports, ctx.city)
    .map((rep) => ({
      key: rep.key,
      event: rep.body.event,
      title: rep.body.title,
      people: rep.body.people,
      says: rep.body.says,
      archivedAt: rep.body.archivedAt,
      ...(rep.body.agree ? { agree: rep.body.agree } : {}),
    }))
    .filter((r) => matchesSearch(r, query))
    .slice(0, limit);

  return {
    plugin: "live",
    questions,
    polls,
    reports,
    count: questions.length + polls.length + reports.length,
  };
}
