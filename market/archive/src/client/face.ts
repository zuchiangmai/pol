// What 档案馆's registrations hand their components (index.ts): the model's
// sources as hooks, the model's actions with their refusals said in the
// person's words, and what the page does on its side, which touches the
// browser and so is done in the plugin's apply (reading a file, making a
// picture small, opening a document, a picture's address, the keys of the
// page, what is dropped and pasted on it, going back in history and moving
// in place). Types only.

import type { MainProps, Source } from "@pol/ui";
import type { Archive, ArchiveModel, ArchivePref, ArcSharer, Block } from "../model.ts";
import type { Deck } from "./lib/deck.ts";
import type { Card, IntakeItem } from "./lib/intake.ts";
import type { TidyItem, TidyResult } from "./lib/tidy.ts";

/** What people are called, as this device knows it now: a new snapshot when a name becomes known. */
export interface Names {
  of(did: string): string;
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

  // The model's actions (model.ts), saying what they throw in the person's words.
  readonly setPref: ArchiveModel["setPref"];
  readonly newChannel: ArchiveModel["newChannel"];
  readonly connect: ArchiveModel["connect"];
  readonly edit: ArchiveModel["edit"];
  readonly setStatus: ArchiveModel["setStatus"];
  readonly comment: ArchiveModel["comment"];
  readonly mark: ArchiveModel["mark"];
  readonly design: ArchiveModel["design"];
  /** A link of the person's own with no card yet: asks for its card once; says nothing when there is none. */
  fillCard(id: string): Promise<void>;
  /** Loads remote transcript and translation files on demand when opening a recording or searching transcripts. */
  loadTapes?: (takeIds?: readonly string[]) => Promise<void>;

  // What the page does with the model.
  /** Adds one item of the add sheet's tray: a file read and checked, a picture made small, a link with its card. Its id. */
  add(chanId: string, item: IntakeItem, priv: boolean, sharer: ArcSharer | null): Promise<string>;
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

  // The page around the archive.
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
  /** What is typed in a block's comment line and not sent yet, by block, kept while the page is open. */
  readonly unsaid: { get(id: string): string; set(id: string, text: string): void };
  /** Where in a recording the address says to stop (its ?t=, in seconds); 0 for none. */
  at(): number;
  /** What was typed in the search box, kept while the page is open. */
  readonly typed: { get(): string; set(text: string): void };
}

export type ArchiveProps = MainProps<ArchiveFace, "archive">;
export type T = ArchiveProps["t"];
