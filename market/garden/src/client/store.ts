import type { Source, TapeQuote } from "@pol/app-kit";
import type { MainProps, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { useMemo, useState } from "react";
import type {
  CardLink,
  CoverFocal,
  Draft,
  FileRef,
  Garden,
  GardenModel,
  LoadedArticleEditionDraft,
  Named,
  PublishResult,
  SiteFile,
  StudioArticlePublicationOutcome,
  StudioDraft,
  StudioGenerateInput,
} from "../model.ts";

export type StudioTab = "home" | "write" | "style";

interface GardenUiState {
  hallQuery: string;
  stylingOpen: boolean;
  phonePreview: boolean;
  showPrompt: boolean;
  studioTab: StudioTab;
  activeArticleId: string | null;
  zenWriting: boolean;
  mobileDrawerOpen: boolean;
}

interface GardenUiActions {
  readonly setHallQuery: (query: string) => void;
  readonly setStylingOpen: (open: boolean) => void;
  readonly setPhonePreview: (phone: boolean) => void;
  readonly setShowPrompt: (show: boolean) => void;
  readonly setStudioTab: (tab: StudioTab) => void;
  readonly setActiveArticleId: (id: string | null) => void;
  readonly setZenWriting: (zen: boolean) => void;
  readonly setMobileDrawerOpen: (open: boolean) => void;
}

const DEFAULT_GARDEN_UI: GardenUiState = {
  hallQuery: "",
  stylingOpen: false,
  phonePreview: false,
  showPrompt: false,
  studioTab: "home",
  activeArticleId: null,
  zenWriting: false,
  mobileDrawerOpen: false,
};

const fallbackGardenStore: SourceHook<GardenUiState> = (pick) => pick(DEFAULT_GARDEN_UI);

export const gardenUiStore = () =>
  defineStore({
    init: (): GardenUiState => ({ ...DEFAULT_GARDEN_UI }),
    actions: {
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
      setHallQuery: (hallQuery) => setLocal((s) => ({ ...s, hallQuery })),
      setStylingOpen: (stylingOpen) => setLocal((s) => ({ ...s, stylingOpen })),
      setPhonePreview: (phonePreview) => setLocal((s) => ({ ...s, phonePreview })),
      setShowPrompt: (showPrompt) => setLocal((s) => ({ ...s, showPrompt })),
      setStudioTab: (studioTab) => setLocal((s) => ({ ...s, studioTab })),
      setActiveArticleId: (activeArticleId) => setLocal((s) => ({ ...s, activeArticleId })),
      setZenWriting: (zenWriting) => setLocal((s) => ({ ...s, zenWriting })),
      setMobileDrawerOpen: (mobileDrawerOpen) => setLocal((s) => ({ ...s, mobileDrawerOpen })),
    }),
    [],
  );
  const stored = (useStore ?? fallbackGardenStore)((s) => s);
  if (useStore && actions) {
    return { ui: stored, uiActions: actions };
  }
  return { ui: local, uiActions: localActions };
}

export type T = (key: string, params?: Record<string, unknown>) => string;

export interface Shrunk {
  readonly src: string;
  readonly w: number;
  readonly h: number;
}

export interface SvgNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly kids: readonly SvgNode[];
}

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
  | "send"
  | "imageFrom"
>;

export interface GardenFace extends Actions {
  readonly watchPortfolio?: GardenModel["watchPortfolio"];
  readonly restoreVersion: GardenModel["useVersion"];
  generateStudioSite(input: StudioGenerateInput): Promise<void>;
  setStudioLinks(links: readonly CardLink[]): Promise<void>;
  publishStudioSite(): Promise<PublishResult>;
  importStudioFiles(files: readonly SiteFile[]): Promise<void>;
  keepStudioMedia(bytes: Uint8Array, mime: string): Promise<{ readonly path: string; readonly cid: string; readonly size: number }>;
  setFeatured(handles: readonly string[]): Promise<void>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
  publishArticle(input: {
    readonly articleId?: string;
    readonly work?: string;
    readonly lang?: string;
    readonly title?: string;
    readonly subtitle?: string;
    readonly summary?: string;
    readonly html?: string;
    readonly coverPath?: string;
  }): Promise<StudioArticlePublicationOutcome>;
  unpublishArticle(work: string): Promise<{ readonly workId: string; readonly hidden: boolean }>;
  republishArticle(work: string): Promise<{
    readonly workId: string;
    readonly hidden: boolean;
    readonly status: "published" | "verifying";
    readonly slug?: string;
    readonly url?: string;
  }>;
  loadArticleEdition(work: string, lang?: string): Promise<LoadedArticleEditionDraft>;
  publish(): Promise<PublishResult>;
  unpublish(plot?: string): Promise<boolean>;
  reshow(id: string): Promise<void>;
  showForm(kind: "garden" | "static"): Promise<void>;
  takeName(name: string): Promise<void>;
  resolve(name: string): Promise<Named>;
  fillCard(id: string, url: string, again?: boolean): Promise<void>;
  uploadSite(files: readonly SiteFile[], plot?: string): Promise<void>;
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
  keepStudioImage(
    file: File,
  ): Promise<{ readonly path: string; readonly cid: string; readonly mime: string; readonly size: number; readonly focal: CoverFocal }>;
  keepOriginal(file: File, shown: Shrunk): Promise<string | null>;
  siteFiles(list: readonly File[]): Promise<SiteFile[]>;
  readImport(file: File): Promise<Imported>;
  dataUrl(cid: string, type: string): Promise<string>;
  staticPreview(input: readonly SiteFile[] | Readonly<Record<string, FileRef>>): Promise<{ readonly document: string; close(): void }>;
  detectPortraitFocal(file: Blob): Promise<CoverFocal>;
  extractPdfText(file: File): Promise<string>;
  onPreviewMessage(handler: (data: Readonly<Record<string, unknown>>, source: MessageEventSource | null) => void): () => void;

  copy(text: string): Promise<void>;
  copyBlocks(text: string, html: string): Promise<void>;
  download(name: string, text: string, type: string): void;
  downloadBytes(name: string, bytes: Uint8Array, type: string): void;
  qr(text: string): Promise<SvgNode | null>;
  readonly canShare: boolean;
  share(url: string): Promise<void>;
  open(url: string): void;
  openAfter(url: string, ready: () => Promise<boolean>): void;

  readonly origin: string;
  readonly host: string;
  readonly mac: boolean;
}

export type GardenProps = MainProps<GardenFace, "garden"> & GardenStoreProps;

export type SheetAsk =
  | { readonly kind: "yesNo"; readonly title: string; readonly body: string; readonly yes: string; readonly danger?: boolean }
  | { readonly kind: "card"; readonly mode?: "publish" | "share" | "static" }
  | { readonly kind: "featured" }
  | { readonly kind: "history" }
  | { readonly kind: "export"; readonly pageId: string }
  | { readonly kind: "url"; readonly title: string; readonly ph: string; readonly was: string }
  | { readonly kind: "video" }
  | { readonly kind: "drop"; readonly title: string; readonly below: number };

export type Answer = boolean | string | { readonly file: File } | null;
export type Ask = (sheet: SheetAsk) => Promise<Answer>;

export interface Env {
  readonly face: Omit<GardenFace, "hooks">;
  readonly g: Garden;
  readonly draft: Draft;
  readonly studio: StudioDraft;
  readonly appTitle: string;
  readonly canEditInAssistant: boolean;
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
