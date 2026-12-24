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
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  Copy,
  Crop,
  ExternalLink,
  Eye,
  FolderOpen,
  Globe,
  ImagePlus,
  Plus,
  Settings,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, type DragEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { articleToLongPostText, articleToThreadSegments, draftHasArticleContent } from "../article.ts";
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
  type PostDeckChapter,
  type PostDraft,
  type PostRelations,
  type PostSnapshot,
  type PublishOutcome,
  type PublishResult,
  type RecordManualPublishInput,
  type ReplyEntry,
  resolvedMaterialWorkKind,
  type SetAccountGrantInput,
  type SocialAccount,
  type SocialPlatform,
  sameTarget,
  sourceMediaOf,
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
import { type ArticleEditorHandle, SubstackArticleEditor } from "./article-editor.tsx";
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
import { copyImageSourceToClipboard, copyText } from "./cards.ts";
import { type CropApplyScope, type CropRequest, type CropResult, CropSheet } from "./crop-sheet.tsx";
import { extractDeckAssetsForDraft, hydrateMaterialArticleBlocks } from "./deck-slides.ts";
import { LinkEvent } from "./link-event.tsx";
import { SourceLoupe } from "./loupe.tsx";
import { MaterialsDrawer, type MaterialsDrawerTab } from "./materials-drawer.tsx";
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
export type MobilePane = "sources" | "write" | "preview";
export type ProofTab = "x" | "x-article" | "substack" | "ins" | "bsky" | "threads" | "farcaster" | "fb";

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

function shortDraftKindLabel(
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
  mobilePane: MobilePane;
  selectedId: string;
  activeReplyUid: string;
  proofTab: ProofTab;
  scope: string;
}

const DEFAULT_POST_UI: PostUiState = {
  module: "content",
  mobilePane: "write",
  selectedId: "",
  activeReplyUid: "",
  proofTab: "x",
  scope: "",
};

export interface PostUiActions {
  setModule(module: StudioModule): void;
  setMobilePane(mobilePane: MobilePane): void;
  setSelectedId(selectedId: string): void;
  setActiveReplyUid(activeReplyUid: string): void;
  setProofTab(proofTab: ProofTab): void;
  setScope(scope: string): void;
}

const fallbackPostStore: SourceHook<PostUiState> = (pick) => pick(DEFAULT_POST_UI);

export const postUiStore = () =>
  defineStore({
    init: (): PostUiState => ({ ...DEFAULT_POST_UI }),
    actions: {
      setModule(state, module: StudioModule) {
        state.module = module;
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
      setMobilePane: (mobilePane) => setLocal((s) => ({ ...s, mobilePane })),
      setSelectedId: (selectedId) => setLocal((s) => ({ ...s, selectedId })),
      setActiveReplyUid: (activeReplyUid) => setLocal((s) => ({ ...s, activeReplyUid })),
      setProofTab: (proofTab) => setLocal((s) => ({ ...s, proofTab })),
      setScope: (scope) => setLocal((s) => ({ ...s, scope })),
    }),
    [],
  );
  const stored = (useStore ?? fallbackPostStore)((s) => s);
  if (useStore && actions) return { ui: stored, uiActions: actions };
  return { ui: local, uiActions: localActions };
}

export type PostPageProps = MainProps<PostFace, "post"> & PostStoreProps;

const POST_PICTURE = { app: { icon: "p-logographos", color: "blue" } } as const;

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

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

