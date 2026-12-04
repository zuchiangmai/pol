import type { Source } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import type { EntryProps } from "@pol/ui";
import { chapterTimes } from "../edit.ts";
import type {
  AddAs,
  AddedSound,
  Denoise,
  DraftFields,
  Edit,
  EpisodeDraft,
  PodcastModel,
  PodcastPlaces,
  PodcastSnapshot,
  ShowInput,
  SoundKit,
  StoredAsset,
  SttChunkInput,
  TapeQuote,
} from "../model.ts";
import { exportTranscriptSrt, exportTranscriptTxt, exportTranscriptVtt } from "../transcript.ts";
import {
  type AudioInputInfo,
  alignOffsetMs,
  type createRecorder,
  type DecodedSound,
  type LiveRecorderState,
  listInputs,
  resampleMono,
} from "./audio.ts";
import { copyText, readFileBytes, saveFile, saveTextFile } from "./browser.ts";
import { compressForStt, decodeSound, importSoundFile, isVideoFile } from "./media.ts";
import type { Noise, NoiseState } from "./noise.ts";
import type { Player, PlayerState, Waves } from "./player.ts";
import { fileOf, renderEpisode } from "./render.ts";
import type { PodcastStoreProps } from "./store.ts";

/** Long work the page shows progress for. */
export interface Work {
  readonly kind: "" | "import" | "extract" | "transcribe" | "export";
  /** 0 to 1. */
  readonly share: number;
}

interface PodcastFace {
  readonly hooks: {
    readonly studio: Source<PodcastSnapshot>;
    readonly recorder: Source<LiveRecorderState>;
    readonly player: Source<PlayerState>;
    readonly waves: Source<Waves>;
    readonly inputs: Source<readonly AudioInputInfo[]>;
    readonly work: Source<Work>;
    readonly noise: Source<NoiseState>;
  };
  readonly createDraft: () => Promise<string>;
  readonly setFields: (draftId: string, fields: DraftFields) => Promise<void>;
  readonly edit: (draftId: string, edit: Edit) => Promise<void>;
  readonly undo: (draftId: string) => Promise<void>;
  readonly redo: (draftId: string) => Promise<void>;
  readonly bin: (draftId: string) => Promise<void>;
  readonly unbin: (draftId: string) => Promise<void>;
  readonly deleteDraft: (draftId: string) => Promise<void>;
  readonly addFiles: (draftId: string, files: readonly File[], as: AddAs) => Promise<void>;
  readonly importTapeTake: (draftId: string, takeKey: string) => Promise<void>;
  readonly createEventDraft: (event: string) => Promise<string>;
  readonly backTo: (fallback: InternalRoute) => InternalRoute;
  readonly addKitMusic: (draftId: string, slot: "intro" | "outro") => Promise<void>;
  readonly refreshInputs: () => Promise<void>;
  readonly startRecording: (deviceId?: string) => Promise<void>;
  readonly markRecording: () => void;
  readonly stopRecording: (draftId: string) => Promise<void>;
  readonly play: (draft: EpisodeDraft, fromMs?: number) => Promise<void>;
  readonly pause: () => void;
  readonly seek: (draft: EpisodeDraft, ms: number) => Promise<void>;
  readonly preparePlay: (draft: EpisodeDraft) => Promise<void>;
  readonly setDenoise: (draft: EpisodeDraft, level: Denoise) => Promise<void>;
  readonly prepareNoise: (draft: EpisodeDraft) => Promise<void>;
  readonly exportEpisode: (draft: EpisodeDraft) => Promise<void>;
  readonly saveExport: (draft: EpisodeDraft) => Promise<void>;
  readonly copyNotes: (draft: EpisodeDraft, chapterWord: string) => Promise<boolean>;
  readonly uploadImage: (file: File) => Promise<StoredAsset>;
  readonly pickArchiveCover?: (cid: string, mime: string) => Promise<StoredAsset>;
  readonly loadTapeQuotes?: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly saveShow: (input: ShowInput) => Promise<void>;
  readonly setKit: (slot: "intro" | "outro", file: File | null, kit: SoundKit) => Promise<void>;
  readonly transcribeEpisode: (draft: EpisodeDraft, lang?: string) => Promise<void>;
  readonly resumeTranscript: (draftId: string) => Promise<void>;
  readonly cancelTranscript: (draftId: string) => Promise<void>;
  readonly bookRoom?: PodcastModel["bookRoom"];
  readonly cancelRoomBooking?: PodcastModel["cancelRoomBooking"];
  readonly exportTranscript: (draft: EpisodeDraft, format: "txt" | "srt" | "vtt", fallbackSpeaker: (id: string) => string) => Promise<void>;
}

