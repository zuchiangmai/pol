import type { Source } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import type { EntryProps } from "@pol/ui";
import type {
  AddAs,
  Denoise,
  DraftFields,
  Edit,
  EpisodeDraft,
  PodcastPlaces,
  PodcastRoomBookingInput,
  PodcastSnapshot,
  ShowInput,
  SoundKit,
  StoredAsset,
  TapeQuote,
} from "../model.ts";
import type { AudioInputInfo, LiveRecorderState } from "./audio.ts";
import type { NoiseState } from "./noise.ts";
import type { PlayerState, Waves } from "./player.ts";
import type { PodcastStoreProps } from "./store.ts";

export interface Work {
  readonly kind: "" | "import" | "extract" | "transcribe" | "export";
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
  readonly bookRoom?: (input: PodcastRoomBookingInput) => Promise<{ readonly holdId: string; readonly entryId: string }>;
  readonly cancelRoomBooking?: (holdId: string) => Promise<void>;
  readonly exportTranscript: (draft: EpisodeDraft, format: "txt" | "srt" | "vtt", fallbackSpeaker: (id: string) => string) => Promise<void>;
}

export type PodcastProps = EntryProps<"main", PodcastFace, keyof PodcastPlaces, "podcast"> & PodcastStoreProps;
export type T = PodcastProps["t"];

export function stamp(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const two = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${two(h)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}
