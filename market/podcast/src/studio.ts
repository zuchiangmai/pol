import {
  type AppContext,
  type ArchiveMaterialItem,
  calendarFromHeld,
  cell,
  cleanManuscript,
  type DomainCalendarSnap,
  derive,
  domainCalendarOf,
  domainCalendarReady,
  eventDraftTag,
  extractTapeQuotes,
  type FoldedFormEntry,
  type FoldedSpaces,
  fromUtf8,
  type HeldRecord,
  isPodcastSpace,
  keepSame,
  local,
  localReady,
  materialWorkKind,
  newKey,
  type PAGE_SERVICES,
  podcastSpacesOf,
  type ResolvedFormDef,
  readTranscript,
  refusal,
  resolveSpaceScreenDef,
  SpaceHolds,
  type SpaceSlice,
  s,
  submitScreenedSpaceHold,
  type Take,
  type TapeQuote,
  type TranscriptFile,
  v02FromHeld,
} from "@pol/app-kit";
import { sha256, toHex, utf8 } from "@pol/zu";
import { podcastCommands } from "./commands.ts";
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
  PodcastRoomBooking,
  PodcastRoomBookingInput,
  PodcastRoomSnapshot,
  PodcastSnapshot,
  Session,
  ShowInput,
  SoundKit,
  StoredAsset,
  SttChunkInput,
  Transcript,
  TranscriptChunk,
  TranscriptSeg,
} from "./model.ts";
import { TRANSCRIPT_FAILED } from "./model.ts";
import { pauseRuleOk } from "./pauses.ts";
import { buildTranscriptSegs } from "./transcript.ts";
import {
  podEpisodesUnit,
  podEventsUnit,
  podFormsUnit,
  podMaterialsUnit,
  podShowsUnit,
  podSpacesUnit,
  podTapeUnit,
  Shows,
} from "./units.ts";

type PodcastRequired = (typeof PAGE_SERVICES)[number] | "data" | "files";
type PodcastOptional = "svc.stt" | "domain.events";
export type PodcastCtx = AppContext<PodcastRequired, PodcastOptional>;

const EMPTY_FOLDED_SPACES: FoldedSpaces = { spaces: [], holds: [] };

const HISTORY = 100;
const MAX_ARTICLE_TEXT_ITEMS = 64;
const MAX_STT_WAIT_MS = 40 * 60_000;
const MAX_TRANSIENT_RETRIES = 3;
const TRANSIENT_WORDS = new Set(["offline", "timeout", "busy"]);

const FailureShape = s.object({
  word: s.optional(s.string(80)),
  step: s.optional(s.string(40)),
  message: s.optional(s.string(400)),
});

function failureInfo(err: unknown): { readonly transient: boolean; readonly word: string; readonly text: string } {
  if (FailureShape.is(err)) {
    const word = err.word ?? "";
    const step = err.step ?? "";
    const msg = err.message || (err instanceof Error ? err.message : "");
    return {
      transient: TRANSIENT_WORDS.has(word) || step === "wait",
      word,
      text: (msg || "转写失败，请点击重试").slice(0, 400),
    };
  }
  const msg = err instanceof Error ? err.message : "转写失败，请点击重试";
  return { transient: false, word: "", text: msg.slice(0, 400) };
}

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

const TranscriptSegSchema = s.object({
  id: s.string(64),
  session: s.string(64),
  fromMs: s.int(),
  toMs: s.int(),
  speaker: s.string(60),
  text: s.string(500),
});

const TranscriptSchema = s.object({
  segs: s.array(TranscriptSegSchema, 20_000),
  speakers: s.record(s.string(60)),
  lang: s.optional(s.string(35)),
});

const TranscriptChunkSchema = s.object({
  session: s.string(64),
  startMs: s.int(),
  cid: s.string(200),
  mime: s.string(80),
});

const TranscriptJobSchema = s.object({
  status: s.oneOf("pending", "failed"),
  session: s.string(64),
  jobId: s.string(120),
  chunkIndex: s.int(),
  totalChunks: s.int(),
  chunkStartMs: s.int(),
  chunkCid: s.optional(s.string(200)),
  chunkMime: s.optional(s.string(80)),
  chunksLeft: s.optional(s.array(TranscriptChunkSchema, 100)),
  lang: s.optional(s.string(35)),
  startedAt: s.int(),
  error: s.optional(s.string(400)),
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
  transcript: s.optional(TranscriptSchema),
  ignoredSegs: s.optional(s.array(s.string(64), 20_000)),
  transcriptJob: s.optional(TranscriptJobSchema),
  editedAt: s.int(),
  updatedAt: s.int(),
  binnedAt: s.optional(s.int()),
});

const SlotSchema = s.object({ label: s.string(80), cid: s.string(200), mime: s.string(80), size: s.int(), durationMs: s.int() });
const KitSchema = s.object({ intro: s.optional(SlotSchema), outro: s.optional(SlotSchema) });