const SHORT_MEDIA_MIME = "application/x-pol-short-media";
const SHORT_POST_MAX_MEDIA = 4;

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
    deleteDraft,
    setSlotTimes,
    attachFile,
    saveCroppedMedia,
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
    loadTapeQuotes,
    createDraftFromRefs,
    createEventDraft,
    backTo,
    loadDeckChapters,
    createDraftFromDeck,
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
  const { module, mobilePane, selectedId, activeReplyUid, proofTab: selectedProofTab, scope: rawScope } = ui;

  const shelf = module === "content" || module === "calendar" || module === "replies" || module === "history";
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [shortMaterialsOpen, setShortMaterialsOpen] = useState(false);
  const [shortMaterialsTab, setShortMaterialsTab] = useState<MaterialsDrawerTab>("photos");
  const [shortPreviewOpen, setShortPreviewOpen] = useState(false);
  const [originPage, setOriginPage] = useState<Shelf>("content");
  const [accountsBack, setAccountsBack] = useState<"shelf" | "edit">("shelf");
  const [returnExternal, setReturnExternal] = useState(false);
  const [openNote, setOpenNote] = useState<{ key: string; by: string }>();
  const [confirmDeleteNoteKey, setConfirmDeleteNoteKey] = useState("");
  const [confirmDeleteDraftId, setConfirmDeleteDraftId] = useState("");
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
  const [cropTarget, setCropTarget] = useState<CropTarget | null>(null);
  const [undoEntry, setUndoEntry] = useState<{ readonly label: string; readonly prev: PostDraft } | null>(null);
  const [copiedKey, setCopiedKey] = useState("");
  const [polishingArticle, setPolishingArticle] = useState(false);
  const [editingTagOpen, setEditingTagOpen] = useState(false);
  const [tagDraftInput, setTagDraftInput] = useState("");
  const [customChannelOpen, setCustomChannelOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetSegIdxRef = useRef<number | null>(null);
  const dragMediaRef = useRef<{ readonly segIdx: number; readonly mediaIdx: number } | null>(null);
  const [draggingMedia, setDraggingMedia] = useState<{ readonly segIdx: number; readonly mediaIdx: number } | null>(null);
  const [mediaDropSegIdx, setMediaDropSegIdx] = useState<number | null>(null);
  const [mediaDropThumb, setMediaDropThumb] = useState<{ readonly segIdx: number; readonly mediaIdx: number } | null>(null);
  const [addingFile, setAddingFile] = useState(false);
  const articleEditorRef = useRef<ArticleEditorHandle | null>(null);
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const mediaUrlsRef = useRef<Map<string, string>>(new Map());
  const handledSubRef = useRef("");
  const prevSubRef = useRef((props.sub ?? "").trim());
  const handledDraftParamRef = useRef("");
  const lastSyncedSearchRef = useRef("");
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
  const scopedReplies = useMemo(
    () => scopeReplies(scope, views, snap.platforms, snap.replies),
    [scope, snap.platforms, snap.replies, views],
  );
  const scopedNotes = useMemo(() => scopeNotes(scope, views, snap.platforms, snap.posted), [scope, snap.platforms, snap.posted, views]);

  const activeDraft: PostDraft | undefined = useMemo(() => scopedDrafts.find((d) => d.id === selectedId), [scopedDrafts, selectedId]);
  const lastShortTrayDraftRef = useRef(activeDraft?.id);
  useEffect(() => {
    if (lastShortTrayDraftRef.current !== activeDraft?.id) {
      lastShortTrayDraftRef.current = activeDraft?.id;
      setShortMaterialsOpen(false);
      setShortPreviewOpen(false);
    }
  }, [activeDraft?.id]);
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
      const firstTarget = targetDraft.targets[0];
      if (
        !hasZuPostEditions() &&
        !multiple &&
        targetDraft.targets.length === 1 &&
        firstTarget &&
        reviewAccounts.some((a) => targetKey(a) === targetKey(firstTarget)) &&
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
        setPublishSheetOpen(true);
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
    const rankOf = (lang: string): number => {
      if (lang === "und") return 999;
      const idx = ADD_LANGUAGE_CHOICES.findIndex((c) => c.code === lang);
      return idx >= 0 ? idx : 100;
    };
    list.sort((a, b) => rankOf(a.lang) - rankOf(b.lang) || a.lang.localeCompare(b.lang) || a.id.localeCompare(b.id));
    return list;
  }, [activeDraft, allMaterials, snap.drafts]);
  const materializeWorkEdition = async (
    ed: PublishEditionOption,
    targetsOverride?: readonly DraftTarget[],
  ): Promise<PostDraft | undefined> => {
    if (ed.draft) return ed.draft;
    if (!ed.source || !createDraftFromDeck || closed) return undefined;
    const targets = [...(targetsOverride ?? activeDraft?.targets ?? [])];
    const id = await createDraftFromDeck({
      itemId: ed.source.id,
      format: "article",
      ...(ed.lang !== "und" ? { preferredLang: ed.lang, exactLang: true } : {}),
      targets,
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
    if (!target.includes("?")) lastSyncedSearchRef.current = "";
    go(withOriginBack(target), { replace });
  };
  const syncWorkRoute = (opts: { readonly workRef?: string; readonly lang?: string; readonly draftId?: string }): void => {
    if (!canSyncAccountsRoute) return;
    if (opts.workRef) {
      const cleanLang = opts.lang && opts.lang !== "und" ? opts.lang : "";
      const langParam = cleanLang ? `&lang=${encodeURIComponent(cleanLang)}` : "";
      const nextSearch = `?work=${encodeURIComponent(opts.workRef)}${langParam}`;
      lastSyncedSearchRef.current = nextSearch;
      syncPostRoute(`/post${nextSearch}` as InternalRoute, true);
      return;
    }
    if (opts.draftId) {
      const nextSearch = `?draft=${encodeURIComponent(opts.draftId)}`;
      lastSyncedSearchRef.current = nextSearch;
      syncPostRoute(`/post${nextSearch}` as InternalRoute, true);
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
      const freshDraft: PostDraft = {
        id,
        ...(activeDraft.workKind ? { workKind: activeDraft.workKind } : {}),
        format,
        lang: targetLang,
        editionSource: anchor,
        title: "",
        subtitle: "",
        lead: "",
        blocks: [],
        segments: format === "short" ? [{ id: newKey(now + 1, "seg"), text: "", media: [] }] : [],
        targets: activeDraft.targets,
        channel: activeDraft.channel,
        insDark: activeDraft.insDark,
        insTheme: activeDraft.insTheme,
        insCover: activeDraft.insCover,
        insFrame: activeDraft.insFrame,
        xNumbered: activeDraft.xNumbered,
        caption: "",
        tag: activeDraft.tag,
        pinned: false,
        updatedAt: now + 1,
        ...creditsOf(activeDraft),
        ...(activeDraft.event ? { event: activeDraft.event } : {}),
        from: nextFrom,
        submitted: false,
        withdrawn: false,
      };
      try {
        await saveDraft(freshDraft);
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
    const normalizedSearch = search ? (search.startsWith("?") ? search : `?${search}`) : "";
    if (lastSyncedSearchRef.current && normalizedSearch === lastSyncedSearchRef.current) {
      lastSyncedSearchRef.current = "";
      if (wantedWork) handledDraftParamRef.current = JSON.stringify([move, "work", wantedWork, wantedLang ?? ""]);
      else {
        const wanted = searchParams.get("draft")?.trim();
        if (wanted) handledDraftParamRef.current = JSON.stringify([move, wanted]);
      }
      return;
    }
    if (wantedWork) {
      const workKey = JSON.stringify([move, "work", wantedWork, wantedLang ?? ""]);
      if (handledDraftParamRef.current === workKey) return;
      const matchesLang = (d: PostDraft) => !wantedLang || draftLanguage(d) === wantedLang;
      const matchingDraft =
        snap.drafts.find((d) => !d.withdrawn && d.editionSource === wantedWork && matchesLang(d)) ??
        snap.drafts.find((d) => !d.withdrawn && Boolean(d.from?.includes(wantedWork)) && matchesLang(d));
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
  }, [snap.drafts, snap.posted, allMaterials, uiActions, recapTarget, move, search, searchParams, sentBy, sentKey, backFrom, t, toast]);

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

  const activeEntityName = useMemo(() => {
    if (scope === "all" || (scope === "" && module === "edit" && hasMultipleScopes)) return t("All Accounts");
    if (scope === "city") return cityName;
    if (scope.startsWith("entity:")) {
      return views.find((v) => v.scope === scope)?.entity.name ?? t("Entity");
    }
    return snap.me ? names.of(snap.me) : t("Personal");
  }, [cityName, names, scope, snap.me, t, views, module, hasMultipleScopes]);

  const eventChannels = useMemo(() => channels.filter((c) => c.kind === "event"), [channels]);

  const visiblePhotos = useMemo(() => allMaterials.filter((m) => m.kind === "image"), [allMaterials]);

  const usedRefs = useMemo(() => {
    const set = new Set<string>(activeDraft?.from ?? []);
    for (const s of activeDraft?.segments ?? []) {
      for (const m of s.media) if (m.fromRef) set.add(m.fromRef);
    }
    for (const b of activeDraft?.blocks ?? []) {
      if (b.media?.fromRef) set.add(b.media.fromRef);
      for (const g of b.gallery ?? []) if (g.fromRef) set.add(g.fromRef);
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
    const fullCite = credit && !cite?.includes(credit) ? (cite ? `${cite} · ${credit}` : credit) : cite;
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
          uiActions.setModule("edit");
          uiActions.setMobilePane("write");
          syncWorkRoute({ workRef: item.ref, ...(preferredLang ? { lang: preferredLang } : {}), draftId: id });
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
      if (effectiveFormat === "article") {
        uiActions.setModule("edit");
        uiActions.setMobilePane("write");
        syncWorkRoute({ workRef: input.item.ref, ...(input.preferredLang ? { lang: input.preferredLang } : {}), draftId: id });
      } else {
        uiActions.setProofTab("x");
      }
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
      uiActions.setModule("edit");
      uiActions.setMobilePane("write");
      syncWorkRoute({
        workRef: input.item.ref,
        ...(hydrated.lang ? { lang: hydrated.lang } : input.preferredLang ? { lang: input.preferredLang } : {}),
      });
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

  const readDraggedShortMedia = (dt: DataTransfer | null | undefined): { readonly segIdx: number; readonly mediaIdx: number } | null => {
    const raw = dt?.getData?.(SHORT_MEDIA_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { segIdx?: unknown; mediaIdx?: unknown };
        if (typeof parsed.segIdx === "number" && typeof parsed.mediaIdx === "number") {
          return { segIdx: parsed.segIdx, mediaIdx: parsed.mediaIdx };
        }
      } catch {
        return dragMediaRef.current;
      }
    }
    return dragMediaRef.current;
  };

  const isShortMediaDrag = (dt: DataTransfer | null | undefined): boolean => {
    if (dragMediaRef.current) return true;
    const types = dt?.types;
    return Boolean(types && Array.from(types).includes(SHORT_MEDIA_MIME));
  };

  const clearMediaDrag = (): void => {
    dragMediaRef.current = null;
    setDraggingMedia(null);
    setMediaDropSegIdx(null);
    setMediaDropThumb(null);
  };

  const moveShortMedia = (fromSegIdx: number, mediaIdx: number, toSegIdx: number, insertAt?: number): void => {
    if (!activeDraft) return;
    const fromSeg = activeDraft.segments[fromSegIdx];
    const toSeg = activeDraft.segments[toSegIdx];
    const item = fromSeg?.media[mediaIdx];
    if (!fromSeg || !toSeg || !item) return;
    if (fromSegIdx === toSegIdx) {
      if (insertAt === undefined || insertAt === mediaIdx) return;
      const nextMedia = [...fromSeg.media];
      const [moved] = nextMedia.splice(mediaIdx, 1);
      if (!moved) return;
      nextMedia.splice(Math.max(0, Math.min(insertAt, nextMedia.length)), 0, moved);
      const nextSegs = activeDraft.segments.map((s, i) => (i === fromSegIdx ? { ...s, media: nextMedia } : s));
      commitDraft({ ...activeDraft, segments: nextSegs });
      return;
    }
    if (toSeg.media.length >= SHORT_POST_MAX_MEDIA) {
      toast(t("A post can hold up to 4 media items."));
      return;
    }
    const nextSegs = activeDraft.segments.map((s, i) => {
      if (i === fromSegIdx) return { ...s, media: s.media.filter((_, k) => k !== mediaIdx) };
      if (i === toSegIdx) return { ...s, media: [...s.media, item] };
      return s;
    });
    setFocusedIdx(toSegIdx);
    commitDraft({ ...activeDraft, segments: nextSegs });
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = e.target.files ? [...e.target.files] : [];
    e.target.value = "";
    const targetSegIdx = uploadTargetSegIdxRef.current;
    uploadTargetSegIdxRef.current = null;
    if (!activeDraft || files.length === 0) return;
    const uploadedList: MediaAttachment[] = [];
    for (const file of files) {
      try {
        uploadedList.push(await attachFile(file));
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err));
      }
    }
    if (uploadedList.length === 0) return;
    if (activeDraft.format === "article") {
      for (const uploaded of uploadedList) insertMediaIntoDraft(uploaded);
      return;
    }
    const segs = [...activeDraft.segments];
    const rawIdx = targetSegIdx ?? focusedIdx;
    const idx = Math.min(Math.max(0, rawIdx), Math.max(0, segs.length - 1));
    const cur = segs[idx] ?? { id: newKey(snap.now || Date.now(), "seg"), text: "", media: [] };
    segs[idx] = { ...cur, media: [...cur.media, ...uploadedList].slice(0, 10) };
    commitDraft({ ...activeDraft, segments: segs }, t("Attached media"));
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
    const firstVideoIssue = targetVideoIssues[0];
    if (firstVideoIssue) {
      toast(firstVideoIssue.message);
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
    if (activeDraft?.format !== "article" || polishingArticle) return;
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
      for (const blk of blocks) {
        const blkText = blk.text;
        if (blk.kind !== "paragraph" || !blkText?.trim()) {
          nextBlocks.push(blk);
          continue;
        }
        const rewritten = (await polishSegment(blkText, "article")).trim();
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
    setConfirmDeleteDraftId("");
    setShortMaterialsOpen(false);
    setShortPreviewOpen(false);
    setUndoEntry(null);
    uiActions.setSelectedId(id);
    uiActions.setMobilePane("write");
    uiActions.setModule("edit");
    if (routeMeta?.workRef) {
      syncWorkRoute({ workRef: routeMeta.workRef, ...(routeMeta.lang ? { lang: routeMeta.lang } : {}) });
    } else {
      syncWorkRoute({ draftId: id });
    }
  };
  const handleDeleteActiveDraft = async (draft: PostDraft): Promise<void> => {
    if (closed || busy) return;
    setBusy(true);
    try {
      await deleteDraft(draft.id);
      setConfirmDeleteDraftId("");
      setDetailsOpen(false);
      setUndoEntry(null);
      setEditionSheet(undefined);
      const sibling = workEditions.find((ed) => ed.draft && ed.draft.id !== draft.id)?.draft;
      if (sibling) {
        chooseDraft(sibling.id);
      } else {
        uiActions.setSelectedId("");
        uiActions.setModule(originPage);
        syncPostRoute(shelfPathOf(originPage), true);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : t("Couldn’t finish. Try again."));
    } finally {
      setBusy(false);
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

      <div className={`ps-studio-layout${isArticle ? " is-article" : ""}`} data-mpane={mobilePane}>
        <main className={`ps-center-well${isArticle ? " is-article" : ""}`}>
          {activeDraft ? (
            isArticle ? (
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
                  <div className="ps-edition-bar is-article">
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
                            <button
                              key={draft.id}
                              type="button"
                              className="ps-link-inline"
                              onClick={() => uiActions.setSelectedId(draft.id)}
                            >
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

                <SubstackArticleEditor
                  key={`${activeDraft.id}:${recordingRef ?? ""}`}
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
                  archiveMaterials={archiveMaterials}
                  privateMaterials={privateMaterials}
                  tapeQuotes={tapeQuotes}
                  copiedKey={copiedKey}
                  t={t}
                  useFile={useFile}
                  onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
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
              <div className={`ps-substack-desk ps-short-desk${shortMaterialsOpen || shortPreviewOpen ? " has-tray" : ""}`}>
                <div className="ps-substack-main">
                  <div className="ps-short-stage">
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
                          <button
                            type="button"
                            className="ps-primary-cta"
                            disabled={busy}
                            onClick={() => setPublishConfirmDraft(activeDraft)}
                          >
                            {t("Send Remaining")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    {!audioDraft ? (
                      <div className="ps-edition-bar is-short">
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

                    <div className="ps-paper-card">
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
                            <section
                              key={seg.id}
                              aria-label={`${t("Post")} ${sIdx + 1}`}
                              className={`ps-thread-node ps-seg-row${focusedIdx === sIdx ? " focused" : ""}${isLast ? " last" : ""}${mediaDropSegIdx === sIdx ? " is-media-drop" : ""}`}
                              onDragOver={(e) => {
                                if (!isShortMediaDrag(e.dataTransfer)) return;
                                e.preventDefault();
                                if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                                if (dragMediaRef.current?.segIdx !== sIdx) setMediaDropSegIdx(sIdx);
                              }}
                              onDragLeave={(e) => {
                                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                  setMediaDropSegIdx((cur) => (cur === sIdx ? null : cur));
                                }
                              }}
                              onDrop={(e) => {
                                const src = readDraggedShortMedia(e.dataTransfer);
                                if (!src) return;
                                e.preventDefault();
                                clearMediaDrag();
                                if (src.segIdx !== sIdx) moveShortMedia(src.segIdx, src.mediaIdx, sIdx);
                              }}
                            >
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
                                  placeholder={sIdx === 0 ? t("Start writing…") : t("Continue thread…")}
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
                                          const last = segs[segs.length - 1];
                                          if (last) {
                                            segs[segs.length - 1] = {
                                              ...last,
                                              text: last.text.includes(leadFirstUrl)
                                                ? last.text
                                                : [last.text.trim(), leadFirstUrl].filter(Boolean).join("\n\n"),
                                            };
                                          }
                                        }
                                        commitDraft({ ...activeDraft, segments: segs }, t("Moved link to end"));
                                      }}
                                    >
                                      {t("Move Link to End")}
                                    </button>
                                  </div>
                                ) : null}

                                {seg.media.length > 0 ? (
                                  <div className="ps-seg-media" data-count={Math.min(seg.media.length, 4)}>
                                    {keyedMedia(seg.media).map((entry) => (
                                      <DraftAttachmentThumb
                                        key={entry.key}
                                        attachment={entry.media}
                                        t={t}
                                        useFile={useFile}
                                        dragging={draggingMedia?.segIdx === sIdx && draggingMedia.mediaIdx === entry.mediaIdx}
                                        dropTarget={mediaDropThumb?.segIdx === sIdx && mediaDropThumb.mediaIdx === entry.mediaIdx}
                                        canMoveUp={activeDraft.segments.length > 1 && sIdx > 0}
                                        canMoveDown={activeDraft.segments.length > 1 && sIdx < activeDraft.segments.length - 1}
                                        onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                                        onCrop={() => openCropForDraftMedia(sIdx, entry.mediaIdx, entry.media, "all")}
                                        onRemove={() => {
                                          const next = activeDraft.segments.map((x, i) =>
                                            i === sIdx ? { ...x, media: x.media.filter((_, k) => k !== entry.mediaIdx) } : x,
                                          );
                                          commitDraft({ ...activeDraft, segments: next }, t("Removed attachment"));
                                        }}
                                        onMoveUp={() => moveShortMedia(sIdx, entry.mediaIdx, sIdx - 1)}
                                        onMoveDown={() => moveShortMedia(sIdx, entry.mediaIdx, sIdx + 1)}
                                        onDragStart={(e) => {
                                          const payload = { segIdx: sIdx, mediaIdx: entry.mediaIdx };
                                          dragMediaRef.current = payload;
                                          setDraggingMedia(payload);
                                          if (e.dataTransfer) {
                                            e.dataTransfer.effectAllowed = "move";
                                            e.dataTransfer.setData(SHORT_MEDIA_MIME, JSON.stringify(payload));
                                          }
                                        }}
                                        onDragEnd={clearMediaDrag}
                                        onDragOver={(e) => {
                                          if (!isShortMediaDrag(e.dataTransfer)) return;
                                          e.preventDefault();
                                          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                                          if (dragMediaRef.current?.segIdx === sIdx && dragMediaRef.current.mediaIdx !== entry.mediaIdx) {
                                            e.stopPropagation();
                                            setMediaDropSegIdx(null);
                                            setMediaDropThumb({ segIdx: sIdx, mediaIdx: entry.mediaIdx });
                                          }
                                        }}
                                        onDragLeave={(e) => {
                                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                            setMediaDropThumb((cur) =>
                                              cur?.segIdx === sIdx && cur.mediaIdx === entry.mediaIdx ? null : cur,
                                            );
                                          }
                                        }}
                                        onDrop={(e) => {
                                          const src = readDraggedShortMedia(e.dataTransfer);
                                          if (!src) return;
                                          e.preventDefault();
                                          e.stopPropagation();
                                          clearMediaDrag();
                                          if (src.segIdx === sIdx) moveShortMedia(src.segIdx, src.mediaIdx, sIdx, entry.mediaIdx);
                                          else moveShortMedia(src.segIdx, src.mediaIdx, sIdx);
                                        }}
                                      />
                                    ))}
                                  </div>
                                ) : null}

                                <div className="ps-node-footer ps-seg-foot">
                                  <div className="ps-seg-foot-left">
                                    <button
                                      type="button"
                                      className="ps-seg-media-btn"
                                      aria-label={t("Media")}
                                      title={t("Media")}
                                      onClick={() => {
                                        setFocusedIdx(sIdx);
                                        uploadTargetSegIdxRef.current = sIdx;
                                        fileInputRef.current?.click();
                                      }}
                                    >
                                      <ImagePlus size={15} aria-hidden="true" />
                                    </button>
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
                            </section>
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
                  </div>
                </div>

                <MaterialsDrawer
                  open={shortMaterialsOpen}
                  tab={shortMaterialsTab}
                  onTabChange={setShortMaterialsTab}
                  onClose={() => setShortMaterialsOpen(false)}
                  archiveMaterials={archiveMaterials}
                  privateMaterials={privateMaterials}
                  tapeQuotes={tapeQuotes}
                  activeLang={draftLanguage(activeDraft)}
                  articlePreviews={previews}
                  usedRefs={usedRefs}
                  t={t}
                  useFile={useFile}
                  onRememberUrl={(cid, mime, url) => mediaUrlsRef.current.set(`${cid}|${mime}`, url)}
                  onInsertMedia={(media, caption) => insertMediaIntoDraft(media, caption)}
                  onInsertQuote={(text, cite, fromRef) => insertQuoteIntoDraft(text, cite, fromRef)}
                  onInsertText={(text, fromRef) => insertTextIntoDraft(text, fromRef)}
                  onImportManuscript={(item, lang) => void handleQuickAddMaterial(item, lang)}
                  onOpenSource={(item) => setLoupeItem(item)}
                  onTriggerUpload={() => fileInputRef.current?.click()}
                  onSaveMedia={saveCroppedMedia}
                  onLoadQuotes={loadTapeQuotes}
                  {...(readMaterialFile ? { onReadMaterialFile: readMaterialFile } : {})}
                />

                {shortPreviewOpen ? (
                  <section
                    aria-label={t("Preview")}
                    className="ps-inline-tray ps-short-preview-tray"
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && !e.defaultPrevented) {
                        e.stopPropagation();
                        setShortPreviewOpen(false);
                      }
                    }}
                  >
                    <div className="ps-inline-tray-nav ps-short-preview-nav">
                      <div className="ps-stage-tabs" role="tablist">
                        {(
                          [
                            ["x", "X"],
                            ["ins", "Instagram"],
                            ["bsky", "Bluesky"],
                            ["threads", "Threads"],
                            ["farcaster", "Farcaster"],
                            ["fb", "Facebook"],
                          ] as const
                        ).map(([id, label]) => (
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
                      <button type="button" className="ps-icon-btn" aria-label={t("Close")} onClick={() => setShortPreviewOpen(false)}>
                        <X size={17} aria-hidden="true" />
                      </button>
                    </div>
                    <div className="ps-inline-tray-body">
                      <div className="ps-device-card">
                        {proofTab === "ins" ? (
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
                                    {copiedKey === "x-post" ? (
                                      <Check size={13.5} aria-hidden="true" />
                                    ) : (
                                      <Copy size={13.5} aria-hidden="true" />
                                    )}
                                    <span>{copiedKey === "x-post" ? t("Copied") : t("Copy Text")}</span>
                                  </button>
                                  <a
                                    href="https://x.com/compose/post"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="ps-ghost-btn accent"
                                  >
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
                    </div>
                  </section>
                ) : null}

                <div className="ps-ed-corner-dock">
                  <button
                    type="button"
                    className={shortPreviewOpen ? "ps-ed-dock-btn on" : "ps-ed-dock-btn"}
                    aria-label={t("Preview")}
                    title={t("Preview")}
                    aria-expanded={shortPreviewOpen}
                    aria-pressed={shortPreviewOpen}
                    onClick={() => {
                      setShortPreviewOpen((v) => {
                        const next = !v;
                        if (next) setShortMaterialsOpen(false);
                        return next;
                      });
                    }}
                  >
                    <Eye size={17} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={shortMaterialsOpen ? "ps-ed-dock-btn on" : "ps-ed-dock-btn"}
                    aria-label={t("Materials")}
                    title={t("Materials")}
                    aria-expanded={shortMaterialsOpen}
                    aria-pressed={shortMaterialsOpen}
                    onClick={() => {
                      setShortMaterialsOpen((v) => {
                        const next = !v;
                        if (next) setShortPreviewOpen(false);
                        return next;
                      });
                    }}
                  >
                    <FolderOpen size={17} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={detailsOpen ? "ps-ed-dock-btn on" : "ps-ed-dock-btn"}
                    aria-label={t("Settings")}
                    title={t("Settings")}
                    aria-pressed={detailsOpen}
                    onClick={() => setDetailsOpen(true)}
                  >
                    <Settings size={17} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )
          ) : null}
        </main>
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
        onDeleteDraft={async (draftId) => {
          if (closed) return;
          await deleteDraft(draftId);
          if (selectedId === draftId) uiActions.setSelectedId("");
        }}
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
          onConvertPublication={(mat) => void handleQuickAddMaterial(mat)}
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
        <Sheet
          open={detailsOpen}
          onOpenChange={(open) => {
            setDetailsOpen(open);
            if (!open) setConfirmDeleteDraftId("");
          }}
          title={t("Settings")}
          closeLabel={t("Close")}
        >
          <div className="ps-ed-settings-sheet">
            {isArticle ? (
              <>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept={CAMERA_IMAGE_ACCEPT}
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file || closed) return;
                    void attachFile(file)
                      .then((media) => {
                        const prevBlocks = activeDraft.blocks ?? [];
                        const existing = prevBlocks.find((b) => b.cover && b.media);
                        const nextBlocks: ArticleBlock[] = existing
                          ? prevBlocks.map((b) => (b.id === existing.id ? { ...b, media } : b))
                          : [{ id: newKey(snap.now || Date.now(), "cov"), kind: "image", cover: true, media }, ...prevBlocks];
                        commitDraft({ ...activeDraft, blocks: nextBlocks });
                      })
                      .catch((err: unknown) => toast(err instanceof Error ? err.message : t("Couldn’t finish. Try again.")));
                  }}
                />
                {(() => {
                  const coverBlock = activeDraft.blocks?.find((b) => b.cover && b.media);
                  const titleVal = activeDraft.title ?? "";
                  const descVal = activeDraft.subtitle !== undefined ? activeDraft.subtitle : (activeDraft.lead ?? "");
                  const hasArchivePhotos = allMaterials.some((m) => Boolean(m.cid && m.mime?.startsWith("image/")));
                  return (
                    <>
                      <div className="ps-ed-settings-section">
                        <span className="ps-ed-field-label">{t("Cover")}</span>
                        <div className={`ps-ed-cover-frame${coverBlock?.media ? " has-cover" : ""}`}>
                          {coverBlock?.media ? (
                            <SettingsCoverPreview media={coverBlock.media} alt={titleVal || t("Cover")} useFile={useFile} />
                          ) : (
                            <>
                              <ImagePlus size={22} className="ps-ed-cover-icon" aria-hidden="true" />
                              <div className="ps-ed-cover-btns">
                                <button
                                  type="button"
                                  className="ps-mat-btn accent"
                                  disabled={closed || busy}
                                  onClick={() => coverInputRef.current?.click()}
                                >
                                  <Upload size={13} aria-hidden="true" />
                                  <span>{t("Select Image")}</span>
                                </button>
                                {hasArchivePhotos ? (
                                  <button
                                    type="button"
                                    className="ps-mat-btn"
                                    disabled={closed || busy}
                                    onClick={() => {
                                      setDetailsOpen(false);
                                      articleEditorRef.current?.openMaterials?.("photos");
                                    }}
                                  >
                                    {t("From Archive")}
                                  </button>
                                ) : null}
                              </div>
                            </>
                          )}
                        </div>
                        {coverBlock?.media ? (
                          <div className="ps-ed-cover-actions">
                            <button
                              type="button"
                              className="ps-meta-chip"
                              disabled={closed || busy}
                              onClick={() => coverInputRef.current?.click()}
                            >
                              <Upload size={12} aria-hidden="true" />
                              <span>{t("Replace")}</span>
                            </button>
                            <button
                              type="button"
                              className="ps-meta-chip"
                              disabled={closed || busy}
                              onClick={() => {
                                const m = coverBlock.media;
                                if (!m) return;
                                const src = sourceMediaOf(m);
                                setDetailsOpen(false);
                                setCropTarget({
                                  kind: "block",
                                  blockId: coverBlock.id,
                                  attachment: m,
                                  request: {
                                    id: `blk-${coverBlock.id}`,
                                    sourceCid: src.cid,
                                    sourceMime: src.mime,
                                    currentCid: m.cid,
                                    currentMime: m.mime,
                                    ...(coverBlock.caption ? { alt: coverBlock.caption } : {}),
                                    fallbackPlatform: "x",
                                    hasGlobalCrop: Boolean(m.originalCid && m.originalCid !== m.cid),
                                    hasPlatformCrop: (pl) => Boolean(m.variants?.[pl]),
                                  },
                                });
                              }}
                            >
                              <Crop size={12} aria-hidden="true" />
                              <span>{t("Crop")}</span>
                            </button>
                            <button
                              type="button"
                              className="ps-meta-chip"
                              disabled={closed || busy}
                              onClick={() => {
                                const nextBlocks = (activeDraft.blocks ?? []).filter((b) => !(b.cover && b.media));
                                commitDraft({ ...activeDraft, blocks: nextBlocks });
                              }}
                            >
                              <Trash2 size={12} aria-hidden="true" />
                              <span>{t("Remove")}</span>
                            </button>
                          </div>
                        ) : null}
                      </div>

                      <div className="ps-ed-settings-section">
                        <span className="ps-ed-field-label">{t("Preview")}</span>
                        <div className="ps-ed-field">
                          <div className="ps-ed-field-head">
                            <label htmlFor="ps-settings-title">{t("Title")}</label>
                            <span className={`ps-ed-counter${titleVal.length > 60 ? " is-over" : ""}`}>{titleVal.length} / 60</span>
                          </div>
                          <input
                            id="ps-settings-title"
                            type="text"
                            className="ps-ed-field-input"
                            disabled={closed || busy}
                            value={titleVal}
                            onChange={(e) => commitDraft({ ...activeDraft, title: e.target.value })}
                          />
                        </div>
                        <div className="ps-ed-field">
                          <div className="ps-ed-field-head">
                            <label htmlFor="ps-settings-desc">{t("Description")}</label>
                            <span className={`ps-ed-counter${descVal.length > 160 ? " is-over" : ""}`}>{descVal.length} / 160</span>
                          </div>
                          <textarea
                            id="ps-settings-desc"
                            rows={3}
                            className="ps-ed-field-input ps-ed-field-area"
                            disabled={closed || busy}
                            value={descVal}
                            onChange={(e) => {
                              const v = e.target.value;
                              commitDraft(
                                isRecap || activeDraft.subtitle !== undefined
                                  ? { ...activeDraft, subtitle: v }
                                  : { ...activeDraft, subtitle: v, lead: v },
                              );
                            }}
                          />
                        </div>
                      </div>
                    </>
                  );
                })()}
              </>
            ) : null}

            <div className="ps-ed-settings-meta">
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

              {!isArticle &&
              (activeDraft.targets.some((tg) => tg.platform === "farcaster") ||
                snap.platforms.some((p) => p.platform === "farcaster" && p.connected) ||
                proofTab === "farcaster") ? (
                <div className="ps-ed-settings-section">
                  <span className="ps-ed-field-label">Farcaster /channel</span>
                  <div className="ps-fc-channel-bar">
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
                </div>
              ) : null}
            </div>
            {!closed ? (
              <div className="ps-ed-settings-danger">
                {confirmDeleteDraftId === activeDraft.id ? (
                  <>
                    <button type="button" className="ps-ghost-btn" disabled={busy} onClick={() => setConfirmDeleteDraftId("")}>
                      {t("Cancel")}
                    </button>
                    <button
                      type="button"
                      className="ps-ghost-btn danger"
                      disabled={busy}
                      onClick={() => void handleDeleteActiveDraft(activeDraft)}
                    >
                      {t("Confirm Delete")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="ps-ghost-btn danger"
                    disabled={busy}
                    onClick={() => setConfirmDeleteDraftId(activeDraft.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>{t("Delete Draft")}</span>
                  </button>
                )}
              </div>
            ) : null}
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
          canSaveXDrafts={Boolean(pushXArticleDraft)}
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
                const tgt = sel.target;
                if (!tgt) return [];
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
            const grouped = new Map<string, { ed?: PublishEditionOption; sample: PublishSelection; targets: DraftTarget[] }>();
            for (const sel of selections) {
              if (!sel.target) continue;
              const ed = workEditions.find((e) => e.id === sel.editionId);
              const key = JSON.stringify([ed?.id ?? activeDraft.id, sel.format ?? "", sel.customNote ?? ""]);
              const entry = grouped.get(key) ?? { ...(ed ? { ed } : {}), sample: sel, targets: [] };
              entry.targets.push(sel.target);
              grouped.set(key, entry);
            }
            for (const { ed, sample, targets } of grouped.values()) {
              if (ed && !ed.draft && ed.source) {
                const created = await materializeWorkEdition(ed, targets);
                if (created) await handleScheduleAt(runAt, created);
                continue;
              }
              const base = ed?.draft ?? activeDraft;
              const tailored = applySelectionToDraft(base, sample);
              const nextDraft: PostDraft = { ...tailored, targets };
              const sameTargets =
                base.targets.length === targets.length &&
                base.targets.every((t, i) => {
                  const other = targets[i];
                  return other !== undefined && targetKey(t) === targetKey(other);
                });
              if (!sameTargets || nextDraft.format !== base.format || (nextDraft.lead ?? "") !== (base.lead ?? "")) {
                await saveDraft(nextDraft);
              }
              await handleScheduleAt(runAt, nextDraft);
            }
          }}
          onPublishApi={async (selections, opts) => {
            setPublishSheetOpen(false);
            if (opts?.draftOnly) {
              if (!pushXArticleDraft) {
                toast(t("Saving X Article drafts isn’t available."));
                return;
              }
              setBusy(true);
              try {
                const results: PublishResult[] = [];
                let savedCount = 0;
                for (const sel of selections) {
                  if (sel.target?.platform !== "x") continue;
                  const ed = workEditions.find((e) => e.id === sel.editionId);
                  const base = ed ? await materializeWorkEdition(ed, [sel.target]) : activeDraft;
                  if (!base) continue;
                  const acc = accountOf(snap.platforms, sel.target);
                  const label = acc?.handle ? `@${acc.handle.replace(/^@/, "")}` : "X";
                  try {
                    const saved = await pushXArticleDraft(base.id, sel.target);
                    savedCount += 1;
                    results.push({
                      platform: "x",
                      label: saved.handle ? `@${saved.handle.replace(/^@/, "")}` : label,
                      ok: true,
                      url: saved.url,
                    });
                  } catch (err) {
                    results.push({ platform: "x", label, ok: false, error: err instanceof Error ? err.message : String(err) });
                  }
                }
                if (results.length > 0) setSentResults(results);
                if (savedCount > 0 && results.every((r) => r.ok)) {
                  toast(savedCount === 1 ? t("Saved to X Drafts.") : t("Saved {n} to X Drafts.", { n: savedCount }));
                } else {
                  const firstErr = results.find((r) => !r.ok)?.error;
                  if (firstErr) toast(firstErr);
                }
              } finally {
                setBusy(false);
              }
              return;
            }
            const grouped = new Map<string, { ed?: PublishEditionOption; sample: PublishSelection; targets: DraftTarget[] }>();
            for (const sel of selections) {
              if (!sel.target) continue;
              const ed = workEditions.find((e) => e.id === sel.editionId);
              const key = JSON.stringify([ed?.id ?? activeDraft.id, sel.format ?? "", sel.customNote ?? ""]);
              const entry = grouped.get(key) ?? { ...(ed ? { ed } : {}), sample: sel, targets: [] };
              entry.targets.push(sel.target);
              grouped.set(key, entry);
            }
            for (const { ed, sample, targets } of grouped.values()) {
              if (ed && !ed.draft && ed.source) {
                const created = await materializeWorkEdition(ed, targets);
                if (created) await handlePublish(created);
                continue;
              }
              const base = ed?.draft ?? activeDraft;
              const tailored = applySelectionToDraft(base, sample);
              const nextDraft: PostDraft = { ...tailored, targets };
              const sameTargets =
                base.targets.length === targets.length &&
                base.targets.every((t, i) => {
                  const other = targets[i];
                  return other !== undefined && targetKey(t) === targetKey(other);
                });
              if (!sameTargets || nextDraft.format !== base.format || (nextDraft.lead ?? "") !== (base.lead ?? "")) {
                await saveDraft(nextDraft);
              }
              await handlePublish(nextDraft);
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

function DraftAttachmentThumb(props: {
  readonly attachment: MediaAttachment;
  readonly t: (k: string, v?: Readonly<Record<string, string | number>>) => string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly dragging: boolean;
  readonly dropTarget: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCrop: () => void;
  readonly onRemove: () => void;
  readonly onMoveUp: () => void;
  readonly onMoveDown: () => void;
  readonly onDragStart: (e: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
  readonly onDragOver: (e: DragEvent<HTMLElement>) => void;
  readonly onDragLeave: (e: DragEvent<HTMLElement>) => void;
  readonly onDrop: (e: DragEvent<HTMLElement>) => void;
}): ReactNode {
  const {
    attachment,
    t,
    useFile,
    dragging,
    dropTarget,
    canMoveUp,
    canMoveDown,
    onRememberUrl,
    onCrop,
    onRemove,
    onMoveUp,
    onMoveDown,
    onDragStart,
    onDragEnd,
    onDragOver,
    onDragLeave,
    onDrop,
  } = props;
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
  const canCrop = !audio && !isVid;
  const hasOverlayActions = canCrop || canMoveUp || canMoveDown;

  return (
    <figure
      className={`ps-seg-thumb${audio ? " ps-node-audio" : ""}${dragging ? " is-dragging" : ""}${dropTarget ? " is-reorder-over" : ""}`}
      draggable={!audio}
      onDragStart={audio ? undefined : onDragStart}
      onDragEnd={audio ? undefined : onDragEnd}
      onDragOver={audio ? undefined : onDragOver}
      onDragLeave={audio ? undefined : onDragLeave}
      onDrop={audio ? undefined : onDrop}
    >
      {audio ? (
        // biome-ignore lint/a11y/useMediaCaption: a local audio file has no separate caption track during editing
        <audio controls preload="metadata" src={mediaUrl} aria-label={attachment.alt || t("Audio")} />
      ) : isVid ? (
        posterUrl ? (
          <img src={posterUrl} alt={attachment.alt ?? ""} draggable={false} />
        ) : mediaUrl ? (
          <video src={mediaUrl} muted playsInline />
        ) : null
      ) : mediaUrl ? (
        <img src={mediaUrl} alt={attachment.alt ?? ""} draggable={false} />
      ) : null}
      {hasVariants ? <span className="ps-media-variants ps-seg-thumb-badge">{t("Custom")}</span> : null}
      <button
        type="button"
        className="ps-seg-thumb-remove"
        aria-label={t("Remove")}
        title={t("Remove")}
        draggable={false}
        onClick={onRemove}
      >
        <X size={14} aria-hidden="true" />
      </button>
      {hasOverlayActions ? (
        <div className="ps-seg-thumb-overlay">
          {canCrop ? (
            <button
              type="button"
              className="ps-seg-thumb-btn ps-media-crop"
              aria-label={t("Crop")}
              title={t("Crop")}
              draggable={false}
              onClick={onCrop}
            >
              <Crop size={13} aria-hidden="true" />
            </button>
          ) : null}
          {canMoveUp ? (
            <button
              type="button"
              className="ps-seg-thumb-btn"
              aria-label={t("Move to previous post")}
              title={t("Move to previous post")}
              draggable={false}
              onClick={onMoveUp}
            >
              <ArrowUp size={13} aria-hidden="true" />
            </button>
          ) : null}
          {canMoveDown ? (
            <button
              type="button"
              className="ps-seg-thumb-btn"
              aria-label={t("Move to next post")}
              title={t("Move to next post")}
              draggable={false}
              onClick={onMoveDown}
            >
              <ArrowDown size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
      {isVid && attachment.durationMs ? (
        <span className="ps-time-pill ps-seg-thumb-time">{formatVideoDuration(attachment.durationMs)}</span>
      ) : null}
    </figure>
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
  const cur = slides[clamped] ?? { kind: "text" as const, text: "" };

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

function SettingsCoverPreview({
  media,
  alt,
  useFile,
}: {
  readonly media: MediaAttachment;
  readonly alt: string;
  readonly useFile: (cid: string, type: string) => string | undefined;
}): ReactNode {
  const url = useFile(media.cid, media.mime);
  return url ? <img src={url} alt={alt} /> : null;
}
