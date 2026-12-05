import type { MainProps, Source } from "@pol/ui";
import type { ArcArticle, ArcFlip, Archive, ArchiveModel, ArchivePref, ArcSharer, ArcTapePart, Block } from "../model.ts";
import type { Deck } from "./lib/deck.ts";
import type { Card, IntakeItem } from "./lib/intake.ts";
import type { TidyItem, TidyResult } from "./lib/tidy.ts";
import type { ArchiveStoreProps } from "./store.ts";

/** Input from the Add Sheet's standalone slide-transcript builder. */
export interface DeckBuildInput {
  readonly title: string;
  readonly doc: File;
  readonly take?: string;
  readonly audio?: File;
}

/** What people are called, as this device knows it now: a new snapshot when a name becomes known. */
export interface Names {
  of(did: string): string;
  handle?(did: string): string | undefined;
  didOfHandle?(handle: string): string | undefined;
}

/** What was dropped onto the page or pasted on it: its files, or, with none, its text (links and words). */
export interface Dropped {
  readonly files: readonly File[];
  readonly text: string;
}

/** What the page says to `drops`: whether it takes a drop or a paste now, and what to do with one. */
export interface DropHeard {
  /** Whether the page takes what is dragged over it, dropped or pasted on it now. */
  want(): boolean;
  /** Files, links or words from elsewhere are being dragged over the page (true), or are not any more (false). */
  over(on: boolean): void;
  /** What was dropped or pasted. */
  take(got: Dropped): void;
}

/** An address a picture or a file can be shown by, made from the bytes on this device; let go with `release`. */
export interface Shown {
  readonly url: string;
  release(): void;
}

export interface ArchiveFace {
  readonly hooks: { readonly archive: Source<Archive>; readonly pref: Source<ArchivePref>; readonly names: Source<Names> };

  readonly setPref: ArchiveModel["setPref"];
  readonly newChannel: ArchiveModel["newChannel"];
  readonly connect: ArchiveModel["connect"];
  readonly edit: ArchiveModel["edit"];
  readonly setStatus: ArchiveModel["setStatus"];
  readonly dropChannel: ArchiveModel["dropChannel"];
  readonly autoCollect: ArchiveModel["autoCollect"];
  readonly reorder: ArchiveModel["reorder"];
  readonly comment: ArchiveModel["comment"];
  readonly mark: ArchiveModel["mark"];
  readonly design: ArchiveModel["design"];
  /** A link of the person's own with no card yet: asks for its card once; says nothing when there is none. */
  fillCard(id: string): Promise<void>;
  /** Loads remote transcript and translation files on demand when opening a recording or searching transcripts. */
  loadTapes?: (takeIds?: readonly string[]) => Promise<void>;
  /** Loads remote `LivePackFile` blobs on demand when opening a Live report or generating minutes. */
  loadReports?: (reportIds?: readonly string[]) => Promise<void>;

  /** Adds one item of the add sheet's tray: a file read and checked, a picture made small, a link with its card. Its id. */
  add(chanId: string, item: IntakeItem, priv: boolean, sharer: ArcSharer | null): Promise<string>;
  /** Creates a standalone slide transcript (`arc/deck`) from a PDF/PPTX file and either an existing take or a local audio file. */
  addDeck?: (chanId: string, input: DeckBuildInput, priv: boolean, sharer: ArcSharer | null) => Promise<string>;
  /** Saves synchronized page-turn timestamps for a deck block. */
  saveFlips?: (blockId: string, flips: readonly ArcFlip[], end: number) => Promise<void>;
  /** Keeps a deck's edited transcript in `lang` ("" the original) for everyone. */
  saveArticle?: (blockId: string, lang: string, article: ArcArticle) => Promise<void>;
  /** Translates the lines of a recording's transcript with no current translation into `lang` via the city's AI; `stop` ends it, keeping what is done. */
  translateTake?: (
    takeId: string,
    lang: string,
    onProgress?: (done: number, total: number) => void,
    stop?: AbortSignal,
  ) => Promise<{ readonly done: number; readonly total: number }>;
  /** Has the city transcribe a recording of the person's own with no transcript; resolves once the transcript is kept. */
  transcribeTake?: (takeId: string) => Promise<void>;
  /** Keeps an SRT or WebVTT file as the transcript of a recording of the person's own, replacing any earlier one; how many lines. */
  importTranscript?: (takeId: string, file: File) => Promise<number>;
  /** Adds a text made on the page (minutes), from the blocks it was made of. */
  addText(chanId: string, title: string, body: string, from: readonly string[], priv: boolean): Promise<string>;
  /** Adds what a canvas shows (a poster) as a picture, from the blocks it was made of. */
  addCanvas(chanId: string, canvas: HTMLCanvasElement, title: string, from: readonly string[], priv: boolean): Promise<string>;
  /** A link's card, asked once a page for each address; null when there is none. */
  card(url: string): Promise<Card | null>;
  /** A document block's file, opened to draw its pages. */
  openDeck(b: Block): Promise<Deck>;
  /** The words on a file's first page; "" when none can be read. */
  firstPage(file: File): Promise<string>;
  /** AI 整理: what the city's design assistant says of the items (titles in the person's language, generic ones, files' names). */
  tidy(polis: string, items: readonly TidyItem[], texts: ReadonlyMap<string, string>, ok: () => boolean): Promise<TidyResult | null>;
  /** An address to show a file by; undefined when no one has it. */
  fileUrl(cid: string, type: string): Promise<Shown | undefined>;
  /** Whether no one has a file: neither this device nor the city's host. */
  missing(cid: string, type: string): Promise<boolean>;
  /** A picture chosen on this device, shown before it is added; let go with `unpreview`. */
  preview(file: File): string;
  unpreview(url: string): void;
  /** Saves what a canvas shows as a PNG file named `name`. */
  savePng(canvas: HTMLCanvasElement, name: string): void;
  /** Saves UTF-8 text as a local download named `name`, plain text unless `type` says otherwise. */
  saveText(text: string, name: string, type?: string): void;
  /** Saves one or all recording parts locally (merging into a single WAV file when `merged` is true); false when bytes are unavailable. */
  saveRecording(parts: readonly ArcTapePart[], title: string, merged: boolean, totalParts?: number, partIndex?: number): Promise<boolean>;
  /** Whether the browser currently reports network connectivity. */
  online(): boolean;

  /** Hears the page's keys (Esc, the arrows) until what it returns is called. */
  keys(heard: (e: KeyboardEvent) => void): () => void;
  /**
   * Hears, until what it returns is called, files, links and words dragged over the page from elsewhere (not from the
   * page itself) and dropped on it, and what is pasted on it with the focus in no field or editable element; nothing
   * while a sheet or a dialog is open, or while `want` says no.
   */
  drops(heard: DropHeard): () => void;
  /** The address this page was opened from, when it was opened from another of the shell's pages. */
  came(): string | undefined;
  /** One step back in history, to the page this one was opened from. */
  back(): void;
  /**
   * Shows another address of the page in place of this one: the same entry in history, not a new one (the layout's
   * go with `replace`). A step to the next block, and a way back to a page that was not where this one was opened from.
   */
  replace(address: string): void;
  /** Where in a recording the address says to stop (its ?t=, in seconds); 0 for none. */
  at(): number;
}

export type ArchiveProps = MainProps<ArchiveFace, "archive"> & ArchiveStoreProps;
export type T = ArchiveProps["t"];
