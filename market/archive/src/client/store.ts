import type { CreatorCredits } from "@pol/app-kit";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type {
  ArcFlip,
  Archive,
  ArchivePref,
  ArcMarkTo,
  ArcTapePart,
  Block,
  EditionResult,
  TranscriptComparison,
  TranscriptMode,
  TranslateProgress,
} from "../model.ts";
import type { GuestActions } from "./guest-actions.ts";
import type { Deck } from "./lib/deck.ts";
import type { Card, IntakeItem } from "./lib/intake.ts";
import type { openingPages } from "./lib/opening-pages.ts";
import type { readPublicArticle } from "./lib/public-article.ts";
import type { WallView } from "./lib/wall.ts";

export interface SpaceLook {
  readonly view: "chans" | "blocks";
  readonly kind: WallView;
  readonly viewPicked?: boolean;
}

interface ArchiveUiState {
  look: SpaceLook;
  query: string;
  chanViews: Record<string, WallView>;
  unsaid: Record<string, string>;
}

export const archiveStore = () =>
  defineStore({
    init: (): ArchiveUiState => ({
      look: { view: "chans", kind: "all" },
      query: "",
      chanViews: {},
      unsaid: {},
    }),
    actions: {
      setLook(state, look: SpaceLook) {
        state.look = {
          ...look,
          viewPicked: look.viewPicked ?? state.look.viewPicked ?? look.view !== state.look.view,
        };
      },
      setQuery(state, query: string) {
        state.query = query;
      },
      setChanView(state, chanId: string, view: WallView) {
        state.chanViews[chanId] = view;
      },
      setUnsaid(state, blockId: string, text: string) {
        if (text.trim() === "") delete state.unsaid[blockId];
        else state.unsaid[blockId] = text;
      },
    },
  });

export interface ArchiveStoreProps {
  readonly useStore: SourceHook<ArchiveUiState>;
  readonly actions: {
    readonly setLook: (look: SpaceLook) => void;
    readonly setQuery: (query: string) => void;
    readonly setChanView: (chanId: string, view: WallView) => void;
    readonly setUnsaid: (blockId: string, text: string) => void;
  };
}

export interface DeckBuildInput {
  readonly title: string;
  readonly doc: File;
  readonly take?: string;
  readonly audio?: File;
}

interface CreatedReplay {
  readonly href: string;
  readonly created: boolean;
  readonly articleCreated?: boolean;
}

interface ComposedArticle extends CreatedReplay {
  readonly articleCreated: boolean;
}

export interface Names {
  of(did: string): string;
  handle?(did: string): string | undefined;
  didOfHandle?(handle: string): string | undefined;
}

export interface Dropped {
  readonly files: readonly File[];
  readonly text: string;
}

export interface DropHeard {
  want(): boolean;
  over(on: boolean): void;
  take(got: Dropped): void;
}

export interface Shown {
  readonly url: string;
  release(): void;
}

export interface ArchiveFace {
  readonly submitGuestItem?: GuestActions["submit"];
  readonly hooks: {
    readonly archive: Source<Archive>;
    readonly pref: Source<ArchivePref>;
    readonly translateProgress: Source<ReadonlyMap<string, TranslateProgress>>;
    readonly names: Source<Names>;
  };

  setPref(key: "space" | "tidy" | "tr", value: string | boolean): Promise<void>;
  newChannel(title: string, set?: boolean, owner?: string): Promise<string>;
  connect(chanId: string, targetId: string, on: boolean): Promise<void>;
  edit(kind: "b" | "c", id: string, key: string, value: unknown): Promise<void>;
  setStatus(id: string, status: "open" | "closed"): Promise<void>;
  dropChannel(id: string): Promise<void>;
  autoCollect(chanId: string, events: readonly string[], tags: readonly string[]): Promise<void>;
  reorder(chanId: string, id: string, before: string | null): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  mark(id: string, to: ArcMarkTo): Promise<void>;
  design(payload: unknown): Promise<unknown>;
  fillCard(id: string): Promise<void>;
  loadTapes?: (takeIds?: readonly string[]) => Promise<void>;
  loadEdition?: (blockId: string, language: string) => Promise<EditionResult>;
  loadArticles?: (blockIds: readonly string[], edition?: string) => Promise<void>;
  loadReports?: (reportIds?: readonly string[]) => Promise<void>;
  loadLinkCaches?: (cids?: readonly string[]) => Promise<void>;

  add(chanId: string, item: IntakeItem, priv: boolean, credits: CreatorCredits | null): Promise<string>;
  addDeck?: (chanId: string, input: DeckBuildInput, priv: boolean, credits: CreatorCredits | null) => Promise<string>;
  createReplay?: (sources: {
    readonly channel: string;
    readonly slides: string;
    readonly recording: string;
    readonly title?: string;
  }) => Promise<CreatedReplay>;
  composeArticle?: (sources: {
    readonly channel: string;
    readonly slides: string;
    readonly recording: string;
    readonly title?: string;
  }) => Promise<ComposedArticle>;
  saveFlips?: (blockId: string, flips: readonly ArcFlip[], end: number) => Promise<void>;
  translateTake?: (
    takeId: string,
    lang: string,
    onProgress?: (done: number, total: number) => void,
    stop?: AbortSignal,
    part?: "article",
    sourceLang?: string,
  ) => Promise<{ readonly done: number; readonly total: number }>;
  transcribeTake?: (takeId: string, mode?: TranscriptMode) => Promise<void>;
  compareTranscript?: (takeId: string, cursor: string) => Promise<TranscriptComparison>;
  importTranscript?: (takeId: string, file: File) => Promise<number>;
  addText(chanId: string, title: string, body: string, from: readonly string[], priv: boolean): Promise<string>;
  addCanvas(chanId: string, canvas: HTMLCanvasElement, title: string, from: readonly string[], priv: boolean): Promise<string>;
  card(url: string): Promise<Card | null>;
  readonly openings?: ReturnType<typeof openingPages>;
  openDeck(b: Block, onBytes?: () => void): Promise<Deck>;
  firstPage(file: File): Promise<string>;
  fileUrl(cid: string, type: string): Promise<Shown | undefined>;
  readBytes?(cid: string): Promise<Uint8Array | undefined>;
  missing(cid: string, type: string): Promise<boolean>;
  preview(file: File): string;
  unpreview(url: string): void;
  savePng(canvas: HTMLCanvasElement, name: string): void;
  saveText(text: string, name: string, type?: string): void;
  saveRecording(parts: readonly ArcTapePart[], title: string, merged: boolean, totalParts?: number, partIndex?: number): Promise<boolean>;
  online(): boolean;
  onReconnect?(retry: () => void): () => void;

  keys(heard: (e: KeyboardEvent) => void): () => void;
  drops(heard: DropHeard): () => void;
  came(): string | undefined;
  back(): void;
  replace(address: string): void;
  articleLanguage?(): string | null;
  readPublicArticle?: typeof readPublicArticle;
  setCredits?(id: string, credits: CreatorCredits, articleLanguage?: string): Promise<void>;
}

export type ArchiveProps = MainProps<ArchiveFace, "archive"> & ArchiveStoreProps;
export type T = ArchiveProps["t"];
