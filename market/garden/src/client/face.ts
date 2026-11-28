// What 花园's interface plugin (index.ts) hands its components: the model's
// sources as hooks and its actions, said in the person's words; and what
// touches the browser, done in the plugin's apply (dsh's interface adapter):
// files/folders/.zip picked and read, pictures made small, metadata stripped,
// static preview assembly, clipboard, downloads, QR codes, public origin,
// exhibition stroll state, and the phone keyboard offset.

import type { Source } from "@pol/app-kit";
import type { MainProps, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { useMemo, useState } from "react";
import type { Draft, FileRef, Garden, GardenModel, SiteFile } from "../model.ts";

interface GardenUiState {
  studioMode: "write" | "web";
  hallQuery: string;
  stylingOpen: boolean;
  phonePreview: boolean;
  showPrompt: boolean;
}

interface GardenUiActions {
  readonly setStudioMode: (mode: "write" | "web") => void;
  readonly setHallQuery: (query: string) => void;
  readonly setStylingOpen: (open: boolean) => void;
  readonly setPhonePreview: (phone: boolean) => void;
  readonly setShowPrompt: (show: boolean) => void;
}

const DEFAULT_GARDEN_UI: GardenUiState = {
  studioMode: "write",
  hallQuery: "",
  stylingOpen: false,
  phonePreview: false,
  showPrompt: false,
};

const fallbackGardenStore: SourceHook<GardenUiState> = (pick) => pick(DEFAULT_GARDEN_UI);

export const gardenUiStore = () =>
  defineStore({
    init: (): GardenUiState => ({ ...DEFAULT_GARDEN_UI }),
    actions: {
      setStudioMode(state, mode: "write" | "web") {
        state.studioMode = mode;
      },
      setHallQuery(state, query: string) {
        state.hallQuery = query;
      },
      setStylingOpen(state, open: boolean) {
        state.stylingOpen = open;
      },
      setPhonePreview(state, phone: boolean) {
        state.phonePreview = phone;
      },
      setShowPrompt(state, show: boolean) {
        state.showPrompt = show;
      },
    },
  });

interface GardenStoreProps {
  readonly useStore?: SourceHook<GardenUiState>;
  readonly actions?: GardenUiActions;
}

export function useGardenUi(
  useStore?: SourceHook<GardenUiState>,
  actions?: GardenUiActions,
): { readonly ui: GardenUiState; readonly uiActions: GardenUiActions } {
  const [local, setLocal] = useState<GardenUiState>(DEFAULT_GARDEN_UI);
  const localActions = useMemo<GardenUiActions>(
    () => ({
      setStudioMode: (studioMode) => setLocal((s) => ({ ...s, studioMode })),
      setHallQuery: (hallQuery) => setLocal((s) => ({ ...s, hallQuery })),
      setStylingOpen: (stylingOpen) => setLocal((s) => ({ ...s, stylingOpen })),
      setPhonePreview: (phonePreview) => setLocal((s) => ({ ...s, phonePreview })),
      setShowPrompt: (showPrompt) => setLocal((s) => ({ ...s, showPrompt })),
    }),
    [],
  );
  const stored = (useStore ?? fallbackGardenStore)((s) => s);
  if (useStore && actions) {
    return { ui: stored, uiActions: actions };
  }
  return { ui: local, uiActions: localActions };
}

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
  /** The files of a folder, single HTML, or .zip archive picked, as an uploaded site's normalized paths and bytes. */
  siteFiles(list: readonly File[]): Promise<SiteFile[]>;
  /** A file the person picked to import: an exported .html, an old .json, person-os's export. */
  readImport(file: File): Promise<Imported>;
  /** A file of the site's as a data: address, read from this device (or the city's host): for a file saved to read anywhere. */
  dataUrl(cid: string, type: string): Promise<string>;
  /** Assembles a sandboxed srcDoc preview from local SiteFiles or a saved static version's FileRef map. */
  staticPreview(input: readonly SiteFile[] | Readonly<Record<string, FileRef>>): Promise<{ readonly document: string; close(): void }>;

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

  /** Marks that the visitor entered /@name from the Garden exhibition hall so the stroll pill appears. */
  enterExhibit(): void;
  /** Leaves exhibition strolling mode. */
  leaveStroll(): void;

  /** The city's public address (https://…), and its host as the page shows it. */
  readonly origin: string;
  readonly host: string;
  /** Whether the keys are a Mac's (⌘, ⌥), for the shortcuts a menu shows. */
  readonly mac: boolean;
}

export type GardenProps = MainProps<GardenFace, "garden"> & GardenStoreProps;

/** A sheet or confirmation dialog the page is asked to open, and what it answers with. */
export type SheetAsk =
  | { readonly kind: "yesNo"; readonly title: string; readonly body: string; readonly yes: string; readonly danger?: boolean }
  | { readonly kind: "card"; readonly mode?: "publish" | "share" | "static" }
  | { readonly kind: "history" }
  | { readonly kind: "export"; readonly pageId: string }
  | { readonly kind: "url"; readonly title: string; readonly ph: string; readonly was: string }
  | { readonly kind: "video" }
  | { readonly kind: "drop"; readonly title: string; readonly below: number };

/** What a sheet answers: yes or no, an address, a file, or nothing. */
export type Answer = boolean | string | { readonly file: File } | null;
/** Opens a sheet; resolves with its answer once it closes. */
export type Ask = (sheet: SheetAsk) => Promise<Answer>;

/** What the page's parts are given besides their own props. */
export interface Env {
  readonly face: Omit<GardenFace, "hooks">;
  readonly g: Garden;
  readonly draft: Draft;
  readonly appTitle: string;
  readonly ui: GardenUiState;
  readonly uiActions: GardenUiActions;
  readonly city: { readonly did: string; readonly name: string };
  /** The city has closed (zumind 0184): it is only viewed, and nothing is published to it. */
  readonly closed: boolean;
  readonly t: T;
  readonly go: GardenProps["go"];
  readonly toast: GardenProps["toast"];
  readonly ask: Ask;
  readonly useFile: GardenProps["useFile"];
  /** How far the phone's keyboard pushes the bottom of what can be seen up. */
  readonly useKeyboard: GardenProps["useKeyboard"];
  readonly renderFactorySlot?: GardenProps["renderFactorySlot"];
}