export type PodcastProps = EntryProps<"main", PodcastFace, keyof PodcastPlaces, "podcast"> & PodcastStoreProps;
export type T = PodcastProps["t"];

function stamp(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const two = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${two(h)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

function fileName(draft: EpisodeDraft, ext: string): string {
  const base = (draft.title || "episode")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .slice(0, 60);
  return `${base || "episode"}.${ext}`;
}

/** Builds the face over the model and the page's recorder, player and work state. */
export function createFace(
  model: PodcastModel,
  actions: Pick<
    PodcastModel,
    | "createDraft"
    | "setFields"
    | "edit"
    | "undo"
    | "redo"
    | "bin"
    | "unbin"
    | "deleteDraft"
    | "addSounds"
    | "importTapeTake"
    | "createEventDraft"
    | "recordExport"
    | "saveShow"
    | "saveSoundKit"
    | "storeAsset"
  > & {
    readonly pickArchiveCover?: PodcastModel["pickArchiveCover"];
    readonly loadTapeQuotes?: PodcastModel["loadTapeQuotes"];
    readonly startTranscript?: PodcastModel["startTranscript"];
    readonly resumeTranscript?: PodcastModel["resumeTranscript"];
    readonly cancelTranscript?: PodcastModel["cancelTranscript"];
    readonly bookRoom?: PodcastModel["bookRoom"];
    readonly cancelRoomBooking?: PodcastModel["cancelRoomBooking"];
  },
  page: {
    readonly recorder: ReturnType<typeof createRecorder>;
    readonly player: Player;
    readonly inputs: { getSnapshot(): readonly AudioInputInfo[]; set(v: readonly AudioInputInfo[]): void } & Source<
      readonly AudioInputInfo[]
    >;
    readonly work: { getSnapshot(): Work; set(v: Work): void } & Source<Work>;
    readonly noise: Noise;
    readonly backTo: (fallback: InternalRoute) => InternalRoute;
  },
): PodcastFace {
  const { recorder, player, inputs, work, noise } = page;
  const voices = (draft: EpisodeDraft): string[] => draft.assets.filter((a) => a.kind === "voice").map((a) => a.cid);
  const soundOf =
    (draft: EpisodeDraft) =>
    async (cid: string): Promise<Uint8Array | undefined> => {
      const level = draft.sound?.denoise ?? "off";
      if (level !== "off" && voices(draft).includes(cid)) {
        const cleaned = await noise.cleaned(cid, level);
        if (cleaned) return cleaned;
      }
      return model.readAsset(cid);
    };
  const exported = new Map<string, { bytes: Uint8Array; mime: string; ext: string }>();
  const draftOf = (id: string): EpisodeDraft | undefined => model.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
  const edited = async (draftId: string): Promise<void> => {
    const d = draftOf(draftId);
    if (d) await player.refresh(d);
  };

  return {
    hooks: {
      studio: model.sources.studio,
      recorder: recorder.state,
      player: player.state,
      waves: player.waves,
      inputs,
      work,
      noise: noise.state,
    },
    createDraft: actions.createDraft,
    setFields: actions.setFields,
    async edit(draftId, edit) {
      await actions.edit(draftId, edit);
      await edited(draftId);
    },
    async undo(draftId) {
      await actions.undo(draftId);
      await edited(draftId);
    },
    async redo(draftId) {
      await actions.redo(draftId);
      await edited(draftId);
    },
    bin: actions.bin,
    unbin: actions.unbin,
    deleteDraft: actions.deleteDraft,

    async addFiles(draftId, files, as) {
      if (files.length === 0) return;
      const firstIsVideo = isVideoFile(files[0] as File);
      work.set({ kind: firstIsVideo ? "extract" : "import", share: 0 });
      try {
        const sounds: AddedSound[] = [];
        let first: DecodedSound | undefined;
        for (const [i, file] of files.entries()) {
          const video = isVideoFile(file);
          const imported = await importSoundFile(file, (p) =>
            work.set({ kind: video ? "extract" : "import", share: (i + p) / (files.length + 1) }),
          );
          const alignShape: DecodedSound = {
            sampleRate: imported.sampleRate,
            samples: imported.alignSamples,
            durationMs: imported.durationMs,
            peaks: imported.peaks,
            cues: imported.cues,
          };
          let offsetMs = 0;
          if (as === "session") {
            if (first) offsetMs = alignOffsetMs(first, alignShape);
            else first = alignShape;
          }
          sounds.push({
            name: imported.name,
            source: "file",
            bytes: imported.bytes,
            mime: imported.mime,
            durationMs: imported.durationMs,
            peaks: imported.peaks,
            offsetMs,
            cues: imported.cues,
          });
          work.set({ kind: video ? "extract" : "import", share: (i + 1) / (files.length + 1) });
        }
        await actions.addSounds(draftId, sounds, as);
      } finally {
        work.set({ kind: "", share: 0 });
      }
      const d = draftOf(draftId);
      if (d) void player.prepare(d);
    },

    importTapeTake: actions.importTapeTake,
    createEventDraft: actions.createEventDraft,
    backTo: page.backTo,

    async addKitMusic(draftId, slot) {
      const item = model.sources.studio.getSnapshot().soundKit[slot];
      if (!item) return;
      const bytes = await model.readAsset(item.cid);
      if (!bytes) throw new Error("This music isn’t on this device.");
      const decoded = await decodeSound(bytes);
      await actions.addSounds(
        draftId,
        [
          {
            name: item.label,
            source: "file",
            bytes,
            mime: item.mime,
            durationMs: decoded.durationMs,
            peaks: decoded.peaks,
            offsetMs: 0,
            cues: [],
          },
        ],
        "music",
      );
    },

    async refreshInputs() {
      inputs.set(await listInputs());
    },
    startRecording: (deviceId) => recorder.start(deviceId),
    markRecording: () => recorder.mark(),
    async stopRecording(draftId) {
      const done = await recorder.stop();
      if (!done || done.bytes.byteLength === 0) return;
      const decoded = await decodeSound(done.bytes);
      await actions.addSounds(
        draftId,
        [
          {
            name: "",
            source: "mic",
            bytes: done.bytes,
            mime: done.mime,
            durationMs: decoded.durationMs,
            peaks: decoded.peaks,
            offsetMs: 0,
            cues: done.marks.map((atMs) => ({ atMs, label: "" })),
          },
        ],
        "pieces",
      );
      inputs.set(await listInputs());
    },

    play: (draft, fromMs) => player.play(draft, fromMs),
    pause: () => player.pause(),
    seek: (draft, ms) => player.seek(draft, ms),
    preparePlay: (draft) => player.prepare(draft),

    async setDenoise(draft, level) {
      await actions.setFields(draft.id, { sound: { denoise: level } });
      await noise.prepare(voices(draft), level);
    },
    prepareNoise: (draft) => noise.prepare(voices(draft), draft.sound?.denoise ?? "off"),

    async exportEpisode(draft) {
      player.pause();
      work.set({ kind: "export", share: 0 });
      try {
        const r = await renderEpisode(draft, soundOf(draft), (step, share) =>
          work.set({ kind: "export", share: step === "decode" ? share * 0.3 : step === "mix" ? 0.3 + share * 0.3 : 0.65 }),
        );
        const picture = draft.cover ?? model.sources.studio.getSnapshot().show?.cover ?? undefined;
        const coverBytes = picture ? await model.readAsset(picture.cid) : undefined;
        const cover = picture && coverBytes ? { bytes: coverBytes, mime: picture.mime } : undefined;
        const file = await fileOf(draft, r, draft.title.trim(), cover, (share) => work.set({ kind: "export", share: 0.65 + share * 0.35 }));
        exported.set(draft.id, file);
        await actions.recordExport(
          draft.id,
          {
            at: Date.now(),
            format: draft.export.format,
            size: file.bytes.byteLength,
            durationMs: r.durationMs,
            lufsTenths: Math.round(r.lufs * 10),
            peakTenths: Math.round(r.peakDb * 10),
            chapters: draft.export.format === "m4a" ? 0 : r.chapters.length,
            from: draft.editedAt,
          },
          file.bytes,
          file.mime,
        );
      } finally {
        work.set({ kind: "", share: 0 });
      }
    },

    async saveExport(draft) {
      const kept = exported.get(draft.id);
      if (kept) return saveFile(fileName(draft, kept.ext), kept.bytes, kept.mime);
      const last = draft.lastExport;
      const bytes = last?.cid ? await model.readAsset(last.cid) : undefined;
      if (!last || !bytes) throw new Error("This file wasn’t kept on this device. Export it again.");
      await saveFile(
        fileName(draft, last.format),
        bytes,
        last.format === "wav" ? "audio/wav" : last.format === "mp3" ? "audio/mpeg" : "audio/mp4",
      );
    },

    copyNotes(draft, chapterWord) {
      const lines = chapterTimes(draft)
        .filter((c) => c.atMs !== undefined)
        .map((c) => `${stamp(c.atMs ?? 0)} ${c.chapter.title || chapterWord}`);
      return copyText([draft.about.trim(), lines.join("\n")].filter(Boolean).join("\n\n"));
    },

    async uploadImage(file) {
      const { bytes, mime, name } = await readFileBytes(file);
      return actions.storeAsset(bytes, mime, `covers/${name}`);
    },
    ...(actions.pickArchiveCover ? { pickArchiveCover: actions.pickArchiveCover } : {}),
    ...(actions.loadTapeQuotes ? { loadTapeQuotes: actions.loadTapeQuotes } : {}),
    saveShow: actions.saveShow,
    async setKit(slot, file, kit) {
      if (!file) {
        const { [slot]: _gone, ...rest } = kit;
        return actions.saveSoundKit(rest);
      }
      const { bytes, mime, name } = await readFileBytes(file);
      const decoded = await decodeSound(bytes);
      const stored = await actions.storeAsset(bytes, mime, `kit/${slot}-${name}`);
      await actions.saveSoundKit({
        ...kit,
        [slot]: {
          label: name.replace(/\.[^.]+$/, ""),
          cid: stored.cid,
          mime: stored.mime,
          size: stored.size,
          durationMs: decoded.durationMs,
        },
      });
    },

    async transcribeEpisode(draft, lang) {
      if (!actions.startTranscript) throw new Error("This city doesn’t have speech transcription.");
      work.set({ kind: "transcribe", share: 0 });
      try {
        const sttRate = 16_000;
        const activeSessions = draft.sessions.filter((s) => draft.assets.some((a) => a.kind === "voice" && a.session === s.id && !a.muted));
        if (activeSessions.length === 0) throw new Error("Add or unmute a voice track to transcribe.");
        const readSound = soundOf(draft);
        const chunks: SttChunkInput[] = [];
        for (const [si, session] of activeSessions.entries()) {
          const tracks = draft.assets.filter((a) => a.kind === "voice" && a.session === session.id && !a.muted);
          const mix = new Float32Array(Math.max(1, Math.ceil((session.durationMs / 1000) * sttRate)));
          for (const [ti, asset] of tracks.entries()) {
            const bytes = await readSound(asset.cid);
            if (!bytes) throw new Error("Some of this episode’s sound isn’t on this device.");
            const decoded = await decodeSound(bytes);
            const pcm16 = resampleMono(decoded.samples, decoded.sampleRate, sttRate);
            const off = Math.round((asset.offsetMs / 1000) * sttRate);
            for (let k = 0; k < pcm16.length; k++) {
              const at = off + k;
              if (at >= 0 && at < mix.length) mix[at] = (mix[at] ?? 0) + (pcm16[k] ?? 0);
            }
            const baseShare = si / activeSessions.length;
            work.set({ kind: "transcribe", share: baseShare + ((ti + 1) / tracks.length) * (0.45 / activeSessions.length) });
          }
          const sessionChunks = await compressForStt(mix, sttRate, session.id, {}, (p) => {
            const baseShare = si / activeSessions.length;
            work.set({ kind: "transcribe", share: baseShare + (0.45 + p * 0.5) / activeSessions.length });
          });
          chunks.push(...sessionChunks);
        }
        work.set({ kind: "transcribe", share: 0.98 });
        await actions.startTranscript(draft.id, chunks, lang);
      } finally {
        work.set({ kind: "", share: 0 });
      }
    },

    async resumeTranscript(draftId) {
      await actions.resumeTranscript?.(draftId);
    },

    async cancelTranscript(draftId) {
      await actions.cancelTranscript?.(draftId);
    },
    ...(actions.bookRoom ? { bookRoom: actions.bookRoom } : {}),
    ...(actions.cancelRoomBooking ? { cancelRoomBooking: actions.cancelRoomBooking } : {}),

    async exportTranscript(draft, format, fallbackSpeaker) {
      const content =
        format === "txt"
          ? exportTranscriptTxt(draft, fallbackSpeaker)
          : format === "srt"
            ? exportTranscriptSrt(draft, fallbackSpeaker)
            : exportTranscriptVtt(draft, fallbackSpeaker);
      const mime =
        format === "vtt" ? "text/vtt;charset=utf-8" : format === "srt" ? "application/x-subrip;charset=utf-8" : "text/plain;charset=utf-8";
      await saveTextFile(fileName(draft, format), content, mime);
    },
  };
}

export { stamp };