const DraftStore = local("pod/draft", DraftSchema);
const KitStore = local("pod/kit", KitSchema);

const LOUDNESS = new Set([-16, -14, -23]);

const eventDraftId = (event: string): string => `ev-${eventDraftTag(event)}`;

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
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const showsSlice = ctx.projections.register(podShowsUnit(initialCity));
  const episodesSlice = ctx.projections.register(podEpisodesUnit(initialCity));
  const tapesSlice = ctx.projections.register(podTapeUnit(initialCity));
  const materialsSlice = ctx.projections.register(podMaterialsUnit(initialCity, sharedCalendar === undefined));
  const eventsSlice = sharedCalendar ? undefined : ctx.projections.register(podEventsUnit(initialCity));
  const fallbackEventsHeld = eventsSlice ?? cell<readonly HeldRecord[]>([]);
  const fallbackEventsStatus = eventsSlice?.status ?? cell({ ready: true });
  const spacesSlice = ctx.projections.register(podSpacesUnit(initialCity, sharedCalendar === undefined));
  const formsSlice = ctx.projections.register(podFormsUnit(initialCity));

  const draftsCell = cell<readonly EpisodeDraft[]>([]);
  const kitCell = cell<SoundKit>({});
  const localLoaded = cell(false);
  const sttCell = cell(Boolean(ctx["svc.stt"]));
  const past = new Map<string, EpisodeDraft[]>();
  const future = new Map<string, EpisodeDraft[]>();
  const historyCell = cell<Readonly<Record<string, { readonly undo: number; readonly redo: number }>>>({});
  const runs = new Map<string, { cancelled: boolean }>();
  const writeQueues = new Map<string, Promise<unknown>>();
  let disposed = false;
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

  const enqueue = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const prev = writeQueues.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    writeQueues.set(id, run);
    return run;
  };

  const putDirect = async (draft: EpisodeDraft): Promise<EpisodeDraft> => {
    const clean = tidy(draft);
    await DraftStore.put(ctx.data, clean.id, clean);
    const list = draftsCell.getSnapshot().filter((d) => d.id !== clean.id);
    draftsCell.set([clean, ...list].sort((a, b) => b.updatedAt - a.updatedAt));
    return clean;
  };

  const put = (draft: EpisodeDraft): Promise<EpisodeDraft> => enqueue(draft.id, () => putDirect(draft));

  const find = (id: string): EpisodeDraft => {
    const draft = draftsCell.getSnapshot().find((d) => d.id === id);
    if (!draft) throw refusal("Couldn’t find this episode.");
    return draft;
  };

  const change = (id: string, next: (draft: EpisodeDraft) => EpisodeDraft): Promise<void> =>
    enqueue(id, async () => {
      const was = find(id);
      const now = next(was);
      if (now === was) return;
      await putDirect(now);
      past.set(id, [...(past.get(id) ?? []), was].slice(-HISTORY));
      future.delete(id);
      publishHistory();
    });

  const patchDraft = (id: string, next: (draft: EpisodeDraft) => EpisodeDraft): Promise<EpisodeDraft | undefined> =>
    enqueue(id, async () => {
      const was = draftsCell.getSnapshot().find((d) => d.id === id);
      if (!was) return undefined;
      const updated = next(was);
      if (updated === was) return was;
      return putDirect(updated);
    });

  const submitChunk = async (
    draftId: string,
    chunk: TranscriptChunk,
    chunkIndex: number,
    totalChunks: number,
    chunksLeft: readonly TranscriptChunk[],
    lang?: string,
  ): Promise<boolean> => {
    const stt = ctx["svc.stt"];
    if (!stt) return false;
    const bytes = await ctx.files.read(chunk.cid);
    const now = ctx.clock.now();
    if (!bytes) {
      await patchDraft(draftId, (d) => ({
        ...d,
        transcriptJob: {
          status: "failed",
          session: chunk.session,
          jobId: "",
          chunkIndex,
          totalChunks,
          chunkStartMs: chunk.startMs,
          chunkCid: chunk.cid,
          chunkMime: chunk.mime,
          ...(chunksLeft.length > 0 ? { chunksLeft: [...chunksLeft] } : {}),
          ...(lang ? { lang } : {}),
          startedAt: now,
          error: TRANSCRIPT_FAILED.chunkLost,
        },
        updatedAt: now,
      }));
      return false;
    }
    try {
      const { job } = await stt.call("start", {
        audio: bytes,
        mime: chunk.mime,
        ...(lang ? { lang } : {}),
      });
      await patchDraft(draftId, (d) => ({
        ...d,
        transcriptJob: {
          status: "pending",
          session: chunk.session,
          jobId: job,
          chunkIndex,
          totalChunks,
          chunkStartMs: chunk.startMs,
          chunkCid: chunk.cid,
          chunkMime: chunk.mime,
          ...(chunksLeft.length > 0 ? { chunksLeft: [...chunksLeft] } : {}),
          ...(lang ? { lang } : {}),
          startedAt: ctx.clock.now(),
        },
        updatedAt: ctx.clock.now(),
      }));
      return true;
    } catch (err) {
      const info = failureInfo(err);
      await patchDraft(draftId, (d) => ({
        ...d,
        transcriptJob: {
          status: "failed",
          session: chunk.session,
          jobId: "",
          chunkIndex,
          totalChunks,
          chunkStartMs: chunk.startMs,
          chunkCid: chunk.cid,
          chunkMime: chunk.mime,
          ...(chunksLeft.length > 0 ? { chunksLeft: [...chunksLeft] } : {}),
          ...(lang ? { lang } : {}),
          startedAt: now,
          error: info.text,
        },
        updatedAt: now,
      }));
      return false;
    }
  };

  const waitPoll = async (run: { cancelled: boolean }): Promise<boolean> => {
    if (ctx.clock.pause) {
      for (let i = 0; i < 3; i++) {
        if (disposed || run.cancelled) return false;
        await ctx.clock.pause(1000);
      }
      return !disposed && !run.cancelled;
    }
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    return !disposed && !run.cancelled;
  };

  const pollDraftJob = async (draftId: string): Promise<void> => {
    const prevRun = runs.get(draftId);
    if (prevRun) prevRun.cancelled = true;
    const run = { cancelled: false };
    runs.set(draftId, run);
    let transientFails = 0;
    let pollCount = 0;

    try {
      while (!disposed && !run.cancelled) {
        const draft = draftsCell.getSnapshot().find((d) => d.id === draftId);
        const job = draft?.transcriptJob;
        if (!draft || !job || job.status !== "pending") break;

        if (!job.jobId) {
          if (!job.chunkCid) {
            await patchDraft(draftId, (d) =>
              d.transcriptJob
                ? {
                    ...d,
                    transcriptJob: { ...d.transcriptJob, status: "failed", error: TRANSCRIPT_FAILED.noChunk },
                    updatedAt: ctx.clock.now(),
                  }
                : d,
            );
            break;
          }
          const ok = await submitChunk(
            draftId,
            { session: job.session, startMs: job.chunkStartMs, cid: job.chunkCid, mime: job.chunkMime ?? "audio/mpeg" },
            job.chunkIndex,
            job.totalChunks,
            job.chunksLeft ?? [],
            job.lang,
          );
          if (!ok) break;
          continue;
        }

        const stt = ctx["svc.stt"];
        if (!stt) break;

        if (ctx.clock.now() - job.startedAt > MAX_STT_WAIT_MS || pollCount >= 1000) {
          await patchDraft(draftId, (d) =>
            d.transcriptJob
              ? {
                  ...d,
                  transcriptJob: { ...d.transcriptJob, status: "failed", error: TRANSCRIPT_FAILED.timedOut },
                  updatedAt: ctx.clock.now(),
                }
              : d,
          );
          break;
        }

        pollCount += 1;
        try {
          const res = await stt.call("get", { job: job.jobId });
          transientFails = 0;
          if (!res.done) {
            if (!(await waitPoll(run))) break;
            continue;
          }
          if (res.failed) {
            const msg = res.failed.slice(0, 400);
            await patchDraft(draftId, (d) =>
              d.transcriptJob
                ? { ...d, transcriptJob: { ...d.transcriptJob, status: "failed", error: msg }, updatedAt: ctx.clock.now() }
                : d,
            );
            break;
          }

          const sessDur = draft.sessions.find((s) => s.id === job.session)?.durationMs ?? 10_000;
          const chunkDur = Math.max(500, sessDur - job.chunkStartMs);
          const tokens = (res.tokens ?? []).map((tok) => ({
            text: tok.text,
            start: Number(tok.start),
            end: Number(tok.end),
            ...(tok.speaker !== undefined ? { speaker: tok.speaker } : {}),
          }));
          const built: TranscriptSeg[] = buildTranscriptSegs(job.session, job.chunkStartMs, tokens, res.text, chunkDur, () => newId("t"));
          const left = job.chunksLeft ?? [];

          await patchDraft(draftId, (cur) => {
            const kept = (cur.transcript?.segs ?? []).filter((s) => s.session !== job.session || s.fromMs < job.chunkStartMs);
            const segs = [...kept, ...built].sort((a, b) =>
              a.session === b.session ? a.fromMs - b.fromMs : a.session < b.session ? -1 : 1,
            );
            const transcript: Transcript = {
              segs,
              speakers: cur.transcript?.speakers ?? {},
              ...(job.lang ? { lang: job.lang } : cur.transcript?.lang ? { lang: cur.transcript.lang } : {}),
            };
            if (left.length === 0) {
              const { transcriptJob: _done, ...rest } = cur;
              return { ...rest, transcript, updatedAt: ctx.clock.now() };
            }
            return { ...cur, transcript, updatedAt: ctx.clock.now() };
          });

          if (left.length === 0) break;
          const nextChunk = left[0] as TranscriptChunk;
          pollCount = 0;
          const ok = await submitChunk(draftId, nextChunk, job.chunkIndex + 1, job.totalChunks, left.slice(1), job.lang);
          if (!ok) break;
        } catch (err) {
          const info = failureInfo(err);
          if (info.word === "gone") {
            await patchDraft(draftId, (d) =>
              d.transcriptJob
                ? {
                    ...d,
                    transcriptJob: {
                      ...d.transcriptJob,
                      status: "failed",
                      jobId: "",
                      error: info.text || TRANSCRIPT_FAILED.expired,
                    },
                    updatedAt: ctx.clock.now(),
                  }
                : d,
            );
            break;
          }
          if (info.transient && transientFails < MAX_TRANSIENT_RETRIES) {
            transientFails += 1;
            if (!(await waitPoll(run))) break;
            continue;
          }
          await patchDraft(draftId, (d) =>
            d.transcriptJob
              ? { ...d, transcriptJob: { ...d.transcriptJob, status: "failed", error: info.text }, updatedAt: ctx.clock.now() }
              : d,
          );
          break;
        }
      }
    } finally {
      if (runs.get(draftId) === run) runs.delete(draftId);
    }
  };

  const resumePendingJobs = (): void => {
    if (disposed || !ctx["svc.stt"]) return;
    for (const d of draftsCell.getSnapshot()) {
      if (d.binnedAt === undefined && d.transcriptJob?.status === "pending" && !runs.has(d.id)) {
        void pollDraftJob(d.id);
      }
    }
  };

  ctx.effect(() => {
    const off = ctx.on?.("services/changed", (name) => {
      if (name !== "stt") return;
      const has = Boolean(ctx["svc.stt"]);
      sttCell.set(has);
      if (has) resumePendingJobs();
    });
    return () => {
      disposed = true;
      off?.();
      for (const r of runs.values()) r.cancelled = true;
      runs.clear();
    };
  }, "podcast-stt");

  const loadLocal = async (): Promise<void> => {
    try {
      const raw = await ctx.data.read("pod/draft");
      const drafts: EpisodeDraft[] = [];
      for (const { key, value } of raw) {
        if (DraftSchema.is(value) && value.v === 2) {
          const { cover, lastExport, binnedAt, sound, pauseRule, skippedPauses, transcript, ignoredSegs, transcriptJob, ...rest } = value;
          drafts.push({
            ...rest,
            v: 2,
            ...(cover ? { cover } : {}),
            ...(lastExport ? { lastExport } : {}),
            ...(sound ? { sound } : {}),
            ...(pauseRule ? { pauseRule } : {}),
            ...(skippedPauses ? { skippedPauses } : {}),
            ...(transcript ? { transcript } : {}),
            ...(ignoredSegs ? { ignoredSegs } : {}),
            ...(transcriptJob ? { transcriptJob } : {}),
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
      resumePendingJobs();
    }
  };

  void ctx.city.refresh().catch(() => undefined);
  const loaded = loadLocal().catch(() => undefined);

  const articleTextsCell = cell<ReadonlyMap<string, { readonly excerpt: string; readonly fullText: string }>>(new Map());
  const triedArticleCids = new Set<string>();

  const requestArticleText = (cid: string, pages: number | undefined): void => {
    if (disposed || !cid || triedArticleCids.has(cid)) return;
    triedArticleCids.add(cid);
    while (triedArticleCids.size > MAX_ARTICLE_TEXT_ITEMS * 2) {
      const oldest = triedArticleCids.values().next().value;
      if (oldest === undefined) break;
      triedArticleCids.delete(oldest);
    }
    void ctx.files
      .read(cid)
      .then((bytes) => {
        if (disposed || !bytes) return;
        const text = fromUtf8(bytes);
        if (!text) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return;
        }
        const manuscript = cleanManuscript(parsed, pages && pages > 0 ? pages : undefined);
        if (!manuscript) return;
        const lead = manuscript.lead?.trim() ?? "";
        const blocks = [
          ...(manuscript.subtitle ? [manuscript.subtitle] : []),
          lead,
          ...manuscript.sections.flatMap((sec) => [
            sec.title?.trim() ?? "",
            ...sec.paragraphs.filter((p) => p.kind !== "figure").map((p) => p.text.trim()),
          ]),
        ].filter(Boolean);
        const fullText = blocks.join("\n\n");
        const excerpt = lead || (blocks[0] ?? "").slice(0, 240);
        if (!fullText && !excerpt) return;
        const next = new Map(articleTextsCell.getSnapshot());
        next.delete(cid);
        next.set(cid, { excerpt, fullText });
        while (next.size > MAX_ARTICLE_TEXT_ITEMS) {
          const oldest = next.keys().next().value;
          if (oldest === undefined) break;
          next.delete(oldest);
        }
        articleTextsCell.set(next);
      })
      .catch(() => undefined);
  };

  const enrichPickerMaterials = (
    items: readonly ArchiveMaterialItem[],
    takesByItemId: ReadonlyMap<string, Take>,
    articleTexts: ReadonlyMap<string, { readonly excerpt: string; readonly fullText: string }>,
  ): readonly ArchiveMaterialItem[] =>
    items.map((item) => {
      const resolvedKind = materialWorkKind(item);
      const matchedTake = !item.tapeKey ? takesByItemId.get(item.id) : undefined;
      const artCid = item.article?.articles[0]?.cid ?? (item.fileMime === "application/json" ? item.fileCid : undefined);
      let hydrated: { readonly excerpt: string; readonly fullText: string } | undefined;
      if (artCid && !item.fullText) {
        hydrated = articleTexts.get(artCid);
        if (!hydrated) requestArticleText(artCid, item.article?.pages);
      }
      if (resolvedKind === item.workKind && !matchedTake && !hydrated) return item;
      return {
        ...item,
        workKind: resolvedKind,
        ...(matchedTake ? { tapeKey: matchedTake.key } : {}),
        ...(hydrated && !item.excerpt && hydrated.excerpt ? { excerpt: hydrated.excerpt } : {}),
        ...(hydrated?.fullText && !item.fullText ? { fullText: hydrated.fullText } : {}),
      };
    });

  let last: PodcastSnapshot | undefined;
  const studio = derive(
    [
      showsSlice,
      episodesSlice,
      tapesSlice,
      materialsSlice,
      spacesSlice,
      spacesSlice.status,
      formsSlice,
      formsSlice.status,
      ctx.city.source,
      draftsCell,
      kitCell,
      localLoaded,
      historyCell,
      sttCell,
      calendarSource,
      articleTextsCell,
    ],
    (
      shows,
      episodes,
      tapes,
      matFold,
      spFold,
      spStatus,
      fmFold,
      fmStatus,
      city,
      drafts,
      soundKit,
      loaded,
      history,
      sttAvailable,
      cal,
      articleTexts,
    ): PodcastSnapshot => {
      const me = city.me ?? "";
      const now = ctx.clock.now();
      const zone = ctx.clock.zone(now);
      const resolved = matFold.resolve(city, sharedCalendar ? cal : undefined);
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
      const foldedSpaces =
        spStatus.ready && (!sharedCalendar || cal.ready) ? spFold.fold(city, now, sharedCalendar ? cal : undefined) : undefined;
      const foldedForms = fmStatus.ready ? fmFold.fold(city) : undefined;
      const allSpaces = foldedSpaces?.spaces ?? [];
      const podSpaces = podcastSpacesOf(allSpaces);
      const podSpaceIds = new Set(podSpaces.map((sp) => sp.id));
      const allSpaceById = new Map(allSpaces.map((sp) => [sp.id, sp]));
      const podHolds = (foldedSpaces?.holds ?? []).filter((h) => podSpaceIds.has(h.space));
      const usedForms = new Set(podSpaces.map((sp) => sp.screenForm ?? "").filter(Boolean));
      const screenDefs = new Map<string, ResolvedFormDef>();
      if (foldedForms) {
        for (const [defId, def] of foldedForms.defs) {
          if (def.scope === "space-screen" || usedForms.has(defId)) screenDefs.set(defId, def);
        }
      }
      const entryByHold = new Map<string, FoldedFormEntry>();
      if (foldedForms) {
        for (const entry of foldedForms.entries) {
          if (entry.scope !== "space-screen") continue;
          const prevTarget = entryByHold.get(entry.target);
          if (!prevTarget || entry.at >= prevTarget.at) entryByHold.set(entry.target, entry);
          if (entry.ref && entry.ref !== entry.target) {
            const prevRef = entryByHold.get(entry.ref);
            if (!prevRef || entry.at >= prevRef.at) entryByHold.set(entry.ref, entry);
          }
        }
      }
      const mine: PodcastRoomBooking[] = (foldedSpaces?.holds ?? [])
        .filter((h) => Boolean(me) && h.by === me && !h.eventHold && (h.from === "podcast" || podSpaceIds.has(h.space)))
        .sort((a, b) => b.at - a.at || b.start - a.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((hold) => {
          const sp = allSpaceById.get(hold.space);
          const entry = entryByHold.get(hold.id);
          return {
            hold,
            ...(sp ? { space: sp } : {}),
            ...(entry ? { entry } : {}),
          };
        });
      const room: PodcastRoomSnapshot = {
        spaces: podSpaces,
        holds: podHolds,
        defs: screenDefs,
        mine,
      };
      const next: PodcastSnapshot = {
        loaded,
        cityDid: city.did,
        me,
        sttAvailable,
        now,
        zone,
        show: shows.find((x) => x.by === me && x.key === "podcast") ?? shows.find((x) => x.by === me) ?? null,
        soundKit,
        drafts: drafts.filter((d) => d.binnedAt === undefined),
        binned: drafts.filter((d) => d.binnedAt !== undefined),
        episodes: me ? episodes.filter((e) => e.by === me) : [],
        tapeTakes: visibleTapes,
        channels: resolved.channels,
        archiveMaterials: enrichPickerMaterials(resolved.archiveMaterials, resolved.takesByItemId, articleTexts),
        privateMaterials: enrichPickerMaterials(resolved.ownPrivateMaterials, resolved.takesByItemId, articleTexts),
        room,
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
    [fallbackEventsHeld, fallbackEventsStatus, tapesSlice, materialsSlice, ctx.city.source, calendarSource],
    (held, status, tapes, matFold, city, cal): PodcastEvents => {
      if (sharedCalendar ? !cal.ready : !status.ready) return lastEvents;
      const readable = readableTakes(tapes, matFold.resolve(city, sharedCalendar ? cal : undefined).takesByItemId, city.me ?? "");
      const rows = new Map<string, PodcastEventRow>();
      const happenings = sharedCalendar ? cal.happenings : calendarFromHeld(held, city, v02FromHeld(held, city.did));
      for (const h of happenings) {
        const takes = readable.get(h.ref);
        if (!takes) continue;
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

  const takeText = async (take: ImportedTapeTake): Promise<TranscriptFile | undefined> => {
    if (!take.transcriptCid) return undefined;
    const bytes = await ctx.files.read(take.transcriptCid);
    return bytes ? readTranscript(bytes) : undefined;
  };

  const withTake = (d: EpisodeDraft, take: ImportedTapeTake, now: number, text: TranscriptFile | undefined): EpisodeDraft => {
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
    const importedSegs: TranscriptSeg[] = (text?.segs ?? [])
      .map((x) => {
        const fromMs = Math.max(0, Math.round(x.t));
        const dur = x.d > 0 ? Math.round(x.d) : 1500;
        return {
          id: newId("t"),
          session,
          fromMs,
          toMs: Math.min(at, Math.max(fromMs + 400, fromMs + dur)),
          speaker: x.sp.trim() || "1",
          text: x.text.trim().slice(0, 500),
        };
      })
      .filter((x) => x.text);
    const hasText = importedSegs.length > 0 || (take.speakers && Object.keys(take.speakers).length > 0);
    const nextTranscript: Transcript | undefined = hasText
      ? {
          segs: [...(d.transcript?.segs ?? []), ...importedSegs],
          speakers: { ...(take.speakers ?? {}), ...(d.transcript?.speakers ?? {}) },
          ...(d.transcript?.lang ? { lang: d.transcript.lang } : {}),
        }
      : d.transcript;
    return {
      ...d,
      assets: [...d.assets, ...assets],
      sessions: [...d.sessions, { id: session, at: take.start, durationMs: at }],
      clips: [...d.clips, { id: newId("c"), session, fromMs: 0, toMs: at }],
      chapters: [
        ...d.chapters,
        ...take.marks.map((m) => ({ id: newId("m"), session, atMs: Math.max(0, Math.min(at, m.atMs)), title: m.text.slice(0, 160) })),
      ],
      ...(nextTranscript ? { transcript: nextTranscript } : {}),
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

  const readStudio = async (): Promise<PodcastSnapshot> => {
    await Promise.all([
      loaded,
      localReady(showsSlice).catch(() => undefined),
      localReady(episodesSlice).catch(() => undefined),
      localReady(tapesSlice).catch(() => undefined),
      localReady(materialsSlice).catch(() => undefined),
      localReady(spacesSlice).catch(() => undefined),
      localReady(formsSlice).catch(() => undefined),
      eventsSlice
        ? localReady(eventsSlice).catch(() => undefined)
        : sharedCalendar
          ? domainCalendarReady(sharedCalendar).catch(() => undefined)
          : Promise.resolve(),
    ]);
    return studio.getSnapshot();
  };

  const commands = podcastCommands({
    readStudio,
    async saveShow(input: ShowInput): Promise<void> {
      await loaded;
      await localReady(showsSlice).catch(() => undefined);
      const city = ctx.city.now();
      const title = input.title.trim();
      if (!title) throw refusal("Enter a show title.");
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
      await loaded;
      const clean: SoundKit = { ...(kit.intro ? { intro: kit.intro } : {}), ...(kit.outro ? { outro: kit.outro } : {}) };
      await KitStore.put(ctx.data, "default", clean);
      kitCell.set(clean);
    },

    async createDraft(): Promise<string> {
      await loaded;
      const now = ctx.clock.now();
      const draft = blankDraft(newId("ep"), now);
      await put(draft);
      return draft.id;
    },

    async setFields(draftId: string, fields: DraftFields): Promise<void> {
      await loaded;
      if (fields.export && !LOUDNESS.has(fields.export.lufs)) throw refusal("Choose -16, -14 or -23 LUFS for loudness.");
      if (fields.pauseRule && !pauseRuleOk(fields.pauseRule)) throw refusal("Check the long pause settings.");
      await enqueue(draftId, async () => {
        const was = find(draftId);
        const now = ctx.clock.now();
        const { cover, ...rest } = fields;
        const next: EpisodeDraft = { ...was, ...rest, updatedAt: now };
        if (cover === null) {
          const { cover: _gone, ...without } = next;
          await putDirect(without);
        } else {
          await putDirect(cover ? { ...next, cover } : next);
        }
      });
    },

    async edit(draftId: string, edit: Edit): Promise<void> {
      await loaded;
      await change(draftId, (d) => applyEdit(d, edit, () => newId("e"), ctx.clock.now()));
    },

    async undo(draftId: string): Promise<void> {
      await loaded;
      await enqueue(draftId, async () => {
        const stack = past.get(draftId) ?? [];
        const prev = stack.at(-1);
        if (!prev) return;
        const now = find(draftId);
        past.set(draftId, stack.slice(0, -1));
        future.set(draftId, [...(future.get(draftId) ?? []), now]);
        await putDirect({ ...prev, editedAt: ctx.clock.now(), updatedAt: ctx.clock.now() });
        publishHistory();
      });
    },

    async redo(draftId: string): Promise<void> {
      await loaded;
      await enqueue(draftId, async () => {
        const stack = future.get(draftId) ?? [];
        const next = stack.at(-1);
        if (!next) return;
        const now = find(draftId);
        future.set(draftId, stack.slice(0, -1));
        past.set(draftId, [...(past.get(draftId) ?? []), now]);
        await putDirect({ ...next, editedAt: ctx.clock.now(), updatedAt: ctx.clock.now() });
        publishHistory();
      });
    },

    async addSounds(draftId: string, sounds: readonly AddedSound[], as: AddAs): Promise<void> {
      await loaded;
      return addSounds(draftId, sounds, as);
    },

    async importTapeTake(draftId: string, takeKey: string): Promise<void> {
      await loaded;
      await localReady(tapesSlice).catch(() => undefined);
      const take = studio.getSnapshot().tapeTakes.find((t) => t.key === takeKey);
      if (!take) throw refusal("Couldn’t find this recording.");
      if (take.partCids.length === 0) throw refusal("This recording has no sound.");
      const now = ctx.clock.now();
      const text = await takeText(take);
      await change(draftId, (d) => withTake(d, take, now, text));
    },

    async createEventDraft(event: string): Promise<string> {
      await loaded;
      if (eventsSlice) await localReady(eventsSlice).catch(() => undefined);
      else if (sharedCalendar) await domainCalendarReady(sharedCalendar).catch(() => undefined);
      const row = events.getSnapshot().rows.get(event);
      if (!row) throw refusal("This event has no recordings you can use.");
      const id = eventDraftId(event);
      if (draftsCell.getSnapshot().some((d) => d.id === id)) return id;
      const city = ctx.city.now();
      const takes =
        readableTakes(
          tapesSlice.getSnapshot(),
          materialsSlice.getSnapshot().resolve(city, sharedCalendar?.getSnapshot()).takesByItemId,
          city.me ?? "",
        ).get(event) ?? [];
      const ordered = [...takes].sort((a, b) => a.start - b.start || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const texts = await Promise.all(ordered.map(takeText));
      if (draftsCell.getSnapshot().some((d) => d.id === id)) return id;
      const now = ctx.clock.now();
      const draft = ordered.reduce((d, take, i) => withTake(d, take, now, texts[i]), {
        ...blankDraft(id, now),
        title: row.title.slice(0, 120),
      });
      await put(draft);
      return id;
    },

    async bin(draftId: string): Promise<void> {
      await loaded;
      const now = ctx.clock.now();
      await enqueue(draftId, () => putDirect({ ...find(draftId), binnedAt: now, updatedAt: now }));
    },

    async unbin(draftId: string): Promise<void> {
      await loaded;
      await enqueue(draftId, async () => {
        const { binnedAt: _gone, ...rest } = find(draftId);
        await putDirect({ ...rest, updatedAt: ctx.clock.now() });
      });
    },

    async deleteDraft(draftId: string): Promise<void> {
      await loaded;
      const run = runs.get(draftId);
      if (run) {
        run.cancelled = true;
        runs.delete(draftId);
      }
      await ctx.data.remove("pod/draft", draftId);
      draftsCell.set(draftsCell.getSnapshot().filter((d) => d.id !== draftId));
      past.delete(draftId);
      future.delete(draftId);
      publishHistory();
    },

    async recordExport(draftId: string, result: Omit<ExportResult, "cid">, bytes: Uint8Array, mime: string): Promise<void> {
      await loaded;
      let cid = "";
      try {
        cid = (await ctx.files.put(bytes, mime)).cid;
      } catch {
        cid = "";
      }
      await enqueue(draftId, () => putDirect({ ...find(draftId), lastExport: { ...result, cid }, updatedAt: ctx.clock.now() }));
    },

    storeAsset,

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
      const resolved = materialsSlice.getSnapshot().resolve(ctx.city.now(), sharedCalendar?.getSnapshot());
      const take = resolved.takesByItemId.get(itemId);
      if (!take) return [];
      let transcript: ReturnType<typeof readTranscript>;
      if (take.body.text?.file) {
        const bytes = await ctx.files.read(take.body.text.file);
        if (bytes) transcript = readTranscript(bytes);
      }
      return extractTapeQuotes(take, transcript);
    },

    async startTranscript(draftId: string, chunks: readonly SttChunkInput[], lang?: string): Promise<void> {
      if (!ctx["svc.stt"]) throw refusal("This city doesn’t have speech transcription.");
      if (chunks.length === 0) return;
      find(draftId);
      const prevRun = runs.get(draftId);
      if (prevRun) {
        prevRun.cancelled = true;
        runs.delete(draftId);
      }
      const stored: TranscriptChunk[] = [];
      for (const c of chunks) {
        const kept = await ctx.files.put(c.bytes, c.mime);
        stored.push({ session: c.session, startMs: Math.max(0, Math.round(c.startMs)), cid: kept.cid, mime: c.mime });
      }
      const first = stored[0] as TranscriptChunk;
      const ok = await submitChunk(draftId, first, 0, stored.length, stored.slice(1), lang);
      if (ok) void pollDraftJob(draftId);
    },

    async resumeTranscript(draftId: string): Promise<void> {
      if (!ctx["svc.stt"]) throw refusal("This city doesn’t have speech transcription.");
      const draft = find(draftId);
      if (!draft.transcriptJob) return;
      await patchDraft(draftId, (d) =>
        d.transcriptJob
          ? {
              ...d,
              transcriptJob: {
                status: "pending",
                session: d.transcriptJob.session,
                jobId: d.transcriptJob.jobId,
                chunkIndex: d.transcriptJob.chunkIndex,
                totalChunks: d.transcriptJob.totalChunks,
                chunkStartMs: d.transcriptJob.chunkStartMs,
                ...(d.transcriptJob.chunkCid ? { chunkCid: d.transcriptJob.chunkCid } : {}),
                ...(d.transcriptJob.chunkMime ? { chunkMime: d.transcriptJob.chunkMime } : {}),
                ...(d.transcriptJob.chunksLeft ? { chunksLeft: d.transcriptJob.chunksLeft } : {}),
                ...(d.transcriptJob.lang ? { lang: d.transcriptJob.lang } : {}),
                startedAt: ctx.clock.now(),
              },
              updatedAt: ctx.clock.now(),
            }
          : d,
      );
      void pollDraftJob(draftId);
    },

    async cancelTranscript(draftId: string): Promise<void> {
      const run = runs.get(draftId);
      if (run) {
        run.cancelled = true;
        runs.delete(draftId);
      }
      await patchDraft(draftId, (d) => {
        if (!d.transcriptJob) return d;
        const { transcriptJob: _gone, ...rest } = d;
        return { ...rest, updatedAt: ctx.clock.now() };
      });
    },

    async bookRoom(input: PodcastRoomBookingInput): Promise<{ readonly holdId: string; readonly entryId: string }> {
      await Promise.all([
        localReady(spacesSlice),
        localReady(formsSlice),
        sharedCalendar ? domainCalendarReady(sharedCalendar) : Promise.resolve(),
      ]);
      const view = ctx.city.now();
      const now = ctx.clock.now();
      const foldedSpaces = spacesSlice.getSnapshot().fold(view, now, sharedCalendar?.getSnapshot());
      const foldedForms = formsSlice.getSnapshot().fold(view);
      const space = foldedSpaces.spaces.find((sp) => sp.id === input.spaceId);
      if (!space || !isPodcastSpace(space)) throw refusal("Choose a podcast room.");
      const def = resolveSpaceScreenDef(space, foldedForms.defs);
      const res = await submitScreenedSpaceHold(ctx.store, {
        city: view.did,
        space,
        holds: foldedSpaces.holds,
        start: input.start,
        end: input.end,
        zoneOffset: ctx.clock.zone(now),
        title: input.title,
        from: "podcast",
        now,
        def,
        answers: input.answers,
      });
      return { holdId: res.holdId, entryId: res.entryId };
    },

    async cancelRoomBooking(holdId: string): Promise<void> {
      await Promise.all([localReady(spacesSlice), sharedCalendar ? domainCalendarReady(sharedCalendar) : Promise.resolve()]);
      const view = ctx.city.now();
      const hold = spacesSlice
        .getSnapshot()
        .fold(view, ctx.clock.now(), sharedCalendar?.getSnapshot())
        .holds.find((h) => h.id === holdId);
      if (!hold) throw refusal("Reservation not found.");
      if (!view.me || hold.by !== view.me || hold.eventHold) throw refusal("You can only cancel your own bookings.");
      await SpaceHolds.remove(ctx.store, { key: hold.key, to: view.did });
    },
  });

  return {
    sources: { studio, tile, events },
    commands,
    readAsset: (cid: string): Promise<Uint8Array | undefined> => ctx.files.read(cid),
  };
}
