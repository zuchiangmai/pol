import {
  type AppContext,
  calendarFromHeld,
  cell,
  derive,
  eventCapabilitiesOf,
  eventHeldUnit,
  extractTapeQuotes,
  keepSame,
  local,
  localReady,
  newKey,
  type PAGE_SERVICES,
  readTranscript,
  refusal,
  s,
  type Take,
  type TapeQuote,
  v02FromHeld,
} from "@pol/app-kit";
import { sha256, toHex, utf8 } from "@pol/zu";
import { applyEdit } from "./edit.ts";
import { fromLegacy } from "./legacy.ts";
import type {
  AddAs,
  AddedSound,
  Asset,
  Chapter,
  Clip,
  DraftFields,
  Edit,
  EpisodeDraft,
  ExportResult,
  ImportedTapeTake,
  PodcastEventRow,
  PodcastEvents,
  PodcastModel,
  PodcastSnapshot,
  Session,
  ShowInput,
  SoundKit,
  StoredAsset,
} from "./model.ts";
import { pauseRuleOk } from "./pauses.ts";
import { podEpisodesUnit, podMaterialsUnit, podShowsUnit, podTapeUnit, Shows } from "./units.ts";

type PodcastRequired = (typeof PAGE_SERVICES)[number] | "data" | "files";
type PodcastOptional = "svc.stt";
export type PodcastCtx = AppContext<PodcastRequired, PodcastOptional>;

const HISTORY = 100;

const Stored = s.object({ cid: s.string(200), hash: s.string(64), mime: s.string(80), size: s.int(), path: s.string(300) });

const AssetSchema = s.object({
  id: s.string(64),
  name: s.string(200),
  kind: s.oneOf("voice", "music"),
  speaker: s.string(60),
  session: s.string(64),
  offsetMs: s.int(),
  source: s.oneOf("mic", "file", "tape"),
  cid: s.string(200),
  mime: s.string(80),
  size: s.int(),
  durationMs: s.int(),
  peaks: s.array(s.int(), 240),
  muted: s.boolean(),
});

const DraftSchema = s.object({
  v: s.int(),
  id: s.string(64),
  title: s.string(120),
  about: s.string(4000),
  episodeNumber: s.int(),
  cover: s.optional(Stored),
  assets: s.array(AssetSchema, 64),
  sessions: s.array(s.object({ id: s.string(64), at: s.int(), durationMs: s.int() }), 64),
  clips: s.array(s.object({ id: s.string(64), session: s.string(64), fromMs: s.int(), toMs: s.int() }), 4000),
  music: s.array(
    s.object({
      id: s.string(64),
      asset: s.string(64),
      atMs: s.int(),
      fromMs: s.int(),
      toMs: s.int(),
      fadeInMs: s.int(),
      fadeOutMs: s.int(),
    }),
    200,
  ),
  mutes: s.array(s.object({ id: s.string(64), asset: s.string(64), fromMs: s.int(), toMs: s.int() }), 2000),
  chapters: s.array(s.object({ id: s.string(64), session: s.string(64), atMs: s.int(), title: s.string(160) }), 200),
  export: s.object({
    format: s.oneOf("mp3", "m4a", "wav"),
    stereo: s.boolean(),
    lufs: s.int(),
    chapters: s.boolean(),
    tags: s.boolean(),
  }),
  lastExport: s.optional(
    s.object({
      at: s.int(),
      format: s.oneOf("mp3", "m4a", "wav"),
      size: s.int(),
      durationMs: s.int(),
      lufsTenths: s.int(),
      peakTenths: s.int(),
      chapters: s.int(),
      from: s.int(),
      cid: s.string(200),
    }),
  ),
  sound: s.optional(s.object({ denoise: s.oneOf("off", "light", "standard") })),
  pauseRule: s.optional(s.object({ minMs: s.int(), keepMs: s.int() })),
  skippedPauses: s.optional(s.array(s.string(80), 4000)),
  editedAt: s.int(),
  updatedAt: s.int(),
  binnedAt: s.optional(s.int()),
});

const SlotSchema = s.object({ label: s.string(80), cid: s.string(200), mime: s.string(80), size: s.int(), durationMs: s.int() });
const KitSchema = s.object({ intro: s.optional(SlotSchema), outro: s.optional(SlotSchema) });

