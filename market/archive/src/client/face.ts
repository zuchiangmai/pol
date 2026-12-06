import type { MainProps, Source } from "@pol/ui";
import type { ArcArticle, ArcFlip, Archive, ArchiveModel, ArchivePref, ArcSharer, ArcTapePart, Block } from "../model.ts";
import type { Deck } from "./lib/deck.ts";
import type { Card, IntakeItem } from "./lib/intake.ts";
import type { TidyItem, TidyResult } from "./lib/tidy.ts";
import type { ArchiveStoreProps } from "./store.ts";

export interface DeckBuildInput {
  readonly title: string;
  readonly doc: File;
  readonly take?: string;
  readonly audio?: File;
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
  fillCard(id: string): Promise<void>;
  loadTapes?: (takeIds?: readonly string[]) => Promise<void>;
  loadReports?: (reportIds?: readonly string[]) => Promise<void>;

  add(chanId: string, item: IntakeItem, priv: boolean, sharer: ArcSharer | null): Promise<string>;
  addDeck?: (chanId: string, input: DeckBuildInput, priv: boolean, sharer: ArcSharer | null) => Promise<string>;
  saveFlips?: (blockId: string, flips: readonly ArcFlip[], end: number) => Promise<void>;
  saveArticle?: (blockId: string, lang: string, article: ArcArticle) => Promise<void>;
  translateTake?: (
    takeId: string,
    lang: string,
    onProgress?: (done: number, total: number) => void,
    stop?: AbortSignal,
  ) => Promise<{ readonly done: number; readonly total: number }>;
  transcribeTake?: (takeId: string) => Promise<void>;
  importTranscript?: (takeId: string, file: File) => Promise<number>;
  addText(chanId: string, title: string, body: string, from: readonly string[], priv: boolean): Promise<string>;
  addCanvas(chanId: string, canvas: HTMLCanvasElement, title: string, from: readonly string[], priv: boolean): Promise<string>;
  card(url: string): Promise<Card | null>;
  openDeck(b: Block): Promise<Deck>;
  firstPage(file: File): Promise<string>;
  tidy(polis: string, items: readonly TidyItem[], texts: ReadonlyMap<string, string>, ok: () => boolean): Promise<TidyResult | null>;
  fileUrl(cid: string, type: string): Promise<Shown | undefined>;
  missing(cid: string, type: string): Promise<boolean>;
  preview(file: File): string;
  unpreview(url: string): void;
  savePng(canvas: HTMLCanvasElement, name: string): void;
  saveText(text: string, name: string, type?: string): void;
  saveRecording(parts: readonly ArcTapePart[], title: string, merged: boolean, totalParts?: number, partIndex?: number): Promise<boolean>;
  online(): boolean;

  keys(heard: (e: KeyboardEvent) => void): () => void;
  drops(heard: DropHeard): () => void;
  came(): string | undefined;
  back(): void;
  replace(address: string): void;
  at(): number;
}

export type ArchiveProps = MainProps<ArchiveFace, "archive"> & ArchiveStoreProps;
export type T = ArchiveProps["t"];
