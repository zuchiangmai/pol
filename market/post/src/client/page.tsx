import {
  CAMERA_IMAGE_ACCEPT,
  type CreatorCredits,
  type DeckChapter,
  newKey,
  normalizeLegacyCompilerRole,
  recapSlidesHref,
  ref,
  resolveCityDid,
  resolvedCreators,
} from "@pol/app-kit";
import { type InternalRoute, isSafeInternalRoute, withFrom } from "@pol/contract/routes";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { CreatorEditor } from "@pol/ui-kit/creator-editor";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Sheet } from "@pol/ui-kit/sheet";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  Copy,
  ExternalLink,
  Globe,
  ImagePlus,
  Link2,
  Plus,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  articleToLongPostText,
  articleToRichHtml,
  articleToThreadSegments,
  draftHasArticleContent,
  threadSegmentsToArticle,
} from "../article.ts";
import { availableDrafts, isRecapDraft, recapEdition, supportsDraft } from "../bridge-pairs.ts";
import {
  draftEntity,
  draftLanguage,
  type EditionPlan,
  type EditionRequest,
  editionCandidates,
  type TargetEdition,
} from "../edition-lock.ts";
import { cityAccounts, entityViews, liveScope, type PostScope, scopeDrafts, scopeNotes, scopeReplies, scopeTargets } from "../entities.ts";
import {
  type AccountOwner,
  type ArticleBlock,
  accountOf,
  articleParts,
  type ConnectPlatformInput,
  type CreateDeckDraftInput,
  creditsOf,
  type DeckSlideAttachment,
  type DraftFormat,
  type DraftTarget,
  hasSlidePages,
  INS_THEMES,
  type InsFrame,
  type InsTheme,
  isImportableArticleMaterial,
  isVideoMime,
  type MaterialItem,
  type MaterialPrefs,
  type MediaAttachment,
  type MediaOrigin,
  materialEvent,
  mediaForPlatform,
  type PlatformStatus,
  type PostDeckChapter,
  type PostDraft,
  type PostRelations,
  type PostSnapshot,
  type PublishedNote,
  type PublishOutcome,
  type RecordManualPublishInput,
  type ReplyEntry,
  resolvedMaterialWorkKind,
  type SetAccountGrantInput,
  type SocialAccount,
  type SocialPlatform,
  sameTarget,
  sourceMediaOf,
  TARGETS,
  type TapeQuote,
  type ThreadSegment,
  targetKey,
} from "../model.ts";
import { draftHasVideo, formatVideoDuration, validateDraftVideo } from "../video.ts";
import {
  analyzeInsCaption,
  buildXSegmentTexts,
  measureBlueskyPost,
  measureFarcasterCast,
  measureThreadsPost,
  measureXPost,
  splitIntoXThread,
} from "../x-text.ts";
import { renderInlineRichReact, renderRichParagraphOrListReact } from "./article-doc.ts";
import { type ArticleEditorHandle, SubstackArticleEditor } from "./article-editor.tsx";
import { ArticleSideArchive } from "./article-reference.tsx";
import { type ArticlePreviews, type ContentEntry, resolveMediaTileAttachment } from "./content.ts";
import { ContentHome, type Shelf } from "./content-home.tsx";
import { EditionSheet, languageName } from "./edition-sheet.tsx";
import {
  hasZuPostEditions,
  openDraftInZuPost,
  openZuPostChannels,
  openZuPostSidePanel,
  queueDraftsInZuPost,
  useZuPostExtension,
  useZuPostExtensionState,
} from "./zupost-bridge.ts";
import "./post.css";
import { AccountsPage } from "./accounts-page.tsx";
import { copyImageSourceToClipboard, copyRichClipboard, copyText, downloadTextFile } from "./cards.ts";
import { type CropApplyScope, type CropRequest, type CropResult, CropSheet } from "./crop-sheet.tsx";
import { extractDeckAssetsForDraft, hydrateMaterialArticleBlocks } from "./deck-slides.ts";
import { LinkEvent } from "./link-event.tsx";
import { SourceLoupe } from "./loupe.tsx";
import { type PublishEditionOption, type PublishSelection, PublishSheet } from "./publish-sheet.tsx";
import { SendResults } from "./results.tsx";
import { type EventDraftMode, postRouteOf, recapRouteOf } from "./route.ts";
import type { SignInReturn } from "./sign-in.ts";

export interface PostNames {
  readonly of: (did: string) => string;
  readonly handle?: (did: string) => string | undefined;
  readonly known?: () => readonly string[];
}

export interface PostFace {
  readonly hooks: {
    readonly studio: Source<PostSnapshot>;
    readonly articlePreviews: Source<ArticlePreviews>;
    readonly names: Source<PostNames>;
    readonly signIn: Source<SignInReturn | null>;
  };
  readonly clearSignIn: () => void;
  readonly createDraft: (
    initialText?: string | readonly string[],
    scheduledAt?: number,
    targets?: readonly DraftTarget[],
    relations?: PostRelations,
    media?: MediaAttachment,
    format?: "article" | "short",
  ) => Promise<string>;
  readonly saveDraft: (draft: PostDraft) => Promise<void>;
  readonly prepareEditions?: (args: EditionRequest) => Promise<EditionPlan>;
  readonly duplicateDraft: (draftId: string) => Promise<string>;
  readonly deleteDraft: (draftId: string) => Promise<void>;
  readonly togglePinDraft: (draftId: string) => Promise<void>;
  readonly setSlotTimes: (times: readonly string[]) => Promise<void>;
  readonly attachFile: (file: File) => Promise<MediaAttachment>;
  readonly saveCroppedMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly makeWaveCard: (opts: {
    readonly quote: string;
    readonly speaker: string;
    readonly timeLabel: string;
    readonly title: string;
    readonly footer: string;
    readonly theme: InsTheme;
    readonly wave?: string;
    readonly fromRef?: string;
  }) => Promise<MediaAttachment>;
  readonly publishNow: (
    draft: PostDraft,
    cityHost: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ) => Promise<PublishOutcome>;
  readonly scheduleAt: (
    draft: PostDraft,
    runAt: number,
    cityHost: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ) => Promise<{ readonly sentCount: number; readonly errors: readonly string[] }>;
  readonly unscheduleDraft: (draftId: string) => Promise<void>;
  readonly setCredits?: (key: string, credits: CreatorCredits) => Promise<void>;
  readonly takeDownNote: (key: string) => Promise<void>;
  readonly refreshConnections: () => Promise<void>;
  readonly reviewRecap?: (job: string, base: string, choice: "apply" | "keep") => Promise<void>;
  readonly syncRecaps?: (request?: ReturnType<typeof recapRouteOf>) => Promise<string | undefined>;
  readonly startPlatformAuth: (platform: SocialPlatform, owner?: AccountOwner) => Promise<{ readonly kind: string; readonly url?: string }>;
  readonly connectPlatform: (platform: SocialPlatform, input: ConnectPlatformInput) => Promise<void>;
  readonly disconnectPlatform: (
    platform: SocialPlatform,
    account?: { readonly owner: AccountOwner; readonly id: string; readonly holder?: string },
  ) => Promise<void>;
  readonly setAccountGrant: (input: SetAccountGrantInput) => Promise<void>;
  readonly revokeAccountGrant: (account: {
    readonly platform: SocialPlatform;
    readonly owner: AccountOwner;
    readonly id: string;
    readonly holder?: string;
    readonly handle?: string;
    readonly name?: string;
  }) => Promise<void>;
  readonly openExternal: (url: string) => void;
  readonly tSocial: (key: string, values?: Readonly<Record<string, string | number>>) => string;
  readonly refreshReplies: (opts?: { readonly force?: boolean }) => Promise<void>;
  readonly sendReply: (entry: ReplyEntry, text: string) => Promise<void>;
  readonly markRepliesSeen: (uids: readonly string[]) => Promise<void>;
  readonly polishSegment: (text: string, mode: "polish" | "continue" | "article") => Promise<string>;
  readonly polishArticle?: (draftId: string) => Promise<void>;
  readonly copyLink: (path: string) => Promise<boolean>;
  readonly loadTapeQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly updateMaterialPrefs: (patch: Partial<MaterialPrefs>) => Promise<void>;
  readonly createDraftFromRefs: (refs: readonly string[], eventRef?: string) => Promise<string>;
  readonly createEventDraft: (event: string, kind: EventDraftMode, refs: readonly string[]) => Promise<string>;
  readonly backTo: (fallback: InternalRoute) => InternalRoute;
  readonly splitTextToSegments: (title: string, text: string) => Promise<readonly string[]>;
  readonly loadDeckChapters?: (itemId: string, preferredLang?: string) => Promise<readonly PostDeckChapter[]>;
  readonly createDraftFromDeck?: (input: CreateDeckDraftInput) => Promise<string>;
  readonly stageDraftMedia?: (draftId: string) => Promise<Readonly<Record<string, string>>>;
  readonly recordManualPublish?: (input: RecordManualPublishInput) => Promise<string>;
  readonly readMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly pushXArticleDraft?: (
    draftId: string,
    target?: DraftTarget,
  ) => Promise<{ readonly id: string; readonly url: string; readonly handle?: string }>;
  readonly openNewTab?: (url: string) => void;
}

export type StudioModule = Shelf | "edit" | "accounts";
export type ShelfPane = "sources" | "drafts";
export type MobilePane = "sources" | "write" | "preview";
export type ProofTab = "x" | "x-article" | "substack" | "ins" | "bsky" | "threads" | "farcaster" | "fb";
export type SourceCategory = "all" | "replay" | "recap" | "article" | "audio" | "image" | "video" | "text" | "deck";

export function materialKindBadgeLabel(
  item: MaterialItem,
  t: (k: string, v?: Readonly<Record<string, string | number>>) => string,
): string {
  const wk = resolvedMaterialWorkKind(item);
  if (wk === "replay") return t("Replay");
  if (wk === "recap") return t("Recap");
  if (wk === "article") return t("Article");
  if (wk === "transcript") return t("Transcript");
  if (wk === "video") return t("Video");
  if (wk === "audio") return t("Audio");
  if (wk === "photo") return t("Photo");
  if (wk === "link") return t("Link");
  if (wk === "file") return t("Files");
  return t("Text");
}

export function importArticleMaterialLabel(
  item: MaterialItem,
  t: (k: string, v?: Readonly<Record<string, string | number>>) => string,
): string {
  return resolvedMaterialWorkKind(item) === "article" ? t("Import Article") : t("Import Recap");
}

export function importedArticleMaterialToast(
  item: MaterialItem,
  t: (k: string, v?: Readonly<Record<string, string | number>>) => string,
): string {
  return resolvedMaterialWorkKind(item) === "article" ? t("Imported Article.") : t("Imported Recap.");
}

export function shortDraftKindLabel(
  draft: Pick<PostDraft, "segments">,
  t: (k: string, v?: Readonly<Record<string, string | number>>) => string,
): string {
  return draft.segments.length > 1 ? t("Thread") : t("Post");
}

export function recapEditionLabel(draft: PostDraft, t: (k: string, v?: Readonly<Record<string, string | number>>) => string): string {
  const info = recapEdition(draft);
  if (info.lang) {
    const langLabel = info.lang === "zh-Hans" || info.lang === "zh" ? "中文" : info.lang === "en" ? "English" : info.lang;
    return `${t("Recap")} · ${langLabel}`;
  }
  if (info.edition === "story") return t("Recap");
  if (info.edition === "manuscript") return t("Transcript");
  if (!draft.id.startsWith("recap-") && draft.workKind !== "recap" && !draft.event) return t("Article");
  return t("Recap");
}

export function draftBadgeLabel(draft: PostDraft, t: (k: string, v?: Readonly<Record<string, string | number>>) => string): string {
  const info = recapEdition(draft);
  if (info.edition || info.lang || isRecapDraft(draft)) return recapEditionLabel(draft, t);
  if (draft.format === "article") {
    return draft.lang ? `${t("Article")} · ${languageName(draft.lang, t("Original"))}` : t("Article");
  }
  return shortDraftKindLabel(draft, t);
}

export function formatCreatorSummary(
  value: CreatorCredits,
  t: (k: string, v?: Readonly<Record<string, string | number>>) => string,
): string {
  const normalized = creditsOf(value);
  const parts: string[] = [];
  for (const person of normalized.creator ?? []) {
    const name = (person.name && !person.name.startsWith("did:") ? person.name : (person.did ?? "")).trim();
    if (!name) continue;
    const role = normalizeLegacyCompilerRole(person.roleName);
    parts.push(role ? `${t(role)}: ${name}` : name);
  }
  if (normalized.creditText?.trim()) parts.push(normalized.creditText.trim());
  return parts.join(" · ");
}

export interface PostUiState {
  module: StudioModule;
  shelfPane: ShelfPane;
  mobilePane: MobilePane;
  selectedId: string;
  activeReplyUid: string;
  proofTab: ProofTab;
  scope: string;
  query: string;
  sourceCat: SourceCategory;
  sourcePool: "archive" | "private";
  eventFilter: string;
  topicFilter: string;
}

const DEFAULT_POST_UI: PostUiState = {
  module: "content",
  shelfPane: "sources",
  mobilePane: "write",
  selectedId: "",
  activeReplyUid: "",
  proofTab: "x",
  scope: "",
  query: "",
  sourceCat: "all",
  sourcePool: "archive",
  eventFilter: "",
  topicFilter: "",
};

export interface PostUiActions {
  setModule(module: StudioModule): void;
  setShelfPane(shelfPane: ShelfPane): void;
  setMobilePane(mobilePane: MobilePane): void;
  setSelectedId(selectedId: string): void;
  setActiveReplyUid(activeReplyUid: string): void;
  setProofTab(proofTab: ProofTab): void;
  setScope(scope: string): void;
  setQuery(query: string): void;
  setSourceCat(sourceCat: SourceCategory): void;
  setSourcePool(sourcePool: "archive" | "private"): void;
  setEventFilter(eventFilter: string): void;
  setTopicFilter(topicFilter: string): void;
}

const fallbackPostStore: SourceHook<PostUiState> = (pick) => pick(DEFAULT_POST_UI);

export const postUiStore = () =>
  defineStore({
    init: (): PostUiState => ({ ...DEFAULT_POST_UI }),
    actions: {
      setModule(state, module: StudioModule) {
        state.module = module;
      },
      setShelfPane(state, shelfPane: ShelfPane) {
        state.shelfPane = shelfPane;
      },
      setMobilePane(state, mobilePane: MobilePane) {
        state.mobilePane = mobilePane;
      },
      setSelectedId(state, selectedId: string) {
        state.selectedId = selectedId;
      },
      setActiveReplyUid(state, activeReplyUid: string) {
        state.activeReplyUid = activeReplyUid;
      },
      setProofTab(state, proofTab: ProofTab) {
        state.proofTab = proofTab;
      },
      setScope(state, scope: string) {
        state.scope = scope;
      },
      setQuery(state, query: string) {
        state.query = query;
      },
      setSourceCat(state, sourceCat: SourceCategory) {
        state.sourceCat = sourceCat;
      },
      setSourcePool(state, sourcePool: "archive" | "private") {
        state.sourcePool = sourcePool;
      },
      setEventFilter(state, eventFilter: string) {
        state.eventFilter = eventFilter;
      },
      setTopicFilter(state, topicFilter: string) {
        state.topicFilter = topicFilter;
      },
    },
  });

interface PostStoreProps {
  readonly useStore?: SourceHook<PostUiState>;
  readonly actions?: PostUiActions;
}

function usePostUi(
  useStore?: SourceHook<PostUiState>,
  actions?: PostUiActions,
): { readonly ui: PostUiState; readonly uiActions: PostUiActions } {
  const [local, setLocal] = useState<PostUiState>(DEFAULT_POST_UI);
  const localActions = useMemo<PostUiActions>(
    () => ({
      setModule: (module) => setLocal((s) => ({ ...s, module })),
      setShelfPane: (shelfPane) => setLocal((s) => ({ ...s, shelfPane })),
      setMobilePane: (mobilePane) => setLocal((s) => ({ ...s, mobilePane })),
      setSelectedId: (selectedId) => setLocal((s) => ({ ...s, selectedId })),
      setActiveReplyUid: (activeReplyUid) => setLocal((s) => ({ ...s, activeReplyUid })),
      setProofTab: (proofTab) => setLocal((s) => ({ ...s, proofTab })),
      setScope: (scope) => setLocal((s) => ({ ...s, scope })),
      setQuery: (query) => setLocal((s) => ({ ...s, query })),
      setSourceCat: (sourceCat) => setLocal((s) => ({ ...s, sourceCat })),
      setSourcePool: (sourcePool) => setLocal((s) => ({ ...s, sourcePool })),
      setEventFilter: (eventFilter) => setLocal((s) => ({ ...s, eventFilter })),
      setTopicFilter: (topicFilter) => setLocal((s) => ({ ...s, topicFilter })),
    }),
    [],
  );
  const stored = (useStore ?? fallbackPostStore)((s) => s);
  if (useStore && actions) return { ui: stored, uiActions: actions };
  return { ui: local, uiActions: localActions };
}

export type PostPageProps = MainProps<PostFace, "post"> & PostStoreProps;

const POST_PICTURE = { app: { icon: "p-logographos", color: "blue" } } as const;

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

type CropTarget =
  | {
      readonly kind: "draft";
      readonly segIdx: number;
      readonly mediaIdx: number;
      readonly attachment: MediaAttachment;
      readonly request: CropRequest;
    }
  | {
      readonly kind: "block";
      readonly blockId: string;
      readonly attachment: MediaAttachment;
      readonly request: CropRequest;
    }
  | {
      readonly kind: "material";
      readonly item: MaterialItem;
      readonly request: CropRequest;
    };

function signInLine(t: (k: string, v?: Readonly<Record<string, string | number>>) => string, name: string, reason: string): string {
  if (reason === "no_fb_page") {
    return t(
      "No Facebook Page was selected. Meta only allows publishing to Facebook Pages (not personal profiles); create a Page first and select it during sign-in.",
    );
  }
  if (reason === "no_ig_account") {
    return t("No Instagram professional account was selected. Switch to a Creator or Business account first and select it during sign-in.");
  }
  if (!name) return t("The sign-in didn’t finish. Connect again.");
  if (reason === "denied") return t("You didn’t approve on {name}, so no account was connected.", { name });
  if (reason === "expired") return t("This sign-in waited too long and expired. Connect {name} again.", { name });
  return t("{name} didn’t finish signing you in. Try again.", { name });
}

function keyedMedia(
  list: readonly MediaAttachment[],
): ReadonlyArray<{ readonly key: string; readonly media: MediaAttachment; readonly mediaIdx: number }> {
  const counts = new Map<string, number>();
  return list.map((media, mediaIdx) => {
    const n = (counts.get(media.cid) ?? 0) + 1;
    counts.set(media.cid, n);
    return { key: `${media.cid}::${n}`, media, mediaIdx };
  });
}

