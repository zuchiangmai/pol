// What 花园's interface plugin (index.ts) hands its components: the model's
// sources as hooks and its actions, said in the person's words; and what
// touches the browser, done in the plugin's apply (dsh's interface adapter):
// files picked and read, pictures made small, metadata taken out of a file
// kept as it is, the clipboard, a file to save, the system's share sheet, a
// QR code, the page's public address, a new tab, the phone's keyboard.

import type { Source } from "@pol/app-kit";
import type { MainProps } from "@pol/ui";
import type { Draft, Garden, GardenModel, SiteFile } from "../model.ts";

/** A translate function, as a registration's `locale` gives one. */
export type T = (key: string, params?: Record<string, unknown>) => string;

/** A picture made small enough to keep in a page: a data: URL and its size. */
export interface Shrunk {
  readonly src: string;
  readonly w: number;
  readonly h: number;
}

/** An SVG drawn from markup another library made (a QR code), as data React draws: a tag, its attributes, its children. */
export interface SvgNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly kids: readonly SvgNode[];
}

/** What an imported file came to: the draft it holds, and what it held that 花园 could not take, by kind. */
export interface Imported {
  readonly draft: unknown;
  readonly skipped: readonly string[];
}

type Actions = Pick<
  GardenModel,
  | "change"
  | "setHere"
  | "undo"
  | "redo"
  | "swapIn"
  | "clearDraft"
  | "takeTheirs"
  | "templateWords"
  | "setPref"
  | "startGuide"
  | "publish"
  | "send"
  | "unpublish"
  | "reshow"
  | "showForm"
  | "takeName"
  | "resolve"
  | "fillCard"
  | "imageFrom"
  | "uploadSite"
>;

export interface GardenFace extends Actions {
  readonly restoreVersion: GardenModel["useVersion"];
  readonly hooks: {
    readonly draft: Source<Draft>;
    readonly garden: Source<Garden>;
    /** How far the phone's keyboard pushes the bottom of what can be seen up, in pixels; 0 with none. */
    readonly keyboard: Source<number>;
  };
  /** The draft and the snapshot as they are at this moment: what an event changes goes on from them, not from the last drawing. */
  draftNow(): Draft;
  gardenNow(): Garden;

  /** Files the person picks, of `accept`; none when they cancel. */
  pick(accept: string, multiple: boolean): Promise<File[]>;
  /** A folder the person picks, every file in it. */
  pickFolder(): Promise<File[]>;
  /** A picture made small for a page (the long side 2000, about 800 KB). */
  shrink(file: File): Promise<Shrunk>;
  /** Keeps a file as it is (an original picture, a video), its metadata taken out first; its CID. Refuses a kind it cannot clean. */
  keepFile(file: File): Promise<string>;
  /** Keeps the original of a picture drawn small, when it is bigger than what is drawn; its CID, or null. */
  keepOriginal(file: File, shown: Shrunk): Promise<string | null>;
  /** The files of a folder picked (or one HTML), as an uploaded site's paths and bytes. */
  siteFiles(list: readonly File[]): Promise<SiteFile[]>;
  /** A file the person picked to import: an exported .html, an old .json, person-os's export. */
  readImport(file: File): Promise<Imported>;
  /** A file of the site's as a data: address, read from this device (or the city's host): for a file saved to read anywhere. */
  dataUrl(cid: string, type: string): Promise<string>;
  /** A version kept in an uploaded site's files, put together to be looked at: not yet (the city's host does not keep one). */
  staticPreview(files: unknown): Promise<{ readonly document: string; close(): void }>;

  /** Copies text; rejects when the browser would not. */
  copy(text: string): Promise<void>;
  /** Copies blocks: their words, and HTML other editors read (and 花园 reads back as they were). */
  copyBlocks(text: string, html: string): Promise<void>;
  /** Saves `text` as a file named `name`. */
  download(name: string, text: string, type: string): void;
  /** The QR code of `text`, to draw; null when it does not fit in one. */
  qr(text: string): Promise<SvgNode | null>;
  /** Whether the system's share sheet is there, and sharing a link through it. */
  readonly canShare: boolean;
  share(url: string): Promise<void>;
  /** Opens an address in a tab of its own. */
  open(url: string): void;
  /** Opens a tab at once (as the person clicked), and goes to `url` in it once `ready` said yes; closes it otherwise. */
  openAfter(url: string, ready: () => Promise<boolean>): void;

  /** The city's public address (https://…), and its host as the page shows it. */
  readonly origin: string;
  readonly host: string;
  /** Whether the keys are a Mac's (⌘, ⌥), for the shortcuts a menu shows. */
  readonly mac: boolean;
  /** Says 花园's page is on the screen, until what it returns is called (the guided tour looks for its targets only then). */
  arrive(): () => void;
}

export type GardenProps = MainProps<GardenFace, "garden">;

/** A sheet the page is asked to open, and what it answers with. */
export type SheetAsk =
  | { readonly kind: "yesNo"; readonly title: string; readonly body: string; readonly yes: string }
  | { readonly kind: "publish" }
  | { readonly kind: "share" }
  | { readonly kind: "more"; readonly pageId: string; readonly form: "garden" | "static" }
  | { readonly kind: "history" }
  | { readonly kind: "export"; readonly pageId: string }
  | { readonly kind: "url"; readonly title: string; readonly ph: string; readonly was: string }
  | { readonly kind: "video" }
  | { readonly kind: "drop"; readonly title: string; readonly below: number }
  | { readonly kind: "folder"; readonly was: string }
  | { readonly kind: "upload" };
/** What a sheet answers: yes or no, an address, a file, or nothing. */
export type Answer = boolean | string | { readonly file: File } | null;
/** Opens a sheet; resolves with its answer once it closes. */
export type Ask = (sheet: SheetAsk) => Promise<Answer>;

/** What the page's parts are given besides their own props: the face, the snapshot and the draft of this drawing, the city, the words, moving, a line at the foot of the page, a sheet to ask, a file to show. */
export interface Env {
  readonly face: Omit<GardenFace, "hooks">;
  readonly g: Garden;
  readonly draft: Draft;
  readonly city: { readonly did: string; readonly name: string };
  readonly t: T;
  readonly go: GardenProps["go"];
  readonly toast: GardenProps["toast"];
  readonly ask: Ask;
  readonly useFile: GardenProps["useFile"];
  /** How far the phone's keyboard pushes the bottom of what can be seen up. */
  readonly useKeyboard: GardenProps["useKeyboard"];
}
