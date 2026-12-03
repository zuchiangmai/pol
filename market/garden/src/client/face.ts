import type { Source } from "@pol/app-kit";
import type { MainProps, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { useMemo, useState } from "react";
import type { CoverFocal, Draft, FileRef, Garden, GardenModel, SiteFile, StudioDraft } from "../model.ts";

/** Active left-column tab in the AI Garden Studio. */
export type StudioTab = "ai" | "articles" | "curations" | "events";

interface GardenUiState {
  studioMode: "write" | "web";
  hallQuery: string;
  stylingOpen: boolean;
  phonePreview: boolean;
  showPrompt: boolean;
  studioTab: StudioTab;
  activeArticleId: string | null;
  zenWriting: boolean;
  mobileDrawerOpen: boolean;
  inspireAuthor: string;
  inspireDna: string;
}

interface GardenUiActions {
  readonly setStudioMode: (mode: "write" | "web") => void;
  readonly setHallQuery: (query: string) => void;
  readonly setStylingOpen: (open: boolean) => void;
  readonly setPhonePreview: (phone: boolean) => void;
  readonly setShowPrompt: (show: boolean) => void;
  readonly setStudioTab: (tab: StudioTab) => void;
  readonly setActiveArticleId: (id: string | null) => void;
  readonly setZenWriting: (zen: boolean) => void;
  readonly setMobileDrawerOpen: (open: boolean) => void;
  readonly setInspiration: (author: string, dna: string) => void;
}

const DEFAULT_GARDEN_UI: GardenUiState = {
  studioMode: "web",
  hallQuery: "",
  stylingOpen: false,
  phonePreview: false,
  showPrompt: false,
  studioTab: "ai",
  activeArticleId: null,
  zenWriting: false,
  mobileDrawerOpen: false,
  inspireAuthor: "",
  inspireDna: "",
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
      setStudioTab(state, tab: StudioTab) {
        state.studioTab = tab;
      },
      setActiveArticleId(state, id: string | null) {
        state.activeArticleId = id;
      },
      setZenWriting(state, zen: boolean) {
        state.zenWriting = zen;
      },
      setMobileDrawerOpen(state, open: boolean) {
        state.mobileDrawerOpen = open;
      },
      setInspiration(state, author: string, dna: string) {
        state.inspireAuthor = author;
        state.inspireDna = dna;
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
      setStudioTab: (studioTab) => setLocal((s) => ({ ...s, studioTab })),
      setActiveArticleId: (activeArticleId) => setLocal((s) => ({ ...s, activeArticleId })),
      setZenWriting: (zenWriting) => setLocal((s) => ({ ...s, zenWriting })),
      setMobileDrawerOpen: (mobileDrawerOpen) => setLocal((s) => ({ ...s, mobileDrawerOpen })),
      setInspiration: (inspireAuthor, inspireDna) => setLocal((s) => ({ ...s, inspireAuthor, inspireDna })),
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
  | "openStudio"
  | "changeStudio"
  | "studioUndo"
  | "studioRedo"
  | "generateStudioSite"
  | "publishStudioSite"
  | "importStudioFiles"
  | "setFeatured"
  | "loadTapeQuotes"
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
    readonly studio: Source<StudioDraft>;
    readonly garden: Source<Garden>;
    readonly keyboard: Source<number>;
  };
  draftNow(): Draft;
  studioNow(): StudioDraft;
  gardenNow(): Garden;

  pick(accept: string, multiple: boolean): Promise<File[]>;
  pickFolder(): Promise<File[]>;
  shrink(file: File): Promise<Shrunk>;
  keepFile(file: File): Promise<string>;
  keepOriginal(file: File, shown: Shrunk): Promise<string | null>;
  siteFiles(list: readonly File[]): Promise<SiteFile[]>;
  readImport(file: File): Promise<Imported>;
  dataUrl(cid: string, type: string): Promise<string>;
  staticPreview(input: readonly SiteFile[] | Readonly<Record<string, FileRef>>): Promise<{ readonly document: string; close(): void }>;
  detectPortraitFocal(file: Blob): Promise<CoverFocal>;
  extractPdfText(file: File): Promise<string>;
  onPreviewMessage(handler: (data: Readonly<Record<string, unknown>>) => void): () => void;

  copy(text: string): Promise<void>;
  copyBlocks(text: string, html: string): Promise<void>;
  download(name: string, text: string, type: string): void;
  downloadBytes(name: string, bytes: Uint8Array, type: string): void;
  qr(text: string): Promise<SvgNode | null>;
  readonly canShare: boolean;
  share(url: string): Promise<void>;
  open(url: string): void;
  openAfter(url: string, ready: () => Promise<boolean>): void;

  enterExhibit(): void;
  leaveStroll(): void;

  readonly origin: string;
  readonly host: string;
  readonly mac: boolean;
}

export type GardenProps = MainProps<GardenFace, "garden"> & GardenStoreProps;

/** A sheet or confirmation dialog the page is asked to open, and what it answers with. */
export type SheetAsk =
  | { readonly kind: "yesNo"; readonly title: string; readonly body: string; readonly yes: string; readonly danger?: boolean }
  | { readonly kind: "card"; readonly mode?: "publish" | "share" | "static" }
  | { readonly kind: "featured" }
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
  readonly studio: StudioDraft;
  readonly appTitle: string;
  readonly ui: GardenUiState;
  readonly uiActions: GardenUiActions;
  readonly city: { readonly did: string; readonly name: string };
  readonly closed: boolean;
  readonly t: T;
  readonly go: GardenProps["go"];
  readonly up?: GardenProps["up"];
  readonly toast: GardenProps["toast"];
  readonly ask: Ask;
  readonly useFile: GardenProps["useFile"];
  readonly useKeyboard: GardenProps["useKeyboard"];
  readonly renderFactorySlot?: GardenProps["renderFactorySlot"];
}