function toLocalDatetimeValue(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function PostPage(props: PostPageProps): ReactNode {
  const {
    useStudio,
    useNames,
    useSignIn,
    useApps,
    useCity,
    useFile,
    go,
    toast,
    t,
    createDraft,
    saveDraft,
    duplicateDraft,
    deleteDraft,
    togglePinDraft,
    setSlotTimes,
    attachFile,
    saveCroppedMedia,
    makeWaveCard,
    publishNow,
    scheduleAt,
    unscheduleDraft,
    setCredits,
    takeDownNote,
    clearSignIn,
    refreshConnections,
    syncRecaps,
    startPlatformAuth,
    connectPlatform,
    disconnectPlatform,
    setAccountGrant,
    revokeAccountGrant,
    openExternal,
    tSocial,
    refreshReplies,
    sendReply,
    markRepliesSeen,
    polishSegment,
    polishArticle,
    copyLink,
    loadTapeQuotes,
    updateMaterialPrefs,
    createDraftFromRefs,
    createEventDraft,
    backTo,
    splitTextToSegments,
    loadDeckChapters,
    createDraftFromDeck,
    stageDraftMedia,
    recordManualPublish,
    readMaterialFile,
    pushXArticleDraft,
  } = props;

  const snap = useStudio((s) => s);
  const previews = props.useArticlePreviews((s) => s);
  const names = useNames((n) => n);
  const people = useMemo(() => {
    const dids = [...(snap.me ? [snap.me] : []), ...(snap.residents ?? []), ...(names.known?.() ?? [])];
    const city = snap.seatDids ? { seatDids: snap.seatDids } : undefined;
    const current = new Set(dids.map((did) => resolveCityDid(city, did)));
    return [...current].map((did) => {
      const handle = names.handle?.(did);
      return { did, name: snap.openSeats?.[did] ?? names.of(did), ...(handle ? { handle } : {}) };
    });
  }, [snap.me, snap.residents, snap.openSeats, snap.seatDids, names]);
  const signInNotice = useSignIn((s) => s);
  const appTitle = useApps((apps) => apps.find((a) => a.name === "post")?.title ?? t("Post"));
  const cityName = useCity((c) => c.name || "zuzalu.ink");
  const isCoordinator = useCity((c) => c.roles.includes("coordinator"));
  const closed = useCity((c) => c.closed !== undefined);
  const channels = snap.channels ?? [];
  const archiveMaterials = snap.archiveMaterials ?? [];
  const privateMaterials = snap.privateMaterials ?? [];
  const tapeQuotes = snap.tapeQuotes ?? {};
  const grants = snap.grants ?? [];

  const { ui, uiActions } = usePostUi(props.useStore, props.actions);
  const {
    module,
    shelfPane,
    mobilePane,
    selectedId,
    activeReplyUid,
    proofTab: selectedProofTab,
    scope: rawScope,
    query,
    sourceCat,
    sourcePool,
    eventFilter,
    topicFilter,
  } = ui;

  const shelf = module === "content" || module === "calendar" || module === "replies" || module === "history";
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [originPage, setOriginPage] = useState<Shelf>("content");
  const [accountsBack, setAccountsBack] = useState<"shelf" | "edit">("shelf");
  const [returnExternal, setReturnExternal] = useState(false);
  const [openNote, setOpenNote] = useState<{ key: string; by: string }>();
  const [confirmDeleteNoteKey, setConfirmDeleteNoteKey] = useState("");
  const [editingNoteCredits, setEditingNoteCredits] = useState<{ key: string; value: CreatorCredits }>();
  const [savingNoteCredits, setSavingNoteCredits] = useState(false);
  const [noteCreditError, setNoteCreditError] = useState("");
  const panelPath = props.usePanelInfo((panel) => panel.path);
  const canSyncAccountsRoute = /(?:^|\/)(?:post|app\/[^/]+)(?:\/|$)/.test(panelPath);
  const openAccounts = () => {
    if (shelf) setOriginPage(module);
    setAccountsBack(module === "edit" ? "edit" : "shelf");
    uiActions.setModule("accounts");
    if (canSyncAccountsRoute && (props.sub ?? "").trim() !== "accounts") {
      handledSubRef.current = "accounts";
      go(backFrom === "/" ? "/post/accounts" : withFrom("/post/accounts", backFrom));
    }
  };
  const [loupeItem, setLoupeItem] = useState<MaterialItem | null>(null);
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [igSlideIdx, setIgSlideIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sentResults, setSentResults] = useState<PublishOutcome["results"] | undefined>(undefined);
  const [publishSheetOpen, setPublishSheetOpen] = useState(false);
  const [publishConfirmDraft, setPublishConfirmDraft] = useState<PostDraft | undefined>(undefined);
  const [schedSheetOpen, setSchedSheetOpen] = useState(false);
  const [addLangOpen, setAddLangOpen] = useState(false);
  const [editionSheet, setEditionSheet] = useState<string>();
  const [schedInput, setSchedInput] = useState("");
  const [manualReceiptUrl, setManualReceiptUrl] = useState("");
  const [cropTarget, setCropTarget] = useState<CropTarget | null>(null);
  const [undoEntry, setUndoEntry] = useState<{ readonly label: string; readonly prev: PostDraft } | null>(null);
  const [copiedKey, setCopiedKey] = useState("");
  const [polishingArticle, setPolishingArticle] = useState(false);
  const [pushingXDraft, setPushingXDraft] = useState(false);
  const [receiptFormOpen, setReceiptFormOpen] = useState(false);
  const [articleSidebarOpen, setArticleSidebarOpen] = useState(false);
  const [articleDistributeOpen, setArticleDistributeOpen] = useState(false);
  const [focusedRefItem, setFocusedRefItem] = useState<MaterialItem | null>(null);
  const [threadBatchMode, setThreadBatchMode] = useState(false);
  const [threadSelectedIds, setThreadSelectedIds] = useState<readonly string[]>([]);
  const [threadPinnedOnly, setThreadPinnedOnly] = useState(false);
  const [editingTagOpen, setEditingTagOpen] = useState(false);
  const [tagDraftInput, setTagDraftInput] = useState("");
  const [customChannelOpen, setCustomChannelOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const [addingFile, setAddingFile] = useState(false);
  const articleEditorRef = useRef<ArticleEditorHandle | null>(null);
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const mediaUrlsRef = useRef<Map<string, string>>(new Map());
  const handledSubRef = useRef("");
  const prevSubRef = useRef((props.sub ?? "").trim());
  const handledDraftParamRef = useRef("");
  const openShelfItemRef = useRef<((entry: ContentEntry) => Promise<void>) | undefined>(undefined);
  const search = props.usePanelInfo((panel) => panel.search);
  const move = props.usePanelInfo((panel) => panel.move);
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const sentKey = searchParams.get("sent");
  const sentBy = searchParams.get("by");
  const lastProofSyncedDraftRef = useRef("");
  const [recapTarget, setRecapTarget] = useState("");

  const flashCopied = (key: string): void => {
    setCopiedKey(key);
    if (typeof window !== "undefined") {
      if (copiedTimerRef.current !== undefined) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedKey(""), 2200);
    }
  };

  const allCityAccounts = useMemo(() => cityAccounts(snap.platforms), [snap.platforms]);
  const hasDelegatedAccounts = useMemo(() => snap.platforms.some((p) => p.accounts.some((a) => a.owner === "delegated")), [snap.platforms]);
  const canManageCity = isCoordinator || allCityAccounts.length > 0;
  const hasMultipleScopes = canManageCity || hasDelegatedAccounts;

  const views = useMemo(
    () => entityViews(snap.entities, snap.platforms, snap.drafts, snap.replies),
    [snap.drafts, snap.entities, snap.platforms, snap.replies],
  );
  const scope: PostScope = useMemo(() => liveScope(rawScope, views, canManageCity), [canManageCity, rawScope, views]);

  const scopedDrafts = useMemo(() => scopeDrafts(scope, views, snap.platforms, snap.drafts), [scope, snap.drafts, snap.platforms, views]);
  const unscheduledDrafts = useMemo(() => scopedDrafts.filter((d) => d.scheduledAt === undefined), [scopedDrafts]);
  const scopedReplies = useMemo(
    () => scopeReplies(scope, views, snap.platforms, snap.replies),
    [scope, snap.platforms, snap.replies, views],
  );
  const scopedNotes = useMemo(() => scopeNotes(scope, views, snap.platforms, snap.posted), [scope, snap.platforms, snap.posted, views]);

  const activeDraft: PostDraft | undefined = useMemo(() => scopedDrafts.find((d) => d.id === selectedId), [scopedDrafts, selectedId]);
  const allMaterials = useMemo(() => [...archiveMaterials, ...privateMaterials], [archiveMaterials, privateMaterials]);
  const isRecap = useMemo(() => (activeDraft ? isRecapDraft(activeDraft, allMaterials) : false), [activeDraft, allMaterials]);

  const revision = snap.revisions?.find((r) => r.proposed.id === activeDraft?.id);
  const recordingRef = snap.recordings?.find((r) => activeDraft?.id.startsWith(r.prefix))?.ref;
  const audioDraft = activeDraft?.segments.some((s) => s.media.some((m) => m.mime.startsWith("audio/")));
  const isArticle = activeDraft?.format === "article" || isRecap;
  const autoCredit = Boolean(snap.materialPrefs?.autoCredit);
  const hasZuPost = useZuPostExtension();
  const extensionState = useZuPostExtensionState();
  const hasBrowserChannels = hasZuPost && extensionState.channels.length > 0;
  const selectionKey = JSON.stringify([snap.me, snap.cityDid, activeDraft?.id, scope]);
  const reviewInZuPost = (targetDraft = activeDraft) => {
    if (!targetDraft || !hasZuPost || audioDraft) return;
    const multiple = targetDraft.targets.length > 1 || editionCandidates(targetDraft, snap.drafts).length > 1;
    if (module === "edit" && isArticle) {
      if (!reviewAccounts.length && hasBrowserChannels) {
        queueDraftsInZuPost([targetDraft], snap.drafts, {
          autoQueue: true,
          ...(targetDraft.event ? { eventId: targetDraft.event } : {}),
        });
        toast(t("Queued {n} in ZuPost.", { n: 1 }));
        return;
      }
      if (
        !hasZuPostEditions() &&
        !multiple &&
        targetDraft.targets.length === 1 &&
        reviewAccounts.some((a) => targetKey(a) === targetKey(targetDraft.targets[0]!)) &&
        draftEntity(snap, targetDraft.targets)
      ) {
        if (!openDraftInZuPost(targetDraft, snap.drafts)) toast(t("Update ZuPost to choose draft versions by account."));
        return;
      }
      if (!props.prepareEditions || !hasZuPostEditions()) {
        toast(t("Update ZuPost to choose draft versions by account."));
        return;
      }
      if (!reviewAccounts.length) {
        openAccounts();
        return;
      }
      setEditionSheet(selectionKey);
      return;
    }
    if (!reviewAccounts.length && !activeEntityAccounts.some((a) => !a.broken) && hasBrowserChannels) {
      queueDraftsInZuPost([targetDraft], snap.drafts, {
        autoQueue: true,
        ...(targetDraft.event ? { eventId: targetDraft.event } : {}),
      });
      toast(t("Queued {n} in ZuPost.", { n: 1 }));
      return;
    }
    if (multiple && !hasZuPostEditions()) {
      toast(t("Update ZuPost to choose draft versions by account."));
      return;
    }
    if (targetDraft.targets.length && props.prepareEditions && hasZuPostEditions()) {
      if (!draftEntity(snap, targetDraft.targets, scope.startsWith("entity:") ? scope : undefined)) {
        setArticleDistributeOpen(true);
        toast(t("Choose accounts from one workspace at a time."));
        return;
      }
      setEditionSheet(selectionKey);
      return;
    }
    openDraftInZuPost(targetDraft, snap.drafts);
  };
  const recap = useMemo(
    () =>
      activeDraft && (activeDraft.id.startsWith("recap-") || isRecap) ? recapEdition(activeDraft, availableDrafts(snap.drafts)) : undefined,
    [activeDraft, isRecap, snap.drafts],
  );
  const peer = recap?.pairedDraftId ? snap.drafts.find((d) => d.id === recap.pairedDraftId) : undefined;
  const editions =
    activeDraft && peer
      ? recap?.edition === "manuscript" || activeDraft.lang === "zh-Hans"
        ? [activeDraft, peer]
        : [peer, activeDraft]
      : undefined;
  const workEditions = useMemo((): readonly PublishEditionOption[] => {
    if (!activeDraft) return [];
    const list: PublishEditionOption[] = [];
    const seenDraftIds = new Set<string>();
    const seenLangs = new Set<string>();
    const pushDraft = (d: PostDraft) => {
      if (seenDraftIds.has(d.id)) return;
      seenDraftIds.add(d.id);
      const l = draftLanguage(d);
      if (l !== "und") seenLangs.add(l);
      list.push({ id: d.id, lang: l, title: d.title || d.segments[0]?.text.slice(0, 48) || "", draft: d });
    };
    pushDraft(activeDraft);
    for (const cand of editionCandidates(activeDraft, snap.drafts)) pushDraft(cand);
    if (activeDraft.editionSource) {
      for (const d of snap.drafts) {
        if (d.withdrawn || d.id === activeDraft.id) continue;
        if (d.editionSource === activeDraft.editionSource && (d.event ?? "") === (activeDraft.event ?? "")) {
          pushDraft(d);
        }
      }
    }
    const sourceItem = allMaterials.find(
      (m) =>
        m.ref === activeDraft.editionSource ||
        (activeDraft.from?.includes(m.ref) &&
          materialEvent(m) === activeDraft.event &&
          (m.article?.articles?.length || m.deck?.articles?.length)),
    );
    for (const art of sourceItem?.article?.articles ?? sourceItem?.deck?.articles ?? []) {
      const l = art.lang || "und";
      if (!sourceItem || seenLangs.has(l)) continue;
      seenLangs.add(l);
      list.push({
        id: `source:${sourceItem.id}:${l}`,
        lang: l,
        title: sourceItem.title,
        source: sourceItem,
      });
    }
    return list;
  }, [activeDraft, allMaterials, snap.drafts]);
  const ADD_LANGUAGE_CHOICES = [
    { code: "en", label: "English" },
    { code: "zh-Hans", label: "简体中文" },
    { code: "zh-Hant", label: "繁體中文" },
    { code: "ja", label: "日本語" },
    { code: "ko", label: "한국어" },
    { code: "th", label: "ไทย" },
    { code: "es", label: "Español" },
    { code: "fr", label: "Français" },
  ] as const;
  const materializeWorkEdition = async (ed: PublishEditionOption): Promise<PostDraft | undefined> => {
    if (ed.draft) return ed.draft;
    if (!ed.source || !createDraftFromDeck || closed) return undefined;
    const id = await createDraftFromDeck({
      itemId: ed.source.id,
      format: "article",
      ...(ed.lang !== "und" ? { preferredLang: ed.lang, exactLang: true } : {}),
      targets: activeDraft?.targets ?? [],
    });
    const sourceEvent = materialEvent(ed.source);
    return {
      id,
      workKind: resolvedMaterialWorkKind(ed.source) === "recap" ? "recap" : "article",
      format: "article",
      ...(ed.lang !== "und" ? { lang: ed.lang, editionSource: ed.source.ref } : {}),
      title: ed.title,
      blocks: [],
      segments: [],
      targets: activeDraft?.targets ?? [],
      channel: "",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: false,
      caption: "",
      tag: "",
      pinned: false,
      updatedAt: snap.now || Date.now(),
      ...(sourceEvent ? { event: sourceEvent } : {}),
      from: [ed.source.ref],
    };
  };
  const shelfPathOf = (s: Shelf): InternalRoute =>
    s === "calendar" ? "/post/calendar" : s === "replies" ? "/post/replies" : s === "history" ? "/post/history" : "/post";
  const withOriginBack = (target: InternalRoute): InternalRoute => (backFrom === "/" ? target : withFrom(target, backFrom));
  const syncPostRoute = (target: InternalRoute, replace = true): void => {
    if (!canSyncAccountsRoute) return;
    go(withOriginBack(target), { replace });
  };
  const syncWorkRoute = (opts: { readonly workRef?: string; readonly lang?: string; readonly draftId?: string }): void => {
    if (!canSyncAccountsRoute) return;
    if (opts.workRef) {
      const langParam = opts.lang && opts.lang !== "und" ? `&lang=${encodeURIComponent(opts.lang)}` : "";
      syncPostRoute(`/post?work=${encodeURIComponent(opts.workRef)}${langParam}` as InternalRoute, true);
      return;
    }
    if (opts.draftId) {
      syncPostRoute(`/post?draft=${encodeURIComponent(opts.draftId)}` as InternalRoute, true);
    }
  };
  const handleSelectWorkEdition = async (ed: PublishEditionOption): Promise<void> => {
    const workRef = ed.source?.ref ?? ed.draft?.editionSource ?? activeDraft?.editionSource;
    if (ed.draft) {
      uiActions.setSelectedId(ed.draft.id);
      syncWorkRoute({ ...(workRef ? { workRef } : {}), lang: ed.lang, draftId: ed.draft.id });
      return;
    }
    const created = await materializeWorkEdition(ed);
    if (created) {
      uiActions.setSelectedId(created.id);
      syncWorkRoute({ ...(workRef ? { workRef } : {}), lang: ed.lang, draftId: created.id });
    }
  };
  const handleAddLanguageEdition = async (targetLang: string): Promise<void> => {
    if (!activeDraft || closed) return;
    setAddLangOpen(false);
    const existing = workEditions.find((e) => e.lang === targetLang);
    if (existing) {
      await handleSelectWorkEdition(existing);
      return;
    }
    const now = snap.now || Date.now();
    const sourceItem = allMaterials.find(
      (m) =>
        m.ref === activeDraft.editionSource ||
        (activeDraft.from?.includes(m.ref) && materialEvent(m) === activeDraft.event && isImportableArticleMaterial(m)),
    );
    const anchor = activeDraft.editionSource || (activeDraft.format === "article" ? sourceItem?.ref : undefined) || activeDraft.id;
    const nextFrom = [...new Set([...(activeDraft.from ?? []), anchor])];
    const currentLang = draftLanguage(activeDraft) === "und" ? "en" : draftLanguage(activeDraft);
    const format: "article" | "short" = activeDraft.format === "article" ? "article" : "short";
    try {
      if (!activeDraft.editionSource || !activeDraft.lang || !activeDraft.from?.includes(anchor)) {
        await saveDraft({ ...activeDraft, editionSource: anchor, lang: currentLang, from: nextFrom, updatedAt: now });
      }
      const id = await createDraft(
        "",
        undefined,
        activeDraft.targets,
        { ...(activeDraft.event ? { event: activeDraft.event } : {}), from: nextFrom },
        undefined,
        format,
      );
      const { scheduledAt: _s, outcomes: _o, ...clonedDraft } = activeDraft;
      try {
        await saveDraft({
          ...clonedDraft,
          id,
          lang: targetLang,
          editionSource: anchor,
          from: nextFrom,
          updatedAt: now + 1,
          submitted: false,
          withdrawn: false,
        });
      } catch (err) {
        await deleteDraft(id).catch(() => {});
        throw err;
      }
      uiActions.setSelectedId(id);
      const isArchiveAnchor = format === "article" && allMaterials.some((m) => m.ref === anchor && isImportableArticleMaterial(m));
      syncWorkRoute({ ...(isArchiveAnchor ? { workRef: anchor } : {}), lang: targetLang, draftId: id });
    } catch (err) {
      toast(err instanceof Error ? err.message : t("Couldn’t add this language edition."));
    }
  };
  const applySelectionToDraft = (base: PostDraft, sel: PublishSelection): PostDraft => {
    const nextFormat = sel.format ?? base.format;
    if (!sel.customNote && nextFormat === base.format) return base;
    if (nextFormat === "short") {
      const text = sel.customNote || base.segments[0]?.text || base.lead || base.title || "";
      const media = base.segments[0]?.media ?? [];
      return {
        ...base,
        format: "short",
        segments: [{ id: base.segments[0]?.id ?? newKey(snap.now || Date.now(), "seg"), text, media }],
      };
    }
    return {
      ...base,
      ...(sel.customNote ? { lead: sel.customNote } : {}),
    };
  };
  const editionName = (draft: PostDraft) => recapEditionLabel(draft, t);
  const deck =
    activeDraft?.transcriptSlides && recap?.edition === "manuscript"
      ? activeDraft.blocks?.find((b) => b.kind === "image" && b.slide && b.media?.fromRef)?.media?.fromRef
      : undefined;
  const proofTab = isRecap && selectedProofTab !== "substack" ? "x-article" : selectedProofTab;

  useEffect(() => {
    if (!syncRecaps) return;
    let live = true;
    const requested = recapRouteOf(props.sub);
    const pull = () => {
      if (document.visibilityState !== "hidden")
        void syncRecaps(requested)
          .then((draft) => {
            if (live && draft && snap.drafts.length > 0) setRecapTarget(draft);
          })
          .catch(() => {});
    };
    pull();
    const timer = window.setInterval(pull, 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [syncRecaps, props.sub, snap.drafts.length]);

  useEffect(() => {
    if (!activeDraft) return;
    if (isRecap && selectedProofTab !== "x-article" && selectedProofTab !== "substack") {
      lastProofSyncedDraftRef.current = activeDraft.id;
      uiActions.setProofTab("x-article");
      return;
    }
    if (lastProofSyncedDraftRef.current === activeDraft.id) return;
    lastProofSyncedDraftRef.current = activeDraft.id;
    if ((activeDraft.format === "article" || isRecap) && selectedProofTab === "x") {
      uiActions.setProofTab("x-article");
    } else if (activeDraft.format !== "article" && !isRecap && (selectedProofTab === "x-article" || selectedProofTab === "substack")) {
      uiActions.setProofTab("x");
    }
  }, [activeDraft, isRecap, selectedProofTab, uiActions]);

  const rawBackFrom = backTo("/");
  const backFrom: InternalRoute = rawBackFrom !== "/" && isSafeInternalRoute(rawBackFrom) ? rawBackFrom : "/";
  const goBack = (): void => (backFrom === "/" || !props.up ? go(backFrom) : props.up(backFrom));

  useEffect(() => {
    if (sentKey && sentBy) {
      const key = JSON.stringify([move, sentBy, sentKey]);
      if (handledDraftParamRef.current === key || !snap.posted.some((n) => n.by === sentBy && n.key === sentKey)) return;
      handledDraftParamRef.current = key;
      uiActions.setScope("all");
      setOpenNote({ key: sentKey, by: sentBy });
      uiActions.setModule("history");
      return;
    }
    const wantedWork = searchParams.get("work")?.trim();
    const wantedLang = searchParams.get("lang")?.trim();
    if (wantedWork) {
      const workKey = JSON.stringify([move, "work", wantedWork, wantedLang ?? ""]);
      if (handledDraftParamRef.current === workKey) return;
      const matchingDraft = snap.drafts.find((d) => {
        if (d.withdrawn) return false;
        const matchesRef = d.editionSource === wantedWork || Boolean(d.from?.includes(wantedWork));
        if (!matchesRef) return false;
        return !wantedLang || draftLanguage(d) === wantedLang;
      });
      if (matchingDraft) {
        handledDraftParamRef.current = workKey;
        uiActions.setScope("all");
        uiActions.setMobilePane("write");
        uiActions.setSelectedId(matchingDraft.id);
        setOriginPage("content");
        setReturnExternal(backFrom !== "/");
        uiActions.setModule("edit");
        return;
      }
      const mat = allMaterials.find((m) => m.ref === wantedWork || m.id === wantedWork);
      if (mat) {
        handledDraftParamRef.current = workKey;
        const workKind = resolvedMaterialWorkKind(mat);
        const entryKind = workKind === "recap" ? "recap" : workKind === "video" ? "video" : workKind === "article" ? "article" : "short";
        const fallbackLang = wantedLang || mat.article?.articles?.[0]?.lang || mat.deck?.articles?.[0]?.lang || "und";
        const entry: ContentEntry = {
          id: `source:${mat.id}:${fallbackLang}`,
          kind: entryKind,
          at: mat.eventStart ?? mat.at,
          title: mat.title,
          subtitle: "",
          excerpt: mat.excerpt,
          lang: fallbackLang,
          source: mat,
        };
        setOriginPage("content");
        setReturnExternal(backFrom !== "/");
        void openShelfItemRef.current?.(entry).catch((err: unknown) => {
          toast(err instanceof Error ? err.message : t("Couldn’t open this item."));
        });
      }
      return;
    }
    const wanted = searchParams.get("draft")?.trim() || recapTarget;
    const key = JSON.stringify([move, wanted]);
    if (!wanted || handledDraftParamRef.current === key) return;
    const requested = snap.drafts.find((d) => d.id === wanted);
    if (requested) {
      handledDraftParamRef.current = key;
      uiActions.setScope("all");
      uiActions.setMobilePane("write");
      uiActions.setSelectedId(wanted);
      setOriginPage("content");
      setReturnExternal(backFrom !== "/");
      uiActions.setModule("edit");
    }
  }, [snap.drafts, snap.posted, allMaterials, uiActions, recapTarget, move, searchParams, sentBy, sentKey, backFrom, t, toast]);

  useEffect(() => {
    if (!signInNotice) return;
    clearSignIn();
    if (signInNotice.draftId) {
      uiActions.setSelectedId(signInNotice.draftId);
      setOriginPage("content");
      uiActions.setModule("edit");
    }
    if (signInNotice.openConnect) {
      setAccountsBack(signInNotice.draftId ? "edit" : "shelf");
      uiActions.setModule("accounts");
      void refreshConnections().catch(() => {});
    }
    const name = signInNotice.platform ? PLATFORM_NAMES[signInNotice.platform] : "";
    if (signInNotice.connected) {
      void refreshConnections().catch(() => {});
      toast(name ? tSocial("Connected to {name}", { name }) : t("Account connected."));
      return;
    }
    if (signInNotice.reason) {
      toast(signInLine(t, name, signInNotice.reason));
      if (signInNotice.platform) {
        setAccountsBack("shelf");
        uiActions.setModule("accounts");
      }
    }
  }, [clearSignIn, refreshConnections, signInNotice, t, tSocial, toast, uiActions]);

  useEffect(() => {
    const sub = (props.sub ?? "").trim();
    const prevSub = prevSubRef.current;
    prevSubRef.current = sub;
    if (prevSub === "accounts" && sub === "") {
      handledSubRef.current = "";
      uiActions.setModule(accountsBack === "edit" && activeDraft ? "edit" : originPage);
      return;
    }
    if (!sub) {
      handledSubRef.current = "";
      return;
    }
    if (handledSubRef.current === sub) return;
    handledSubRef.current = sub;
    if (sub === "accounts") {
      setAccountsBack("shelf");
      uiActions.setModule("accounts");
      return;
    }
    if (sub === "calendar" || sub === "plan" || sub === "schedule") {
      uiActions.setModule("calendar");
      return;
    }
    if (sub === "replies" || sub === "reply") {
      uiActions.setModule("replies");
      void refreshReplies({ force: false }).catch(() => {});
      return;
    }
    if (sub === "history") {
      uiActions.setModule("history");
      return;
    }
    if (sub === "write") {
      uiActions.setModule("content");
      return;
    }
    const parsed = postRouteOf(sub);
    if (!parsed) return;
    const home = backFrom === "/" ? "/post" : withFrom("/post", backFrom);
    const run = async (): Promise<void> => {
      const id =
        parsed.kind === "event"
          ? await createEventDraft(parsed.event, parsed.mode, parsed.refs)
          : await createDraftFromRefs(parsed.refs, parsed.event);
      uiActions.setSelectedId(id);
      setOriginPage("content");
      setReturnExternal(backFrom !== "/");
      uiActions.setModule("edit");
      go(home, { replace: true });
    };
    void run().catch((err: unknown) => {
      go(home, { replace: true });
      toast(err instanceof Error ? err.message : String(err));
    });
  }, [
    accountsBack,
    activeDraft,
    backFrom,
    createDraftFromRefs,
    createEventDraft,
    go,
    originPage,
    props.sub,
    refreshReplies,
    toast,
    uiActions,
  ]);

  const activeEntityAccounts = useMemo((): readonly SocialAccount[] => {
    if (scope === "all" || (scope === "" && (shelf || module === "edit"))) {
      return snap.platforms.flatMap((p) => p.accounts);
    }
    if (scope === "city") {
      return allCityAccounts;
    }
    if (scope.startsWith("entity:")) {
      return views.find((v) => v.scope === scope)?.accounts ?? [];
    }
    return snap.platforms.flatMap((p) =>
      p.accounts.filter((a) => (module === "edit" && scope === "me" ? a.owner === "me" : a.owner !== "city")),
    );
  }, [allCityAccounts, scope, snap.platforms, views, shelf, module]);

  const articleAccounts = activeEntityAccounts.filter(
    (a) =>
      !activeDraft ||
      supportsDraft(activeDraft, a.platform, allMaterials) ||
      activeDraft.targets.some((tg) => sameTarget(snap.platforms, tg, { ...a, account: a.id })),
  );

  const reviewAccounts = activeDraft
    ? activeEntityAccounts
        .filter((a) => {
          const status = snap.platforms.find((p) => p.platform === a.platform);
          return (
            !a.broken &&
            status?.known &&
            status.available &&
            status.connected &&
            !status.trouble &&
            supportsDraft(activeDraft, a.platform, allMaterials)
          );
        })
        .map(
          (a): DraftTarget => ({
            platform: a.platform,
            owner: a.owner,
            account: a.id,
            ...(a.holder ? { holder: a.holder } : {}),
          }),
        )
    : [];

  const elsewhereAccounts = useMemo((): readonly SocialAccount[] => {
    if (!activeDraft) return [];
    return activeDraft.targets.flatMap((tg) => {
      const acc = accountOf(snap.platforms, tg);
      if (!acc) return [];
      const inCurrent = activeEntityAccounts.some((x) => x.platform === acc.platform && x.owner === acc.owner && x.id === acc.id);
      return inCurrent ? [] : [acc];
    });
  }, [activeDraft, activeEntityAccounts, snap.platforms]);

  const activeEntityName = useMemo(() => {
    if (scope === "all" || (scope === "" && module === "edit" && hasMultipleScopes)) return t("All Accounts");
    if (scope === "city") return cityName;
    if (scope.startsWith("entity:")) {
      return views.find((v) => v.scope === scope)?.entity.name ?? t("Entity");
    }
    return snap.me ? names.of(snap.me) : t("Personal");
  }, [cityName, names, scope, snap.me, t, views, module, hasMultipleScopes]);

  const eventChannels = useMemo(() => channels.filter((c) => c.kind === "event"), [channels]);
  const topicChannels = useMemo(() => channels.filter((c) => c.kind === "topic"), [channels]);

  const filteredMaterials = useMemo(() => {
    const base = sourcePool === "private" ? privateMaterials : archiveMaterials;
    const standaloneRecapDeckRefs = new Set<string>();
    for (const item of base) {
      if (!item.id.startsWith("arc:deck:") && item.article?.deckRef) {
        standaloneRecapDeckRefs.add(item.article.deckRef);
      }
    }
    const q = query.trim().toLowerCase();
    return base.filter((m) => {
      if (m.id.startsWith("arc:deck:") && m.article?.deckRef && standaloneRecapDeckRefs.has(m.article.deckRef)) {
        return false;
      }
      const wk = resolvedMaterialWorkKind(m);
      if (sourceCat === "replay" && wk !== "replay") return false;
      if (sourceCat === "deck" && !hasSlidePages(m)) return false;
      if (sourceCat === "recap" && wk !== "recap") return false;
      if (sourceCat === "article" && wk !== "article") return false;
      if (sourceCat === "video" && m.kind !== "video") return false;
      if (sourceCat === "audio" && m.kind !== "audio") return false;
      if (sourceCat === "image" && m.kind !== "image") return false;
      if (sourceCat === "text" && wk !== "text" && wk !== "transcript" && wk !== "link" && wk !== "file") return false;
      if (eventFilter && m.eventRef !== eventFilter && m.channelRef !== eventFilter) return false;
      if (topicFilter && !(m.topicRefs?.includes(topicFilter) || m.channelRef === topicFilter)) return false;
      if (!q) return true;
      if (m.title.toLowerCase().includes(q) || m.excerpt.toLowerCase().includes(q)) return true;
      if (m.fullText?.toLowerCase().includes(q)) return true;
      if (m.eventTitle?.toLowerCase().includes(q) || m.channelTitle?.toLowerCase().includes(q)) return true;
      if (m.topicTitles?.some((tp) => tp.toLowerCase().includes(q))) return true;
      if (m.inlineQuotes?.some((qt) => qt.text.toLowerCase().includes(q) || qt.speaker.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [archiveMaterials, eventFilter, privateMaterials, query, sourceCat, sourcePool, topicFilter]);

  const visiblePhotos = useMemo(() => filteredMaterials.filter((m) => m.kind === "image"), [filteredMaterials]);

  const usedRefs = useMemo(() => {
    const set = new Set<string>(activeDraft?.from ?? []);
    for (const s of activeDraft?.segments ?? []) {
      for (const m of s.media) if (m.fromRef) set.add(m.fromRef);
    }
    for (const b of activeDraft?.blocks ?? []) {
      if (b.media?.fromRef) set.add(b.media.fromRef);
    }
    return set;
  }, [activeDraft]);

  const [saveState, setSaveState] = useState<{ key: string; state: "pending" | "done" | "failed"; draft: PostDraft }>();
  const latestSave = useRef(0);
  const commitDraft = (next: PostDraft, undoLabel?: string): void => {
    if (undoLabel && activeDraft) {
      setUndoEntry({ label: undoLabel, prev: activeDraft });
    }
    const request = ++latestSave.current;
    const set = (state: "pending" | "done" | "failed") => {
      if (request === latestSave.current) setSaveState({ key: selectionKey, state, draft: next });
    };
    set("pending");
    void saveDraft(next)
      .then(() => set("done"))
      .catch((err: unknown) => {
        set("failed");
        toast(err instanceof Error ? err.message : String(err));
      });
  };

  useEffect(() => {
    if (!undoEntry || typeof window === "undefined") return;
    const timer = window.setTimeout(() => setUndoEntry(null), 3200);
    return () => window.clearTimeout(timer);
  }, [undoEntry]);

  const switchFormat = (nextFormat: DraftFormat): void => {
    if (!activeDraft || (isRecap && nextFormat !== "article") || (activeDraft.format ?? "short") === nextFormat) return;
    const now = snap.now || Date.now();
    if (nextFormat === "article") {
      const converted = threadSegmentsToArticle(activeDraft, now);
      commitDraft(
        {
          ...activeDraft,
          format: "article",
          title: converted.title,
          lead: converted.lead,
          blocks: converted.blocks,
        },
        t("Switched to Article"),
      );
      if (proofTab === "x") uiActions.setProofTab("x-article");
      return;
    }
    const segs = articleToThreadSegments(activeDraft, now);
    commitDraft(
      {
        ...activeDraft,
        format: "short",
        segments: segs,
      },
      t("Distilled into Thread"),
    );
    if (proofTab === "x-article" || proofTab === "substack") uiActions.setProofTab("x");
  };

  const creditAuthorForRef = (fromRef?: string): string | undefined => {
    if (!autoCredit || !fromRef) return undefined;
    const matched = archiveMaterials.find((m) => m.ref === fromRef);
    return (
      resolvedCreators(matched?.creator, snap)
        .map((p) => (p.name && !p.name.startsWith("did:") ? p.name : p.did ? (snap.openSeats?.[p.did] ?? names.of(p.did)) : ""))
        .filter(Boolean)
        .join(", ") || undefined
    );
  };

  const insertTextIntoDraft = (text: string, fromRef?: string): void => {
    if (!activeDraft) return;
    let clean = text.trim();
    if (!clean) return;
    const credit = creditAuthorForRef(fromRef);
    if (credit && !clean.includes(credit)) {
      clean = `${clean} (via ${credit})`;
    }
    const nextFrom = fromRef ? [...new Set([...(activeDraft.from ?? []), fromRef])] : activeDraft.from;
    if (activeDraft.format === "article") {
      if (articleEditorRef.current) {
        articleEditorRef.current.insertTextAtCursor(clean, fromRef);
        return;
      }
      const blocks = [...(activeDraft.blocks ?? [])];
      blocks.push({
        id: newKey((snap.now || Date.now()) + blocks.length + 1, "bp"),
        kind: "paragraph",
        text: clean,
      });
      commitDraft({ ...activeDraft, blocks, ...(nextFrom ? { from: nextFrom } : {}) }, t("Clipped to article"));
      return;
    }
    const segs = [...activeDraft.segments];
    const idx = Math.min(focusedIdx, Math.max(0, segs.length - 1));
    const cur = segs[idx];
    if (cur && cur.text.trim() === "") {
      segs[idx] = { ...cur, text: clean };
    } else if (cur && !measureXPost(`${cur.text}\n\n${clean}`).over) {
      segs[idx] = { ...cur, text: `${cur.text}\n\n${clean}` };
    } else {
      segs.push({ id: newKey((snap.now || Date.now()) + segs.length + 1, "seg"), text: clean, media: [] });
      setFocusedIdx(segs.length - 1);
    }
    commitDraft({ ...activeDraft, segments: segs, ...(nextFrom ? { from: nextFrom } : {}) }, t("Clipped to draft"));
  };

  const insertQuoteIntoDraft = (text: string, cite?: string, fromRef?: string): void => {
    if (!activeDraft) return;
    const clean = text.trim().replace(/^[「“"]+|[」”"]+$/g, "");
    if (!clean) return;
    const credit = creditAuthorForRef(fromRef);
    const fullCite = credit && (!cite || !cite.includes(credit)) ? (cite ? `${cite} · ${credit}` : credit) : cite;
    if (activeDraft.format === "article") {
      if (articleEditorRef.current) {
        articleEditorRef.current.insertQuoteAtCursor(clean, fullCite, fromRef);
        return;
      }
      const nextFrom = fromRef ? [...new Set([...(activeDraft.from ?? []), fromRef])] : activeDraft.from;
      const blocks = [...(activeDraft.blocks ?? [])];
      blocks.push({
        id: newKey((snap.now || Date.now()) + blocks.length + 1, "bq"),
        kind: "quote",
        text: clean,
        ...(fullCite ? { cite: fullCite } : {}),
      });
      commitDraft({ ...activeDraft, blocks, ...(nextFrom ? { from: nextFrom } : {}) }, t("Clipped to article"));
      return;
    }
    insertTextIntoDraft(fullCite ? `「${clean}」 — ${fullCite}` : `「${clean}」`, fromRef);
  };

  const insertMediaIntoDraft = (media: MediaAttachment, caption?: string): void => {
    if (!activeDraft) return;
    const nextFrom = media.fromRef ? [...new Set([...(activeDraft.from ?? []), media.fromRef])] : activeDraft.from;
    if (activeDraft.format === "article") {
      if (articleEditorRef.current) {
        uiActions.setMobilePane("write");
        articleEditorRef.current.insertMediaAtCursor(media, caption, media.fromRef);
        return;
      }
      const blocks = [...(activeDraft.blocks ?? [])];
      blocks.push({
        id: newKey((snap.now || Date.now()) + blocks.length + 1, "bi"),
        kind: "image",
        media,
        ...(caption ? { caption } : {}),
      });
      commitDraft({ ...activeDraft, blocks, ...(nextFrom ? { from: nextFrom } : {}) }, t("Inserted image"));
      return;
    }
    const segs = [...activeDraft.segments];
    const idx = Math.min(focusedIdx, Math.max(0, segs.length - 1));
    const cur = segs[idx] ?? { id: newKey(snap.now || Date.now(), "seg"), text: "", media: [] };
    segs[idx] = { ...cur, media: [...cur.media, media].slice(0, 10) };
    commitDraft({ ...activeDraft, segments: segs, ...(nextFrom ? { from: nextFrom } : {}) }, t("Attached media"));
  };

  const handleBatchMergeMaterials = async (items: readonly MaterialItem[]): Promise<void> => {
    if (!activeDraft || items.length === 0) return;
    const now = snap.now || Date.now();
    const fromSet = new Set<string>([...(activeDraft.from ?? []), ...items.map((m) => m.ref)]);
    if (activeDraft.format === "article") {
      const blocks = [...(activeDraft.blocks ?? [])];
      let nextTitle = activeDraft.title;
      let nextSubtitle = activeDraft.subtitle;
      let nextLead = activeDraft.lead;
      let seq = 1;
      for (const item of items) {
        if (isImportableArticleMaterial(item)) {
          const hydrated = await hydrateMaterialArticleBlocks({
            item,
            allMaterials,
            now: now + seq * 40,
            ...(loadDeckChapters ? { loadDeckChapters } : {}),
            ...(readMaterialFile ? { readMaterialFile } : {}),
            saveMedia: saveCroppedMedia,
          });
          seq += hydrated.blocks.length + 2;
          for (const r of hydrated.fromRefs) fromSet.add(r);
          if (!nextTitle?.trim() && items.length === 1) {
            nextTitle = hydrated.title;
            if (!nextSubtitle?.trim() && hydrated.subtitle) nextSubtitle = hydrated.subtitle;
            if (!nextLead?.trim() && hydrated.lead) nextLead = hydrated.lead;
          } else if (hydrated.title && blocks.at(-1)?.text !== hydrated.title) {
            blocks.push({
              id: newKey(now + seq++, "bh"),
              kind: "heading",
              level: 2,
              text: hydrated.title,
            });
          }
          for (const blk of hydrated.blocks) {
            blocks.push({
              ...blk,
              ...(blk.cover ? { cover: false } : {}),
              id: newKey(now + seq++, "bm"),
            });
          }
          continue;
        }
        const cid = item.cid ?? item.fileCid;
        if (!hasSlidePages(item) && item.workKind !== "replay" && (item.kind === "image" || item.kind === "video") && cid) {
          blocks.push({
            id: newKey(now + seq++, "bi"),
            kind: "image",
            media: {
              cid,
              mime: item.mime ?? item.fileMime ?? (item.kind === "video" ? "video/mp4" : "image/jpeg"),
              alt: item.title,
              origin: item.source === "private" ? "pod" : "archive",
              fromRef: item.ref,
            },
            caption: item.title,
          });
        } else {
          const quote = item.inlineQuotes?.[0];
          if (quote) {
            blocks.push({
              id: newKey(now + seq++, "bq"),
              kind: "quote",
              text: quote.text,
              cite: quote.speaker,
            });
          } else {
            const snippet = (item.url ? `${item.title}\n${item.url}` : item.fullText || item.excerpt || item.title).trim();
            if (snippet) {
              blocks.push({
                id: newKey(now + seq++, "bp"),
                kind: "paragraph",
                text: snippet,
              });
            }
          }
        }
      }
      const nextFrom = [...fromSet];
      commitDraft(
        {
          ...activeDraft,
          ...(nextTitle !== undefined ? { title: nextTitle } : {}),
          ...(nextSubtitle !== undefined ? { subtitle: nextSubtitle } : {}),
          ...(nextLead !== undefined ? { lead: nextLead } : {}),
          blocks,
          segments: isRecap ? [] : articleToThreadSegments({ ...activeDraft, blocks }, now + 50),
          from: nextFrom,
        },
        t("Merged {n} sources", { n: items.length }),
      );
      return;
    }

    const mergedLines: string[] = [];
    const mergedMedia: MediaAttachment[] = [];
    let seq = 1;
    for (const item of items) {
      if (isImportableArticleMaterial(item)) {
        const hydrated = await hydrateMaterialArticleBlocks({
          item,
          allMaterials,
          now: now + seq * 40,
          ...(loadDeckChapters ? { loadDeckChapters } : {}),
          ...(readMaterialFile ? { readMaterialFile } : {}),
          saveMedia: saveCroppedMedia,
        });
        seq += hydrated.blocks.length + 2;
        for (const r of hydrated.fromRefs) fromSet.add(r);
        const longPost = articleToLongPostText({
          title: hydrated.title,
          lead: hydrated.lead,
          blocks: hydrated.blocks,
          segments: [],
        });
        if (longPost.text.trim()) mergedLines.push(longPost.text.trim());
        mergedMedia.push(...longPost.media);
        continue;
      }
      const cid = item.cid ?? item.fileCid;
      if (item.workKind !== "replay" && !hasSlidePages(item) && (item.kind === "image" || item.kind === "video") && cid) {
        mergedMedia.push({
          cid,
          mime: item.mime ?? item.fileMime ?? (item.kind === "video" ? "video/mp4" : "image/jpeg"),
          alt: item.title,
          origin: item.source === "private" ? "pod" : "archive",
          fromRef: item.ref,
        });
      }
      const quote = item.inlineQuotes?.[0];
      const text = quote
        ? `「${quote.text}」 — ${quote.speaker}`
        : item.url
          ? `${item.title}\n${item.url}`
          : item.excerpt || item.fullText?.slice(0, 240) || item.title;
      if (text.trim()) mergedLines.push(text.trim());
    }
    const segs = [...activeDraft.segments];
    const idx = Math.min(focusedIdx, Math.max(0, segs.length - 1));
    const cur = segs[idx] ?? { id: newKey(now, "seg"), text: "", media: [] };
    const combinedText = [cur.text.trim(), ...mergedLines].filter(Boolean).join("\n\n");
    segs[idx] = {
      ...cur,
      text: combinedText,
      media: [...cur.media, ...mergedMedia].slice(0, 10),
    };
    commitDraft({ ...activeDraft, segments: segs, from: [...fromSet] }, t("Merged {n} sources", { n: items.length }));
  };

  const handleBatchSplitMaterials = async (items: readonly MaterialItem[]): Promise<void> => {
    if (items.length === 0) return;
    try {
      const id = await createDraftFromRefs(items.map((m) => m.ref));
      uiActions.setSelectedId(id);
      const recapItem = items.find((m) => m.workKind === "recap" || resolvedMaterialWorkKind(m) === "recap");
      const articleItem = recapItem ?? (items.length === 1 && items[0]?.publication ? items[0] : undefined);
      if (articleItem) {
        uiActions.setProofTab("x-article");
        toast(importedArticleMaterialToast(articleItem, t));
        return;
      }
      toast(t("Created thread from {n} sources.", { n: items.length }));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyDraftLink = async (draftId: string): Promise<void> => {
    const ok = await copyLink(`/post?draft=${encodeURIComponent(draftId)}`);
    toast(ok ? t("Copied draft link.") : t("Couldn’t copy."));
  };

  const handleDuplicateDraft = async (draftId: string): Promise<void> => {
    const copyId = await duplicateDraft(draftId);
    uiActions.setSelectedId(copyId);
    toast(t("Duplicated draft."));
  };

  const handleQuickAddMaterial = async (item: MaterialItem, preferredLang?: string): Promise<void> => {
    if (item.publication && !item.article) return handleBatchSplitMaterials([item]);
    if (isImportableArticleMaterial(item)) {
      if (createDraftFromDeck) {
        try {
          const targets = scopeTargets(scope, views, snap.platforms);
          const extracted = await extractDeckAssetsForDraft({
            item,
            allMaterials,
            format: "article",
            ...(preferredLang !== undefined ? { preferredLang } : {}),
            ...(loadDeckChapters ? { loadDeckChapters } : {}),
            ...(readMaterialFile ? { readMaterialFile } : {}),
            saveMedia: saveCroppedMedia,
          });
          const id = await createDraftFromDeck({
            itemId: item.id,
            format: "article",
            ...(preferredLang !== undefined ? { preferredLang, exactLang: true } : {}),
            ...(extracted.slides.length > 0 ? { slides: extracted.slides } : {}),
            ...(Object.keys(extracted.slideTexts).length > 0 ? { slideTexts: extracted.slideTexts } : {}),
            ...(targets ? { targets } : {}),
          });
          uiActions.setSelectedId(id);
          uiActions.setProofTab("x-article");
          setArticleDistributeOpen(true);
          toast(importedArticleMaterialToast(item, t));
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      setLoupeItem(item);
      return;
    }
    if (resolvedMaterialWorkKind(item) === "replay" || hasSlidePages(item)) {
      setLoupeItem(item);
      return;
    }
    if (item.kind === "image" || item.kind === "video") {
      const cid = item.cid ?? item.fileCid;
      if (cid) {
        insertMediaIntoDraft(
          {
            cid,
            mime: item.mime ?? item.fileMime ?? (item.kind === "video" ? "video/mp4" : "image/jpeg"),
            alt: item.title,
            origin: item.source === "private" ? "pod" : "archive",
            fromRef: item.ref,
            ...(item.posterCid ? { posterCid: item.posterCid, ...(item.posterMime ? { posterMime: item.posterMime } : {}) } : {}),
            ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
            ...(item.width !== undefined ? { width: item.width } : {}),
            ...(item.height !== undefined ? { height: item.height } : {}),
            ...(item.size !== undefined ? { size: item.size } : {}),
          },
          item.title,
        );
        if (item.excerpt && activeDraft && activeDraft.segments[0]?.text.trim() === "" && activeDraft.format !== "article") {
          insertTextIntoDraft(item.excerpt, item.ref);
        }
        return;
      }
    }
    if (item.kind === "audio") {
      const quotes = tapeQuotes[item.id] ?? (await loadTapeQuotes(item.id).catch(() => []));
      const top = quotes[0];
      insertTextIntoDraft(top ? `「${top.text}」 — ${top.speaker}` : item.excerpt || item.title, item.ref);
      return;
    }
    insertTextIntoDraft(item.url ? `${item.title}\n${item.url}` : item.fullText || item.excerpt || item.title, item.ref);
  };

  const handleConvertDeckFromLoupe = async (input: {
    readonly item: MaterialItem;
    readonly format: DraftFormat;
    readonly preferredLang?: string;
    readonly chapters: readonly DeckChapter[];
    readonly slides: readonly DeckSlideAttachment[];
    readonly slideTexts: Readonly<Record<number, string>>;
  }): Promise<void> => {
    if (!isImportableArticleMaterial(input.item)) {
      toast(t("Select a Recap or Article to import as an article draft."));
      return;
    }
    const itemIsRecap = input.item.workKind === "recap" || resolvedMaterialWorkKind(input.item) === "recap";
    const effectiveFormat: DraftFormat = itemIsRecap ? "article" : input.format;
    const targets = scopeTargets(scope, views, snap.platforms);
    if (createDraftFromDeck) {
      const id = await createDraftFromDeck({
        itemId: input.item.id,
        ...(input.preferredLang ? { preferredLang: input.preferredLang } : {}),
        format: effectiveFormat,
        slides: input.slides,
        slideTexts: input.slideTexts,
        ...(targets ? { targets } : {}),
      });
      uiActions.setSelectedId(id);
      uiActions.setProofTab(effectiveFormat === "article" ? "x-article" : "x");
      if (effectiveFormat === "article") setArticleDistributeOpen(true);
      toast(effectiveFormat === "article" ? importedArticleMaterialToast(input.item, t) : t("Distilled into Thread"));
      return;
    }
    if (!activeDraft) return;
    const now = snap.now || Date.now();
    const hydrated = await hydrateMaterialArticleBlocks({
      item: input.item,
      allMaterials,
      now,
      ...(input.preferredLang ? { preferredLang: input.preferredLang } : {}),
      ...(loadDeckChapters ? { loadDeckChapters } : {}),
      ...(readMaterialFile ? { readMaterialFile } : {}),
      saveMedia: saveCroppedMedia,
    });
    const event = materialEvent(input.item);
    if (effectiveFormat === "article") {
      commitDraft(
        {
          ...activeDraft,
          ...hydrated.credits,
          workKind: hydrated.workKind,
          ...(hydrated.lang ? { lang: hydrated.lang, editionSource: input.item.ref } : {}),
          format: "article",
          title: hydrated.title,
          subtitle: hydrated.subtitle ?? "",
          lead: hydrated.lead,
          blocks: hydrated.blocks,
          segments: hydrated.workKind === "recap" ? [] : articleToThreadSegments({ ...hydrated, segments: [] }, now + 50),
          ...(event && !activeDraft.event ? { event } : {}),
          from: [...new Set([...(activeDraft.from ?? []), ...hydrated.fromRefs])],
        },
        importedArticleMaterialToast(input.item, t),
      );
      uiActions.setProofTab("x-article");
      setArticleDistributeOpen(true);
    } else {
      const segs = articleToThreadSegments({ ...hydrated, segments: [] }, now);
      commitDraft(
        {
          ...activeDraft,
          format: "short",
          segments: segs,
          ...(event && !activeDraft.event ? { event } : {}),
          from: [...new Set([...(activeDraft.from ?? []), ...hydrated.fromRefs])],
        },
        t("Distilled into Thread"),
      );
      uiActions.setProofTab("x");
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = e.target.files ? [...e.target.files] : [];
    e.target.value = "";
    for (const file of files) {
      try {
        const uploaded = await attachFile(file);
        insertMediaIntoDraft(uploaded);
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const resolveKnownMediaUrl = (cid: string, mime: string): string | undefined => mediaUrlsRef.current.get(`${cid}|${mime}`);

  const handlePublish = async (targetDraft = activeDraft): Promise<void> => {
    if (!targetDraft || busy || closed) return;
    if (targetDraft.segments.some((s) => s.media.some((m) => m.mime.startsWith("audio/")))) {
      toast(t("Draft Only"));
      return;
    }
    if (targetDraft.targets.length === 0) {
      openAccounts();
      toast(t("Choose at least one destination."));
      return;
    }
    if (targetDraft.format !== "article" && targetDraft.targets.some((tg) => tg.platform === "x")) {
      const targetXTexts = buildXSegmentTexts(targetDraft.segments, targetDraft.xNumbered);
      if (targetXTexts.some((tx) => measureXPost(tx).over)) {
        toast(t("A post is over X’s character limit. Shorten it or split into a thread."));
        return;
      }
    }
    const targetVideoIssues = validateDraftVideo(
      targetDraft,
      targetDraft.targets.map((tg) => tg.platform),
      t,
    );
    if (targetVideoIssues.length > 0) {
      toast(targetVideoIssues[0]!.message);
      return;
    }
    setBusy(true);
    try {
      const res = await publishNow(targetDraft, cityName, resolveKnownMediaUrl);
      setSentResults(res.results);
      if (res.errors.length === 0 && res.sentCount > 0) {
        toast(t("Published to {n} destination(s).", { n: res.sentCount }));
      } else if (res.errors[0]) {
        toast(res.errors[0]);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleScheduleAt = async (runAt: number, targetDraft = activeDraft): Promise<void> => {
    if (targetDraft?.segments.some((s) => s.media.some((m) => m.mime.startsWith("audio/")))) {
      toast(t("Draft Only"));
      return;
    }
    if (!targetDraft || busy) return;
    setBusy(true);
    try {
      const res = await scheduleAt(targetDraft, runAt, cityName, resolveKnownMediaUrl);
      setSchedSheetOpen(false);
      if (res.errors.length === 0) {
        toast(t("Scheduled."));
      } else if (res.errors[0]) {
        toast(res.errors[0]);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyDraftMediaImage = async (media: MediaAttachment, copyKey: string, urlHint?: string): Promise<void> => {
    const knownUrl = urlHint ?? resolveKnownMediaUrl(media.cid, media.mime);
    const ok = await copyImageSourceToClipboard({
      ...(readMaterialFile ? { readBytes: () => readMaterialFile(media.cid) } : {}),
      mime: media.mime,
      ...(knownUrl ? { imageUrl: knownUrl } : {}),
    });
    if (ok) {
      flashCopied(copyKey);
      toast(t("Copied image — press ⌘V to paste."));
    } else {
      toast(t("Couldn’t copy image."));
    }
  };

  const handlePolishArticle = async (): Promise<void> => {
    if (!activeDraft || activeDraft.format !== "article" || polishingArticle) return;
    if (!draftHasArticleContent(activeDraft)) return;
    const blocks = activeDraft.blocks ?? [];
    setPolishingArticle(true);
    try {
      if (polishArticle) {
        await polishArticle(activeDraft.id);
        toast(t("Polished article."));
        return;
      }
      const nextBlocks: ArticleBlock[] = [];
      let seq = 1;
      const now = snap.now || Date.now();
      for (let i = 0; i < blocks.length; i++) {
        const blk = blocks[i]!;
        if (blk.kind !== "paragraph" || !(blk.text ?? "").trim()) {
          nextBlocks.push(blk);
          continue;
        }
        const rewritten = (await polishSegment(blk.text!, "article")).trim();
        if (!rewritten) {
          nextBlocks.push(blk);
          continue;
        }
        const headingMatch = /^#{1,3}\s+([^\n]+)\n+([\s\S]+)$/.exec(rewritten);
        const prevKind = nextBlocks.at(-1)?.kind;
        if (headingMatch?.[1] && headingMatch[2] && prevKind !== "heading") {
          nextBlocks.push({
            id: newKey(now + seq++, "bh"),
            kind: "heading",
            text: headingMatch[1].trim(),
            ...(blk.slide ? { slide: blk.slide } : {}),
            ...(blk.timeLabel ? { timeLabel: blk.timeLabel } : {}),
          });
          nextBlocks.push({ ...blk, text: headingMatch[2].trim() });
        } else {
          nextBlocks.push({ ...blk, text: rewritten.replace(/^#{1,3}\s+/, "").trim() });
        }
      }
      commitDraft(
        {
          ...activeDraft,
          blocks: nextBlocks,
          segments: isRecap ? [] : articleToThreadSegments({ ...activeDraft, blocks: nextBlocks }, now + 200),
        },
        t("Polished article"),
      );
      toast(t("Polished article."));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setPolishingArticle(false);
    }
  };

  const handleCopyXArticlesBody = async (): Promise<void> => {
    if (!activeDraft) return;
    const rich = articleToRichHtml(activeDraft, undefined, { mode: "x-articles" });
    const ok = await copyRichClipboard({ html: rich.html, plainText: rich.plainText });
    if (ok) {
      flashCopied("x-body");
      toast(t("Copied article body."));
    } else {
      toast(t("Couldn’t copy."));
    }
  };

  const handlePushToXDrafts = async (): Promise<void> => {
    if (!activeDraft || !pushXArticleDraft || pushingXDraft) return;
    const selected = activeDraft.targets.filter((target) => target.platform === "x");
    const chosenTarget = selected.length === 1 ? selected[0] : undefined;
    const account = chosenTarget && accountOf(snap.platforms, chosenTarget);
    if (!chosenTarget?.account || !account || account.broken) {
      openAccounts();
      toast(t("Choose one X account."));
      return;
    }
    setPushingXDraft(true);
    try {
      const res = await pushXArticleDraft(activeDraft.id, chosenTarget);
      flashCopied("x-api-draft");
      toast(
        res.handle ? t("Sent to @{handle}’s X Drafts.", { handle: res.handle.replace(/^@/, "") }) : t("Sent article & images to X Drafts."),
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setPushingXDraft(false);
    }
  };

  const handleCopyXTitle = async (): Promise<void> => {
    if (!activeDraft) return;
    const cleanTitle = (activeDraft.title ?? "").trim();
    if (!cleanTitle) return;
    const ok = await copyText(cleanTitle);
    if (ok) {
      flashCopied("x-title");
      toast(t("Copied title."));
    } else {
      toast(t("Couldn’t copy."));
    }
  };

  const handleCopyXPostText = async (): Promise<void> => {
    if (!activeDraft) return;
    const plain =
      activeDraft.format === "article"
        ? articleToLongPostText(activeDraft).text
        : buildXSegmentTexts(activeDraft.segments, activeDraft.xNumbered).join("\n\n");
    const ok = await copyText(plain);
    if (ok) {
      flashCopied("x-post");
      toast(t("Copied post text."));
    } else {
      toast(t("Couldn’t copy."));
    }
  };

  const handleCopySubstackRich = async (): Promise<void> => {
    if (!activeDraft) return;
    const draftSnap = activeDraft;
    const baseOrigin = typeof window !== "undefined" && window.location?.origin ? window.location.origin : `https://${cityName}`;
    const exportPromise = (stageDraftMedia ? stageDraftMedia(draftSnap.id).catch(() => ({})) : Promise.resolve({})).then(
      (stagedUrls: Readonly<Record<string, string>>) =>
        articleToRichHtml(draftSnap, (m) => {
          const rel = stagedUrls[m.cid];
          if (rel) return `${baseOrigin}${rel}`;
          return resolveKnownMediaUrl(m.cid, m.mime);
        }),
    );
    const ok = await copyRichClipboard({
      html: exportPromise.then((r) => r.html),
      plainText: exportPromise.then((r) => r.plainText),
    });
    if (ok) {
      flashCopied("substack-html");
      toast(t("Copied rich text."));
    } else {
      toast(t("Couldn’t copy."));
    }
  };

  const handleRecordManualReceipt = async (e: FormEvent, platform: SocialPlatform): Promise<void> => {
    e.preventDefault();
    if (!activeDraft || !recordManualPublish || !manualReceiptUrl.trim()) return;
    try {
      const acc = activeEntityAccounts.find((a) => a.platform === platform);
      await recordManualPublish({
        draftId: activeDraft.id,
        platform,
        url: manualReceiptUrl.trim(),
        ...(acc?.handle ? { handle: acc.handle } : {}),
        ...(acc?.owner ? { owner: acc.owner } : {}),
      });
      setManualReceiptUrl("");
      toast(t("Recorded in History."));
      uiActions.setModule("history");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  };

  const openCropForDraftMedia = (
    segIdx: number,
    mediaIdx: number,
    attachment: MediaAttachment,
    defaultPlatform: "all" | SocialPlatform,
  ): void => {
    const src = sourceMediaOf(attachment);
    const fallbackPl: SocialPlatform = defaultPlatform === "all" ? "x" : defaultPlatform;
    setCropTarget({
      kind: "draft",
      segIdx,
      mediaIdx,
      attachment,
      request: {
        id: `${segIdx}-${mediaIdx}-${attachment.cid}`,
        sourceCid: src.cid,
        sourceMime: src.mime,
        currentCid: attachment.cid,
        currentMime: attachment.mime,
        ...(attachment.alt ? { alt: attachment.alt } : {}),
        ...(attachment.origin ? { origin: attachment.origin } : {}),
        ...(attachment.fromRef ? { fromRef: attachment.fromRef } : {}),
        ...(defaultPlatform !== "all" ? { initialPlatform: defaultPlatform } : {}),
        fallbackPlatform: fallbackPl,
        hasGlobalCrop: Boolean(attachment.originalCid && attachment.originalCid !== attachment.cid),
        hasPlatformCrop: (pl) => Boolean(attachment.variants?.[pl]),
      },
    });
  };

  const handleRestoreCrop = async (scopeChoice: CropApplyScope, platform: SocialPlatform): Promise<void> => {
    if (!cropTarget || !activeDraft || cropTarget.kind === "material") return;
    const restoreAttachment = (m: MediaAttachment): MediaAttachment => {
      if (scopeChoice === "all") {
        const orig = sourceMediaOf(m);
        const { variants: _, originalCid: __, originalMime: ___, ...rest } = m;
        return { ...rest, cid: orig.cid, mime: orig.mime };
      }
      const nextVariants = { ...(m.variants ?? {}) };
      delete nextVariants[platform];
      const { variants: _, ...rest } = m;
      return Object.keys(nextVariants).length > 0 ? { ...rest, variants: nextVariants } : rest;
    };
    if (cropTarget.kind === "draft") {
      const nextSegs = activeDraft.segments.map((s, si) =>
        si !== cropTarget.segIdx
          ? s
          : {
              ...s,
              media: s.media.map((m, mi) => (mi === cropTarget.mediaIdx ? restoreAttachment(m) : m)),
            },
      );
      await saveDraft({ ...activeDraft, segments: nextSegs });
    } else {
      const nextBlocks = (activeDraft.blocks ?? []).map((b) =>
        b.id !== cropTarget.blockId || !b.media ? b : { ...b, media: restoreAttachment(b.media) },
      );
      await saveDraft({ ...activeDraft, blocks: nextBlocks });
    }
    toast(t("Restored original image for {name}", { name: PLATFORM_NAMES[platform] }));
    setCropTarget(null);
  };

  const handleConfirmCrop = async (res: CropResult): Promise<void> => {
    if (!cropTarget || !activeDraft) return;
    if (cropTarget.kind === "material") {
      const item = cropTarget.item;
      const origCid = item.cid ?? item.fileCid ?? "";
      const origMime = item.mime ?? item.fileMime ?? "image/jpeg";
      const saved = await saveCroppedMedia(res.bytes, res.mime, item.title, {
        origin: item.source === "private" ? "pod" : "archive",
        fromRef: item.ref,
      });
      const attached: MediaAttachment = {
        ...saved,
        ...(origCid ? { originalCid: origCid, originalMime: origMime } : {}),
      };
      insertMediaIntoDraft(attached, item.title);
      toast(t("Cropped and applied to all platforms"));
      setCropTarget(null);
      return;
    }

    const baseAtt = cropTarget.attachment;
    const orig = sourceMediaOf(baseAtt);
    const saved = await saveCroppedMedia(res.bytes, res.mime, baseAtt.alt, {
      ...(baseAtt.origin ? { origin: baseAtt.origin } : {}),
      ...(baseAtt.fromRef ? { fromRef: baseAtt.fromRef } : {}),
    });

    const applyToAttachment = (m: MediaAttachment, scopeChoice: CropApplyScope, pl: SocialPlatform): MediaAttachment => {
      if (scopeChoice === "all") {
        return {
          ...m,
          cid: saved.cid,
          mime: saved.mime,
          originalCid: orig.cid,
          originalMime: orig.mime,
        };
      }
      return {
        ...m,
        originalCid: orig.cid,
        originalMime: orig.mime,
        variants: {
          ...(m.variants ?? {}),
          [pl]: { cid: saved.cid, mime: saved.mime },
        },
      };
    };

    if (cropTarget.kind === "draft") {
      const nextSegs = activeDraft.segments.map((s, si) =>
        si !== cropTarget.segIdx
          ? s
          : {
              ...s,
              media: s.media.map((m, mi) => (mi === cropTarget.mediaIdx ? applyToAttachment(m, res.scope, res.platform) : m)),
            },
      );
      await saveDraft({ ...activeDraft, segments: nextSegs });
    } else {
      const nextBlocks = (activeDraft.blocks ?? []).map((b) =>
        b.id !== cropTarget.blockId || !b.media ? b : { ...b, media: applyToAttachment(b.media, res.scope, res.platform) },
      );
      await saveDraft({ ...activeDraft, blocks: nextBlocks });
    }

    toast(
      res.scope === "all"
        ? t("Cropped and applied to all platforms")
        : t("Cropped and updated {name} preview", { name: PLATFORM_NAMES[res.platform] }),
    );
    setCropTarget(null);
  };

  const pending = saveState?.key === selectionKey ? saveState : undefined;
  const chooseDraft = (id: string, routeMeta?: { readonly workRef?: string; readonly lang?: string }) => {
    if (shelf) setOriginPage(module);
    setReturnExternal(false);
    setDetailsOpen(false);
    setArticleDistributeOpen(false);
    setArticleSidebarOpen(false);
    setFocusedRefItem(null);
    setUndoEntry(null);
    uiActions.setSelectedId(id);
    uiActions.setMobilePane("write");
    uiActions.setModule("edit");
    if (routeMeta?.workRef) {
      handledDraftParamRef.current = JSON.stringify([move, "work", routeMeta.workRef, routeMeta.lang ?? ""]);
      syncWorkRoute({ workRef: routeMeta.workRef, ...(routeMeta.lang ? { lang: routeMeta.lang } : {}) });
    } else {
      handledDraftParamRef.current = JSON.stringify([move, id]);
      syncWorkRoute({ draftId: id });
    }
  };
  const materializeEntryDraft = async (entry: ContentEntry): Promise<PostDraft | undefined> => {
    if (entry.draft) return entry.draft;
    if (closed || !entry.source) return undefined;
    const source = entry.source;
    const targets = scopeTargets(scope, views, snap.platforms);
    const event = materialEvent(source);
    const now = snap.now || Date.now();
    if (entry.kind === "article" || entry.kind === "recap") {
      if (!createDraftFromDeck) throw new Error(t("Couldn’t open this item."));
      const id = await createDraftFromDeck({
        itemId: source.id,
        format: "article",
        ...(entry.lang !== "und" ? { preferredLang: entry.lang, exactLang: true } : {}),
        ...(targets ? { targets } : {}),
      });
      return {
        id,
        workKind: entry.kind,
        format: "article",
        ...(entry.lang !== "und" ? { lang: entry.lang, editionSource: source.ref } : {}),
        title: entry.title,
        lead: entry.excerpt,
        blocks: entry.excerpt ? [{ id: newKey(now, "bp"), kind: "paragraph", text: entry.excerpt }] : [],
        segments: [],
        targets: targets ?? [],
        channel: "",
        insDark: false,
        insTheme: "paper",
        insCover: true,
        insFrame: "matte",
        xNumbered: false,
        caption: "",
        tag: "",
        pinned: false,
        updatedAt: now,
        ...(event ? { event } : {}),
        from: [source.ref],
      };
    }
    if (entry.kind === "video") {
      if (!source.cid || !source.mime?.startsWith("video/")) throw new Error(t("Couldn’t open this item."));
      const media: MediaAttachment = {
        cid: source.cid,
        mime: source.mime,
        fromRef: source.ref,
        origin: source.source === "private" ? "pod" : "archive",
        ...(source.posterCid ? { posterCid: source.posterCid } : {}),
        ...(source.posterMime ? { posterMime: source.posterMime } : {}),
        ...(source.durationMs ? { durationMs: source.durationMs } : {}),
      };
      const id = await createDraft(source.title, undefined, targets, { from: [source.ref], ...(event ? { event } : {}) }, media, "short");
      return {
        id,
        format: "short",
        title: entry.title,
        segments: [{ id: newKey(now, "seg"), text: source.title, media: [media] }],
        targets: targets ?? [],
        channel: "",
        insDark: false,
        insTheme: "paper",
        insCover: true,
        insFrame: "matte",
        xNumbered: false,
        caption: "",
        tag: "",
        pinned: false,
        updatedAt: now,
        ...(event ? { event } : {}),
        from: [source.ref],
      };
    }
    const id = await createDraftFromRefs([source.ref], event);
    return {
      id,
      format: "short",
      title: entry.title,
      segments: [{ id: newKey(now, "seg"), text: entry.title, media: [] }],
      targets: targets ?? [],
      channel: "",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: false,
      caption: "",
      tag: "",
      pinned: false,
      updatedAt: now,
      ...(event ? { event } : {}),
      from: [source.ref],
    };
  };
  const openShelfItem = async (entry: ContentEntry) => {
    const draft = await materializeEntryDraft(entry);
    if (!draft) return;
    const workRef = entry.source?.ref ?? draft.editionSource;
    const workLang = entry.lang !== "und" ? entry.lang : draft.lang;
    chooseDraft(draft.id, { ...(workRef ? { workRef } : {}), ...(workLang ? { lang: workLang } : {}) });
  };
  openShelfItemRef.current = openShelfItem;
  const handleQueueBatch = async (entries: readonly ContentEntry[], opts?: { readonly eventId?: string }): Promise<void> => {
    if (entries.length === 0) return;
    if (!hasZuPost) {
      openAccounts();
      return;
    }
    const resolved: PostDraft[] = [];
    for (const entry of entries) {
      const draft = await materializeEntryDraft(entry);
      if (draft) resolved.push(draft);
    }
    if (resolved.length === 0) return;
    queueDraftsInZuPost(resolved, [...snap.drafts, ...resolved], {
      autoQueue: true,
      ...(opts?.eventId ? { eventId: opts.eventId } : {}),
    });
    toast(t("Queued {n} in ZuPost.", { n: resolved.length }));
  };
  const handleComposeFromMedia = async (items: readonly MaterialItem[], format: "short" | "article"): Promise<void> => {
    if (closed || items.length === 0) return;
    const refs = [...new Set(items.map((m) => m.ref).filter(Boolean))];
    const event = items.map((m) => materialEvent(m)).find(Boolean);
    const attachments = items.map(resolveMediaTileAttachment).filter((m): m is MediaAttachment => Boolean(m));
    const targets = scopeTargets(scope, views, snap.platforms) ?? [];
    const relations: PostRelations = { from: refs, ...(event ? { event } : {}) };
    const id = await createDraft("", undefined, targets, relations, attachments[0], format);
    if (attachments.length > 1 || format === "article") {
      const now = snap.now || Date.now();
      const blocks: ArticleBlock[] =
        format === "article"
          ? attachments.map((media, idx) => ({
              id: newKey(now + idx, "bi"),
              kind: "image",
              media,
              ...(media.alt ? { caption: media.alt } : {}),
              ...(idx === 0 ? { cover: true } : {}),
            }))
          : [];
      const segments: ThreadSegment[] = format === "short" ? [{ id: newKey(now, "seg"), text: "", media: attachments.slice(0, 10) }] : [];
      await saveDraft({
        id,
        format,
        ...(format === "article" ? { title: "", lead: "", blocks } : {}),
        segments,
        targets,
        channel: "",
        insDark: false,
        insTheme: "paper",
        insCover: true,
        insFrame: "matte",
        xNumbered: false,
        caption: "",
        tag: "",
        pinned: false,
        updatedAt: now,
        ...(event ? { event } : {}),
        from: refs,
      });
    }
    chooseDraft(id);
  };
  const plainBar = <PageBar title={appTitle} picture={null} back={{ label: backFrom === "/" ? t("Home") : t("Back"), go: goBack }} />;
  const cityBar =
    props.renderFactorySlot(
      "city.bar",
      {
        title: appTitle,
        picture: POST_PICTURE,
        ...(backFrom === "/" ? {} : { goBack }),
      },
      { fallback: plainBar },
    ) ?? plainBar;
  const appSwitcher =
    shelf && backFrom === "/"
      ? props.renderFactorySlot("city.switcher", { title: appTitle, picture: POST_PICTURE, named: false }, { fallback: plainBar })
      : undefined;
  const cityStatus = props.renderFactorySlot("city.status", {});
  const cityLine = props.renderFactorySlot("city.line", {});

  const videoIssues = useMemo(
    () =>
      activeDraft
        ? validateDraftVideo(
            activeDraft,
            activeDraft.targets.map((tg) => tg.platform),
            t,
          )
        : [],
    [activeDraft, t],
  );

  const xSegmentTexts = useMemo(() => (activeDraft ? buildXSegmentTexts(activeDraft.segments, activeDraft.xNumbered) : []), [activeDraft]);
  const proofHandle = useMemo(() => {
    const pl: SocialPlatform =
      proofTab === "ins"
        ? "ins"
        : proofTab === "bsky"
          ? "bsky"
          : proofTab === "threads"
            ? "threads"
            : proofTab === "farcaster"
              ? "farcaster"
              : proofTab === "fb"
                ? "fb"
                : "x";
    const found = activeEntityAccounts.find((a) => a.platform === pl) ?? snap.platforms.find((p) => p.platform === pl)?.accounts[0];
    return found?.handle ? `@${found.handle.replace(/^@/, "")}` : `@${activeEntityName.toLowerCase().replace(/\s+/g, "_")}`;
  }, [activeEntityAccounts, activeEntityName, proofTab, snap.platforms]);

  const apiTargetAccounts = activeDraft
    ? activeEntityAccounts.filter(
        (a) => !a.broken && activeDraft.targets.some((tg) => sameTarget(snap.platforms, tg, { ...a, account: a.id })),
      )
    : [];
  const canSchedule = Boolean(!closed && activeDraft && !audioDraft && !isRecap && !isArticle && apiTargetAccounts.length > 0);
  const canPublishApiShort = canSchedule;
  const confirmTargetHandles = publishConfirmDraft
    ? publishConfirmDraft.targets
        .map((tg) => {
          const acc = accountOf(snap.platforms, tg);
          return acc ? `@${acc.handle.replace(/^@/, "")}` : PLATFORM_NAMES[tg.platform];
        })
        .join(", ")
    : "";
  const selectedNote = openNote ? scopedNotes.find((n) => n.key === openNote.key && n.by === openNote.by) : undefined;
  const connectedAccountCount =
    snap.platforms.reduce((sum, pl) => sum + pl.accounts.length, 0) + extensionState.channels.filter((ch) => ch.source !== "city").length;

  const workspace = shelf ? null : module === "accounts" ? (
    <AccountsPage
      backLabel={
        accountsBack === "edit" && activeDraft
          ? t("Back")
          : originPage === "calendar"
            ? t("Calendar")
            : originPage === "history"
              ? t("Publishing History")
              : t("Content")
      }
      installed={hasZuPost}
      extensionState={extensionState}
      platforms={snap.platforms}
      entityViews={views}
      grants={grants}
      scope={scope}
      cityName={cityName}
      canManageCity={canManageCity}
      me={snap.me}
      {...(snap.residents ? { residents: snap.residents } : {})}
      {...(snap.holders ? { holders: snap.holders } : {})}
      nameOf={(did) => names.of(did)}
      t={t}
      onBack={() => {
        uiActions.setModule(accountsBack === "edit" && activeDraft ? "edit" : originPage);
        if (canSyncAccountsRoute && (props.sub ?? "").trim() === "accounts") {
          go(backFrom === "/" ? "/post" : withFrom("/post", backFrom), { replace: true });
        }
      }}
      onSelectScope={(s) => uiActions.setScope(s)}
      onOpenZuPost={() => {
        void openZuPostSidePanel();
      }}
      onOpenZuPostChannels={(channel) => {
        void openZuPostChannels(channel);
      }}
      onToast={toast}
      onStartOAuth={async (pl, owner) => {
        const res = await startPlatformAuth(pl, owner);
        if (res.url) openExternal(res.url);
      }}
      onConnectPassword={connectPlatform}
      onDisconnect={disconnectPlatform}
      onToggleTeamShare={setAccountGrant}
      onRevokeGrant={({ platform, owner, account }) => revokeAccountGrant({ platform, owner, id: account })}
      onGoEmbassy={(to) => go(to)}
    />
  ) : (
    <>
      <div className="ps-writing-head">
        <button
          type="button"
          className="ps-ghost-btn"
          disabled={!!pending && pending.state !== "done"}
          onClick={() => {
            setUndoEntry(null);
            setEditionSheet(undefined);
            if (returnExternal && backFrom !== "/") {
              setReturnExternal(false);
              goBack();
              return;
            }
            uiActions.setModule(originPage);
            syncPostRoute(shelfPathOf(originPage), true);
          }}
        >
          <ChevronLeft size={17} />
          {returnExternal && backFrom !== "/"
            ? t("Back")
            : originPage === "calendar"
              ? t("Calendar")
              : originPage === "history"
                ? t("Publishing History")
                : t("Content")}
        </button>
        <span aria-live="polite" className={snap.me === null ? "ps-session-status" : undefined}>
          {pending?.state === "pending"
            ? t("Saving…")
            : pending?.state === "failed"
              ? t("Couldn’t save")
              : snap.me === null
                ? t("Temporary draft. Refreshing clears it.")
                : pending
                  ? t("Saved")
                  : activeEntityName}
        </span>
        {pending?.state === "failed" ? (
          <button className="ps-ghost-btn" type="button" onClick={() => commitDraft(pending.draft)}>
            {t("Retry")}
          </button>
        ) : null}
        {!closed ? (
          <button
            type="button"
            className="ps-primary-cta"
            disabled={
              !activeDraft ||
              audioDraft ||
              busy ||
              (!!pending && pending.state !== "done") ||
              (isArticle ? !draftHasArticleContent(activeDraft) : !activeDraft.segments.some((s) => s.text.trim() || s.media.length))
            }
            onClick={() => setPublishSheetOpen(true)}
          >
            {audioDraft ? t("Draft Only") : busy ? t("Sending…") : t("Publish")}
          </button>
        ) : null}
      </div>

      {isArticle && mobilePane === "write" ? null : (
        <div className="ps-mob-subnav">
          <button
            type="button"
            className={`ps-mob-subbtn${mobilePane === "sources" ? " on" : ""}`}
            onClick={() => uiActions.setMobilePane("sources")}
          >
            {t("Sources")}
          </button>
          <button
            type="button"
            className={`ps-mob-subbtn${mobilePane === "write" ? " on" : ""}`}
            onClick={() => uiActions.setMobilePane("write")}
          >
            {t("Studio")}
          </button>
          <button
            type="button"
            className={`ps-mob-subbtn${mobilePane === "preview" ? " on" : ""}`}
            onClick={() => uiActions.setMobilePane("preview")}
          >
            {t("Proof")}
          </button>
        </div>
      )}

      <div
        className={`ps-studio-layout${isArticle ? " is-article" : ""}${isArticle && articleSidebarOpen ? " has-side" : ""}${isArticle && articleDistributeOpen ? " has-dist" : ""}`}
        data-mpane={mobilePane}
      >
        {isArticle ? (
          articleSidebarOpen || mobilePane === "sources" ? (
            <ArticleSideArchive
              shelfPane={shelfPane}
              sourceCat={sourceCat}
              sourcePool={sourcePool}
              query={query}
              eventFilter={eventFilter}
              topicFilter={topicFilter}
              eventChannels={eventChannels}
              topicChannels={topicChannels}
              totalMaterialsCount={allMaterials.length}
              allMaterials={allMaterials}
              filteredMaterials={filteredMaterials}
              unscheduledDrafts={unscheduledDrafts}
              activeDraftId={activeDraft?.id ?? ""}
              {...(activeDraft ? { activeLang: draftLanguage(activeDraft) } : {})}
              articlePreviews={previews}
              usedRefs={usedRefs}
              tapeQuotes={tapeQuotes}
              focusedItem={focusedRefItem}
              autoCredit={autoCredit}
              t={t}
              useFile={useFile}
              onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
              onCloseSidebar={() => {
                setArticleSidebarOpen(false);
                uiActions.setMobilePane("write");
                setFocusedRefItem(null);
              }}
              onSetShelfPane={(p) => uiActions.setShelfPane(p)}
              onSetQuery={(q) => uiActions.setQuery(q)}
              onSetSourceCat={(c) => uiActions.setSourceCat(c)}
              onSetSourcePool={(p) => uiActions.setSourcePool(p)}
              onSetEventFilter={(ev) => uiActions.setEventFilter(ev)}
              onSetTopicFilter={(tp) => uiActions.setTopicFilter(tp)}
              onToggleAutoCredit={(next) => void updateMaterialPrefs({ autoCredit: next })}
              onSelectDraft={(id) => uiActions.setSelectedId(id)}
              onNewDraft={() => {
                void createDraft("", undefined, scopeTargets(scope, views, snap.platforms)).then((id) => {
                  uiActions.setSelectedId(id);
                  uiActions.setShelfPane("drafts");
                });
              }}
              onDeleteDraft={(id) => void deleteDraft(id)}
              onTogglePinDraft={(id) => void togglePinDraft(id)}
              onDuplicateDraft={(id) => void handleDuplicateDraft(id)}
              onCopyDraftLink={(id) => void handleCopyDraftLink(id)}
              onTriggerUpload={() => fileInputRef.current?.click()}
              onFocusItem={setFocusedRefItem}
              onOpenLoupe={(mat) => setLoupeItem(mat)}
              onQuickInsertItem={(mat, preferredLang) => void handleQuickAddMaterial(mat, preferredLang)}
              onBatchMergeItems={(items) => void handleBatchMergeMaterials(items)}
              onBatchSplitItems={(items) => void handleBatchSplitMaterials(items)}
              onInsertText={insertTextIntoDraft}
              onInsertQuote={insertQuoteIntoDraft}
              onInsertMedia={insertMediaIntoDraft}
              onOpenCropMaterial={(mat) => {
                const cid = mat.cid ?? mat.fileCid;
                if (!cid) return;
                setCropTarget({
                  kind: "material",
                  item: mat,
                  request: {
                    id: `mat-${mat.id}`,
                    sourceCid: cid,
                    sourceMime: mat.mime ?? mat.fileMime ?? "image/jpeg",
                    currentCid: cid,
                    currentMime: mat.mime ?? mat.fileMime ?? "image/jpeg",
                    alt: mat.title,
                    origin: mat.source === "private" ? "pod" : "archive",
                    fromRef: mat.ref,
                    fallbackPlatform: "x",
                    hasGlobalCrop: false,
                    hasPlatformCrop: () => false,
                  },
                });
              }}
              onMakeQuoteCard={async (q, mat) => {
                const card = await makeWaveCard({
                  quote: q.text,
                  speaker: q.speaker,
                  timeLabel: q.timeLabel,
                  title: mat.title,
                  footer: cityName,
                  theme: activeDraft?.insTheme ?? "paper",
                  ...(mat.tapeWave ? { wave: mat.tapeWave } : {}),
                  fromRef: mat.ref,
                });
                insertMediaIntoDraft(card, q.text.slice(0, 60));
                toast(t("Inserted watermark-free quote card."));
              }}
              onLoadQuotes={loadTapeQuotes}
              {...(loadDeckChapters ? { onLoadDeckChapters: loadDeckChapters } : {})}
              {...(readMaterialFile ? { onReadMaterialFile: readMaterialFile } : {})}
              onSaveMedia={saveCroppedMedia}
              onConvertDeck={handleConvertDeckFromLoupe}
            />
          ) : null
        ) : (
          <aside className="ps-left-shelf">
            <div className="ps-shelf-top">
              <div className="ps-shelf-head">
                <div className="ps-shelf-seg" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={shelfPane === "sources"}
                    className={`ps-seg-btn${shelfPane === "sources" ? " on" : ""}`}
                    onClick={() => uiActions.setShelfPane("sources")}
                  >
                    {t("Sources")} ({archiveMaterials.length + privateMaterials.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={shelfPane === "drafts"}
                    className={`ps-seg-btn${shelfPane === "drafts" ? " on" : ""}`}
                    onClick={() => uiActions.setShelfPane("drafts")}
                  >
                    {t("Drafts")} ({unscheduledDrafts.length})
                  </button>
                </div>

                <button
                  type="button"
                  className="ps-icon-btn"
                  title={t("Upload")}
                  aria-label={t("Upload")}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="ps-icon-btn"
                  title={t("New Draft")}
                  aria-label={t("New Draft")}
                  onClick={() => {
                    void createDraft("", undefined, scopeTargets(scope, views, snap.platforms)).then((id) => {
                      uiActions.setSelectedId(id);
                      uiActions.setShelfPane("drafts");
                    });
                  }}
                >
                  <Plus size={15} aria-hidden="true" />
                </button>
              </div>

              {shelfPane === "sources" ? (
                <>
                  <div className="ps-search-bar">
                    <div className="ps-search-row">
                      <Search size={13.5} className="ps-search-ic" aria-hidden="true" />
                      <input
                        type="search"
                        className="ps-search-input"
                        value={query}
                        onChange={(e) => uiActions.setQuery(e.target.value)}
                        placeholder={t("Search replays, recaps, quotes…")}
                      />
                      {query ? (
                        <button type="button" className="ps-search-clear" aria-label={t("Close")} onClick={() => uiActions.setQuery("")}>
                          <X size={12.5} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>

                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className={`ps-filter-btn${sourcePool === "private" || eventFilter !== "" || topicFilter !== "" ? " on" : ""}`}
                          aria-label={t("Filter")}
                          title={t("Filter")}
                        >
                          <SlidersHorizontal size={13.5} aria-hidden="true" />
                          {(sourcePool === "private" ? 1 : 0) + (eventFilter ? 1 : 0) + (topicFilter ? 1 : 0) > 0 ? (
                            <span className="ps-filter-badge">
                              {(sourcePool === "private" ? 1 : 0) + (eventFilter ? 1 : 0) + (topicFilter ? 1 : 0)}
                            </span>
                          ) : null}
                        </button>
                      </PopoverTrigger>
                      <PopoverContent className="ps-filter-pop" align="end">
                        <div className="ps-filter-sec">
                          <div className="ps-filter-lbl">{t("Source space")}</div>
                          <button
                            type="button"
                            className={`ps-filter-opt${sourcePool === "archive" ? " on" : ""}`}
                            onClick={() => uiActions.setSourcePool("archive")}
                          >
                            <span>{t("City Archive")}</span>
                            {sourcePool === "archive" ? <Check size={13} aria-hidden="true" /> : null}
                          </button>
                          <button
                            type="button"
                            className={`ps-filter-opt${sourcePool === "private" ? " on" : ""}`}
                            onClick={() => uiActions.setSourcePool("private")}
                          >
                            <span>{t("My Private")}</span>
                            {sourcePool === "private" ? <Check size={13} aria-hidden="true" /> : null}
                          </button>
                        </div>

                        {eventChannels.length > 0 ? (
                          <div className="ps-filter-sec">
                            <div className="ps-filter-lbl">{t("Events")}</div>
                            <button
                              type="button"
                              className={`ps-filter-opt${eventFilter === "" ? " on" : ""}`}
                              onClick={() => uiActions.setEventFilter("")}
                            >
                              <span>{t("All Events")}</span>
                              {eventFilter === "" ? <Check size={13} aria-hidden="true" /> : null}
                            </button>
                            {eventChannels.slice(0, 12).map((ev) => (
                              <button
                                key={ev.id}
                                type="button"
                                className={`ps-filter-opt${eventFilter === ev.id ? " on" : ""}`}
                                onClick={() => uiActions.setEventFilter(ev.id)}
                              >
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ev.title}</span>
                                {eventFilter === ev.id ? <Check size={13} aria-hidden="true" /> : null}
                              </button>
                            ))}
                          </div>
                        ) : null}

                        {topicChannels.length > 0 ? (
                          <div className="ps-filter-sec">
                            <div className="ps-filter-lbl">{t("Collections")}</div>
                            <button
                              type="button"
                              className={`ps-filter-opt${topicFilter === "" ? " on" : ""}`}
                              onClick={() => uiActions.setTopicFilter("")}
                            >
                              <span>{t("All Collections")}</span>
                              {topicFilter === "" ? <Check size={13} aria-hidden="true" /> : null}
                            </button>
                            {topicChannels.slice(0, 12).map((tp) => (
                              <button
                                key={tp.id}
                                type="button"
                                className={`ps-filter-opt${topicFilter === tp.id ? " on" : ""}`}
                                onClick={() => uiActions.setTopicFilter(tp.id)}
                              >
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tp.title}</span>
                                {topicFilter === tp.id ? <Check size={13} aria-hidden="true" /> : null}
                              </button>
                            ))}
                          </div>
                        ) : null}

                        <div className="ps-filter-sec">
                          <div className="ps-filter-lbl">{t("Attribution")}</div>
                          <button
                            type="button"
                            className={`ps-filter-opt${autoCredit ? " on" : ""}`}
                            onClick={() => void updateMaterialPrefs({ autoCredit: !autoCredit })}
                          >
                            <span>{t("Credit author on Archive quotes")}</span>
                            {autoCredit ? <Check size={13} aria-hidden="true" /> : null}
                          </button>
                        </div>

                        {sourcePool === "private" || eventFilter !== "" || topicFilter !== "" ? (
                          <button
                            type="button"
                            className="ps-ghost-btn"
                            onClick={() => {
                              uiActions.setSourcePool("archive");
                              uiActions.setEventFilter("");
                              uiActions.setTopicFilter("");
                            }}
                          >
                            {t("Reset")}
                          </button>
                        ) : null}
                      </PopoverContent>
                    </Popover>
                  </div>

                  {sourcePool === "private" || eventFilter !== "" || topicFilter !== "" ? (
                    <div className="ps-active-filters">
                      {sourcePool === "private" ? (
                        <button type="button" className="ps-active-chip" onClick={() => uiActions.setSourcePool("archive")}>
                          <span>{t("My Private")}</span>
                          <X size={11} aria-hidden="true" />
                        </button>
                      ) : null}
                      {eventFilter ? (
                        <button type="button" className="ps-active-chip" onClick={() => uiActions.setEventFilter("")}>
                          <span>{eventChannels.find((e) => e.id === eventFilter)?.title ?? t("Events")}</span>
                          <X size={11} aria-hidden="true" />
                        </button>
                      ) : null}
                      {topicFilter ? (
                        <button type="button" className="ps-active-chip" onClick={() => uiActions.setTopicFilter("")}>
                          <span>{topicChannels.find((c) => c.id === topicFilter)?.title ?? t("Collections")}</span>
                          <X size={11} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="ps-cat-pills">
                    {(
                      [
                        ["all", t("All")],
                        ["replay", t("Replays")],
                        ["recap", t("Recaps")],
                        ["article", t("Articles")],
                        ["audio", t("Audio")],
                        ["image", t("Photos")],
                        ["video", t("Videos")],
                        ["text", t("Text")],
                      ] as const
                    ).map(([cat, label]) => (
                      <button
                        key={cat}
                        type="button"
                        className={`ps-cat-pill ui-mp-chip${sourceCat === cat ? " on" : ""}`}
                        onClick={() => uiActions.setSourceCat(cat)}
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`ps-cat-pill ui-mp-chip${threadBatchMode ? " on" : ""}`}
                      style={{ marginLeft: "auto" }}
                      onClick={() => {
                        setThreadBatchMode((v) => !v);
                        setThreadSelectedIds([]);
                      }}
                    >
                      {threadBatchMode ? t("Cancel") : t("Select")}
                    </button>
                  </div>
                </>
              ) : unscheduledDrafts.some((d) => d.pinned) ? (
                <div className="ps-cat-pills" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className={`ps-cat-pill ui-mp-chip${!threadPinnedOnly ? " on" : ""}`}
                    onClick={() => setThreadPinnedOnly(false)}
                  >
                    {t("All")} ({unscheduledDrafts.length})
                  </button>
                  <button
                    type="button"
                    className={`ps-cat-pill ui-mp-chip${threadPinnedOnly ? " on" : ""}`}
                    onClick={() => setThreadPinnedOnly(true)}
                  >
                    ★ {t("Pinned")} ({unscheduledDrafts.filter((d) => d.pinned).length})
                  </button>
                </div>
              ) : null}
            </div>

            {shelfPane === "sources" && threadBatchMode && threadSelectedIds.length > 0 ? (
              <div className="ps-batch-bar">
                <span>{t("{n} selected", { n: threadSelectedIds.length })}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="ps-mat-btn accent"
                    onClick={() => {
                      const picked = filteredMaterials.filter((m) => threadSelectedIds.includes(m.id));
                      void handleBatchMergeMaterials(picked);
                      setThreadSelectedIds([]);
                      setThreadBatchMode(false);
                    }}
                  >
                    {t("Merge")}
                  </button>
                  {!filteredMaterials.some(
                    (m) => threadSelectedIds.includes(m.id) && (m.workKind === "recap" || resolvedMaterialWorkKind(m) === "recap"),
                  ) ? (
                    <button
                      type="button"
                      className="ps-mat-btn"
                      onClick={() => {
                        const picked = filteredMaterials.filter((m) => threadSelectedIds.includes(m.id));
                        void handleBatchSplitMaterials(picked);
                        setThreadSelectedIds([]);
                        setThreadBatchMode(false);
                      }}
                    >
                      {t("To Thread")}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="ps-shelf-scroll">
              {shelfPane === "sources" ? (
                filteredMaterials.length === 0 ? (
                  <div style={{ padding: "20px 10px", fontSize: 13, color: "var(--ps-ink-2)" }}>{t("No matching materials.")}</div>
                ) : (
                  filteredMaterials.map((item) => (
                    <MaterialShelfCard
                      key={item.id}
                      item={item}
                      used={usedRefs.has(item.ref)}
                      batchMode={threadBatchMode}
                      selected={threadSelectedIds.includes(item.id)}
                      t={t}
                      useFile={useFile}
                      onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                      onOpenLoupe={() =>
                        threadBatchMode
                          ? setThreadSelectedIds((prev) =>
                              prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id],
                            )
                          : setLoupeItem(item)
                      }
                      onQuickAdd={() =>
                        threadBatchMode
                          ? setThreadSelectedIds((prev) =>
                              prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id],
                            )
                          : void handleQuickAddMaterial(item)
                      }
                    />
                  ))
                )
              ) : (
                (threadPinnedOnly ? unscheduledDrafts.filter((d) => d.pinned) : unscheduledDrafts).map((d) => {
                  const summary =
                    d.format === "article" ? d.title || d.lead || t("Untitled Article") : d.segments[0]?.text.trim() || t("Untitled Draft");
                  return (
                    <div key={d.id} className="ps-draft-wrap" style={{ position: "relative" }}>
                      <button
                        type="button"
                        className={`ps-draft-item${activeDraft?.id === d.id ? " on" : ""}`}
                        onClick={() => uiActions.setSelectedId(d.id)}
                      >
                        <div className="ps-row-meta">
                          <span className="ps-kind-tag">{draftBadgeLabel(d, t)}</span>
                          {d.pinned ? <span>★</span> : null}
                          {d.tag ? <span className="ps-tag-used">#{d.tag}</span> : null}
                        </div>
                        <div className="ps-row-title">{summary.slice(0, 80)}</div>
                      </button>
                      <div className="ps-draft-actions">
                        <button
                          type="button"
                          className={`ps-icon-mini${d.pinned ? " on" : ""}`}
                          title={d.pinned ? t("Unpin") : t("Pin")}
                          aria-label={d.pinned ? t("Unpin") : t("Pin")}
                          onClick={() => void togglePinDraft(d.id)}
                        >
                          <Star size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="ps-icon-mini"
                          title={t("Duplicate")}
                          aria-label={t("Duplicate")}
                          onClick={() => void handleDuplicateDraft(d.id)}
                        >
                          <Copy size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="ps-icon-mini"
                          title={t("Copy Link")}
                          aria-label={t("Copy Link")}
                          onClick={() => void handleCopyDraftLink(d.id)}
                        >
                          <Link2 size={12} aria-hidden="true" />
                        </button>
                        {unscheduledDrafts.length > 1 ? (
                          <button
                            type="button"
                            className="ps-icon-mini danger"
                            title={t("Delete")}
                            aria-label={t("Delete")}
                            onClick={() => void deleteDraft(d.id)}
                          >
                            <X size={12.5} aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}

        <main className={`ps-center-well${isArticle ? " is-article" : ""}`}>
          {activeDraft ? (
            <>
              {(activeDraft.outcomes?.length ?? 0) > 0 ? (
                <div className="ps-recovery-card" style={{ marginBottom: 12 }}>
                  <div>
                    <strong>
                      {activeDraft.outcomes?.some((o) => o.state === "partial")
                        ? t("Interrupted thread ({sent}/{total} sent)", {
                            sent: activeDraft.outcomes.find((o) => o.state === "partial")?.sent ?? 0,
                            total: activeDraft.outcomes.find((o) => o.state === "partial")?.total ?? activeDraft.segments.length,
                          })
                        : t("Delivery paused")}
                    </strong>
                    <div style={{ fontSize: 12.5, marginTop: 2 }}>
                      {(activeDraft.outcomes ?? [])
                        .map((o) => `${PLATFORM_NAMES[o.platform]}${o.error ? `: ${o.error}` : ` (${o.state})`}`)
                        .join(" · ")}
                    </div>
                  </div>
                  {canPublishApiShort ? (
                    <button type="button" className="ps-primary-cta" disabled={busy} onClick={() => setPublishConfirmDraft(activeDraft)}>
                      {t("Send Remaining")}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {revision && props.reviewRecap ? (
                <details className="ps-recap-changes" open>
                  <summary>{t("Review overlapping edits")}</summary>
                  {[activeDraft, revision.proposed].map((version, i) => (
                    <section key={i === 0 ? "current" : "proposed"}>
                      <strong>{i === 0 ? t("Your draft") : t("Suggested revision")}</strong>
                      <h3>{version.title}</h3>
                      <p>{version.lead}</p>
                      {version.blocks?.map((b, n) =>
                        JSON.stringify(b) === JSON.stringify((i === 0 ? revision.proposed : activeDraft).blocks?.[n]) ? null : (
                          <p key={b.id}>{b.text ?? b.caption ?? b.media?.alt ?? b.media?.cid}</p>
                        ),
                      )}
                    </section>
                  ))}
                  <div>
                    {(["keep", "apply"] as const).map((choice) => (
                      <button
                        type="button"
                        className="ps-meta-chip"
                        key={choice}
                        disabled={busy || closed}
                        onClick={() =>
                          void props
                            .reviewRecap?.(revision.job, revision.base, choice)
                            .catch(() => toast(t("The draft changed. Review it again.")))
                        }
                      >
                        {choice === "keep" ? t("Keep My Draft") : t("Apply Revision")}
                      </button>
                    ))}
                  </div>
                </details>
              ) : null}
              {!audioDraft ? (
                <div className={isArticle ? "ps-edition-bar is-article" : "ps-edition-bar is-short"}>
                  <Globe size={14} className="ps-edition-globe" aria-hidden="true" />
                  <div className="ps-edition-seg" role="tablist" aria-label={t("Language")}>
                    {workEditions.map((ed) => {
                      const isCurrent = ed.draft ? ed.draft.id === activeDraft.id : false;
                      const label = languageName(ed.lang, t("Original"));
                      return (
                        <button
                          key={ed.id}
                          type="button"
                          role="tab"
                          aria-selected={isCurrent}
                          aria-current={isCurrent ? "true" : undefined}
                          className="ps-edition-tab"
                          onClick={() => void handleSelectWorkEdition(ed)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {!closed ? (
                    <Popover open={addLangOpen} onOpenChange={setAddLangOpen}>
                      <PopoverTrigger asChild>
                        <button type="button" className="ps-edition-add-btn">
                          <Plus size={13} aria-hidden="true" />
                          <span>{t("Add Language")}</span>
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="ps-edition-add-menu">
                        {ADD_LANGUAGE_CHOICES.filter((c) => !workEditions.some((e) => e.lang === c.code)).map((choice) => (
                          <button key={choice.code} type="button" onClick={() => void handleAddLanguageEdition(choice.code)}>
                            {choice.label}
                          </button>
                        ))}
                      </PopoverContent>
                    </Popover>
                  ) : null}
                </div>
              ) : null}
              {editions || (deck && activeDraft.transcriptSlides) ? (
                <div className="ps-draft-meta-bar">
                  {editions ? (
                    <span className="ps-linked-pill">
                      {editions.map((draft) =>
                        draft.id === activeDraft.id ? (
                          <span key={draft.id} aria-current="true">
                            {editionName(draft)}
                          </span>
                        ) : (
                          <button key={draft.id} type="button" className="ps-link-inline" onClick={() => uiActions.setSelectedId(draft.id)}>
                            {editionName(draft)}
                          </button>
                        ),
                      )}
                    </span>
                  ) : null}
                  {deck && activeDraft.transcriptSlides ? (
                    <a className="ps-meta-chip" href={recapSlidesHref(deck)}>
                      {(activeDraft.blocks?.filter((b) => b.kind === "image").length ?? 0) < activeDraft.transcriptSlides
                        ? t("View all {count} slides", { count: activeDraft.transcriptSlides })
                        : t("Open Slides")}
                    </a>
                  ) : null}
                </div>
              ) : null}
              {!isArticle ? (
                <>
                  <div className="ps-draft-meta-bar">
                    {activeDraft.event ? (
                      <span className="ps-linked-pill">
                        <span>{eventChannels.find((e) => e.id === activeDraft.event)?.title || t("Event")}</span>
                        <button
                          type="button"
                          className="ps-link-inline"
                          disabled={closed || busy}
                          onClick={() => {
                            const { event: _, ...withoutEvent } = activeDraft;
                            commitDraft(withoutEvent, t("Unlinked event"));
                          }}
                        >
                          {t("Unlink")}
                        </button>
                      </span>
                    ) : (
                      <LinkEvent
                        key={activeDraft.id}
                        events={eventChannels}
                        disabled={closed || busy}
                        onPick={(event) => commitDraft({ ...activeDraft, event })}
                        t={t}
                      />
                    )}

                    {editingTagOpen ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          commitDraft({ ...activeDraft, tag: tagDraftInput.trim().slice(0, 40) });
                          setEditingTagOpen(false);
                        }}
                        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                      >
                        <input
                          type="text"
                          className="ps-filter-select"
                          style={{ height: 24, padding: "0 8px", fontSize: 12, width: 132 }}
                          value={tagDraftInput}
                          onChange={(e) => setTagDraftInput(e.target.value)}
                          placeholder={t("Tag…")}
                        />
                        <button type="submit" className="ps-mat-btn">
                          {t("Save")}
                        </button>
                        <button type="button" className="ps-mat-btn" onClick={() => setEditingTagOpen(false)}>
                          ×
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="ps-meta-chip"
                        onClick={() => {
                          setTagDraftInput(activeDraft.tag);
                          setEditingTagOpen(true);
                        }}
                      >
                        <Tag size={11.5} aria-hidden="true" />
                        <span>{activeDraft.tag ? `#${activeDraft.tag}` : t("Add Tag")}</span>
                      </button>
                    )}

                    <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <button
                        type="button"
                        className={`ps-meta-chip${activeDraft.pinned ? " on" : ""}`}
                        onClick={() => void togglePinDraft(activeDraft.id)}
                      >
                        <Star size={11.5} aria-hidden="true" />
                        <span>{activeDraft.pinned ? t("Pinned") : t("Pin")}</span>
                      </button>
                      <button type="button" className="ps-meta-chip" onClick={() => void handleDuplicateDraft(activeDraft.id)}>
                        <Copy size={11.5} aria-hidden="true" />
                        <span>{t("Duplicate")}</span>
                      </button>
                      <button type="button" className="ps-meta-chip" onClick={() => void handleCopyDraftLink(activeDraft.id)}>
                        <Link2 size={11.5} aria-hidden="true" />
                        <span>{t("Copy Link")}</span>
                      </button>
                    </div>
                  </div>

                  <div className="ps-draft-credit-bar">
                    <CreatorEditor
                      key={activeDraft.id}
                      value={creditsOf(activeDraft)}
                      people={people}
                      disabled={closed || busy}
                      onChange={(credits) => {
                        const { creator: _creator, creditText: _note, ...rest } = activeDraft;
                        commitDraft({ ...rest, ...credits });
                      }}
                    />
                  </div>
                </>
              ) : null}
              {isArticle ? (
                <>
                  <SubstackArticleEditor
                    key={recordingRef}
                    {...(recordingRef ? { recordingRef } : {})}
                    focused={module === "edit"}
                    onOpenSettings={() => setDetailsOpen(true)}
                    editorRef={articleEditorRef}
                    draft={activeDraft}
                    activeLang={draftLanguage(activeDraft)}
                    articlePreviews={previews}
                    now={snap.now || Date.now()}
                    aiAvailable={snap.aiAvailable}
                    polishing={polishingArticle}
                    pushingXDraft={pushingXDraft}
                    hasArticleContent={draftHasArticleContent(activeDraft)}
                    sidebarOpen={articleSidebarOpen}
                    distributeOpen={articleDistributeOpen}
                    activeTargetsCount={activeDraft.targets.length}
                    archiveMaterials={archiveMaterials}
                    privateMaterials={privateMaterials}
                    tapeQuotes={tapeQuotes}
                    copiedKey={copiedKey}
                    t={t}
                    useFile={useFile}
                    onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                    {...(isRecap ? {} : { onSwitchToThread: () => switchFormat("short") })}
                    onToggleSidebar={() => {
                      uiActions.setMobilePane("write");
                      setArticleSidebarOpen((v) => !v);
                    }}
                    onToggleDistribute={() => setArticleDistributeOpen((v) => !v)}
                    onOpenSourceInSidebar={(item) => setLoupeItem(item)}
                    onChangeDraft={commitDraft}
                    onPolishArticle={() => void handlePolishArticle()}
                    onTriggerFileUpload={() => fileInputRef.current?.click()}
                    onAttachFile={attachFile}
                    onSaveMedia={saveCroppedMedia}
                    onLoadQuotes={loadTapeQuotes}
                    onToast={toast}
                    {...(loadDeckChapters ? { onLoadDeckChapters: loadDeckChapters } : {})}
                    {...(readMaterialFile ? { onReadMaterialFile: readMaterialFile } : {})}
                    onCopyImage={(m, blockId, url) => void copyDraftMediaImage(m, `blk-img-${blockId}`, url)}
                    onCropFigure={(blockId, m, cap) => {
                      const src = sourceMediaOf(m);
                      setCropTarget({
                        kind: "block",
                        blockId,
                        attachment: m,
                        request: {
                          id: `blk-${blockId}`,
                          sourceCid: src.cid,
                          sourceMime: src.mime,
                          currentCid: m.cid,
                          currentMime: m.mime,
                          ...(cap ? { alt: cap } : {}),
                          fallbackPlatform: "x",
                          hasGlobalCrop: Boolean(m.originalCid && m.originalCid !== m.cid),
                          hasPlatformCrop: (pl) => Boolean(m.variants?.[pl]),
                        },
                      });
                    }}
                  />
                  {videoIssues.map((iss) => (
                    <div key={`${iss.platform}-${iss.code}-${iss.message}`} className="ps-video-notice">
                      {PLATFORM_NAMES[iss.platform]}: {t(iss.message)}
                    </div>
                  ))}
                </>
              ) : (
                <div className="ps-paper-card">
                  <div className="ps-composer-head">
                    <div className="ps-mode-group" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={!isArticle}
                        className={`ps-mode-pill${!isArticle ? " on" : ""}`}
                        onClick={() => switchFormat("short")}
                      >
                        {shortDraftKindLabel(activeDraft, t)}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isArticle}
                        className={`ps-mode-pill${isArticle ? " on" : ""}`}
                        onClick={() => switchFormat("article")}
                      >
                        {t("Article")}
                      </button>
                    </div>

                    <div className="ps-composer-tools">
                      {activeEntityAccounts.map((acc) => {
                        const candidate: DraftTarget = {
                          platform: acc.platform,
                          owner: acc.owner,
                          ...(acc.holder ? { holder: acc.holder } : {}),
                          account: acc.id,
                        };
                        const active = activeDraft.targets.some((tg) => sameTarget(snap.platforms, tg, candidate));
                        return (
                          <button
                            key={`${acc.platform}-${acc.owner}-${acc.id}`}
                            type="button"
                            className={`ps-dest-pill${active ? " on" : ""}`}
                            onClick={() => {
                              const nextTargets = active
                                ? activeDraft.targets.filter((tg) => !sameTarget(snap.platforms, tg, candidate))
                                : [...activeDraft.targets, candidate];
                              commitDraft({ ...activeDraft, targets: nextTargets });
                            }}
                          >
                            {active ? <Check size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
                            <span>{PLATFORM_NAMES[acc.platform]}</span>
                            <span>@{acc.handle.replace(/^@/, "")}</span>
                            {acc.owner === "city" && scope === "all" ? <span className="ps-acct-role">{t("City")}</span> : null}
                            {acc.owner === "delegated" ? <span className="ps-acct-role">{t("Delegated")}</span> : null}
                            {acc.shared && acc.owner === "me" ? <span className="ps-acct-role">{t("Shared")}</span> : null}
                          </button>
                        );
                      })}
                      <button type="button" className="ps-dest-pill" onClick={openAccounts}>
                        {activeEntityAccounts.length === 0 ? (
                          <>
                            <Plus size={12.5} aria-hidden="true" />
                            <span>{t("Connect Account")}</span>
                          </>
                        ) : (
                          <span>{t("Accounts…")}</span>
                        )}
                      </button>
                      {elsewhereAccounts.length > 0 ? (
                        <span className="ps-dest-pill" data-dest-elsewhere="true">
                          <span>
                            {t("Also to", {
                              $ctx: "Publish page sync target: this draft also has other entities or my own accounts selected",
                            })}
                          </span>
                          <span>{elsewhereAccounts.map((a) => `@${a.handle.replace(/^@/, "")}`).join(" · ")}</span>
                        </span>
                      ) : null}

                      <button type="button" className="ps-ghost-btn" onClick={() => fileInputRef.current?.click()}>
                        <ImagePlus size={14} aria-hidden="true" />
                        <span>{t("Media")}</span>
                      </button>
                    </div>
                  </div>

                  {activeDraft.targets.some((tg) => tg.platform === "farcaster") || proofTab === "farcaster" ? (
                    <div className="ps-fc-channel-bar">
                      <span className="ps-fc-lbl">Farcaster /channel</span>
                      {(["zuzalu", "dev", "design", "crypto", "ai"] as const).map((ch) => (
                        <button
                          key={ch}
                          type="button"
                          className={`ps-cat-pill${activeDraft.channel === ch ? " on" : ""}`}
                          onClick={() => commitDraft({ ...activeDraft, channel: ch })}
                        >
                          /{ch}
                        </button>
                      ))}
                      {customChannelOpen ? (
                        <input
                          type="text"
                          className="ps-filter-select"
                          style={{ height: 24, width: 110, padding: "0 8px", fontSize: 12 }}
                          value={activeDraft.channel}
                          onChange={(e) => commitDraft({ ...activeDraft, channel: e.target.value.replace(/^\/+/, "").trim() })}
                          onBlur={() => setCustomChannelOpen(false)}
                          placeholder="channel"
                        />
                      ) : (
                        <button type="button" className="ps-cat-pill" onClick={() => setCustomChannelOpen(true)}>
                          {!["zuzalu", "dev", "design", "crypto", "ai"].includes(activeDraft.channel) && activeDraft.channel
                            ? `/${activeDraft.channel}`
                            : t("Custom…")}
                        </button>
                      )}
                    </div>
                  ) : null}

                  <div>
                    {activeDraft.segments.map((seg, sIdx) => {
                      const metrics = measureXPost(xSegmentTexts[sIdx] ?? seg.text);
                      const hasThreads = activeDraft.targets.some((tg) => tg.platform === "threads") || proofTab === "threads";
                      const hasBsky = activeDraft.targets.some((tg) => tg.platform === "bsky") || proofTab === "bsky";
                      const hasFc = activeDraft.targets.some((tg) => tg.platform === "farcaster") || proofTab === "farcaster";
                      const threadsM = measureThreadsPost(seg.text);
                      const bskyM = measureBlueskyPost(seg.text);
                      const fcM = measureFarcasterCast(seg.text);
                      const anyOver = metrics.over || (hasThreads && threadsM.over) || (hasBsky && bskyM.over) || (hasFc && fcM.over);
                      const leadFirstUrl = sIdx === 0 ? metrics.urls[0] : undefined;
                      const isLast = sIdx === activeDraft.segments.length - 1;
                      return (
                        <div key={seg.id} className={`ps-thread-node${focusedIdx === sIdx ? " focused" : ""}${isLast ? " last" : ""}`}>
                          <div className="ps-node-rail">
                            <span className="ps-node-num">{sIdx + 1}</span>
                            <span className="ps-node-stem" />
                          </div>
                          <div>
                            <AutoTextarea
                              className="ps-node-textarea"
                              value={seg.text}
                              onFocus={() => setFocusedIdx(sIdx)}
                              onChange={(text) => {
                                const next = activeDraft.segments.map((x, i) => (i === sIdx ? { ...x, text } : x));
                                commitDraft({ ...activeDraft, segments: next });
                              }}
                              placeholder={sIdx === 0 ? t("Start writing or pick a source from the shelf…") : t("Continue thread…")}
                            />

                            {leadFirstUrl ? (
                              <div className="ps-reach-tip">
                                <span>{t("External link in post #1 reduces feed reach.")}</span>
                                <button
                                  type="button"
                                  className="ps-mat-btn"
                                  onClick={() => {
                                    const stripped = seg.text
                                      .replace(leadFirstUrl, "")
                                      .replace(/[ \t]{2,}/g, " ")
                                      .trim();
                                    const segs = activeDraft.segments.map((x, i) => (i === 0 ? { ...x, text: stripped } : x));
                                    if (segs.length === 1) {
                                      segs.push({
                                        id: newKey((snap.now || Date.now()) + 2, "link"),
                                        text: leadFirstUrl,
                                        media: [],
                                      });
                                    } else {
                                      const last = segs[segs.length - 1]!;
                                      segs[segs.length - 1] = {
                                        ...last,
                                        text: last.text.includes(leadFirstUrl)
                                          ? last.text
                                          : [last.text.trim(), leadFirstUrl].filter(Boolean).join("\n\n"),
                                      };
                                    }
                                    commitDraft({ ...activeDraft, segments: segs }, t("Moved link to end"));
                                  }}
                                >
                                  {t("Move Link to End")}
                                </button>
                              </div>
                            ) : null}

                            {seg.media.length > 0 ? (
                              <div className="ps-node-media-grid">
                                {keyedMedia(seg.media).map((entry) => (
                                  <DraftAttachmentThumb
                                    key={entry.key}
                                    attachment={entry.media}
                                    t={t}
                                    useFile={useFile}
                                    onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                                    onCrop={() => openCropForDraftMedia(sIdx, entry.mediaIdx, entry.media, "all")}
                                    onRemove={() => {
                                      const next = activeDraft.segments.map((x, i) =>
                                        i === sIdx ? { ...x, media: x.media.filter((_, k) => k !== entry.mediaIdx) } : x,
                                      );
                                      commitDraft({ ...activeDraft, segments: next }, t("Removed attachment"));
                                    }}
                                  />
                                ))}
                              </div>
                            ) : null}

                            <div className="ps-node-footer">
                              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                                <span className={`ps-char-meter${metrics.over ? " over" : ""}`}>
                                  {t("{weight}/280", { weight: metrics.weighted })}
                                </span>
                                {hasBsky && bskyM.over ? <span className="ps-char-meter over">Bluesky {bskyM.count}/300</span> : null}
                                {hasThreads && threadsM.over ? (
                                  <span className="ps-char-meter over">Threads {threadsM.count}/500</span>
                                ) : null}
                                {hasFc && fcM.over ? <span className="ps-char-meter over">FC {fcM.bytes}/1024B</span> : null}
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                {anyOver ? (
                                  <button
                                    type="button"
                                    className="ps-mat-btn"
                                    onClick={() => {
                                      const splitBudget = metrics.over ? 268 : hasBsky && bskyM.over ? 280 : 460;
                                      const parts = splitIntoXThread(seg.text, splitBudget);
                                      if (parts.length < 2) return;
                                      const now = snap.now || Date.now();
                                      const expanded: ThreadSegment[] = parts.map((p, pi) => ({
                                        id: pi === 0 ? seg.id : newKey(now + pi + 1, "split"),
                                        text: p,
                                        media: pi === 0 ? seg.media : [],
                                      }));
                                      const next = [
                                        ...activeDraft.segments.slice(0, sIdx),
                                        ...expanded,
                                        ...activeDraft.segments.slice(sIdx + 1),
                                      ];
                                      commitDraft({ ...activeDraft, segments: next }, t("Split post"));
                                    }}
                                  >
                                    {t("Split")}
                                  </button>
                                ) : null}
                                {snap.aiAvailable && seg.text.trim() ? (
                                  <button
                                    type="button"
                                    className="ps-mat-btn"
                                    style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                                    onClick={() => {
                                      void polishSegment(seg.text, "polish")
                                        .then((polished) => {
                                          const next = activeDraft.segments.map((x, i) => (i === sIdx ? { ...x, text: polished } : x));
                                          commitDraft({ ...activeDraft, segments: next }, t("Refined post"));
                                        })
                                        .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err)));
                                    }}
                                  >
                                    <Sparkles size={11.5} aria-hidden="true" />
                                    <span>{t("Refine")}</span>
                                  </button>
                                ) : null}
                                {activeDraft.segments.length > 1 ? (
                                  <button
                                    type="button"
                                    className="ps-mat-btn"
                                    aria-label={t("Delete")}
                                    onClick={() => {
                                      const next = activeDraft.segments.filter((_, i) => i !== sIdx);
                                      commitDraft({ ...activeDraft, segments: next }, t("Removed post"));
                                    }}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8 }}>
                      <button
                        type="button"
                        className="ps-ghost-btn accent"
                        onClick={() => {
                          const next: ThreadSegment[] = [
                            ...activeDraft.segments,
                            { id: newKey((snap.now || Date.now()) + activeDraft.segments.length + 1, "seg"), text: "", media: [] },
                          ];
                          commitDraft({ ...activeDraft, segments: next });
                          setFocusedIdx(next.length - 1);
                        }}
                      >
                        <Plus size={14} aria-hidden="true" />
                        <span>{t("Add Post")}</span>
                      </button>
                    </div>
                  </div>

                  {videoIssues.map((iss) => (
                    <div key={`${iss.platform}-${iss.code}-${iss.message}`} className="ps-video-notice">
                      {PLATFORM_NAMES[iss.platform]}: {t(iss.message)}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </main>

        {!isArticle || articleDistributeOpen || mobilePane === "preview" ? (
          <aside className={`ps-right-stage${isArticle ? " is-article-drawer" : ""}`}>
            {isArticle && activeDraft ? (
              <div className="ps-dist-head">
                <div className="ps-composer-tools">
                  {articleAccounts.map((acc) => {
                    const candidate: DraftTarget = {
                      platform: acc.platform,
                      owner: acc.owner,
                      ...(acc.holder ? { holder: acc.holder } : {}),
                      account: acc.id,
                    };
                    const active = activeDraft.targets.some((tg) => sameTarget(snap.platforms, tg, candidate));
                    return (
                      <button
                        key={`${acc.platform}-${acc.owner}-${acc.id}`}
                        type="button"
                        className={`ps-dest-pill${active ? " on" : ""}`}
                        onClick={() => {
                          const nextTargets = active
                            ? activeDraft.targets.filter((tg) => !sameTarget(snap.platforms, tg, candidate))
                            : [...activeDraft.targets, candidate];
                          commitDraft({ ...activeDraft, targets: nextTargets });
                        }}
                      >
                        {active ? <Check size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
                        <span>{PLATFORM_NAMES[acc.platform]}</span>
                        <span>@{acc.handle.replace(/^@/, "")}</span>
                        {acc.owner === "city" && scope === "all" ? <span className="ps-acct-role">{t("City")}</span> : null}
                        {acc.owner === "delegated" ? <span className="ps-acct-role">{t("Delegated")}</span> : null}
                        {acc.shared && acc.owner === "me" ? <span className="ps-acct-role">{t("Shared")}</span> : null}
                      </button>
                    );
                  })}
                  <button type="button" className="ps-dest-pill" onClick={openAccounts}>
                    {articleAccounts.length === 0 ? (
                      <>
                        <Plus size={12.5} aria-hidden="true" />
                        <span>{t("Connect Account")}</span>
                      </>
                    ) : (
                      <span>{t("Accounts…")}</span>
                    )}
                  </button>
                  {elsewhereAccounts.length > 0 ? (
                    <span className="ps-dest-pill" data-dest-elsewhere="true">
                      <span>
                        {t("Also to", {
                          $ctx: "Publish page sync target: this draft also has other entities or my own accounts selected",
                        })}
                      </span>
                      <span>{elsewhereAccounts.map((a) => `@${a.handle.replace(/^@/, "")}`).join(" · ")}</span>
                    </span>
                  ) : null}
                </div>
                <button type="button" className="ps-icon-btn" aria-label={t("Close")} onClick={() => setArticleDistributeOpen(false)}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            <div className="ps-stage-tabs" role="tablist">
              {(isArticle
                ? ([
                    ["x-article", t("X Articles")],
                    ["x", "X"],
                    ["substack", "Substack"],
                    ["ins", "Instagram"],
                    ["bsky", "Bluesky"],
                    ["fb", "Facebook"],
                  ] as const)
                : ([
                    ["x", "X"],
                    ["ins", "Instagram"],
                    ["bsky", "Bluesky"],
                    ["threads", "Threads"],
                    ["farcaster", "Farcaster"],
                    ["fb", "Facebook"],
                  ] as const)
              )
                .filter(([id]) => !isRecap || id === "x-article" || id === "substack")
                .map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={proofTab === id}
                    className={`ps-comp-tab${proofTab === id ? " on" : ""}`}
                    onClick={() => uiActions.setProofTab(id)}
                  >
                    {label}
                  </button>
                ))}
            </div>

            {activeDraft ? (
              <div className="ps-device-card">
                {proofTab === "x-article" ? (
                  <>
                    <div className="ps-paste-banner">
                      <div className="ps-paste-actions">
                        {hasZuPost ? (
                          <>
                            <button
                              type="button"
                              className="ps-primary-cta"
                              disabled={!draftHasArticleContent(activeDraft)}
                              onClick={() => reviewInZuPost()}
                            >
                              <Send size={13.5} aria-hidden="true" />
                              <span>{t("Open in ZuPost")}</span>
                            </button>
                            <button type="button" className="ps-ghost-btn" onClick={() => void handleCopyXArticlesBody()}>
                              {copiedKey === "x-body" ? <Check size={13.5} aria-hidden="true" /> : <Copy size={13.5} aria-hidden="true" />}
                              <span>{copiedKey === "x-body" ? t("Copied Body") : t("Copy Body")}</span>
                            </button>
                          </>
                        ) : (
                          <>
                            {pushXArticleDraft ? (
                              <button
                                type="button"
                                className="ps-primary-cta"
                                disabled={pushingXDraft || !draftHasArticleContent(activeDraft)}
                                onClick={() => void handlePushToXDrafts()}
                              >
                                {copiedKey === "x-api-draft" ? (
                                  <Check size={13.5} aria-hidden="true" />
                                ) : (
                                  <Send size={13.5} aria-hidden="true" />
                                )}
                                <span>
                                  {pushingXDraft
                                    ? t("Sending…")
                                    : copiedKey === "x-api-draft"
                                      ? t("Sent to X Drafts")
                                      : t("Send to X Drafts")}
                                </span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className={pushXArticleDraft ? "ps-ghost-btn" : "ps-primary-cta"}
                              onClick={() => void handleCopyXArticlesBody()}
                            >
                              {copiedKey === "x-body" ? <Check size={13.5} aria-hidden="true" /> : <Copy size={13.5} aria-hidden="true" />}
                              <span>{copiedKey === "x-body" ? t("Copied Body") : t("Copy Body")}</span>
                            </button>
                            {(activeDraft.title ?? "").trim() ? (
                              <button type="button" className="ps-ghost-btn" onClick={() => void handleCopyXTitle()}>
                                {copiedKey === "x-title" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                                <span>{copiedKey === "x-title" ? t("Copied Title") : t("Copy Title")}</span>
                              </button>
                            ) : null}
                            <a
                              href="https://x.com/compose/articles"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="ps-ghost-btn accent"
                            >
                              <span>{t("Open X Articles")}</span>
                              <ExternalLink size={13} aria-hidden="true" />
                            </a>
                          </>
                        )}
                        {recordManualPublish && !hasZuPost ? (
                          <button
                            type="button"
                            className="ps-ghost-btn"
                            style={{ marginLeft: "auto" }}
                            onClick={() => setReceiptFormOpen((v) => !v)}
                          >
                            <Link2 size={13} aria-hidden="true" />
                            <span>{t("Record Sent")}</span>
                          </button>
                        ) : null}
                      </div>
                      {!hasZuPost ? (
                        <DraftFigureStrip
                          draft={activeDraft}
                          copiedKey={copiedKey}
                          t={t}
                          useFile={useFile}
                          onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                          onCopyMedia={(m, key, url) => void copyDraftMediaImage(m, key, url)}
                        />
                      ) : null}
                      {recordManualPublish && receiptFormOpen ? (
                        <form onSubmit={(e) => void handleRecordManualReceipt(e, "x")} style={{ display: "flex", gap: 6 }}>
                          <input
                            type="url"
                            className="ps-filter-select"
                            value={manualReceiptUrl}
                            onChange={(e) => setManualReceiptUrl(e.target.value)}
                            placeholder="https://x.com/…/status/…"
                          />
                          <button type="submit" className="ps-primary-cta">
                            {t("Save")}
                          </button>
                        </form>
                      ) : null}
                    </div>
                    <ArticleLiveProof
                      draft={activeDraft}
                      copiedKey={copiedKey}
                      t={t}
                      useFile={useFile}
                      onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                      onCopyMedia={(m, key, url) => void copyDraftMediaImage(m, key, url)}
                    />
                  </>
                ) : proofTab === "substack" ? (
                  <>
                    <div className="ps-paste-banner">
                      <div className="ps-paste-actions">
                        {hasZuPost ? (
                          <button type="button" className="ps-primary-cta" onClick={() => reviewInZuPost()}>
                            <Send size={13.5} aria-hidden="true" />
                            <span>{t("Open in ZuPost")}</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={hasZuPost ? "ps-ghost-btn" : "ps-primary-cta"}
                          onClick={() => void handleCopySubstackRich()}
                        >
                          {copiedKey === "substack-html" ? (
                            <Check size={13.5} aria-hidden="true" />
                          ) : (
                            <Copy size={13.5} aria-hidden="true" />
                          )}
                          <span>{copiedKey === "substack-html" ? t("Copied") : t("Copy Rich Text")}</span>
                        </button>
                        <button
                          type="button"
                          className="ps-ghost-btn"
                          onClick={() => {
                            const rich = articleToRichHtml(activeDraft, (m) => resolveKnownMediaUrl(m.cid, m.mime));
                            downloadTextFile(
                              `${(activeDraft.title || "article").slice(0, 32)}.md`,
                              rich.markdown,
                              "text/markdown;charset=utf-8",
                            );
                          }}
                        >
                          .md
                        </button>
                        <a
                          href="https://substack.com/publish/post"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ps-ghost-btn accent"
                        >
                          <span>{t("Open Substack")}</span>
                          <ExternalLink size={13} aria-hidden="true" />
                        </a>
                      </div>
                    </div>
                    <ArticleLiveProof
                      draft={activeDraft}
                      copiedKey={copiedKey}
                      t={t}
                      useFile={useFile}
                      onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                      onCopyMedia={(m, key, url) => void copyDraftMediaImage(m, key, url)}
                    />
                  </>
                ) : proofTab === "ins" ? (
                  <InstagramLiveProof
                    draft={activeDraft}
                    handle={proofHandle}
                    slideIdx={igSlideIdx}
                    t={t}
                    useFile={useFile}
                    onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                    onSlideChange={setIgSlideIdx}
                    onThemeChange={(insTheme) => commitDraft({ ...activeDraft, insTheme })}
                    onPatchDraft={(patch) => commitDraft({ ...activeDraft, ...patch })}
                    onCrop={(segIdx, mediaIdx, m) => openCropForDraftMedia(segIdx, mediaIdx, m, "ins")}
                  />
                ) : (
                  <>
                    {proofTab === "x" ? (
                      <div className="ps-paste-banner">
                        <div className="ps-paste-actions">
                          <button type="button" className="ps-primary-cta" onClick={() => void handleCopyXPostText()}>
                            {copiedKey === "x-post" ? <Check size={13.5} aria-hidden="true" /> : <Copy size={13.5} aria-hidden="true" />}
                            <span>{copiedKey === "x-post" ? t("Copied") : t("Copy Text")}</span>
                          </button>
                          <a href="https://x.com/compose/post" target="_blank" rel="noopener noreferrer" className="ps-ghost-btn accent">
                            <span>{t("Open X")}</span>
                            <ExternalLink size={13} aria-hidden="true" />
                          </a>
                        </div>
                        <DraftFigureStrip
                          draft={activeDraft}
                          copiedKey={copiedKey}
                          t={t}
                          useFile={useFile}
                          onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                          onCopyMedia={(m, key, url) => void copyDraftMediaImage(m, key, url)}
                        />
                      </div>
                    ) : null}
                    <FeedLiveProof
                      draft={activeDraft}
                      platform={
                        proofTab === "fb"
                          ? "fb"
                          : proofTab === "bsky"
                            ? "bsky"
                            : proofTab === "threads"
                              ? "threads"
                              : proofTab === "farcaster"
                                ? "farcaster"
                                : "x"
                      }
                      handle={proofHandle}
                      name={activeEntityName}
                      copiedKey={copiedKey}
                      t={t}
                      useFile={useFile}
                      onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                      onCrop={(segIdx, mediaIdx, m, pl) => openCropForDraftMedia(segIdx, mediaIdx, m, pl)}
                      onCopyText={(text, key) => {
                        void copyText(text).then((ok) => {
                          if (ok) {
                            flashCopied(key);
                            toast(t("Copied post text."));
                          }
                        });
                      }}
                    />
                  </>
                )}
              </div>
            ) : null}
          </aside>
        ) : null}
      </div>
    </>
  );
  return (
    <div className={module === "edit" ? "frame ps-shell ps-writing" : "frame ps-shell"}>
      {!appSwitcher && cityBar}
      {!appSwitcher && cityLine}

      <input
        ref={fileInputRef}
        type="file"
        accept={`${CAMERA_IMAGE_ACCEPT},video/mp4,video/quicktime`}
        multiple
        style={{ display: "none" }}
        onChange={(e) => void handleFileUpload(e)}
      />

      {shelf ? (
        <input
          type="file"
          hidden
          ref={mediaInputRef}
          onChange={async (e) => {
            const input = e.currentTarget;
            const file = input.files?.[0];
            input.value = "";
            if (!file || closed || addingFile) return;
            if (
              !file.type.startsWith(input.accept.startsWith("video") ? "video/" : "audio/") ||
              !file.size ||
              file.size > 64 * 1024 * 1024
            ) {
              toast(t("Choose a supported file up to 64 MB."));
              return;
            }
            setAddingFile(true);
            try {
              const media = await attachFile(file);
              const id = await createDraft("", undefined, scopeTargets(scope, views, snap.platforms), undefined, media, "short");
              chooseDraft(id);
            } catch (error) {
              toast(error instanceof Error ? error.message : t("Couldn’t open this item."));
            } finally {
              setAddingFile(false);
            }
          }}
        />
      ) : null}
      {sentResults ? <SendResults results={sentResults} t={t} onClose={() => setSentResults(undefined)} /> : null}
      <ContentHome
        appSwitcher={appSwitcher}
        cityStatus={appSwitcher ? cityStatus : undefined}
        addingFile={addingFile}
        visible={shelf}
        key={JSON.stringify([snap.me, snap.cityDid, scope])}
        section={shelf ? module : originPage}
        change={(next) => {
          uiActions.setModule(next);
          handledSubRef.current = next === "content" ? "" : next;
          syncPostRoute(shelfPathOf(next), true);
          if (next === "replies") void refreshReplies({ force: false }).catch(() => {});
        }}
        scope={scope || (hasMultipleScopes || views.length ? "all" : "me")}
        scopes={[
          { key: "me", title: snap.me ? names.of(snap.me) : t("Personal") },
          ...(hasMultipleScopes || views.length ? [{ key: "all", title: t("All Accounts") }] : []),
          ...(canManageCity && !views.some((v) => v.entity.name.toLowerCase() === cityName.toLowerCase())
            ? [{ key: "city", title: cityName }]
            : []),
          ...views.map((v) => ({ key: v.scope, title: v.entity.name })),
        ]}
        chooseScope={(v) => uiActions.setScope(v || "me")}
        closed={closed}
        installed={hasZuPost}
        platforms={snap.platforms}
        extensionState={extensionState}
        accountCount={connectedAccountCount}
        onQueueBatch={handleQueueBatch}
        onComposeFromMedia={handleComposeFromMedia}
        replies={scopedReplies}
        loadingReplies={snap.loadingReplies}
        activeReplyUid={activeReplyUid}
        {...(snap.replyErrors ? { replyErrors: snap.replyErrors } : {})}
        aiAvailable={snap.aiAvailable}
        slotTimes={snap.slotTimes}
        onSelectReply={(uid) => {
          uiActions.setActiveReplyUid(uid);
          const target = scopedReplies.find((r) => r.uid === uid);
          if (target && target.seenAt === undefined) void markRepliesSeen([uid]).catch(() => {});
        }}
        onRefreshReplies={() => void refreshReplies({ force: true })}
        onSendReply={sendReply}
        onDraftReply={(commentText) => polishSegment(commentText, "continue")}
        onReschedule={(draft, runAt) => handleScheduleAt(runAt, draft)}
        onWithdrawSchedule={unscheduleDraft}
        onResumePartial={(draft) => setPublishConfirmDraft(draft)}
        onSaveSlotTimes={setSlotTimes}
        settings={openAccounts}
        items={allMaterials}
        previews={previews}
        drafts={scopedDrafts}
        notes={scopedNotes}
        now={snap.now || Date.now()}
        zone={snap.zoneMinutes}
        useFile={useFile}
        onOpen={openShelfItem}
        onNew={async (format) => {
          if (closed) return;
          if (format === "video" || format === "audio") {
            const input = mediaInputRef.current;
            if (input) {
              input.accept = format === "video" ? "video/mp4,video/quicktime" : "audio/*";
              input.click();
            }
            return;
          }
          const id = await createDraft("", undefined, scopeTargets(scope, views, snap.platforms), undefined, undefined, format);
          chooseDraft(id);
        }}
        onSent={(note) => {
          setConfirmDeleteNoteKey("");
          setEditingNoteCredits(undefined);
          setNoteCreditError("");
          setOpenNote({ key: note.key, by: note.by });
        }}
        t={t}
        toast={toast}
      />
      {workspace}
      {loupeItem ? (
        <SourceLoupe
          item={loupeItem}
          allMaterials={allMaterials}
          allPhotos={visiblePhotos}
          quotes={tapeQuotes[loupeItem.id] ?? []}
          insTheme={activeDraft?.insTheme ?? "paper"}
          t={t}
          useFile={useFile}
          onClose={() => setLoupeItem(null)}
          onSelectItem={setLoupeItem}
          onLoadQuotes={loadTapeQuotes}
          {...(loadDeckChapters ? { onLoadDeckChapters: loadDeckChapters } : {})}
          {...(readMaterialFile ? { onReadMaterialFile: readMaterialFile } : {})}
          onSaveMedia={saveCroppedMedia}
          onInsertText={insertTextIntoDraft}
          onInsertQuote={insertQuoteIntoDraft}
          onInsertMedia={insertMediaIntoDraft}
          {...(isArticle
            ? {
                onPinSideReader: (mat) => {
                  uiActions.setShelfPane("sources");
                  setFocusedRefItem(mat);
                  setArticleSidebarOpen(true);
                },
              }
            : {})}
          onConvertDeck={handleConvertDeckFromLoupe}
          onOpenCrop={(mat) => {
            const cid = mat.cid ?? mat.fileCid;
            const mime = mat.mime ?? mat.fileMime ?? "image/jpeg";
            if (!cid) return;
            setCropTarget({
              kind: "material",
              item: mat,
              request: {
                id: `mat-${mat.id}`,
                sourceCid: cid,
                sourceMime: mime,
                currentCid: cid,
                currentMime: mime,
                alt: mat.title,
                origin: mat.source === "private" ? "pod" : "archive",
                fromRef: mat.ref,
                fallbackPlatform: "x",
                hasGlobalCrop: false,
                hasPlatformCrop: () => false,
              },
            });
          }}
          onMakeQuoteCard={async (q, mat) => {
            const card = await makeWaveCard({
              quote: q.text,
              speaker: q.speaker,
              timeLabel: q.timeLabel,
              title: mat.title,
              footer: "",
              theme: activeDraft?.insTheme ?? "paper",
              ...(mat.tapeWave ? { wave: mat.tapeWave } : {}),
              fromRef: mat.ref,
            });
            insertMediaIntoDraft(card, q.text.slice(0, 60));
            toast(t("Inserted watermark-free quote card."));
          }}
          onConvertPublication={(mat) => void handleQuickAddMaterial(mat)}
          onSplitNoteToThread={async (mat) => {
            const parts = await splitTextToSegments(mat.title, mat.fullText ?? mat.excerpt);
            const id = await createDraft(parts, undefined, scopeTargets(scope, views, snap.platforms));
            uiActions.setSelectedId(id);
          }}
        />
      ) : null}

      <Sheet
        open={Boolean(selectedNote)}
        onOpenChange={(open) => {
          if (!open) {
            setOpenNote(undefined);
            setConfirmDeleteNoteKey("");
            setEditingNoteCredits(undefined);
            setNoteCreditError("");
          }
        }}
        title={t("Published")}
        closeLabel={t("Close")}
      >
        {selectedNote ? (
          <div style={{ display: "grid", gap: 12, padding: "8px 0" }}>
            {editingNoteCredits?.key === selectedNote.key && !closed && snap.me === selectedNote.by ? (
              <div style={{ display: "grid", gap: 8 }}>
                <CreatorEditor
                  value={editingNoteCredits.value}
                  people={people}
                  disabled={savingNoteCredits}
                  onChange={(value) => setEditingNoteCredits({ key: selectedNote.key, value })}
                />
                {noteCreditError ? <p role="alert">{noteCreditError}</p> : null}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button type="button" className="ps-ghost-btn" onClick={() => setEditingNoteCredits(undefined)}>
                    {t("Cancel")}
                  </button>
                  <button
                    type="button"
                    className="ps-primary-cta"
                    disabled={savingNoteCredits}
                    onClick={() => {
                      if (!setCredits || savingNoteCredits) return;
                      setSavingNoteCredits(true);
                      void setCredits(selectedNote.key, editingNoteCredits.value)
                        .then(() => setEditingNoteCredits(undefined))
                        .catch((err) => setNoteCreditError(err instanceof Error ? err.message : String(err)))
                        .finally(() => setSavingNoteCredits(false));
                    }}
                  >
                    {t("Save")}
                  </button>
                </div>
              </div>
            ) : null}
            <div style={{ fontSize: 14.5, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
              {selectedNote.text || selectedNote.segments.join("\n\n").slice(0, 600)}
            </div>
            {selectedNote.receipts.length > 0 ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {selectedNote.receipts.map((r) => (
                  <a key={`${r.platform}-${r.id}-${r.url}`} href={r.url} target="_blank" rel="noopener noreferrer" className="ps-mat-btn">
                    {r.platform} {r.handle ? `@${r.handle.replace(/^@/, "")}` : ""} ↗
                  </a>
                ))}
              </div>
            ) : null}
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
              {!closed && setCredits && snap.me === selectedNote.by && !editingNoteCredits ? (
                <button
                  type="button"
                  className="ps-ghost-btn"
                  onClick={() => {
                    setEditingNoteCredits({ key: selectedNote.key, value: creditsOf(selectedNote) });
                    setNoteCreditError("");
                  }}
                >
                  {t("Edit Credits")}
                </button>
              ) : null}
              {!closed ? (
                <button
                  type="button"
                  className="ps-ghost-btn accent"
                  onClick={() => {
                    const note = selectedNote;
                    setOpenNote(undefined);
                    void createDraft(note.segments, undefined, scopeTargets(scope, views, snap.platforms), {
                      from: [ref(note.by, note.key)],
                    }).then((id) => chooseDraft(id));
                  }}
                >
                  {t("To Thread")}
                </button>
              ) : null}
              {!closed ? (
                confirmDeleteNoteKey === selectedNote.key ? (
                  <>
                    <button type="button" className="ps-ghost-btn" onClick={() => setConfirmDeleteNoteKey("")}>
                      {t("Cancel")}
                    </button>
                    <button
                      type="button"
                      className="ps-ghost-btn danger"
                      onClick={() => {
                        const key = selectedNote.key;
                        setConfirmDeleteNoteKey("");
                        setOpenNote(undefined);
                        void takeDownNote(key);
                      }}
                    >
                      {t("Confirm Delete")}
                    </button>
                  </>
                ) : (
                  <button type="button" className="ps-ghost-btn danger" onClick={() => setConfirmDeleteNoteKey(selectedNote.key)}>
                    {t("Delete")}
                  </button>
                )
              ) : null}
            </div>
          </div>
        ) : null}
      </Sheet>

      <CropSheet
        request={cropTarget?.request}
        useFile={useFile}
        t={t}
        onClose={() => setCropTarget(null)}
        onApply={handleConfirmCrop}
        onRestore={handleRestoreCrop}
      />

      {hasZuPost && editionSheet === selectionKey && activeDraft && props.prepareEditions ? (
        <EditionSheet
          draft={activeDraft}
          snap={snap}
          platforms={PLATFORM_NAMES}
          prepare={props.prepareEditions}
          {...(module === "edit" && isArticle ? { available: reviewAccounts } : {})}
          {...(scope.startsWith("entity:") ? { entityId: scope } : {})}
          close={() => setEditionSheet(undefined)}
          t={t}
        />
      ) : null}
      {activeDraft ? (
        <Sheet open={isArticle && detailsOpen} onOpenChange={setDetailsOpen} title={t("Settings")} closeLabel={t("Close")}>
          <div className="ps-ed-settings-sheet">
            <div className="ps-draft-meta-bar">
              {activeDraft.event ? (
                <span className="ps-linked-pill">
                  <span>{eventChannels.find((e) => e.id === activeDraft.event)?.title || t("Event")}</span>
                  <button
                    type="button"
                    className="ps-link-inline"
                    disabled={closed || busy}
                    onClick={() => {
                      const { event: _, ...withoutEvent } = activeDraft;
                      commitDraft(withoutEvent, t("Unlinked event"));
                    }}
                  >
                    {t("Unlink")}
                  </button>
                </span>
              ) : (
                <LinkEvent
                  key={activeDraft.id}
                  events={eventChannels}
                  disabled={closed || busy}
                  onPick={(event) => commitDraft({ ...activeDraft, event })}
                  t={t}
                />
              )}

              {editingTagOpen ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    commitDraft({ ...activeDraft, tag: tagDraftInput.trim().slice(0, 40) });
                    setEditingTagOpen(false);
                  }}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                >
                  <input
                    type="text"
                    className="ps-filter-select"
                    style={{ height: 24, padding: "0 8px", fontSize: 12, width: 132 }}
                    value={tagDraftInput}
                    onChange={(e) => setTagDraftInput(e.target.value)}
                    placeholder={t("Tag…")}
                  />
                  <button type="submit" className="ps-mat-btn">
                    {t("Save")}
                  </button>
                  <button type="button" className="ps-mat-btn" onClick={() => setEditingTagOpen(false)}>
                    ×
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="ps-meta-chip"
                  onClick={() => {
                    setTagDraftInput(activeDraft.tag);
                    setEditingTagOpen(true);
                  }}
                >
                  <Tag size={11.5} aria-hidden="true" />
                  <span>{activeDraft.tag ? `#${activeDraft.tag}` : t("Add Tag")}</span>
                </button>
              )}
            </div>

            <div className="ps-draft-credit-bar">
              <CreatorEditor
                key={activeDraft.id}
                value={creditsOf(activeDraft)}
                people={people}
                disabled={closed || busy}
                onChange={(credits) => {
                  const { creator: _creator, creditText: _note, ...rest } = activeDraft;
                  commitDraft({ ...rest, ...credits });
                }}
              />
            </div>

            <div className="ps-ed-settings-actions">
              <button
                type="button"
                className={`ps-meta-chip${activeDraft.pinned ? " on" : ""}`}
                onClick={() => void togglePinDraft(activeDraft.id)}
              >
                <Star size={11.5} aria-hidden="true" />
                <span>{activeDraft.pinned ? t("Pinned") : t("Pin")}</span>
              </button>
              <button type="button" className="ps-meta-chip" onClick={() => void handleDuplicateDraft(activeDraft.id)}>
                <Copy size={11.5} aria-hidden="true" />
                <span>{t("Duplicate")}</span>
              </button>
              <button type="button" className="ps-meta-chip" onClick={() => void handleCopyDraftLink(activeDraft.id)}>
                <Link2 size={11.5} aria-hidden="true" />
                <span>{t("Copy Link")}</span>
              </button>
            </div>
          </div>
        </Sheet>
      ) : null}
      {activeDraft ? (
        <PublishSheet
          open={publishSheetOpen}
          onOpenChange={setPublishSheetOpen}
          draft={activeDraft}
          editions={workEditions}
          isRecap={isRecap}
          isArticle={isArticle}
          audioDraft={Boolean(audioDraft)}
          installed={hasZuPost}
          platforms={snap.platforms}
          accounts={activeEntityAccounts}
          browserChannels={extensionState.channels}
          slotTimes={snap.slotTimes}
          now={snap.now || Date.now()}
          busy={busy}
          hasEditionSheet={Boolean(hasZuPost && props.prepareEditions && hasZuPostEditions())}
          supportsApiPlatform={(platform) => supportsDraft(activeDraft, platform, allMaterials)}
          t={t}
          onManageAccounts={() => {
            setPublishSheetOpen(false);
            openAccounts();
          }}
          onOpenEditions={() => {
            setPublishSheetOpen(false);
            setEditionSheet(selectionKey);
          }}
          onPrepareBrowser={async (selections) => {
            setPublishSheetOpen(false);
            const resolvedMap = new Map<string, PostDraft>();
            for (const sel of selections) {
              if (resolvedMap.has(sel.editionId)) continue;
              const ed = workEditions.find((e) => e.id === sel.editionId);
              const base = ed ? await materializeWorkEdition(ed) : activeDraft;
              if (base) resolvedMap.set(sel.editionId, base);
            }
            const apiSelections = selections.filter((s) => s.source === "api" && s.target);
            const browserSelections = selections.filter((s) => s.source === "browser");
            const allResolved = [...resolvedMap.values()];
            const primary = allResolved[0] ?? activeDraft;
            if (apiSelections.length > 0 && hasZuPostEditions()) {
              const targetEditions: TargetEdition[] = apiSelections.flatMap((sel) => {
                const d = resolvedMap.get(sel.editionId) ?? activeDraft;
                const tgt = sel.target!;
                const acc = accountOf(snap.platforms, tgt);
                return [
                  {
                    ...tgt,
                    ...(acc?.handle ? { handle: acc.handle } : {}),
                    draftId: d.id,
                    lang: sel.lang,
                    updatedAt: d.updatedAt,
                  },
                ];
              });
              const entity = draftEntity(snap, targetEditions, scope.startsWith("entity:") ? scope : undefined);
              if (entity && openDraftInZuPost(primary, [...snap.drafts, ...allResolved], targetEditions, entity)) {
                return;
              }
            }
            if (apiSelections.length === 0 && browserSelections.length > 0) {
              const batch = browserSelections.map((sel) => {
                const base = resolvedMap.get(sel.editionId) ?? activeDraft;
                return applySelectionToDraft(base, sel);
              });
              const uniqueBatch = [...new Map(batch.map((d) => [`${d.id}:${d.format}:${d.segments[0]?.text ?? ""}`, d])).values()];
              queueDraftsInZuPost(uniqueBatch, [...snap.drafts, ...allResolved], {
                autoQueue: true,
                ...(primary.event ? { eventId: primary.event } : {}),
              });
              toast(t("Queued {n} in ZuPost.", { n: uniqueBatch.length }));
              return;
            }
            const nextTargets = apiSelections.flatMap((s) => (s.target ? [s.target] : []));
            const nextDraft: PostDraft = nextTargets.length > 0 ? { ...primary, targets: nextTargets } : primary;
            reviewInZuPost(nextDraft);
          }}
          onScheduleCloud={async (runAt, selections) => {
            setPublishSheetOpen(false);
            const grouped = new Map<string, { draft: PostDraft; targets: DraftTarget[] }>();
            for (const sel of selections) {
              if (!sel.target) continue;
              const ed = workEditions.find((e) => e.id === sel.editionId);
              const base = ed ? await materializeWorkEdition(ed) : activeDraft;
              if (!base) continue;
              const tailored = applySelectionToDraft(base, sel);
              const key = JSON.stringify([tailored.id, tailored.format, sel.customNote ?? ""]);
              const entry = grouped.get(key) ?? { draft: tailored, targets: [] };
              entry.targets.push(sel.target);
              grouped.set(key, entry);
            }
            for (const { draft, targets } of grouped.values()) {
              await handleScheduleAt(runAt, { ...draft, targets });
            }
          }}
          onPublishApi={async (selections) => {
            setPublishSheetOpen(false);
            const grouped = new Map<string, { draft: PostDraft; targets: DraftTarget[] }>();
            for (const sel of selections) {
              if (!sel.target) continue;
              const ed = workEditions.find((e) => e.id === sel.editionId);
              const base = ed ? await materializeWorkEdition(ed) : activeDraft;
              if (!base) continue;
              const tailored = applySelectionToDraft(base, sel);
              const key = JSON.stringify([tailored.id, tailored.format, sel.customNote ?? ""]);
              const entry = grouped.get(key) ?? { draft: tailored, targets: [] };
              entry.targets.push(sel.target);
              grouped.set(key, entry);
            }
            for (const { draft, targets } of grouped.values()) {
              await handlePublish({ ...draft, targets });
            }
          }}
        />
      ) : null}
      <Sheet
        open={Boolean(publishConfirmDraft)}
        onOpenChange={(open) => {
          if (!open) setPublishConfirmDraft(undefined);
        }}
        title={t("Publish to {accounts}?", { accounts: confirmTargetHandles })}
        closeLabel={t("Close")}
      >
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: "8px 0" }}>
          <button type="button" className="ps-ghost-btn" onClick={() => setPublishConfirmDraft(undefined)}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="ps-primary-cta"
            disabled={busy}
            onClick={() => {
              const target = publishConfirmDraft;
              setPublishConfirmDraft(undefined);
              if (target) void handlePublish(target);
            }}
          >
            {busy ? t("Sending…") : t("Publish")}
          </button>
        </div>
      </Sheet>
      <Sheet open={schedSheetOpen} onOpenChange={setSchedSheetOpen} title={t("Schedule Post")} closeLabel={t("Close")}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = Date.parse(schedInput);
            if (Number.isFinite(parsed)) void handleScheduleAt(parsed);
          }}
          style={{ display: "grid", gap: 12, padding: "8px 0" }}
        >
          <input type="datetime-local" className="ps-filter-select" value={schedInput} onChange={(e) => setSchedInput(e.target.value)} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="ps-ghost-btn" onClick={() => setSchedSheetOpen(false)}>
              {t("Cancel")}
            </button>
            <button type="submit" className="ps-primary-cta">
              {t("Schedule")}
            </button>
          </div>
        </form>
      </Sheet>

      {undoEntry && editionSheet !== selectionKey && !schedSheetOpen && module !== "accounts" ? (
        <div className="ps-undo-toast" role="status">
          <span>{undoEntry.label}</span>
          <button
            type="button"
            onClick={() => {
              const prev = undoEntry.prev;
              setUndoEntry(null);
              void saveDraft(prev);
            }}
          >
            {t("Undo")}
          </button>
          <button type="button" aria-label={t("Close")} onClick={() => setUndoEntry(null)}>
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}

function formatShelfDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function cleanShelfTitle(item: MaterialItem): string {
  const raw = item.title.trim();
  const contextTitle = (item.eventTitle || item.channelTitle || "").trim();
  if (/^(IMG|DSC|PXL|MOV|VID|MVI)[-_]?\d+$/i.test(raw) && contextTitle) {
    return contextTitle;
  }
  return raw;
}

function MaterialShelfCard(props: {
  readonly item: MaterialItem;
  readonly used: boolean;
  readonly batchMode?: boolean;
  readonly selected?: boolean;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onOpenLoupe: () => void;
  readonly onQuickAdd: () => void;
}): ReactNode {
  const { item, used, batchMode = false, selected = false, t, useFile, onRememberUrl, onOpenLoupe, onQuickAdd } = props;
  const canImportArticle = isImportableArticleMaterial(item);
  const hasSlides = hasSlidePages(item);
  const isStructuredCard = canImportArticle || hasSlides || resolvedMaterialWorkKind(item) === "replay";
  const pages = item.deck?.pages ?? item.article?.pages ?? 0;
  const previewCid = item.posterCid ?? item.cid ?? item.article?.cover?.cid ?? "";
  const previewMime = item.posterMime ?? item.mime ?? item.article?.cover?.type ?? "image/jpeg";
  const previewUrl = useFile(previewCid, previewMime);

  useEffect(() => {
    if (previewCid && previewUrl) onRememberUrl(previewCid, previewMime, previewUrl);
  }, [onRememberUrl, previewCid, previewMime, previewUrl]);

  const rawDurMs = item.kind === "video" ? item.durationMs : item.tapeDurationMs;
  const durationText = rawDurMs && rawDurMs > 0 ? formatShelfDuration(rawDurMs) : "";
  const displayTitle = cleanShelfTitle(item);
  const creditLine = formatCreatorSummary(item, t);
  const quoteSnippet = item.inlineQuotes?.[0]?.text?.trim() ?? "";
  const snippet = quoteSnippet || (item.excerpt && item.excerpt.trim() !== item.title.trim() ? item.excerpt.trim() : "");
  const isCompactMedia = !isStructuredCard && (item.kind === "image" || item.kind === "video") && Boolean(previewUrl);
  const quickLabel = batchMode
    ? t("Select")
    : canImportArticle
      ? importArticleMaterialLabel(item, t)
      : isStructuredCard
        ? t("Open")
        : t("Insert");

  const metaRow = (
    <div className="ps-row-meta">
      <span className={`ps-kind-tag${isStructuredCard ? " deck" : ""}`}>{materialKindBadgeLabel(item, t)}</span>
      {isStructuredCard && pages > 0 ? <span>{t("{n} slides", { n: pages })}</span> : null}
      {durationText ? <span style={{ fontFamily: "var(--ps-mono)" }}>{durationText}</span> : null}
      {used ? <span className="ps-tag-used">{t("Used")}</span> : null}
    </div>
  );

  return (
    <div className={`ps-source-row ui-mp-card${selected ? " on" : ""}`}>
      <button type="button" className="ps-source-hit" onClick={onOpenLoupe}>
        {isCompactMedia ? (
          <div className="ps-source-compact">
            <div className="ps-thumb-64">
              <img src={previewUrl} alt={displayTitle} />
            </div>
            <div style={{ minWidth: 0 }}>
              {metaRow}
              {displayTitle ? <div className="ps-row-title">{displayTitle}</div> : null}
              {creditLine ? <div className="ps-row-snippet">{creditLine}</div> : null}
              {snippet && snippet !== displayTitle ? <div className="ps-row-snippet">{snippet.slice(0, 100)}</div> : null}
            </div>
          </div>
        ) : (
          <>
            {metaRow}
            {displayTitle ? <div className="ps-row-title">{displayTitle}</div> : null}
            {creditLine ? <div className="ps-row-snippet">{creditLine}</div> : null}
            {snippet && snippet !== displayTitle ? <div className="ps-row-snippet">{snippet.slice(0, 120)}</div> : null}
            {previewUrl && isStructuredCard ? (
              <div className="ps-media-169">
                <img src={previewUrl} alt={displayTitle} />
                {durationText ? <span className="ps-time-pill">{durationText}</span> : null}
              </div>
            ) : null}
          </>
        )}
      </button>

      <button type="button" className="ps-hover-add" title={quickLabel} aria-label={quickLabel} onClick={onQuickAdd}>
        {batchMode && selected ? <Check size={13.5} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
      </button>
    </div>
  );
}

function DraftAttachmentThumb(props: {
  readonly attachment: MediaAttachment;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCrop: () => void;
  readonly onRemove: () => void;
}): ReactNode {
  const { attachment, t, useFile, onRememberUrl, onCrop, onRemove } = props;
  const isVid = isVideoMime(attachment.mime);
  const audio = attachment.mime.startsWith("audio/");
  const src = sourceMediaOf(attachment);
  const mediaUrl = useFile(attachment.cid, attachment.mime);
  const origUrl = useFile(src.cid, src.mime);
  const posterUrl = useFile(attachment.posterCid ?? "", attachment.posterMime ?? "image/jpeg");

  useEffect(() => {
    if (mediaUrl) onRememberUrl(attachment.cid, attachment.mime, mediaUrl);
    if (origUrl) onRememberUrl(src.cid, src.mime, origUrl);
  }, [attachment.cid, attachment.mime, mediaUrl, onRememberUrl, origUrl, src.cid, src.mime]);

  const hasVariants = Boolean(attachment.variants && Object.keys(attachment.variants).length > 0);

  return (
    <div className={audio ? "ps-node-att ps-node-audio" : "ps-node-att"}>
      {audio ? (
        // biome-ignore lint/a11y/useMediaCaption: a local audio file has no separate caption track during editing
        <audio controls preload="metadata" src={mediaUrl} aria-label={attachment.alt || t("Audio")} />
      ) : isVid ? (
        posterUrl ? (
          <img src={posterUrl} alt={attachment.alt ?? ""} />
        ) : mediaUrl ? (
          <video src={mediaUrl} muted playsInline />
        ) : null
      ) : mediaUrl ? (
        <img src={mediaUrl} alt={attachment.alt ?? ""} />
      ) : null}
      {isVid && attachment.durationMs ? <span className="ps-time-pill">{formatVideoDuration(attachment.durationMs)}</span> : null}
      <div className="ps-att-bar">
        {audio ? (
          <span>{t("Audio")}</span>
        ) : !isVid ? (
          <button type="button" className="ps-media-crop" onClick={onCrop}>
            {t("Crop")}
          </button>
        ) : (
          <span>{t("Video")}</span>
        )}
        {hasVariants ? <span className="ps-media-variants">{t("Custom")}</span> : null}
        <button type="button" className="ps-mat-btn" aria-label={t("Remove")} onClick={onRemove}>
          ×
        </button>
      </div>
    </div>
  );
}

function AutoTextarea(props: {
  readonly className?: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly onFocus?: () => void;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const { className, value, placeholder, onFocus, onChange } = props;
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      el.style.height = `${el.scrollHeight}px`;
    }
  });

  return (
    <textarea
      ref={ref}
      rows={1}
      className={className}
      value={value}
      placeholder={placeholder}
      onFocus={onFocus}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function DraftFigureStrip(props: {
  readonly draft: PostDraft;
  readonly copiedKey: string;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCopyMedia: (media: MediaAttachment, copyKey: string, url?: string) => void;
}): ReactNode {
  const { draft, copiedKey, t, useFile, onRememberUrl, onCopyMedia } = props;
  const images = useMemo(() => {
    const list =
      draft.format === "article"
        ? (draft.blocks ?? []).flatMap((b) =>
            b.kind === "image" ? [...(b.media ? [b.media] : []), ...(b.gallery ?? [])].filter((m) => !isVideoMime(m.mime)) : [],
          )
        : draft.segments.flatMap((s) => s.media.filter((m) => !isVideoMime(m.mime)));
    const seen = new Set<string>();
    return list.filter((m) => {
      if (!m.cid || seen.has(m.cid)) return false;
      seen.add(m.cid);
      return true;
    });
  }, [draft]);

  if (images.length === 0) return null;

  return (
    <div className="ps-fig-strip">
      {images.map((m, idx) => {
        const copyKey = `strip-fig-${m.cid}`;
        return (
          <FigureCopyChip
            key={m.cid}
            index={idx + 1}
            media={m}
            copied={copiedKey === copyKey}
            t={t}
            useFile={useFile}
            onRememberUrl={onRememberUrl}
            onCopy={(url) => onCopyMedia(m, copyKey, url)}
          />
        );
      })}
    </div>
  );
}

function FigureCopyChip(props: {
  readonly index: number;
  readonly media: MediaAttachment;
  readonly copied: boolean;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCopy: (url?: string) => void;
}): ReactNode {
  const { index, media, copied, t, useFile, onRememberUrl, onCopy } = props;
  const url = useFile(media.cid, media.mime);
  useEffect(() => {
    if (url) onRememberUrl(media.cid, media.mime, url);
  }, [media.cid, media.mime, onRememberUrl, url]);

  return (
    <button type="button" className={`ps-fig-chip${copied ? " copied" : ""}`} onClick={() => onCopy(url)}>
      {url ? <img src={url} alt="" /> : null}
      <span>{copied ? `✓ ${t("Copied Figure {n}", { n: index })}` : t("Copy Figure {n}", { n: index })}</span>
    </button>
  );
}

function ArticleLiveProof(props: {
  readonly draft: PostDraft;
  readonly copiedKey: string;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCopyMedia: (media: MediaAttachment, copyKey: string, url?: string) => void;
}): ReactNode {
  const { draft, copiedKey, t, useFile, onRememberUrl, onCopyMedia } = props;
  const { cover, body } = articleParts(draft.blocks);
  const cleanTitle = (draft.title ?? "").trim();
  const cleanLead = (draft.lead ?? "").trim();
  return (
    <div className="ps-article-proof">
      {cover?.media ? (
        <ProofFigure
          media={cover.media}
          caption={cover.caption}
          copied={copiedKey === `proof-img-${cover.id}`}
          t={t}
          useFile={useFile}
          onRememberUrl={onRememberUrl}
          onCopy={(url) => onCopyMedia(cover.media!, `proof-img-${cover.id}`, url)}
        />
      ) : null}
      {cleanTitle ? <h2>{cleanTitle}</h2> : null}
      {cleanLead && cleanLead.toLowerCase() !== cleanTitle.toLowerCase() ? (
        <p style={{ color: "var(--ps-ink-2)", fontStyle: "italic" }}>{cleanLead}</p>
      ) : null}
      {body.map((b) => {
        if (b.kind === "divider") return <hr key={b.id} />;
        if (b.kind === "heading") {
          if (!b.text && !b.html) return null;
          return <h3 key={b.id}>{b.html ? renderInlineRichReact(b.html, b.id) : b.text}</h3>;
        }
        if (b.kind === "quote") {
          return b.text || b.html ? (
            <blockquote key={b.id}>
              <span>{b.html ? renderInlineRichReact(b.html, b.id) : b.text}</span>
              {b.cite ? <cite style={{ display: "block", fontSize: 12.5, fontStyle: "normal", marginTop: 4 }}>— {b.cite}</cite> : null}
            </blockquote>
          ) : null;
        }
        if (b.kind === "image" && b.media) {
          const copyKey = `proof-img-${b.id}`;
          return (
            <ProofFigure
              key={b.id}
              media={b.media}
              {...(b.gallery && b.gallery.length > 0 ? { gallery: b.gallery } : {})}
              caption={b.caption}
              copied={copiedKey === copyKey}
              t={t}
              useFile={useFile}
              onRememberUrl={onRememberUrl}
              onCopy={(url) => onCopyMedia(b.media!, copyKey, url)}
            />
          );
        }
        return renderRichParagraphOrListReact(b);
      })}
    </div>
  );
}

function ProofFigure(props: {
  readonly media: MediaAttachment;
  readonly gallery?: readonly MediaAttachment[];
  readonly caption: string | undefined;
  readonly copied: boolean;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCopy: (url?: string) => void;
}): ReactNode {
  const { media, gallery, caption, copied, t, useFile, onRememberUrl, onCopy } = props;
  const url = useFile(media.cid, media.mime);
  const second = gallery?.[0];
  const secondUrl = useFile(second?.cid ?? "", second?.mime ?? "image/jpeg");
  useEffect(() => {
    if (url) onRememberUrl(media.cid, media.mime, url);
    if (second && secondUrl) onRememberUrl(second.cid, second.mime, secondUrl);
  }, [media.cid, media.mime, onRememberUrl, second, secondUrl, url]);

  return (
    <figure className="ps-proof-fig">
      {second && secondUrl ? (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          {url ? <img src={url} alt={caption || media.alt || ""} /> : null}
          <img src={secondUrl} alt={caption || second.alt || ""} />
        </div>
      ) : url ? (
        <img src={url} alt={caption || media.alt || ""} />
      ) : null}
      <figcaption className="ps-proof-fig-foot">
        <span>{caption ?? ""}</span>
        <button type="button" className="ps-mat-btn" onClick={() => onCopy(url)}>
          {copied ? `✓ ${t("Copied")}` : t("Copy Image")}
        </button>
      </figcaption>
    </figure>
  );
}

function InstagramLiveProof(props: {
  readonly draft: PostDraft;
  readonly handle: string;
  readonly slideIdx: number;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onSlideChange: (idx: number) => void;
  readonly onThemeChange: (theme: InsTheme) => void;
  readonly onPatchDraft?: (patch: { readonly caption?: string; readonly insCover?: boolean; readonly insFrame?: InsFrame }) => void;
  readonly onCrop: (segIdx: number, mediaIdx: number, m: MediaAttachment) => void;
}): ReactNode {
  const { draft, handle, slideIdx, t, useFile, onRememberUrl, onSlideChange, onThemeChange, onPatchDraft, onCrop } = props;
  const segs = draft.format === "article" ? articleToThreadSegments(draft, draft.updatedAt || 1) : draft.segments;
  const hasVid = draftHasVideo(draft);
  const captionStats = useMemo(
    () =>
      analyzeInsCaption(
        draft.caption,
        segs.map((s) => s.text),
      ),
    [draft.caption, segs],
  );

  const slides = useMemo(() => {
    const out: Array<
      | { readonly kind: "media"; readonly segIdx: number; readonly mediaIdx: number; readonly media: MediaAttachment }
      | { readonly kind: "text"; readonly text: string }
    > = [];
    segs.forEach((s, si) => {
      if (s.media.length > 0) {
        s.media.forEach((m, mi) => {
          out.push({ kind: "media", segIdx: si, mediaIdx: mi, media: m });
        });
      } else if (s.text.trim()) {
        out.push({ kind: "text", text: s.text.trim() });
      }
    });
    return out.length > 0 ? out.slice(0, 10) : [{ kind: "text" as const, text: "" }];
  }, [segs]);

  const clamped = Math.max(0, Math.min(slides.length - 1, slideIdx));
  const cur = slides[clamped]!;

  return (
    <div>
      <div
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, padding: "10px 14px" }}
      >
        <strong style={{ fontSize: 13 }}>{handle}</strong>
        {!hasVid ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {INS_THEMES.map((th) => (
              <button
                key={th}
                type="button"
                className={`ps-mat-btn${draft.insTheme === th ? " on" : ""}`}
                onClick={() => onThemeChange(th)}
              >
                {th}
              </button>
            ))}
          </div>
        ) : (
          <span className="ps-kind-tag">Reels 9:16</span>
        )}
      </div>

      {!hasVid && onPatchDraft ? (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, padding: "0 14px 8px" }}>
          <button
            type="button"
            className={`ps-cat-pill${draft.insCover ? " on" : ""}`}
            onClick={() => onPatchDraft({ insCover: !draft.insCover })}
          >
            {draft.insCover ? "✓ " : ""}
            {t("Cover Headline")}
          </button>
          <button
            type="button"
            className={`ps-cat-pill${draft.insFrame === "matte" ? " on" : ""}`}
            onClick={() => onPatchDraft({ insFrame: "matte" })}
          >
            {t("Matte")}
          </button>
          <button
            type="button"
            className={`ps-cat-pill${draft.insFrame === "crop" ? " on" : ""}`}
            onClick={() => onPatchDraft({ insFrame: "crop" })}
          >
            {t("4:5 Fill")}
          </button>
        </div>
      ) : null}

      {cur.kind === "media" ? (
        <PlatformMediaCell
          className={`ps-ig-photo${hasVid ? " is-reels" : draft.insFrame === "matte" ? " is-matte" : ""}`}
          media={cur.media}
          platform="ins"
          t={t}
          useFile={useFile}
          onRememberUrl={onRememberUrl}
          onCrop={() => onCrop(cur.segIdx, cur.mediaIdx, cur.media)}
        />
      ) : (
        <div className="ps-ig-photo">
          <div className="ps-ig-typo">{cur.text || t("Pure watermark-free card preview")}</div>
        </div>
      )}

      {slides.length > 1 ? (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 14px" }}>
          <button type="button" className="ps-mat-btn" disabled={clamped <= 0} onClick={() => onSlideChange(clamped - 1)}>
            ‹
          </button>
          <span style={{ fontFamily: "var(--ps-mono)", fontSize: 11.5 }}>
            {clamped + 1} / {slides.length}
          </span>
          <button type="button" className="ps-mat-btn" disabled={clamped >= slides.length - 1} onClick={() => onSlideChange(clamped + 1)}>
            ›
          </button>
        </div>
      ) : null}

      {onPatchDraft ? (
        <div className="ps-ig-caption-box">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5, marginBottom: 4 }}>
            <strong>{t("Instagram Caption")}</strong>
            <span className={`ps-char-meter${captionStats.overChars || captionStats.overHashtags ? " over" : ""}`}>
              {captionStats.length}/2200 · #{captionStats.hashtagCount}/30
            </span>
          </div>
          <textarea
            className="ps-ig-caption-input"
            rows={3}
            value={draft.caption}
            onChange={(e) => onPatchDraft({ caption: e.target.value })}
            placeholder={captionStats.effective.slice(0, 140) || t("Write an Instagram caption & hashtags…")}
          />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
            {(["#zuzalu", "#chiangmai", "#community"] as const).map((tag) => (
              <button
                key={tag}
                type="button"
                className="ps-mat-btn"
                onClick={() => {
                  const base = draft.caption.trim() || captionStats.effective;
                  if (base.includes(tag)) return;
                  onPatchDraft({ caption: `${base}${base ? " " : ""}${tag}` });
                }}
              >
                + {tag}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FeedLiveProof(props: {
  readonly draft: PostDraft;
  readonly platform: SocialPlatform;
  readonly handle: string;
  readonly name: string;
  readonly copiedKey?: string;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCrop: (segIdx: number, mediaIdx: number, m: MediaAttachment, pl: SocialPlatform) => void;
  readonly onCopyText?: (text: string, copyKey: string) => void;
}): ReactNode {
  const { draft, platform, handle, name, copiedKey, t, useFile, onRememberUrl, onCrop, onCopyText } = props;

  if (draft.format === "article" && (platform === "x" || platform === "fb")) {
    const long = articleToLongPostText(draft);
    return (
      <div className={`ps-x-feed${platform === "fb" ? " ps-fb-preview" : ""}`}>
        <div className="ps-x-post">
          <div className="ps-x-ava">{name.slice(0, 1).toUpperCase()}</div>
          <div>
            <div style={{ fontSize: 13 }}>
              <strong>{name}</strong> <span style={{ color: "var(--ps-ink-2)" }}>{handle}</span>
            </div>
            <div className="ps-x-body">{long.text}</div>
            {long.media.length > 0 ? (
              <div className="ps-x-grid">
                {keyedMedia(long.media.slice(0, platform === "fb" ? 10 : 4)).map((entry) => (
                  <PlatformMediaCell
                    key={entry.key}
                    className="ps-x-grid-cell"
                    media={entry.media}
                    platform={platform}
                    t={t}
                    useFile={useFile}
                    onRememberUrl={onRememberUrl}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const segs = draft.format === "article" ? articleToThreadSegments(draft, draft.updatedAt || 1) : draft.segments;
  const xTexts = platform === "x" && draft.format !== "article" ? buildXSegmentTexts(draft.segments, draft.xNumbered) : undefined;

  return (
    <div className={`ps-x-feed${platform === "fb" ? " ps-fb-preview" : ""}`} data-preview-kind={segs.length > 1 ? "thread" : "post"}>
      <div className="ps-row-meta" style={{ marginBottom: 8 }}>
        <span className="ps-kind-tag">{segs.length > 1 ? t("Thread") : t("Post")}</span>
      </div>
      {segs.map((seg, sIdx) => {
        const postText = xTexts?.[sIdx] ?? seg.text;
        const copyKey = `x-seg-${sIdx}`;
        return (
          <div key={seg.id} className="ps-x-post">
            <div className="ps-x-ava">{name.slice(0, 1).toUpperCase()}</div>
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
                <div>
                  <strong>{name}</strong> <span style={{ color: "var(--ps-ink-2)" }}>{handle}</span>
                </div>
                {platform === "x" && segs.length > 1 && onCopyText && postText.trim() ? (
                  <button type="button" className="ps-mat-btn" onClick={() => onCopyText(postText, copyKey)}>
                    {copiedKey === copyKey ? `✓ ${t("Copied")}` : t("Copy")}
                  </button>
                ) : null}
              </div>
              <div className="ps-x-body">{postText}</div>
              {seg.media.length > 0 ? (
                <div className="ps-x-grid">
                  {keyedMedia(seg.media).map((entry) => (
                    <PlatformMediaCell
                      key={entry.key}
                      className="ps-x-grid-cell"
                      media={entry.media}
                      platform={platform}
                      t={t}
                      useFile={useFile}
                      onRememberUrl={onRememberUrl}
                      {...(draft.format !== "article" ? { onCrop: () => onCrop(sIdx, entry.mediaIdx, entry.media, platform) } : {})}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PlatformMediaCell(props: {
  readonly className: string;
  readonly media: MediaAttachment;
  readonly platform: SocialPlatform;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCrop?: () => void;
}): ReactNode {
  const { className, media, platform, t, useFile, onRememberUrl, onCrop } = props;
  const variant = mediaForPlatform(media, platform);
  const src = sourceMediaOf(media);
  const url = useFile(variant.cid, variant.mime);
  const origUrl = useFile(src.cid, src.mime);
  const posterUrl = useFile(media.posterCid ?? "", media.posterMime ?? "image/jpeg");
  const isVid = isVideoMime(variant.mime);

  useEffect(() => {
    if (url) onRememberUrl(variant.cid, variant.mime, url);
    if (origUrl) onRememberUrl(src.cid, src.mime, origUrl);
  }, [onRememberUrl, origUrl, src.cid, src.mime, url, variant.cid, variant.mime]);

  return (
    <div className={className}>
      {isVid ? (
        url ? (
          <video src={url} poster={posterUrl} controls playsInline>
            <track kind="captions" />
          </video>
        ) : posterUrl ? (
          <img src={posterUrl} alt={media.alt ?? ""} />
        ) : null
      ) : url ? (
        <img src={url} alt={media.alt ?? ""} />
      ) : null}
      {isVid && media.durationMs ? <span className="ps-time-pill">{formatVideoDuration(media.durationMs)}</span> : null}
      {!isVid && onCrop ? (
        <div className="ps-cell-overlay">
          <button type="button" className="ps-preview-crop-btn" onClick={onCrop}>
            {t("Crop")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