const DraftStore = local("pod/draft", DraftSchema);
const KitStore = local("pod/kit", KitSchema);

const LOUDNESS = new Set([-16, -14, -23]);

function eventDraftId(event: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < event.length; i++) {
    const c = event.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return `ev-${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/**
 * The recordings of each event `me` may read, by event ref: their own, and the ones the city archive shows
 * (a resident's or an archived one, not kept private, not hidden).
 */
function readableTakes(tapes: readonly ImportedTapeTake[], shown: ReadonlyMap<string, Take>, me: string): Map<string, ImportedTapeTake[]> {
  const out = new Map<string, ImportedTapeTake[]>();
  for (const take of tapes) {
    if (!take.eventRef || take.partCids.length === 0) continue;
    if (take.by !== me && !shown.has(`arc:${take.by}~${take.key}`)) continue;
    const list = out.get(take.eventRef) ?? [];
    list.push(take);
    out.set(take.eventRef, list);
  }
  return out;
}

function sameEventRow(a: PodcastEventRow, b: PodcastEventRow): boolean {
  return a.title === b.title && a.start === b.start && a.cancelled === b.cancelled && a.takes === b.takes && a.durationMs === b.durationMs;
}

function showGuid(seed: string): string {
  const hex = toHex(sha256(utf8(`pol-podcast-guid:${seed}`)));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function blankDraft(id: string, now: number): EpisodeDraft {
  return {
    v: 2,
    id,
    title: "",
    about: "",
    episodeNumber: 0,
    assets: [],
    sessions: [],
    clips: [],
    music: [],
    mutes: [],
    chapters: [],
    export: { format: "mp3", stereo: false, lufs: -16, chapters: true, tags: true },
    editedAt: now,
    updatedAt: now,
  };
}

function tidy(draft: EpisodeDraft): EpisodeDraft {
  const r = Math.round;
  return {
    ...draft,
    title: draft.title.slice(0, 120),
    about: draft.about.slice(0, 4000),
    episodeNumber: Math.max(0, r(draft.episodeNumber)),
    clips: draft.clips.map((c) => ({ ...c, fromMs: r(c.fromMs), toMs: r(c.toMs) })).filter((c) => c.toMs - c.fromMs >= 1),
    mutes: draft.mutes.map((m) => ({ ...m, fromMs: r(m.fromMs), toMs: r(m.toMs) })).filter((m) => m.toMs > m.fromMs),
    music: draft.music.map((m) => ({
      ...m,
      atMs: r(m.atMs),
      fromMs: r(m.fromMs),
      toMs: r(m.toMs),
      fadeInMs: r(m.fadeInMs),
      fadeOutMs: r(m.fadeOutMs),
    })),
    chapters: draft.chapters.map((c) => ({ ...c, atMs: r(c.atMs), title: c.title.slice(0, 160) })),
    assets: draft.assets.map((a) => ({ ...a, offsetMs: r(a.offsetMs), durationMs: r(a.durationMs) })),
    sessions: draft.sessions.map((x) => ({ ...x, durationMs: r(x.durationMs) })),
  };
}

export function podcastStudio(ctx: PodcastCtx): PodcastModel {
  const initialCity = ctx.city.now().did;
  const showsSlice = ctx.projections.register(podShowsUnit(initialCity));
  const episodesSlice = ctx.projections.register(podEpisodesUnit(initialCity));
  const tapesSlice = ctx.projections.register(podTapeUnit(initialCity));
  const materialsSlice = ctx.projections.register(podMaterialsUnit(initialCity));
  const eventsSlice = ctx.projections.register(eventHeldUnit(initialCity, "podcast.events"));

  const draftsCell = cell<readonly EpisodeDraft[]>([]);
  const kitCell = cell<SoundKit>({});
  const localLoaded = cell(false);
  const past = new Map<string, EpisodeDraft[]>();
  const future = new Map<string, EpisodeDraft[]>();
  const historyCell = cell<Readonly<Record<string, { readonly undo: number; readonly redo: number }>>>({});
  let counter = 0;
  const newId = (salt = "x"): string => {
    counter += 1;
    return newKey(ctx.clock.now(), `${salt}${counter}`);
  };

  const publishHistory = (): void => {
    const out: Record<string, { undo: number; redo: number }> = {};
    for (const id of new Set([...past.keys(), ...future.keys()])) {
      out[id] = { undo: past.get(id)?.length ?? 0, redo: future.get(id)?.length ?? 0 };
    }
    historyCell.set(out);
  };

  const put = async (draft: EpisodeDraft): Promise<EpisodeDraft> => {
    const clean = tidy(draft);
    await DraftStore.put(ctx.data, clean.id, clean);
    const list = draftsCell.getSnapshot().filter((d) => d.id !== clean.id);
    draftsCell.set([clean, ...list].sort((a, b) => b.updatedAt - a.updatedAt));
    return clean;
  };

  const find = (id: string): EpisodeDraft => {
    const draft = draftsCell.getSnapshot().find((d) => d.id === id);
    if (!draft) throw refusal("未找到这一期");
    return draft;
  };

  const change = async (id: string, next: (draft: EpisodeDraft) => EpisodeDraft): Promise<void> => {
    const was = find(id);
    const now = next(was);
    if (now === was) return;
    await put(now);
    past.set(id, [...(past.get(id) ?? []), was].slice(-HISTORY));
    future.delete(id);
    publishHistory();
  };

  const loadLocal = async (): Promise<void> => {
    try {
      const raw = await ctx.data.read("pod/draft");
      const drafts: EpisodeDraft[] = [];
      for (const { key, value } of raw) {
        if (DraftSchema.is(value) && value.v === 2) {
          const { cover, lastExport, binnedAt, sound, pauseRule, skippedPauses, ...rest } = value;
          drafts.push({
            ...rest,
            v: 2,
            ...(cover ? { cover } : {}),
            ...(lastExport ? { lastExport } : {}),
            ...(sound ? { sound } : {}),
            ...(pauseRule ? { pauseRule } : {}),
            ...(skippedPauses ? { skippedPauses } : {}),
            ...(binnedAt !== undefined ? { binnedAt } : {}),
          });
          continue;
        }
        const converted = fromLegacy(value, ctx.clock.now());
        if (converted) {
          await DraftStore.put(ctx.data, converted.id, converted);
          drafts.push(converted);
        } else {
          await ctx.data.remove("pod/draft", key);
        }
      }
      draftsCell.set(drafts.sort((a, b) => b.updatedAt - a.updatedAt));
      const kits = await KitStore.list(ctx.data);
      const kit = kits.find((k) => k.key === "default")?.value;
      if (kit) kitCell.set({ ...(kit.intro ? { intro: kit.intro } : {}), ...(kit.outro ? { outro: kit.outro } : {}) });
    } finally {
      localLoaded.set(true);
    }
  };

  void ctx.city.refresh().catch(() => undefined);
  void loadLocal().catch(() => undefined);

  let last: PodcastSnapshot | undefined;
  const studio = derive(
    [showsSlice, episodesSlice, tapesSlice, materialsSlice, ctx.city.source, draftsCell, kitCell, localLoaded, historyCell],
    (shows, episodes, tapes, matFold, city, drafts, soundKit, loaded, history): PodcastSnapshot => {
      const me = city.me ?? "";
      const resolved = matFold.resolve(city);
      const chanById = new Map(resolved.channels.map((c) => [c.id, c]));
      const visibleTapes = me
        ? tapes
            .filter((t) => t.by === me)
            .map((t) => {
              const ev = t.eventRef ? chanById.get(t.eventRef) : undefined;
              if (ev?.kind !== "event") return t;
              return {
                ...t,
                eventTitle: ev.title,
                eventStart: ev.at,
                ...(ev.tz ? { eventTz: ev.tz } : {}),
                ...(ev.tags && ev.tags.length > 0 ? { tags: ev.tags } : {}),
              };
            })
        : [];
      const next: PodcastSnapshot = {
        loaded,
        cityDid: city.did,
        me,
        sttAvailable: Boolean(ctx["svc.stt"]),
        now: ctx.clock.now(),
        show: shows.find((x) => x.by === me && x.key === "podcast") ?? shows.find((x) => x.by === me) ?? null,
        soundKit,
        drafts: drafts.filter((d) => d.binnedAt === undefined),
        binned: drafts.filter((d) => d.binnedAt !== undefined),
        episodes: me ? episodes.filter((e) => e.by === me) : [],
        tapeTakes: visibleTapes,
        channels: resolved.channels,
        archiveMaterials: resolved.archiveMaterials,
        privateMaterials: resolved.ownPrivateMaterials,
        history,
      };
      last = last ? keepSame(last, next) : next;
      return last;
    },
  );

  const tile = derive([draftsCell], (drafts) => ({
    waiting: drafts.filter((d) => d.binnedAt === undefined).length,
    label: "",
    unread: false,
  }));

  let lastEvents: PodcastEvents = { loaded: false, rows: new Map() };
  const events = derive(
    [eventsSlice, eventsSlice.status, tapesSlice, materialsSlice, ctx.city.source],
    (held, status, tapes, matFold, city): PodcastEvents => {
      if (!status.ready) return lastEvents;
      const caps = eventCapabilitiesOf(held, city);
      const readable = readableTakes(tapes, matFold.resolve(city).takesByItemId, city.me ?? "");
      const rows = new Map<string, PodcastEventRow>();
      for (const h of calendarFromHeld(held, city, v02FromHeld(held, city.did))) {
        const takes = readable.get(h.ref);
        if (!takes || caps.get(h.ref)?.podcast.enabled !== true) continue;
        const row: PodcastEventRow = {
          event: h.ref,
          title: h.body.title,
          start: h.body.start,
          cancelled: h.standing === "cancelled",
          takes: takes.length,
          durationMs: takes.reduce((sum, t) => sum + t.durationMs, 0),
        };
        const was = lastEvents.rows.get(h.ref);
        rows.set(h.ref, was && sameEventRow(was, row) ? was : row);
      }
      const kept = lastEvents.loaded && rows.size === lastEvents.rows.size && [...rows].every(([k, v]) => lastEvents.rows.get(k) === v);
      if (!kept) lastEvents = { loaded: true, rows };
      return lastEvents;
    },
  );

  const withTake = (d: EpisodeDraft, take: ImportedTapeTake, now: number): EpisodeDraft => {
    const session = newId("s");
    let at = 0;
    const assets: Asset[] = take.partCids.map((p, i) => {
      const asset: Asset = {
        id: newId("a"),
        name: take.partCids.length > 1 ? `${take.title} ${i + 1}` : take.title,
        kind: "voice",
        speaker: "",
        session,
        offsetMs: at,
        source: "tape",
        cid: p.cid,
        mime: p.mime,
        size: p.size,
        durationMs: p.durMs,
        peaks: [],
        muted: false,
      };
      at += p.durMs;
      return asset;
    });
    return {
      ...d,
      assets: [...d.assets, ...assets],
      sessions: [...d.sessions, { id: session, at: take.start, durationMs: at }],
      clips: [...d.clips, { id: newId("c"), session, fromMs: 0, toMs: at }],
      chapters: [
        ...d.chapters,
        ...take.marks.map((m) => ({ id: newId("m"), session, atMs: Math.max(0, Math.min(at, m.atMs)), title: m.text.slice(0, 160) })),
      ],
      title: d.title || take.title.slice(0, 120),
      editedAt: now,
      updatedAt: now,
    };
  };

  const storeAsset = async (bytes: Uint8Array, mime: string, path: string): Promise<StoredAsset> => {
    const kept = await ctx.files.put(bytes, mime);
    return { cid: kept.cid, hash: toHex(sha256(bytes)), mime, size: kept.size, path };
  };

  const toFileAt = async (asset: StoredAsset) => {
    const raw = await ctx.files.read(asset.cid);
    const ref = raw ? (await ctx.files.put(raw, asset.mime)).ref : undefined;
    return { path: asset.path, hash: asset.hash, mime: asset.mime, size: asset.size, cid: asset.cid, ...(ref ? { blob: ref } : {}) };
  };

  const addSounds = async (draftId: string, sounds: readonly AddedSound[], as: AddAs): Promise<void> => {
    if (sounds.length === 0) return;
    const now = ctx.clock.now();
    const kept: Asset[] = [];
    const groups: AddedSound[][] = as === "session" ? [[...sounds]] : sounds.map((x) => [x]);
    const sessions: Session[] = [];
    const clips: Clip[] = [];
    const chapters: Chapter[] = [];
    for (const group of groups) {
      const session = as === "music" ? "" : newId("s");
      const shift = Math.min(0, ...group.map((x) => x.offsetMs));
      for (const sound of group) {
        const stored = await storeAsset(sound.bytes, sound.mime, `raw/${sound.name || "recording"}`);
        const offsetMs = sound.offsetMs - shift;
        kept.push({
          id: newId("a"),
          name: sound.name,
          kind: as === "music" ? "music" : "voice",
          speaker: "",
          session,
          offsetMs,
          source: sound.source,
          cid: stored.cid,
          mime: stored.mime,
          size: stored.size,
          durationMs: Math.round(sound.durationMs),
          peaks: sound.peaks.slice(0, 240).map((p) => Math.max(0, Math.min(100, Math.round(p)))),
          muted: false,
        });
        if (as !== "music") {
          for (const cue of sound.cues) {
            chapters.push({ id: newId("m"), session, atMs: Math.round(cue.atMs + offsetMs), title: cue.label.slice(0, 160) });
          }
        }
      }
      if (as !== "music") {
        const length = Math.max(...group.map((x) => x.offsetMs - shift + x.durationMs));
        sessions.push({ id: session, at: now, durationMs: Math.round(length) });
        clips.push({ id: newId("c"), session, fromMs: 0, toMs: Math.round(length) });
      }
    }
    await change(draftId, (d) => ({
      ...d,
      assets: [...d.assets, ...kept],
      sessions: [...d.sessions, ...sessions],
      clips: [...d.clips, ...clips],
      chapters: [...d.chapters, ...chapters],
      editedAt: now,
      updatedAt: now,
    }));
  };

  return {
    sources: { studio, tile, events },

    async saveShow(input: ShowInput): Promise<void> {
      const city = ctx.city.now();
      const title = input.title.trim();
      if (!title) throw refusal("请填写节目名称");
      const guid = studio.getSnapshot().show?.guid || showGuid(`${city.me ?? city.did}:podcast`);
      const cover = input.cover ? await toFileAt(input.cover) : undefined;
      await Shows.put(ctx.store, {
        to: city.did,
        key: "podcast",
        body: {
          title: title.slice(0, 80),
          about: input.about.trim().slice(0, 2000) || title.slice(0, 80),
          ...(input.author.trim() ? { author: input.author.trim().slice(0, 200) } : {}),
          ...(input.email.trim() ? { email: input.email.trim().slice(0, 254) } : {}),
          lang: input.lang.trim().slice(0, 35) || "zh-CN",
          category: input.category.trim().slice(0, 40) || "Technology",
          explicit: input.explicit,
          guid,
          ...(input.appleVerify.trim() ? { appleVerify: input.appleVerify.trim().slice(0, 200) } : {}),
          ...(input.feedUrl.trim() ? { feedUrl: input.feedUrl.trim().slice(0, 2000) } : {}),
          ...(cover ? { cover } : {}),
        },
      });
    },

    async saveSoundKit(kit: SoundKit): Promise<void> {
      const clean: SoundKit = { ...(kit.intro ? { intro: kit.intro } : {}), ...(kit.outro ? { outro: kit.outro } : {}) };
      await KitStore.put(ctx.data, "default", clean);
      kitCell.set(clean);
    },

    async createDraft(): Promise<string> {
      const now = ctx.clock.now();
      const draft = blankDraft(newId("ep"), now);
      await put(draft);
      return draft.id;
    },

    async setFields(draftId: string, fields: DraftFields): Promise<void> {
      const was = find(draftId);
      const now = ctx.clock.now();
      if (fields.export && !LOUDNESS.has(fields.export.lufs)) throw refusal("响度只能选 -16、-14 或 -23 LUFS");
      if (fields.pauseRule && !pauseRuleOk(fields.pauseRule)) throw refusal("长停顿的设置不对");
      const { cover, ...rest } = fields;
      const next: EpisodeDraft = { ...was, ...rest, updatedAt: now };
      if (cover === null) {
        const { cover: _gone, ...without } = next;
        await put(without);
      } else {
        await put(cover ? { ...next, cover } : next);
      }
    },

    async edit(draftId: string, edit: Edit): Promise<void> {
      await change(draftId, (d) => applyEdit(d, edit, () => newId("e"), ctx.clock.now()));
    },

    async undo(draftId: string): Promise<void> {
      const stack = past.get(draftId) ?? [];
      const prev = stack.at(-1);
      if (!prev) return;
      const now = find(draftId);
      past.set(draftId, stack.slice(0, -1));
      future.set(draftId, [...(future.get(draftId) ?? []), now]);
      await put({ ...prev, editedAt: ctx.clock.now(), updatedAt: ctx.clock.now() });
      publishHistory();
    },

    async redo(draftId: string): Promise<void> {
      const stack = future.get(draftId) ?? [];
      const next = stack.at(-1);
      if (!next) return;
      const now = find(draftId);
      future.set(draftId, stack.slice(0, -1));
      past.set(draftId, [...(past.get(draftId) ?? []), now]);
      await put({ ...next, editedAt: ctx.clock.now(), updatedAt: ctx.clock.now() });
      publishHistory();
    },

    addSounds,

    async importTapeTake(draftId: string, takeKey: string): Promise<void> {
      const take = studio.getSnapshot().tapeTakes.find((t) => t.key === takeKey);
      if (!take) throw refusal("未找到这场录音");
      if (take.partCids.length === 0) throw refusal("这场录音没有声音");
      const now = ctx.clock.now();
      await change(draftId, (d) => withTake(d, take, now));
    },

    async createEventDraft(event: string): Promise<string> {
      await new Promise<void>((resolve) => {
        if (localLoaded.getSnapshot()) return resolve();
        const off = localLoaded.subscribe(() => {
          if (!localLoaded.getSnapshot()) return;
          off();
          resolve();
        });
      });
      await localReady(eventsSlice).catch(() => undefined);
      const row = events.getSnapshot().rows.get(event);
      if (!row) throw refusal("这场活动没有你能用的录音");
      const id = eventDraftId(event);
      if (draftsCell.getSnapshot().some((d) => d.id === id)) return id;
      const city = ctx.city.now();
      const takes =
        readableTakes(tapesSlice.getSnapshot(), materialsSlice.getSnapshot().resolve(city).takesByItemId, city.me ?? "").get(event) ?? [];
      const now = ctx.clock.now();
      const ordered = [...takes].sort((a, b) => a.start - b.start || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const draft = ordered.reduce((d, take) => withTake(d, take, now), { ...blankDraft(id, now), title: row.title.slice(0, 120) });
      await put(draft);
      return id;
    },

    async bin(draftId: string): Promise<void> {
      const now = ctx.clock.now();
      await put({ ...find(draftId), binnedAt: now, updatedAt: now });
    },

    async unbin(draftId: string): Promise<void> {
      const { binnedAt: _gone, ...rest } = find(draftId);
      await put({ ...rest, updatedAt: ctx.clock.now() });
    },

    async deleteDraft(draftId: string): Promise<void> {
      await ctx.data.remove("pod/draft", draftId);
      draftsCell.set(draftsCell.getSnapshot().filter((d) => d.id !== draftId));
      past.delete(draftId);
      future.delete(draftId);
      publishHistory();
    },

    async recordExport(draftId: string, result: Omit<ExportResult, "cid">, bytes: Uint8Array, mime: string): Promise<void> {
      let cid = "";
      try {
        cid = (await ctx.files.put(bytes, mime)).cid;
      } catch {
        cid = "";
      }
      await put({ ...find(draftId), lastExport: { ...result, cid }, updatedAt: ctx.clock.now() });
    },

    storeAsset,

    readAsset(cid: string): Promise<Uint8Array | undefined> {
      return ctx.files.read(cid);
    },

    async pickArchiveCover(cid: string, mime: string): Promise<StoredAsset> {
      const bytes = await ctx.files.read(cid);
      const cleanMime = mime.startsWith("image/") ? mime : "image/jpeg";
      if (bytes) {
        return {
          cid,
          hash: toHex(sha256(bytes)),
          mime: cleanMime,
          size: bytes.byteLength,
          path: `archive/${cid.slice(-16)}`,
        };
      }
      return {
        cid,
        hash: toHex(sha256(utf8(cid))),
        mime: cleanMime,
        size: 0,
        path: `archive/${cid.slice(-16)}`,
      };
    },

    async loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]> {
      const resolved = materialsSlice.getSnapshot().resolve(ctx.city.now());
      const take = resolved.takesByItemId.get(itemId);
      if (!take) return [];
      let transcript: ReturnType<typeof readTranscript>;
      if (take.body.text?.file) {
        const bytes = await ctx.files.read(take.body.text.file);
        if (bytes) transcript = readTranscript(bytes);
      }
      return extractTapeQuotes(take, transcript);
    },
  };
}
