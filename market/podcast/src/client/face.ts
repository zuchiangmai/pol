// What `@pol-market/podcast`'s interface plugin gives its components: the
// model's sources, the recorder's and the player's, and actions. Browser work
// (decoding, lining tracks up, the microphone, playing, rendering, saving)
// happens here, never in a component.

import type { Source } from "@pol/app-kit";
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
  TapeQuote,
} from "../model.ts";
import { type AudioInputInfo, alignOffsetMs, type createRecorder, type DecodedSound, type LiveRecorderState, listInputs } from "./audio.ts";
import { copyText, readFileBytes, saveFile } from "./browser.ts";
import { decodeSound } from "./media.ts";
import type { Noise, NoiseState } from "./noise.ts";
import type { Player, PlayerState, Waves } from "./player.ts";
import { fileOf, renderEpisode } from "./render.ts";
import type { PodcastStoreProps } from "./store.ts";

/** Long work the page shows progress for. */
export interface Work {
  readonly kind: "" | "import" | "export";
  /** 0 to 1. */
  readonly share: number;
}

export interface PodcastFace {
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
  readonly addKitMusic: (draftId: string, slot: "intro" | "outro") => Promise<void>;
  readonly refreshInputs: () => Promise<void>;
  readonly startRecording: (deviceId?: string) => Promise<void>;
  readonly markRecording: () => void;
  readonly stopRecording: (draftId: string) => Promise<void>;
  readonly play: (draft: EpisodeDraft, fromMs?: number) => Promise<void>;
  readonly pause: () => void;
  readonly seek: (draft: EpisodeDraft, ms: number) => Promise<void>;
  readonly preparePlay: (draft: EpisodeDraft) => Promise<void>;
  /** Sets the episode's noise reduction and cleans its voice tracks at that level on this device. */
  readonly setDenoise: (draft: EpisodeDraft, level: Denoise) => Promise<void>;
  /** Cleans whatever voice track of the episode is not cleaned yet at its level (a track added later, say). */
  readonly prepareNoise: (draft: EpisodeDraft) => Promise<void>;
  readonly exportEpisode: (draft: EpisodeDraft) => Promise<void>;
  readonly saveExport: (draft: EpisodeDraft) => Promise<void>;
  readonly copyNotes: (draft: EpisodeDraft, chapterWord: string) => Promise<boolean>;
  readonly uploadImage: (file: File) => Promise<StoredAsset>;
  readonly pickArchiveCover?: (cid: string, mime: string) => Promise<StoredAsset>;
  readonly loadTapeQuotes?: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly saveShow: (input: ShowInput) => Promise<void>;
  readonly setKit: (slot: "intro" | "outro", file: File | null, kit: SoundKit) => Promise<void>;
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
    | "recordExport"
    | "saveShow"
    | "saveSoundKit"
    | "storeAsset"
  > & {
    readonly pickArchiveCover?: PodcastModel["pickArchiveCover"];
    readonly loadTapeQuotes?: PodcastModel["loadTapeQuotes"];
  },
  page: {
    readonly recorder: ReturnType<typeof createRecorder>;
    readonly player: Player;
    readonly inputs: { getSnapshot(): readonly AudioInputInfo[]; set(v: readonly AudioInputInfo[]): void } & Source<
      readonly AudioInputInfo[]
    >;
    readonly work: { getSnapshot(): Work; set(v: Work): void } & Source<Work>;
    readonly noise: Noise;
  },
): PodcastFace {
  const { recorder, player, inputs, work, noise } = page;
  const voices = (draft: EpisodeDraft): string[] => draft.assets.filter((a) => a.kind === "voice").map((a) => a.cid);
  /** What export reads: a voice track cleaned at the episode's level once it is, else as recorded. */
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
  /** The bytes of the last export of each draft, while the page is open. */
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
      work.set({ kind: "import", share: 0 });
      try {
        const sounds: AddedSound[] = [];
        let first: DecodedSound | undefined;
        for (const [i, file] of files.entries()) {
          const { bytes, mime, name } = await readFileBytes(file);
          const decoded = await decodeSound(bytes);
          let offsetMs = 0;
          if (as === "session") {
            if (first) offsetMs = alignOffsetMs(first, decoded);
            else first = decoded;
          }
          sounds.push({
            name,
            source: "file",
            bytes,
            mime: mime.startsWith("audio/") ? mime : "audio/wav",
            durationMs: decoded.durationMs,
            peaks: decoded.peaks,
            offsetMs,
            cues: decoded.cues,
          });
          work.set({ kind: "import", share: (i + 1) / (files.length + 1) });
        }
        await actions.addSounds(draftId, sounds, as);
      } finally {
        work.set({ kind: "", share: 0 });
      }
      const d = draftOf(draftId);
      if (d) void player.prepare(d);
    },

    importTapeTake: actions.importTapeTake,

    async addKitMusic(draftId, slot) {
      const item = model.sources.studio.getSnapshot().soundKit[slot];
      if (!item) return;
      const bytes = await model.readAsset(item.cid);
      if (!bytes) throw new Error("这台设备上找不到这段音乐");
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
        // The episode's own cover, else the show's; a cover no longer on this device is left out.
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
            // What the file holds: an M4A's chapters are not written yet.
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
      if (!last || !bytes) throw new Error("这个文件没有留在这台设备上，请重新导出");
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
  };
}

export { stamp };
