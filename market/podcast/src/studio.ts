// Compartment object model for `@pol-market/podcast`: manages local-first
// encrypted episode drafts (`pod/draft`), persistent sound kits (`pod/kit`),
// public `pod/show` and `pod/episode` records, optional `svc.stt` transcription
// and `svc.ai` chapter/notes extraction, and `tape/take` imports.

import { type AppContext, cell, derive, local, newKey, type PAGE_SERVICES, refusal, s, type TranscriptFile } from "@pol/app-kit";
import { Cid, fromUtf8, sha256, toHex } from "@pol/zu";
import type {
  ChapterItem,
  EpisodeDraft,
  PodcastModel,
  PodcastSnapshot,
  PublishBundle,
  PublishedEpisode,
  ShowInput,
  SoundKit,
  StoredAsset,
  TranscriptUnit,
} from "./model.ts";
import { compileAllArtifacts, compileXiaoyuzhouNotes, derivePodcastGuid } from "./rss.ts";
import { Episodes, podEpisodesUnit, podShowsUnit, podTapeUnit, Shows } from "./units.ts";

export type PodcastRequired = (typeof PAGE_SERVICES)[number] | "data" | "files";
export type PodcastOptional = "svc.stt" | "svc.ai" | "near" | "garden";
export type PodcastCtx = AppContext<PodcastRequired, PodcastOptional>;

const FILLER_WORDS: ReadonlySet<string> = new Set(["嗯", "啊", "呃", "那个", "就是说", "然后呢", "um", "uh"]);

const StoredAssetSchema = s.object({
  cid: s.string(200),
  hash: s.string(64),
  mime: s.string(80),
  size: s.int(),
  path: s.string(300),
});

const MuteSpanSchema = s.object({
  id: s.string(64),
  startMs: s.int(),
  endMs: s.int(),
});

const TrackStemSchema = s.object({
  id: s.string(64),
  label: s.string(80),
  speaker: s.string(60),
  source: s.oneOf("hardware", "mic", "file", "tape"),
  cid: s.string(200),
  mime: s.string(80),
  size: s.int(),
  durationMs: s.int(),
  offsetMs: s.int(),
  gainDb: s.int(),
  muted: s.boolean(),
  solo: s.boolean(),
  muteSpans: s.array(MuteSpanSchema, 100),
  peaks: s.array(s.int(), 240),
});

const TranscriptUnitSchema = s.object({
  id: s.string(64),
  trackId: s.string(64),
  speaker: s.string(60),
  startMs: s.int(),
  endMs: s.int(),
  text: s.string(1000),
  cut: s.boolean(),
  filler: s.boolean(),
  jingleBefore: s.boolean(),
});

const ChapterSchema = s.object({
  id: s.string(64),
  startMs: s.int(),
  title: s.text(160),
  url: s.optional(s.string(1000)),
});

const OutlineSchema = s.object({
  id: s.string(64),
  text: s.text(200),
  stampedMs: s.optional(s.int()),
});

const PolishSchema = s.object({
  denoise: s.boolean(),
  bleedGate: s.boolean(),
  autoLevel: s.boolean(),
  maxPauseMs: s.int(),
  targetLufs: s.int(),
});

const DraftSchema = s.object({
  id: s.string(64),
  title: s.text(120),
  about: s.string(4000),
  season: s.int(),
  episodeNumber: s.int(),
  kind: s.oneOf("full", "trailer", "bonus"),
  guests: s.array(s.string(80), 20),
  cover: s.optional(StoredAssetSchema),
  coldOpenUnitId: s.optional(s.string(64)),
  tracks: s.array(TrackStemSchema, 8),
  units: s.array(TranscriptUnitSchema, 2000),
  chapters: s.array(ChapterSchema, 200),
  outline: s.array(OutlineSchema, 50),
  polish: PolishSchema,
  updatedAt: s.int(),
  scheduledAt: s.optional(s.int()),
  publishedKey: s.optional(s.string(120)),
});

