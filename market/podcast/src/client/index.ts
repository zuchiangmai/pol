// Interface plugin for `@pol-market/podcast`: wires `model.podcast`, the
// pure-device audio recorder/aligner/mastering engine (`audio.ts`), and mobile
// & desktop file/share/card helpers (`browser.ts`) into `main` under key `"podcast"`,
// declaring the `podcast.host` child slot for self-hosting extensions.

import { cell, newKey } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { ChapterItem, EpisodeDraft, PodcastModel, PodcastPlaces, SoundKit, TrackStem, TranscriptUnit } from "../model.ts";
import {
  type AudioInputInfo,
  alignStemOffsetMs,
  createPodcastRecorder,
  decodeAudioBytes,
  enumerateAudioInputs,
  renderEpisodeMaster,
} from "./audio.ts";
import { copyText, createPreviewPlayer, readFileBytes, renderQuoteCardPng, saveOrShareBytes } from "./browser.ts";
import { type PodcastFace, PodcastPage } from "./page.tsx";

export const inject = ["slots", "model.podcast"];

const PLACES: { readonly [K in keyof PodcastPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "podcast.host": { kind: "list", scope: "root" },
};

export function apply(ctx: Context): void {
  const model: PodcastModel = ctx["model.podcast"];
  const actions = withSaid(
    {
      saveShow: model.saveShow,
      saveSoundKit: model.saveSoundKit,
      createDraft: model.createDraft,
      saveDraft: model.saveDraft,
      deleteDraft: model.deleteDraft,
      importTapeTake: model.importTapeTake,
      storeAsset: model.storeAsset,
      transcribeAsset: model.transcribeAsset,
      extractNotesWithAi: model.extractNotesWithAi,
      publishEpisode: model.publishEpisode,
      takeDownEpisode: model.takeDownEpisode,
    },
    "podcast",
  );

  const recorder = createPodcastRecorder();
  const player = createPreviewPlayer();
  const devicesCell = cell<readonly AudioInputInfo[]>([]);

  ctx.effect(() => {
    return () => {
      recorder.dispose();
      player.dispose();
    };
  }, "podcast.media");

  const refreshDevices = async (): Promise<void> => {
    devicesCell.set(await enumerateAudioInputs());
  };

  const renderMaster = async (draft: EpisodeDraft) => {
    const snap = model.sources.studio.getSnapshot();
    const introBytes = snap.soundKit.intro ? await model.readAsset(snap.soundKit.intro.cid) : undefined;
    const outroBytes = snap.soundKit.outro ? await model.readAsset(snap.soundKit.outro.cid) : undefined;
    return renderEpisodeMaster({
      draft,
      readBlob: (cid) => model.readAsset(cid),
      ...(introBytes ? { introBytes } : {}),
      ...(outroBytes ? { outroBytes } : {}),
      duckDb: snap.soundKit.duckDb,
    });
  };

  const buildFallbackUnits = (trackId: string, speaker: string, durationMs: number, label: string): TranscriptUnit[] => [
    {
      id: newKey(Date.now(), "seg0"),
      trackId,
      speaker,
      startMs: 0,
      endMs: Math.max(1000, durationMs),
      text: `${label}（可切换「改错字」编辑文稿，或开启城的转写服务自动生成逐字稿）`,
      cut: false,
      filler: false,
      jingleBefore: false,
    },
  ];

  const face = (): PodcastFace => ({
    hooks: {
      studio: model.sources.studio,
      recorder: recorder.state,
      playback: player.state,
      devices: devicesCell,
    },
    refreshDevices,
    startRecording: (deviceId) => recorder.start(deviceId),
    markRecording: () => recorder.mark(),

    async stopRecordingToDraft(draft, speaker, source) {
      const res = await recorder.stop();
      if (res.bytes.byteLength === 0) return;
      const now = Date.now();
      const trackId = newKey(now, "rec");
      const ext = res.mime.includes("mp4") ? "m4a" : "webm";
      const stored = await actions.storeAsset(res.bytes, res.mime, `raw/${trackId}.${ext}`);
      const decoded = await decodeAudioBytes(res.bytes);

      const stem: TrackStem = {
        id: trackId,
        label: source === "hardware" ? "专用录音设备" : "本机麦克风",
        speaker: speaker.trim() || "主讲",
        source,
        cid: stored.cid,
        mime: stored.mime,
        size: stored.size,
        durationMs: decoded.durationMs || res.durationMs,
        offsetMs: 0,
        gainDb: 0,
        muted: false,
        solo: false,
        muteSpans: [],
        peaks: decoded.peaks,
      };

      let newUnits: readonly TranscriptUnit[] = [];
      if (model.sources.studio.getSnapshot().sttAvailable) {
        try {
          newUnits = await actions.transcribeAsset(stored.cid, stored.mime, trackId, stem.speaker);
        } catch {
          newUnits = buildFallbackUnits(trackId, stem.speaker, stem.durationMs, stem.label);
        }
      } else {
        newUnits = buildFallbackUnits(trackId, stem.speaker, stem.durationMs, stem.label);
      }

      const markChaps: ChapterItem[] = res.marks.map((atMs, i) => ({
        id: newKey(now + i, `mk${i}`),
        startMs: atMs,
        title: `标记 ${i + 1}`,
      }));

      await actions.saveDraft({
        ...draft,
        tracks: [...draft.tracks, stem],
        units: [...draft.units, ...newUnits].sort((a, b) => a.startMs - b.startMs),
        chapters: [...draft.chapters, ...markChaps],
      });
    },

    async importAudioFiles(draft, files, source) {
      const now = Date.now();
      let refDecoded: Awaited<ReturnType<typeof decodeAudioBytes>> | null = null;
      const addedTracks: TrackStem[] = [];
      const addedUnits: TranscriptUnit[] = [];
      const addedChapters: ChapterItem[] = [];

      for (const [idx, file] of files.entries()) {
        const { bytes, mime, name } = await readFileBytes(file);
        const decoded = await decodeAudioBytes(bytes);
        let offsetMs = 0;
        if (idx === 0) {
          refDecoded = decoded;
        } else if (refDecoded) {
          offsetMs = alignStemOffsetMs(refDecoded, decoded);
        }

        const trackId = newKey(now + idx, `imp${idx}`);
        const speaker = idx === 0 ? "主讲" : `嘉宾 ${idx}`;
        const stored = await actions.storeAsset(bytes, mime, `raw/${name}`);

        addedTracks.push({
          id: trackId,
          label: name,
          speaker,
          source,
          cid: stored.cid,
          mime: stored.mime,
          size: stored.size,
          durationMs: decoded.durationMs,
          offsetMs,
          gainDb: 0,
          muted: false,
          solo: false,
          muteSpans: [],
          peaks: decoded.peaks,
        });

        decoded.cues.forEach((cue, cIdx) => {
          addedChapters.push({
            id: newKey(now + idx * 100 + cIdx, `cue${cIdx}`),
            startMs: Math.max(0, cue.atMs + offsetMs),
            title: cue.label,
          });
        });

        if (model.sources.studio.getSnapshot().sttAvailable) {
          try {
            const trUnits = await actions.transcribeAsset(stored.cid, stored.mime, trackId, speaker);
            addedUnits.push(...trUnits);
          } catch {
            addedUnits.push(...buildFallbackUnits(trackId, speaker, decoded.durationMs, name));
          }
        } else {
          addedUnits.push(...buildFallbackUnits(trackId, speaker, decoded.durationMs, name));
        }
      }

      await actions.saveDraft({
        ...draft,
        tracks: [...draft.tracks, ...addedTracks],
        units: [...draft.units, ...addedUnits].sort((a, b) => a.startMs - b.startMs),
        chapters: [...draft.chapters, ...addedChapters],
      });
    },

    importTapeTake: actions.importTapeTake,

    async uploadCover(file) {
      const { bytes, mime, name } = await readFileBytes(file);
      return actions.storeAsset(bytes, mime, `covers/${name}`);
    },

    async uploadShowCover(file) {
      const { bytes, mime, name } = await readFileBytes(file);
      return actions.storeAsset(bytes, mime, `covers/show-${name}`);
    },

    async uploadSoundSlot(slot, file, kit: SoundKit) {
      const { bytes, mime, name } = await readFileBytes(file);
      const dec = await decodeAudioBytes(bytes);
      const stored = await actions.storeAsset(bytes, mime, `kit/${slot}-${name}`);
      await actions.saveSoundKit({
        ...kit,
        [slot]: {
          label: name.replace(/\.[^.]+$/, ""),
          cid: stored.cid,
          mime: stored.mime,
          size: stored.size,
          durationMs: dec.durationMs,
        },
      });
    },

    createDraft: actions.createDraft,
    saveDraft: actions.saveDraft,
    deleteDraft: actions.deleteDraft,
    saveShow: actions.saveShow,
    extractNotes: actions.extractNotesWithAi,
    compilePreview: (draft, baseUrl) => model.compilePreview(draft, baseUrl),

    async togglePreviewPlay(draft, startMs = 0) {
      if (player.state.getSnapshot().playing) {
        player.pause();
        return;
      }
      const rendered = await renderMaster(draft);
      player.loadAndPlay(rendered.bytes, rendered.mime, startMs);
    },

    cycleSpeed: () => player.cycleSpeed(),
    renderMasterAudio: renderMaster,
    readStemBytes: (cid) => model.readAsset(cid),

    async exportEpisodeAudio(draft, preferShare) {
      const rendered = await renderMaster(draft);
      const safeTitle = draft.title.replace(/[^\w\u4e00-\u9fa5-]+/g, "_").slice(0, 40) || "episode";
      await saveOrShareBytes(`E${draft.episodeNumber}-${safeTitle}.wav`, rendered.bytes, rendered.mime, preferShare);
    },

    async exportQuoteCard(draft, showTitle, preferShare) {
      const cold = draft.units.find((u) => u.id === draft.coldOpenUnitId) ?? draft.units.find((u) => !u.cut);
      const png = await renderQuoteCardPng({
        showTitle,
        episodeTitle: draft.title,
        speaker: cold?.speaker ?? "主播",
        quote: cold?.text ?? draft.title,
        peaks: draft.tracks[0]?.peaks ?? [],
      });
      await saveOrShareBytes(`E${draft.episodeNumber}-quote.png`, png, "image/png", preferShare);
    },

    async publishToCity(draft, external) {
      if (external) {
        await actions.publishEpisode({
          draftId: draft.id,
          audioBytes: external.audioBytes,
          audioMime: external.audioMime,
          durationSec: external.durationSec,
          externalAudioUrl: external.audioUrl,
          feedUrl: external.feedUrl,
        });
        return;
      }
      const rendered = await renderMaster(draft);
      await actions.publishEpisode({
        draftId: draft.id,
        audioBytes: rendered.bytes,
        audioMime: rendered.mime,
        durationSec: rendered.durationSec,
      });
    },

    takeDownEpisode: actions.takeDownEpisode,
    copy: copyText,
  });

  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "podcast", locale: "podcast", inject: face, children: PLACES }, PodcastPage),
  );
}