const SoundSlotSchema = s.object({
  label: s.string(80),
  cid: s.string(200),
  mime: s.string(80),
  size: s.int(),
  durationMs: s.int(),
});

const KitSchema = s.object({
  intro: s.optional(SoundSlotSchema),
  jingle: s.optional(SoundSlotSchema),
  outro: s.optional(SoundSlotSchema),
  duckDb: s.int(),
});

const DraftStore = local("pod/draft", DraftSchema);
const KitStore = local("pod/kit", KitSchema);

const DEFAULT_KIT: SoundKit = { duckDb: -14 };
const SEED_DRAFT_ID = "ep-seed-1";

function isFillerToken(text: string): boolean {
  const clean = text.replace(/[，。！？、,.!?\s]/g, "").toLowerCase();
  return FILLER_WORDS.has(clean);
}

function isUntouchedSeedDraft(draft: EpisodeDraft): boolean {
  return (
    draft.episodeNumber === 1 &&
    draft.title === "第 1 期" &&
    draft.tracks.length === 0 &&
    draft.units.length === 0 &&
    !draft.publishedKey &&
    !draft.cover &&
    draft.guests.length === 0
  );
}

function defaultDraft(now: number, nextEpisodeNumber: number, title?: string): EpisodeDraft {
  return {
    id: newKey(now, "ep"),
    title: title?.trim() || `第 ${nextEpisodeNumber} 期`,
    about: "{{章节}}",
    season: 1,
    episodeNumber: nextEpisodeNumber,
    kind: "full",
    guests: [],
    tracks: [],
    units: [],
    chapters: [{ id: newKey(now, "ch0"), startMs: 0, title: "开场" }],
    outline: [
      { id: newKey(now, "out1"), text: "开场与嘉宾近况" },
      { id: newKey(now + 1, "out2"), text: "核心话题展开" },
      { id: newKey(now + 2, "out3"), text: "尾声与推荐" },
    ],
    polish: {
      denoise: true,
      bleedGate: true,
      autoLevel: true,
      maxPauseMs: 450,
      targetLufs: -16,
    },
    updatedAt: now,
  };
}

function normalizeDraft(draft: EpisodeDraft, now: number): EpisodeDraft {
  return {
    ...draft,
    title: draft.title.trim().slice(0, 120) || "未命名单集",
    about: draft.about.slice(0, 4000),
    season: Math.max(1, Math.round(draft.season)),
    episodeNumber: Math.max(1, Math.round(draft.episodeNumber)),
    guests: draft.guests
      .map((g) => g.trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 20),
    tracks: draft.tracks.slice(0, 8).map((tr) => ({
      ...tr,
      offsetMs: Math.round(tr.offsetMs),
      gainDb: Math.round(tr.gainDb),
      durationMs: Math.max(0, Math.round(tr.durationMs)),
      peaks: tr.peaks.slice(0, 240).map((p) => Math.max(0, Math.min(100, Math.round(p)))),
      muteSpans: tr.muteSpans.slice(0, 100).map((m) => ({
        id: m.id,
        startMs: Math.max(0, Math.round(m.startMs)),
        endMs: Math.max(0, Math.round(m.endMs)),
      })),
    })),
    units: draft.units.slice(0, 2000).map((u) => ({
      ...u,
      text: u.text.slice(0, 1000),
      startMs: Math.max(0, Math.round(u.startMs)),
      endMs: Math.max(0, Math.round(u.endMs)),
      filler: isFillerToken(u.text),
    })),
    chapters: draft.chapters
      .slice(0, 200)
      .map((c) => ({
        id: c.id,
        startMs: Math.max(0, Math.round(c.startMs)),
        title: c.title.trim().slice(0, 160) || "章节",
        ...(c.url ? { url: c.url.slice(0, 1000) } : {}),
      }))
      .sort((a, b) => a.startMs - b.startMs),
    outline: draft.outline.slice(0, 50).map((o) => ({
      id: o.id,
      text: o.text.trim().slice(0, 200) || "提纲",
      ...(o.stampedMs !== undefined ? { stampedMs: Math.max(0, Math.round(o.stampedMs)) } : {}),
    })),
    polish: {
      ...draft.polish,
      maxPauseMs: Math.max(200, Math.min(2000, Math.round(draft.polish.maxPauseMs))),
    },
    updatedAt: now,
    ...(draft.scheduledAt !== undefined ? { scheduledAt: Math.round(draft.scheduledAt) } : {}),
  };
}

export function podcastStudio(ctx: PodcastCtx): PodcastModel {
  const initialCity = ctx.city.now().did;
  const showsSlice = ctx.projections.register(podShowsUnit(initialCity));
  const episodesSlice = ctx.projections.register(podEpisodesUnit(initialCity));
  const tapesSlice = ctx.projections.register(podTapeUnit(initialCity));

  const draftsCell = cell<readonly EpisodeDraft[]>([]);
  const kitCell = cell<SoundKit>(DEFAULT_KIT);
  const gardenCell = cell<string | null>(null);
  const localLoadedCell = cell(false);

  const askGardenName = async (): Promise<void> => {
    if (!ctx.garden) return;
    try {
      const space = await ctx.garden.mine();
      gardenCell.set(space?.name ?? null);
    } catch {
      gardenCell.set(null);
    }
  };

  const loadLocal = async (): Promise<void> => {
    try {
      const rawDrafts = await DraftStore.list(ctx.data);
      const sorted = rawDrafts.map((d) => d.value).sort((a, b) => b.updatedAt - a.updatedAt);
      if (sorted.length === 0) {
        const seed: EpisodeDraft = { ...defaultDraft(ctx.clock.now(), 1), id: SEED_DRAFT_ID };
        await DraftStore.put(ctx.data, seed.id, seed);
        draftsCell.set([seed]);
      } else {
        const untouched = sorted.filter(isUntouchedSeedDraft);
        const editedOrNamed = sorted.filter((d) => !isUntouchedSeedDraft(d));
        const hasEditedEp1 = editedOrNamed.some((d) => d.episodeNumber === 1);
        const keepUntouched = hasEditedEp1 ? [] : untouched.slice(0, 1);
        const dropUntouched = hasEditedEp1 ? untouched : untouched.slice(1);
        for (const dup of dropUntouched) {
          await ctx.data.remove("pod/draft", dup.id);
        }
        const deduped = [...editedOrNamed, ...keepUntouched].sort((a, b) => b.updatedAt - a.updatedAt);
        draftsCell.set(deduped);
      }
      const rawKits = await KitStore.list(ctx.data);
      const defaultKit = rawKits.find((k) => k.key === "default")?.value;
      if (defaultKit) kitCell.set(defaultKit);
    } finally {
      localLoadedCell.set(true);
    }
  };

  void ctx.city.refresh().catch(() => {});
  void loadLocal().catch(() => {});
  void askGardenName();

  const studio = derive(
    [
      showsSlice,
      showsSlice.status,
      episodesSlice,
      episodesSlice.status,
      tapesSlice,
      tapesSlice.status,
      ctx.city.source,
      draftsCell,
      kitCell,
      gardenCell,
      localLoadedCell,
    ],
    (shows, showsSt, episodes, episodesSt, tapes, tapesSt, city, drafts, soundKit, gardenName, localLoaded): PodcastSnapshot => {
      const me = city.me ?? "";
      const myShow = shows.find((s) => s.by === me && s.key === "podcast") ?? shows.find((s) => s.by === me) ?? shows[0] ?? null;
      const myEpisodes = me ? episodes.filter((e) => e.by === me) : episodes;
      return {
        loaded: showsSt.ready && episodesSt.ready && tapesSt.ready && localLoaded,
        cityDid: city.did,
        cityName: city.label,
        me,
        gardenName,
        sttAvailable: Boolean(ctx["svc.stt"]),
        aiAvailable: Boolean(ctx["svc.ai"]),
        nearAvailable: Boolean(ctx.near),
        now: ctx.clock.now(),
        show: myShow,
        soundKit,
        drafts,
        episodes: myEpisodes,
        tapeTakes: tapes,
      };
    },
  );

  const tile = derive([draftsCell, episodesSlice], (drafts, episodes) => ({
    waiting: drafts.filter((d) => !d.publishedKey).length,
    label: episodes.length > 0 ? `${episodes.length}` : "",
    unread: false,
  }));

  const storeAsset = async (bytes: Uint8Array, mime: string, path: string): Promise<StoredAsset> => {
    const kept = await ctx.files.put(bytes, mime);
    const hash = toHex(sha256(bytes));
    return {
      cid: kept.cid,
      hash,
      mime,
      size: kept.size,
      path,
    };
  };

  const toFileAt = async (asset: StoredAsset) => {
    const rawBytes = await ctx.files.read(asset.cid);
    const ref = rawBytes ? (await ctx.files.put(rawBytes, asset.mime)).ref : undefined;
    return {
      path: asset.path,
      hash: asset.hash,
      mime: asset.mime,
      size: asset.size,
      cid: asset.cid,
      ...(ref ? { blob: ref } : {}),
    };
  };

  return {
    sources: { studio, tile },

    async saveShow(input: ShowInput): Promise<void> {
      const city = ctx.city.now();
      if (!city.did) throw refusal("当前尚未进入任何城");
      const title = input.title.trim();
      if (!title) throw refusal("请填写节目名称");
      const snap = studio.getSnapshot();
      const guid = snap.show?.guid || derivePodcastGuid(`${city.me ?? city.did}:podcast`);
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
      const clean: SoundKit = {
        ...(kit.intro ? { intro: kit.intro } : {}),
        ...(kit.jingle ? { jingle: kit.jingle } : {}),
        ...(kit.outro ? { outro: kit.outro } : {}),
        duckDb: Math.max(-30, Math.min(-6, Math.round(kit.duckDb))),
      };
      await KitStore.put(ctx.data, "default", clean);
      kitCell.set(clean);
    },

    async createDraft(title?: string): Promise<string> {
      const now = ctx.clock.now();
      const snap = studio.getSnapshot();
      const maxNum = Math.max(0, ...snap.episodes.map((e) => e.episodeNumber ?? 0), ...snap.drafts.map((d) => d.episodeNumber));
      const draft = defaultDraft(now, maxNum + 1, title);
      await DraftStore.put(ctx.data, draft.id, draft);
      draftsCell.set([draft, ...draftsCell.getSnapshot()]);
      return draft.id;
    },

    async saveDraft(draft: EpisodeDraft): Promise<void> {
      const clean = normalizeDraft(draft, ctx.clock.now());
      await DraftStore.put(ctx.data, clean.id, clean);
      const list = draftsCell.getSnapshot();
      const next = list.some((d) => d.id === clean.id) ? list.map((d) => (d.id === clean.id ? clean : d)) : [clean, ...list];
      draftsCell.set(next.sort((a, b) => b.updatedAt - a.updatedAt));
    },

    async deleteDraft(draftId: string): Promise<void> {
      await ctx.data.remove("pod/draft", draftId);
      const remaining = draftsCell.getSnapshot().filter((d) => d.id !== draftId);
      if (remaining.length === 0) {
        const fresh: EpisodeDraft = { ...defaultDraft(ctx.clock.now(), 1), id: SEED_DRAFT_ID };
        await DraftStore.put(ctx.data, fresh.id, fresh);
        draftsCell.set([fresh]);
      } else {
        draftsCell.set(remaining);
      }
    },

    async importTapeTake(takeKey: string): Promise<string> {
      const snap = studio.getSnapshot();
      const take = snap.tapeTakes.find((t) => t.key === takeKey);
      if (!take) throw refusal("未找到该场录制记录");
      const now = ctx.clock.now();
      const maxNum = Math.max(0, ...snap.episodes.map((e) => e.episodeNumber ?? 0), ...snap.drafts.map((d) => d.episodeNumber));
      const trackId = newKey(now, "tape-tr");
      const firstPart = take.partCids[0];
      const tracks = firstPart
        ? [
            {
              id: trackId,
              label: take.title || "现场录音",
              speaker: "主讲",
              source: "tape" as const,
              cid: firstPart.cid,
              mime: firstPart.mime,
              size: firstPart.size,
              durationMs: take.durationMs || firstPart.durMs,
              offsetMs: 0,
              gainDb: 0,
              muted: false,
              solo: false,
              muteSpans: [],
              peaks: Array.from({ length: 60 }, (_, i) => 25 + ((i * 19) % 55)),
            },
          ]
        : [];

      const units: TranscriptUnit[] = [];
      if (take.transcriptCid) {
        const raw = await ctx.files.read(take.transcriptCid);
        if (raw) {
          try {
            const parsed = JSON.parse(fromUtf8(raw)) as TranscriptFile;
            for (const [idx, seg] of (parsed.segs ?? []).entries()) {
              units.push({
                id: newKey(now + idx, `u${idx}`),
                trackId,
                speaker: seg.sp ? `说话人 ${seg.sp}` : "主讲",
                startMs: seg.t,
                endMs: seg.t + Math.max(400, seg.d),
                text: seg.text,
                cut: isFillerToken(seg.text),
                filler: isFillerToken(seg.text),
                jingleBefore: false,
              });
            }
          } catch {
            // Transcript JSON malformed; leave empty for re-transcription
          }
        }
      }

      const chapters: ChapterItem[] =
        take.marks.length > 0
          ? take.marks.map((m, idx) => ({
              id: newKey(now + idx, `mc${idx}`),
              startMs: m.atMs,
              title: m.text || `标记 ${idx + 1}`,
            }))
          : [{ id: newKey(now, "ch0"), startMs: 0, title: "开场" }];

      const draft: EpisodeDraft = {
        ...defaultDraft(now, maxNum + 1, take.title),
        tracks,
        units,
        chapters,
      };
      await DraftStore.put(ctx.data, draft.id, draft);
      draftsCell.set([draft, ...draftsCell.getSnapshot()]);
      return draft.id;
    },

    storeAsset,

    readAsset(cid: string): Promise<Uint8Array | undefined> {
      return ctx.files.read(cid);
    },

    async transcribeAsset(cid: string, mime: string, trackId: string, speaker: string): Promise<readonly TranscriptUnit[]> {
      const stt = ctx["svc.stt"];
      if (!stt) throw refusal("本城尚未开启语音转写服务");
      const linkCid = Cid.parse(cid);
      const started = await stt.call("start", { ref: linkCid, mime });
      for (let attempt = 0; attempt < 25; attempt++) {
        if (ctx.clock.pause) await ctx.clock.pause(800);
        const res = await stt.call("get", { job: started.job });
        if (!res.done) continue;
        if (res.failed) throw refusal(res.failed);
        const now = ctx.clock.now();
        const tokens = res.tokens ?? [];
        if (tokens.length === 0 && res.text) {
          return [
            {
              id: newKey(now, "t0"),
              trackId,
              speaker,
              startMs: 0,
              endMs: 3000,
              text: res.text,
              cut: false,
              filler: false,
              jingleBefore: false,
            },
          ];
        }
        // Group consecutive tokens into natural phrase units (~18 chars or punctuation break)
        const grouped: TranscriptUnit[] = [];
        let buf = "";
        let startMs = 0;
        let endMs = 0;
        let spk = speaker;
        const flush = (idx: number): void => {
          if (!buf.trim()) return;
          const filler = isFillerToken(buf);
          grouped.push({
            id: newKey(now + idx, `tk${idx}`),
            trackId,
            speaker: spk,
            startMs,
            endMs: Math.max(startMs + 300, endMs),
            text: buf,
            cut: filler,
            filler,
            jingleBefore: false,
          });
          buf = "";
        };
        tokens.forEach((tok, idx) => {
          const tStart = Number(tok.start);
          const tEnd = Number(tok.end);
          const tokSpk = tok.speaker ? `${speaker}` : speaker;
          if (!buf) {
            startMs = tStart;
            spk = tokSpk;
          }
          buf += tok.text;
          endMs = tEnd;
          if (/[。！？!?，,；;\n]/.test(tok.text) || buf.length >= 22) flush(idx);
        });
        flush(tokens.length);
        return grouped;
      }
      throw refusal("语音转写超时，请稍后重试");
    },

    async extractNotesWithAi(draftId: string): Promise<{ readonly about: string; readonly chapters: readonly ChapterItem[] }> {
      const draft = draftsCell.getSnapshot().find((d) => d.id === draftId);
      if (!draft) throw refusal("未找到该草稿");
      const kept = draft.units.filter((u) => !u.cut && u.text.trim().length > 0);
      const transcriptText = kept.map((u) => `[${Math.floor(u.startMs / 1000)}s] ${u.speaker}: ${u.text}`).join("\n");

      const ai = ctx["svc.ai"];
      if (ai && transcriptText.length > 0) {
        try {
          const { text } = await ai.call("chat", {
            json: true,
            messages: [
              {
                role: "system",
                content:
                  '你是播客编辑。根据逐字稿输出 JSON: {"summary": "120字以内节目简介", "quote": "一句核心金句", "chapters": [{"sec": 0, "title": "章节标题"}]}',
              },
              { role: "user", content: transcriptText.slice(0, 12_000) },
            ],
          });
          const parsed = JSON.parse(text) as {
            summary?: string;
            quote?: string;
            chapters?: { sec?: number; title?: string }[];
          };
          const now = ctx.clock.now();
          const chapters: readonly ChapterItem[] =
            Array.isArray(parsed.chapters) && parsed.chapters.length > 0
              ? parsed.chapters.slice(0, 20).map((c, idx) => ({
                  id: newKey(now + idx, `aic${idx}`),
                  startMs: Math.max(0, Math.round((c.sec ?? 0) * 1000)),
                  title: String(c.title ?? "章节").slice(0, 120),
                }))
              : draft.chapters;
          const about = [parsed.summary?.trim(), parsed.quote ? `「${parsed.quote.trim()}」` : "", "{{章节}}"].filter(Boolean).join("\n\n");
          return { about, chapters };
        } catch {
          // Fall back to deterministic local extraction when AI is unreachable
        }
      }

      // Local deterministic extraction from outline & kept dialogue
      const now = ctx.clock.now();
      const chapters: readonly ChapterItem[] = draft.outline.some((o) => o.stampedMs !== undefined)
        ? draft.outline
            .filter((o) => o.stampedMs !== undefined)
            .map((o, idx) => ({ id: newKey(now + idx, `oc${idx}`), startMs: o.stampedMs ?? 0, title: o.text }))
        : draft.chapters;
      const longestQuote = [...kept].sort((a, b) => b.text.length - a.text.length)[0]?.text.trim();
      const summary = kept.length > 0 ? `本期围绕「${draft.title}」展开对谈。` : draft.title;
      const about = [summary, longestQuote ? `「${longestQuote}」` : "", "{{章节}}"].filter(Boolean).join("\n\n");
      return { about, chapters };
    },

    compilePreview(draft: EpisodeDraft, baseUrl = "https://podcast.zuzalu.ink") {
      const snap = studio.getSnapshot();
      return compileAllArtifacts({
        show: snap.show,
        episodes: snap.episodes,
        draft,
        baseUrl: snap.show?.feedUrl ? snap.show.feedUrl.replace(/\/feed\.xml$/i, "") : baseUrl,
        now: ctx.clock.now(),
      });
    },

    async publishEpisode(bundle: PublishBundle): Promise<PublishedEpisode> {
      const city = ctx.city.now();
      if (!city.did) throw refusal("当前尚未进入任何城");
      const draft = draftsCell.getSnapshot().find((d) => d.id === bundle.draftId);
      if (!draft) throw refusal("未找到待发布的单集草稿");
      if (bundle.audioBytes.byteLength === 0) throw refusal("请先录制或导入音频后再发布");

      const now = ctx.clock.now();
      let snap = studio.getSnapshot();

      // Ensure `pod/show` exists on the city before signing `pod/episode`
      if (!snap.show) {
        const guid = derivePodcastGuid(`${city.me ?? city.did}:podcast`);
        await Shows.put(ctx.store, {
          to: city.did,
          key: "podcast",
          body: {
            title: "我的播客",
            about: "独立播客节目",
            lang: "zh-CN",
            category: "Technology",
            explicit: false,
            guid,
            ...(bundle.feedUrl ? { feedUrl: bundle.feedUrl } : {}),
          },
        });
        snap = studio.getSnapshot();
      }

      const ext =
        bundle.audioMime.includes("mp4") || bundle.audioMime.includes("aac") ? "m4a" : bundle.audioMime.includes("mpeg") ? "mp3" : "wav";
      const epKey = draft.publishedKey || newKey(now, `ep${draft.episodeNumber}`);
      const audioAsset = await storeAsset(bundle.audioBytes, bundle.audioMime, `episodes/${epKey}.${ext}`);
      const audioFileAt = await toFileAt(audioAsset);
      const coverFileAt = draft.cover ? await toFileAt(draft.cover) : undefined;

      const compiledNotes = compileXiaoyuzhouNotes(draft);
      const showRef = snap.show?.ref || `${city.me ?? city.did}~podcast`;

      await Episodes.put(ctx.store, {
        to: city.did,
        key: epKey,
        body: {
          show: showRef,
          title: draft.title,
          about: compiledNotes,
          ...(bundle.externalAudioUrl ? { audio: bundle.externalAudioUrl } : {}),
          at: draft.scheduledAt ?? now,
          dur: Math.max(1, Math.round(bundle.durationSec)),
          n: draft.episodeNumber,
          season: draft.season,
          type: draft.kind,
          file: audioFileAt,
          ...(coverFileAt ? { cover: coverFileAt } : {}),
          ...(draft.guests.length > 0 ? { guests: [...draft.guests] } : {}),
          ...(draft.chapters.length > 0
            ? {
                chapters: draft.chapters.map((c) => ({
                  id: c.id,
                  t: c.startMs,
                  title: c.title,
                  ...(c.url ? { url: c.url } : {}),
                })),
              }
            : {}),
        },
      });

      const updatedDraft: EpisodeDraft = { ...draft, publishedKey: epKey, updatedAt: now };
      await DraftStore.put(ctx.data, updatedDraft.id, updatedDraft);
      draftsCell.set(draftsCell.getSnapshot().map((d) => (d.id === updatedDraft.id ? updatedDraft : d)));

      return {
        key: epKey,
        cid: audioAsset.cid,
        by: city.me ?? "",
        at: draft.scheduledAt ?? now,
        pending: true,
        show: showRef,
        title: draft.title,
        about: compiledNotes,
        ...(bundle.externalAudioUrl ? { audioUrl: bundle.externalAudioUrl } : {}),
        durationSec: Math.max(1, Math.round(bundle.durationSec)),
        episodeNumber: draft.episodeNumber,
        season: draft.season,
        kind: draft.kind,
        guests: draft.guests,
        chapters: draft.chapters,
        file: audioAsset,
        ...(draft.cover ? { cover: draft.cover } : {}),
      };
    },

    async takeDownEpisode(key: string): Promise<void> {
      const city = ctx.city.now();
      if (!city.did) throw refusal("当前尚未进入任何城");
      await Episodes.remove(ctx.store, { to: city.did, key });
    },
  };
}
