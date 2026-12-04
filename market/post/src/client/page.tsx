import { shortName } from "@pol/contract/names";
import { type InternalRoute, withFrom } from "@pol/contract/routes";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AccountOwner,
  accountOf,
  type ConnectPlatformInput,
  DEFAULT_MATERIAL_PREFS,
  type DraftTarget,
  FARCASTER_CHANNELS,
  INS_THEMES,
  type InsTheme,
  isVideoMime,
  type MaterialItem,
  type MaterialPrefs,
  type MediaAttachment,
  type MediaOrigin,
  mediaForPlatform,
  type PlatformStatus,
  type PostDraft,
  type PostSnapshot,
  type PostTarget,
  type PublishedNote,
  type PublishOutcome,
  type ReplyEntry,
  type SetAccountGrantInput,
  type SocialAccount,
  type SocialGrantEntry,
  type SocialGrantRole,
  type SocialPlatform,
  sameTarget,
  sourceMediaOf,
  TARGETS,
  type TapeQuote,
  type TargetOutcome,
  type ThreadSegment,
  targetKey,
} from "../model.ts";
import {
  draftHasVideo,
  formatVideoDuration,
  platformSupportsVideo,
  unsupportedVideoReason,
  validateDraftVideo,
  validateDraftVideoForPlatform,
} from "../video.ts";
import {
  analyzeInsCaption,
  buildXSegmentTexts,
  measureBlueskyPost,
  measureFacebookPost,
  measureFarcasterCast,
  measureThreadsPost,
  measureXPost,
  splitIntoXThread,
} from "../x-text.ts";
import "./post.css";
import {
  entityViews,
  liveScope,
  mineWaiting as mineWaitingOf,
  type PostScope,
  scopeDrafts,
  scopeNotes,
  scopeReplies,
  scopeTargets,
} from "../entities.ts";
import { type CropApplyScope, type CropRequest, type CropResult, CropSheet } from "./crop-sheet.tsx";
import { EntityRail } from "./entities.tsx";
import { buildUpcomingSlots, outcomeText, PostRail, type PostTranslate, type RailTab, TARGET_BADGE, type WorkMode } from "./rail.tsx";
import { SendResults } from "./results.tsx";
import { type EventDraftMode, postRouteOf } from "./route.ts";
import type { SignInReturn } from "./sign-in.ts";
import { MaterialTray, type TraySource } from "./tray.tsx";
import { isLocalVideoFile } from "./video.ts";

export interface PostNames {
  readonly of: (did: string) => string;
}

export interface PostFace {
  readonly hooks: {
    readonly studio: Source<PostSnapshot>;
    readonly names: Source<PostNames>;
    /** How a sign-in on a platform's own page came back, until the page has said so. */
    readonly signIn: Source<SignInReturn | null>;
  };
  readonly clearSignIn: () => void;
  readonly createDraft: (
    initialText?: string | readonly string[],
    scheduledAt?: number,
    targets?: readonly DraftTarget[],
  ) => Promise<string>;
  readonly saveDraft: (draft: PostDraft) => Promise<void>;
  readonly duplicateDraft: (draftId: string) => Promise<string>;
  readonly deleteDraft: (draftId: string) => Promise<void>;
  readonly togglePinDraft: (draftId: string) => Promise<void>;
  readonly setSlotTimes: (times: readonly string[]) => Promise<void>;
  readonly attachFile: (file: File) => Promise<MediaAttachment>;
  readonly saveCroppedMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string },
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
  readonly takeDownNote: (key: string) => Promise<void>;
  readonly refreshConnections: () => Promise<void>;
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
  readonly tSocial: PostTranslate;
  readonly refreshReplies: (opts?: { readonly force?: boolean }) => Promise<void>;
  readonly sendReply: (entry: ReplyEntry, text: string) => Promise<void>;
  readonly markRepliesSeen: (uids: readonly string[]) => Promise<void>;
  readonly polishSegment: (text: string, mode: "polish" | "continue") => Promise<string>;
  readonly copyLink: (path: string) => Promise<boolean>;
  readonly loadTapeQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly updateMaterialPrefs: (patch: Partial<MaterialPrefs>) => Promise<void>;
  readonly createDraftFromRefs: (refs: readonly string[], eventRef?: string) => Promise<string>;
  /** Makes the event's warm-up or recap draft on this device once; `refs` narrows a recap to some of its materials. */
  readonly createEventDraft: (event: string, mode: EventDraftMode, refs: readonly string[]) => Promise<string>;
  /** Where the page goes back to: the safe `?from=`, else `fallback`. */
  readonly backTo: (fallback: InternalRoute) => InternalRoute;
  readonly splitTextToSegments: (title: string, text: string) => Promise<readonly string[]>;
}

type CompanionTab = "materials" | SocialPlatform;
type CompactPane = "edit" | CompanionTab;
type CropTarget =
  | {
      readonly kind: "segment";
      readonly segIdx: number;
      readonly mediaIdx: number;
      readonly media: MediaAttachment;
      readonly platform?: SocialPlatform;
    }
  | {
      readonly kind: "material";
      readonly item: MaterialItem;
      readonly segIdx: number;
    };

interface PostUiState {
  collapsed: boolean;
  mode: WorkMode;
  railTab: RailTab;
  selectedId: string;
  viewingNoteKey: string;
  activeReplyUid: string;
  compactPane: CompactPane;
  companionTab: CompanionTab;
  searchOpen: boolean;
  query: string;
  pinnedOnly: boolean;
  replyFilter: "all" | SocialPlatform;
  scope: string;
}

interface PostUiActions {
  readonly setCollapsed: (collapsed: boolean) => void;
  readonly setMode: (mode: WorkMode) => void;
  readonly setRailTab: (railTab: RailTab) => void;
  readonly setSelectedId: (selectedId: string) => void;
  readonly setViewingNoteKey: (viewingNoteKey: string) => void;
  readonly setActiveReplyUid: (activeReplyUid: string) => void;
  readonly setCompactPane: (compactPane: CompactPane) => void;
  readonly setCompanionTab: (companionTab: CompanionTab) => void;
  readonly setSearchOpen: (searchOpen: boolean) => void;
  readonly setQuery: (query: string) => void;
  readonly setPinnedOnly: (pinnedOnly: boolean) => void;
  readonly setReplyFilter: (replyFilter: "all" | SocialPlatform) => void;
  readonly setScope: (scope: string) => void;
}

const DEFAULT_POST_UI: PostUiState = {
  collapsed: false,
  mode: "write",
  railTab: "drafts",
  selectedId: "",
  viewingNoteKey: "",
  activeReplyUid: "",
  compactPane: "edit",
  companionTab: "ins",
  searchOpen: false,
  query: "",
  pinnedOnly: false,
  replyFilter: "all",
  scope: "",
};

const fallbackPostStore: SourceHook<PostUiState> = (pick) => pick(DEFAULT_POST_UI);

export const postUiStore = () =>
  defineStore({
    init: (): PostUiState => ({ ...DEFAULT_POST_UI }),
    actions: {
      setCollapsed(state, collapsed: boolean) {
        state.collapsed = collapsed;
      },
      setMode(state, mode: WorkMode) {
        state.mode = mode;
      },
      setRailTab(state, railTab: RailTab) {
        state.railTab = railTab;
      },
      setSelectedId(state, selectedId: string) {
        state.selectedId = selectedId;
      },
      setViewingNoteKey(state, viewingNoteKey: string) {
        state.viewingNoteKey = viewingNoteKey;
      },
      setActiveReplyUid(state, activeReplyUid: string) {
        state.activeReplyUid = activeReplyUid;
      },
      setCompactPane(state, compactPane: CompactPane) {
        state.compactPane = compactPane;
      },
      setCompanionTab(state, companionTab: CompanionTab) {
        state.companionTab = companionTab;
      },
      setSearchOpen(state, searchOpen: boolean) {
        state.searchOpen = searchOpen;
      },
      setQuery(state, query: string) {
        state.query = query;
      },
      setPinnedOnly(state, pinnedOnly: boolean) {
        state.pinnedOnly = pinnedOnly;
      },
      setReplyFilter(state, replyFilter: "all" | SocialPlatform) {
        state.replyFilter = replyFilter;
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
      setCollapsed: (collapsed) => setLocal((s) => ({ ...s, collapsed })),
      setMode: (mode) => setLocal((s) => ({ ...s, mode })),
      setRailTab: (railTab) => setLocal((s) => ({ ...s, railTab })),
      setSelectedId: (selectedId) => setLocal((s) => ({ ...s, selectedId })),
      setViewingNoteKey: (viewingNoteKey) => setLocal((s) => ({ ...s, viewingNoteKey })),
      setActiveReplyUid: (activeReplyUid) => setLocal((s) => ({ ...s, activeReplyUid })),
      setCompactPane: (compactPane) => setLocal((s) => ({ ...s, compactPane })),
      setCompanionTab: (companionTab) => setLocal((s) => ({ ...s, companionTab })),
      setSearchOpen: (searchOpen) => setLocal((s) => ({ ...s, searchOpen })),
      setQuery: (query) => setLocal((s) => ({ ...s, query })),
      setPinnedOnly: (pinnedOnly) => setLocal((s) => ({ ...s, pinnedOnly })),
      setReplyFilter: (replyFilter) => setLocal((s) => ({ ...s, replyFilter })),
      setScope: (scope) => setLocal((s) => ({ ...s, scope })),
    }),
    [],
  );
  const stored = (useStore ?? fallbackPostStore)((s) => s);
  if (useStore && actions) {
    return { ui: stored, uiActions: actions };
  }
  return { ui: local, uiActions: localActions };
}

export type PostPageProps = MainProps<PostFace, "post"> & PostStoreProps;

const POST_PICTURE = { app: { icon: "p-logographos", color: "blue" } } as const;

const ALL_PLATFORMS: readonly SocialPlatform[] = TARGETS;
const COMPANION_TABS: readonly CompanionTab[] = ["materials", ...ALL_PLATFORMS];
const QUICK_HASHTAGS = ["#Zuzalu", "#Creator", "#Web3", "#ChiangMai", "#BuildInPublic"] as const;

function targetLabel(target: PostTarget): string {
  return {
    x: "X",
    ins: "Instagram",
    fb: "Facebook",
    threads: "Threads",
    bsky: "Bluesky",
    farcaster: "Farcaster",
  }[target];
}

function themeLabel(theme: InsTheme, t: PostTranslate): string {
  return {
    paper: t("Paper"),
    noir: t("Noir"),
    sand: t("Sand"),
    emerald: t("Turquoise"),
  }[theme];
}

function formatDateTime(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getMonth() + 1}/${dt.getDate()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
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
    takeDownNote,
    refreshConnections,
    clearSignIn,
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
    copyLink,
    loadTapeQuotes,
    updateMaterialPrefs,
    createDraftFromRefs,
    createEventDraft,
    backTo,
    splitTextToSegments,
  } = props;

  const snap = useStudio((s) => s);
  const names = useNames((n) => n);
  const appTitle = useApps((apps) => apps.find((a) => a.name === "post")?.title ?? t("Publish"));
  const cityName = useCity((c) => c.name || "zuzalu.ink");
  const cityDid = useCity((c) => c.did ?? "");
  const isCoordinator = useCity((c) => c.roles.includes("coordinator"));
  const isResident = useCity((c) => c.resident);
  const closed = useCity((c) => c.closed !== undefined);
  const cityMe = snap.me;
  const prefs = snap.materialPrefs ?? DEFAULT_MATERIAL_PREFS;
  const channels = snap.channels ?? [];
  const archiveMaterials = snap.archiveMaterials ?? [];
  const privateMaterials = snap.privateMaterials ?? [];
  const tapeQuotes = snap.tapeQuotes ?? {};

  const { ui, uiActions } = usePostUi(props.useStore, props.actions);
  const { collapsed, mode, railTab, selectedId, viewingNoteKey, activeReplyUid, compactPane, companionTab } = ui;
  const { setCollapsed, setMode, setRailTab, setSelectedId, setViewingNoteKey, setActiveReplyUid, setCompactPane, setCompanionTab } =
    uiActions;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [confirmTakeDown, setConfirmTakeDown] = useState(false);
  const [traySource, setTraySource] = useState<TraySource>("archive");
  const [trayNonce, setTrayNonce] = useState(0);
  const [fcPickerOpen, setFcPickerOpen] = useState(false);
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [confirmPub, setConfirmPub] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<PublishOutcome["results"] | undefined>(undefined);

  const [schedSheetOpen, setSchedSheetOpen] = useState(false);
  const [schedInput, setSchedInput] = useState("");
  const [slotsSheetOpen, setSlotsSheetOpen] = useState(false);
  const [slotsText, setSlotsText] = useState("");
  const [tagTarget, setTagTarget] = useState<PostDraft | undefined>(undefined);
  const [tagText, setTagText] = useState("");
  const [connectTarget, setConnectTarget] = useState<SocialPlatform | undefined>(undefined);
  const [connectError, setConnectError] = useState("");
  const [cropTarget, setCropTarget] = useState<CropTarget | undefined>(undefined);

  const [replyDraft, setReplyDraft] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadSegIdx, setUploadSegIdx] = useState(0);
  const mediaUrlsRef = useRef<Map<string, string>>(new Map());
  const handledSubRef = useRef("");

  const backFrom = backTo("/");
  const goBack = (): void => (backFrom === "/" || !props.up ? go(backFrom) : props.up(backFrom));

  useEffect(() => {
    const rawSub = props.sub.trim();
    if (!rawSub || handledSubRef.current === rawSub) return;
    handledSubRef.current = rawSub;
    if (rawSub === "plan" || rawSub === "reply") {
      setViewingNoteKey("");
      setMode(rawSub);
      return;
    }
    const route = postRouteOf(rawSub);
    if (!route) return;
    const home = backFrom === "/" ? "/post" : withFrom("/post", backFrom);
    const open = (id: string): void => {
      setViewingNoteKey("");
      setSelectedId(id);
      setFocusedIdx(0);
      setMode("write");
      go(home, { replace: true });
    };
    const fail = (err: unknown): void => {
      go(home, { replace: true });
      toast(err instanceof Error ? err.message : String(err), true);
    };
    if (route.kind === "event") {
      void createEventDraft(route.event, route.mode, route.refs).then((id) => {
        open(id);
        toast(route.mode === "promote" ? t("Warm-up draft ready") : t("Recap thread draft ready"));
      }, fail);
      return;
    }
    void createDraftFromRefs(route.refs, route.event).then((id) => {
      open(id);
      toast(t("Added {n} items from Archive", { n: Math.max(1, route.refs.length) }));
    }, fail);
  }, [props.sub, backFrom, createDraftFromRefs, createEventDraft, go, toast, t, setMode, setSelectedId, setViewingNoteKey]);

  const views = useMemo(
    () => entityViews(snap.entities, snap.platforms, snap.drafts, snap.replies),
    [snap.entities, snap.platforms, snap.drafts, snap.replies],
  );
  const scope: PostScope = liveScope(ui.scope, views);
  const scoped = useMemo(
    () => ({
      drafts: scopeDrafts(scope, views, snap.platforms, snap.drafts),
      posted: scopeNotes(scope, views, snap.platforms, snap.posted),
      replies: scopeReplies(scope, views, snap.platforms, snap.replies),
    }),
    [scope, views, snap.platforms, snap.drafts, snap.posted, snap.replies],
  );
  const scopeView = views.find((v) => v.scope === scope);
  const newTargets = scopeTargets(scope, views);
  const newDraft = (at?: number): Promise<string> => createDraft("", at, newTargets);
  const pickScope = (next: PostScope): void => {
    uiActions.setScope(next);
    const first = scopeDrafts(next, views, snap.platforms, snap.drafts)[0];
    setViewingNoteKey("");
    if (first) setSelectedId(first.id);
    else void createDraft("", undefined, scopeTargets(next, views)).then(setSelectedId);
  };

  const activeDraft: PostDraft | undefined = snap.drafts.find((d) => d.id === selectedId) ?? scoped.drafts[0] ?? snap.drafts[0];
  const latestDraftRef = useRef<PostDraft | undefined>(activeDraft);
  latestDraftRef.current = activeDraft;
  const viewingNote: PublishedNote | undefined = viewingNoteKey ? snap.posted.find((n) => n.key === viewingNoteKey) : undefined;
  const activeReply: ReplyEntry | undefined = snap.replies.find((r) => r.uid === activeReplyUid) ?? scoped.replies[0];
  const unseenShown = mode === "reply" && activeReply !== undefined && activeReply.seenAt === undefined ? activeReply.uid : "";
  useEffect(() => {
    if (unseenShown) void markRepliesSeen([unseenShown]).catch(() => {});
  }, [unseenShown, markRepliesSeen]);

  const usableAccounts: SocialAccount[] = snap.platforms.flatMap((p) => p.accounts.filter((a) => !a.broken));
  const connectedSet = new Set(usableAccounts.map((a) => a.platform));
  const activeTargets: DraftTarget[] = activeDraft
    ? activeDraft.targets.filter((tg) => {
        const account = accountOf(snap.platforms, tg);
        return account !== undefined && !account.broken;
      })
    : [];
  const activePlatforms = new Set(activeTargets.map((tg) => tg.platform));
  const isChosen = (account: SocialAccount): boolean =>
    activeTargets.some((tg) =>
      sameTarget(snap.platforms, tg, {
        platform: account.platform,
        owner: account.owner,
        ...(account.holder ? { holder: account.holder } : {}),
        account: account.id,
      }),
    );
  const draftHasContent = activeDraft?.segments.some((s) => s.text.trim().length > 0 || s.media.length > 0) ?? false;
  const draftHasAnyPhoto = activeDraft?.segments.some((s) => s.media.some((m) => !isVideoMime(m.mime))) ?? false;
  const hasVideo = activeDraft ? draftHasVideo(activeDraft) : false;

  const accountForPreview = (pl: SocialPlatform): SocialAccount | undefined => {
    const st = snap.platforms.find((p) => p.platform === pl);
    const chosen = activeTargets.find((tg) => tg.platform === pl);
    const matched = chosen ? accountOf(snap.platforms, chosen) : undefined;
    if (matched && !matched.broken) return matched;
    return st?.accounts.find((a) => !a.broken);
  };
  const handleForPreview = (pl: SocialPlatform): string | undefined => {
    const acc = accountForPreview(pl);
    if (acc?.handle) return acc.handle;
    const st = snap.platforms.find((p) => p.platform === pl);
    return st?.connected ? st.handle : undefined;
  };
  const xHandle = handleForPreview("x");
  const insHandle = handleForPreview("ins");
  const fbAccount = accountForPreview("fb") ?? snap.platforms.find((p) => p.platform === "fb" && p.connected);
  const bskyHandle = handleForPreview("bsky");
  const threadsHandle = handleForPreview("threads");
  const fcHandle = handleForPreview("farcaster");
  const anyHandle =
    activeTargets.map((tg) => accountOf(snap.platforms, tg)?.handle).find(Boolean) ??
    usableAccounts.find((a) => a.handle)?.handle ??
    snap.platforms.find((p) => p.connected && p.handle)?.handle;
  const fallbackName = cityMe ? names.of(cityMe) : "creator";
  const authorLabel = anyHandle ? `@${anyHandle}` : cityMe ? names.of(cityMe) : t("Visitor drafts");
  const cardHandle = insHandle ?? xHandle ?? fallbackName;
  const xPreviewHandle = xHandle ?? fallbackName;
  const fbPreviewName = fbAccount?.name ?? fbAccount?.handle ?? authorLabel.replace(/^@/, "");
  const fbPreviewHandle = fbAccount?.handle ?? fallbackName;
  const bskyPreviewHandle = bskyHandle ?? `${fallbackName}.bsky.social`;
  const threadsPreviewHandle = threadsHandle ?? fallbackName;
  const fcPreviewHandle = fcHandle ?? fallbackName;
  const avatarGlyph = (authorLabel.replace(/^@/, "").trim()[0] ?? "@").toUpperCase();

  const previewTabLabel = (tab: CompanionTab): string => {
    if (tab === "materials") return t("Items", { $ctx: "library tab" });
    if (tab === "x") return "X";
    if (tab === "ins") return hasVideo ? "Ins Reels" : "Ins 4:5";
    if (tab === "fb") return "Facebook";
    if (tab === "threads") return "Threads";
    if (tab === "bsky") return "Bluesky";
    return "Farcaster";
  };

  const openMaterials = (src?: TraySource, segIdx?: number): void => {
    if (segIdx !== undefined) setFocusedIdx(segIdx);
    if (src) {
      setTraySource(src);
      setTrayNonce((n) => n + 1);
    }
    setCompanionTab("materials");
    setCompactPane("materials");
  };

  const openConnect = (pl?: SocialPlatform): void => {
    setConnectError("");
    setConnectTarget(pl ?? ALL_PLATFORMS.find((k) => !connectedSet.has(k)) ?? "x");
    void refreshConnections().catch(() => {});
  };

  const signIn = useSignIn((s) => s);
  useEffect(() => {
    if (!signIn) return;
    clearSignIn();
    if (signIn.draftId) {
      setViewingNoteKey("");
      setSelectedId(signIn.draftId);
      setMode("write");
    }
    if (signIn.openConnect) {
      setConnectError("");
      setConnectTarget(signIn.openConnect);
      void refreshConnections().catch(() => {});
    }
    const name = signIn.platform ? targetLabel(signIn.platform) : "";
    if (signIn.connected) {
      setConnectError("");
      void refreshConnections().catch(() => {});
      toast(tSocial("Connected to {name}", { name }));
      return;
    }
    if (signIn.reason) {
      const line = signInLine(t, name, signIn.reason);
      toast(line);
      if (signIn.platform) {
        setConnectError(line);
        setConnectTarget(signIn.platform);
      }
    }
  }, [signIn, clearSignIn, refreshConnections, toast, t, tSocial, setViewingNoteKey, setSelectedId, setMode]);

  const openSchedulePicker = (presetMs?: number): void => {
    const nextSlot = buildUpcomingSlots(snap.now, snap.slotTimes, snap.drafts, t)[0]?.slots[0];
    const dt = new Date(presetMs ?? nextSlot?.epochMs ?? snap.now + 3_600_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    setSchedInput(`${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`);
    setSchedSheetOpen(true);
  };

  const saveLatestDraft = (buildPatch: (cur: PostDraft) => Partial<PostDraft>): boolean => {
    const cur = latestDraftRef.current;
    if (!cur) return false;
    setConfirmPub(false);
    const next: PostDraft = { ...cur, ...buildPatch(cur) };
    latestDraftRef.current = next;
    void saveDraft(next);
    return true;
  };

  const updateDraft = (patch: Partial<PostDraft>): void => {
    saveLatestDraft(() => patch);
  };

  const updateSegment = (idx: number, patch: Partial<ThreadSegment>): void => {
    saveLatestDraft((cur) => ({
      segments: cur.segments.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }));
  };

  const addSegmentAfter = (idx: number, initial = ""): void => {
    let addedAt = idx + 1;
    const ok = saveLatestDraft((cur) => {
      const safe = Math.min(idx, cur.segments.length - 1);
      addedAt = safe + 1;
      const nextSeg: ThreadSegment = {
        id: `seg-${snap.now}-${cur.segments.length + 1}`,
        text: initial,
        media: [],
      };
      return {
        segments: [...cur.segments.slice(0, safe + 1), nextSeg, ...cur.segments.slice(safe + 1)],
      };
    });
    if (ok) setFocusedIdx(addedAt);
  };

  const moveSegment = (idx: number, delta: -1 | 1): void => {
    if (!activeDraft) return;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= activeDraft.segments.length) return;
    const copy = [...activeDraft.segments];
    const a = copy[idx];
    const b = copy[targetIdx];
    if (!a || !b) return;
    copy[idx] = b;
    copy[targetIdx] = a;
    updateDraft({ segments: copy });
    setFocusedIdx(targetIdx);
  };

  const removeSegment = (idx: number): void => {
    if (!activeDraft || activeDraft.segments.length <= 1) return;
    const segments = activeDraft.segments.filter((_, i) => i !== idx);
    updateDraft({ segments });
    setFocusedIdx(Math.max(0, idx - 1));
  };

  const handleAutoSplitAll = (): void => {
    if (!activeDraft) return;
    const nextSegments: ThreadSegment[] = [];
    for (const seg of activeDraft.segments) {
      const pieces = splitIntoXThread(seg.text, activeDraft.xNumbered ? 264 : 276);
      pieces.forEach((piece, i) => {
        nextSegments.push({
          id: i === 0 ? seg.id : `seg-${snap.now}-${nextSegments.length + 1}`,
          text: piece,
          media: i === 0 ? seg.media : [],
        });
      });
    }
    if (nextSegments.length > activeDraft.segments.length) {
      updateDraft({ segments: nextSegments.slice(0, 25) });
      toast(t("Split into {n} posts to fit X’s length limit", { n: Math.min(25, nextSegments.length) }));
    }
  };

  const moveFirstSegmentUrlsToEnd = (): void => {
    if (!activeDraft) return;
    const first = activeDraft.segments[0];
    if (!first) return;
    const metrics = measureXPost(first.text);
    if (metrics.urls.length === 0) return;
    let cleanedFirst = first.text;
    for (const u of metrics.urls) {
      cleanedFirst = cleanedFirst
        .replace(u, "")
        .replace(/\s{2,}/g, " ")
        .trim();
    }
    const urlBlock = metrics.urls.join("\n");
    if (activeDraft.segments.length === 1) {
      updateDraft({
        segments: [
          { ...first, text: cleanedFirst },
          { id: `seg-${snap.now}-tail`, text: urlBlock, media: [] },
        ],
      });
    } else {
      const lastIdx = activeDraft.segments.length - 1;
      const segments = activeDraft.segments.map((s, i) => {
        if (i === 0) return { ...s, text: cleanedFirst };
        if (i === lastIdx) return { ...s, text: s.text.trim() ? `${s.text.trim()}\n\n${urlBlock}` : urlBlock };
        return s;
      });
      updateDraft({ segments });
    }
    toast(t("Moved the link to the last post"));
  };

  const uploadToSegment = async (idx: number, files: readonly File[]): Promise<void> => {
    if (!latestDraftRef.current || files.length === 0) return;
    try {
      const uploadedList: MediaAttachment[] = [];
      for (const file of files.slice(0, 4)) {
        uploadedList.push(await attachFile(file));
      }
      saveLatestDraft((cur) => ({
        segments: cur.segments.map((s, i) =>
          i === idx ? { ...s, media: [...s.media, ...uploadedList.filter((u) => !s.media.some((m) => m.cid === u.cid))].slice(0, 4) } : s,
        ),
      }));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const mergeProvenance = (draft: PostDraft, refs: readonly string[], eventRef?: string): Partial<PostDraft> => {
    const nextFrom = [...new Set([...(draft.from ?? []), ...refs.filter(Boolean)])].slice(0, 40);
    const nextEvent = draft.event ?? eventRef;
    return {
      ...(nextFrom.length > 0 ? { from: nextFrom } : {}),
      ...(nextEvent ? { event: nextEvent } : {}),
    };
  };

  const formatMaterialText = (item: MaterialItem): string => {
    const rawAuthor = item.authorNameOverride ?? (item.authorDid ? names.of(item.authorDid) : "");
    const shouldCredit = item.source === "archive" && prefs.autoCredit && Boolean(rawAuthor) && item.authorDid !== cityMe;
    const credit = shouldCredit ? ` (via @${rawAuthor})` : "";
    if (item.kind === "link") {
      return `${item.title}\n${item.url ?? item.excerpt}${credit}`.trim();
    }
    if (item.kind === "image") {
      if (item.excerpt && item.excerpt !== item.title) return `${item.excerpt}${credit}`.trim();
      return shouldCredit ? `📸 @${rawAuthor}` : "";
    }
    if (item.kind === "video") {
      if (item.excerpt && item.excerpt !== item.title) return `${item.excerpt}${credit}`.trim();
      return shouldCredit ? `🎬 @${rawAuthor}` : "";
    }
    const body = item.fullText?.trim() || item.excerpt.trim() || item.title;
    return `${body}${credit}`.trim();
  };

  const toMaterialAttachment = (item: MaterialItem): MediaAttachment | undefined => {
    if (!item.cid || (item.kind !== "image" && item.kind !== "video")) return undefined;
    if (item.kind === "video") {
      return {
        cid: item.cid,
        mime: item.mime ?? "video/mp4",
        alt: item.title,
        origin: item.source === "private" ? "pod" : "archive",
        fromRef: item.ref,
        ...(item.posterCid ? { posterCid: item.posterCid, ...(item.posterMime ? { posterMime: item.posterMime } : {}) } : {}),
        ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
        ...(item.width !== undefined ? { width: item.width } : {}),
        ...(item.height !== undefined ? { height: item.height } : {}),
        ...(item.size !== undefined ? { size: item.size } : {}),
      };
    }
    return {
      cid: item.cid,
      mime: item.mime ?? "image/jpeg",
      alt: item.title,
      origin: item.source === "private" ? "pod" : "archive",
      fromRef: item.ref,
    };
  };

  const handleInsertMaterialItem = (item: MaterialItem, insertMode: "attach" | "append"): void => {
    if (!activeDraft) return;
    const safeIdx = Math.min(focusedIdx, activeDraft.segments.length - 1);
    const snippet = formatMaterialText(item);
    const att = toMaterialAttachment(item);
    const prov = mergeProvenance(activeDraft, [item.ref], item.eventRef);

    if (insertMode === "append") {
      const nextSeg: ThreadSegment = {
        id: `seg-${snap.now}-${activeDraft.segments.length + 1}`,
        text: snippet,
        media: att ? [att] : [],
      };
      const segments = [...activeDraft.segments.slice(0, safeIdx + 1), nextSeg, ...activeDraft.segments.slice(safeIdx + 1)].slice(0, 25);
      updateDraft({ ...prov, segments });
      setFocusedIdx(Math.min(24, safeIdx + 1));
      toast(t("Added an item as Post #{n}", { n: Math.min(25, safeIdx + 2) }));
      return;
    }

    const segments = activeDraft.segments.map((s, i) => {
      if (i !== safeIdx) return s;
      const nextMedia = att && !s.media.some((m) => m.cid === att.cid) ? [...s.media, att].slice(0, 4) : s.media;
      const nextText =
        item.kind === "image" || item.kind === "video"
          ? s.text.trim()
            ? s.text
            : snippet
          : s.text.trim()
            ? `${s.text.trim()}\n\n${snippet}`
            : snippet;
      return { ...s, text: nextText, media: nextMedia };
    });
    updateDraft({ ...prov, segments });
    toast(t("Added to Post #{n}", { n: safeIdx + 1 }));
  };

  const handleSplitMaterialItem = async (item: MaterialItem): Promise<void> => {
    if (!latestDraftRef.current) return;
    const chunks = await splitTextToSegments(item.title, item.fullText ?? item.excerpt);
    const att = toMaterialAttachment(item);
    const built: ThreadSegment[] = chunks.map((text, idx) => ({
      id: `seg-${snap.now}-sp-${idx + 1}`,
      text,
      media: idx === 0 && att ? [att] : [],
    }));
    const saved = saveLatestDraft((cur) => {
      const blank = cur.segments.length === 1 && !cur.segments[0]?.text.trim() && (cur.segments[0]?.media.length ?? 0) === 0;
      const safeIdx = Math.min(focusedIdx, cur.segments.length - 1);
      const segments = blank ? built : [...cur.segments.slice(0, safeIdx + 1), ...built, ...cur.segments.slice(safeIdx + 1)].slice(0, 25);
      return {
        ...mergeProvenance(cur, [item.ref], item.eventRef),
        segments,
      };
    });
    if (saved) toast(t("Split into {n} posts to fit X’s length limit", { n: built.length }));
  };

  const handleInsertQuote = (item: MaterialItem, quote: TapeQuote): void => {
    if (!activeDraft) return;
    const safeIdx = Math.min(focusedIdx, activeDraft.segments.length - 1);
    const line = `「${quote.text}」${quote.speaker ? ` — ${quote.speaker}` : ""}`;
    const segments = activeDraft.segments.map((s, i) =>
      i === safeIdx ? { ...s, text: s.text.trim() ? `${s.text.trim()}\n\n${line}` : line } : s,
    );
    updateDraft({
      ...mergeProvenance(activeDraft, [item.ref], item.eventRef),
      segments,
    });
    toast(t("Quote inserted"));
  };

  const handleMakeWaveCard = async (item: MaterialItem, quote: TapeQuote): Promise<void> => {
    const startDraft = latestDraftRef.current;
    if (!startDraft) return;
    try {
      const cardMedia = await makeWaveCard({
        quote: quote.text,
        speaker: quote.speaker || cardHandle,
        timeLabel: quote.timeLabel,
        title: item.title,
        footer: cityName,
        theme: startDraft.insTheme,
        ...(item.tapeWave ? { wave: item.tapeWave } : {}),
        fromRef: item.ref,
      });
      let targetSeg = 0;
      const saved = saveLatestDraft((cur) => {
        targetSeg = Math.min(focusedIdx, cur.segments.length - 1);
        const segments = cur.segments.map((s, i) => {
          if (i !== targetSeg) return s;
          return {
            ...s,
            text: s.text.trim() ? s.text : `「${quote.text}」${quote.speaker ? ` — ${quote.speaker}` : ""}`,
            media: [...s.media, cardMedia].slice(0, 4),
          };
        });
        return {
          ...mergeProvenance(cur, [item.ref], item.eventRef),
          segments,
        };
      });
      if (saved) toast(t("Made a 4:5 waveform quote card for Post #{n}", { n: targetSeg + 1 }));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleBatchMerge = (items: readonly MaterialItem[]): void => {
    if (!activeDraft || items.length === 0) return;
    const safeIdx = Math.min(focusedIdx, activeDraft.segments.length - 1);
    const texts = items.map(formatMaterialText).filter(Boolean);
    const photos = items.map(toMaterialAttachment).filter((x): x is MediaAttachment => x !== undefined);
    const firstEv = items.find((x) => x.eventRef)?.eventRef;
    const segments = activeDraft.segments.map((s, i) => {
      if (i !== safeIdx) return s;
      const mergedText = [s.text.trim(), ...texts].filter(Boolean).join("\n\n");
      const mergedMedia = [...s.media, ...photos.filter((p) => !s.media.some((m) => m.cid === p.cid))].slice(0, 4);
      return { ...s, text: mergedText, media: mergedMedia };
    });
    updateDraft({
      ...mergeProvenance(
        activeDraft,
        items.map((x) => x.ref),
        firstEv,
      ),
      segments,
    });
    toast(t("Merged {n} items into Post #{seg}", { n: items.length, seg: safeIdx + 1 }));
  };

  const handleBatchSplit = (items: readonly MaterialItem[]): void => {
    if (!activeDraft || items.length === 0) return;
    const built: ThreadSegment[] = items.map((item, idx) => {
      const att = toMaterialAttachment(item);
      return {
        id: `seg-${snap.now}-bm-${idx + 1}`,
        text: formatMaterialText(item),
        media: att ? [att] : [],
      };
    });
    const isBlankDraft =
      activeDraft.segments.length === 1 && !activeDraft.segments[0]?.text.trim() && (activeDraft.segments[0]?.media.length ?? 0) === 0;
    const safeIdx = Math.min(focusedIdx, activeDraft.segments.length - 1);
    const segments = isBlankDraft
      ? built.slice(0, 25)
      : [...activeDraft.segments.slice(0, safeIdx + 1), ...built, ...activeDraft.segments.slice(safeIdx + 1)].slice(0, 25);
    const firstEv = items.find((x) => x.eventRef)?.eventRef;
    updateDraft({
      ...mergeProvenance(
        activeDraft,
        items.map((x) => x.ref),
        firstEv,
      ),
      segments,
    });
    toast(t("Split the items into a {n}-post thread", { n: built.length }));
  };

  const onFilePicked = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = [...(e.target.files ?? [])].filter((f) => f.type.startsWith("image/") || isLocalVideoFile(f));
    e.target.value = "";
    if (files.length === 0) return;
    await uploadToSegment(uploadSegIdx, files);
  };

  const activeCropMedia =
    cropTarget?.kind === "segment" ? (activeDraft?.segments[cropTarget.segIdx]?.media[cropTarget.mediaIdx] ?? cropTarget.media) : undefined;

  const cropRequest: CropRequest | undefined =
    cropTarget?.kind === "segment" && activeCropMedia
      ? (() => {
          const srcMedia = sourceMediaOf(activeCropMedia);
          return {
            id: `seg:${cropTarget.segIdx}:${cropTarget.mediaIdx}:${activeCropMedia.cid}:${cropTarget.platform ?? "all"}`,
            sourceCid: srcMedia.cid,
            sourceMime: srcMedia.mime,
            currentCid: activeCropMedia.cid,
            currentMime: activeCropMedia.mime,
            ...(activeCropMedia.alt ? { alt: activeCropMedia.alt } : {}),
            ...(activeCropMedia.origin ? { origin: activeCropMedia.origin } : {}),
            ...(activeCropMedia.fromRef ? { fromRef: activeCropMedia.fromRef } : {}),
            ...(cropTarget.platform ? { initialPlatform: cropTarget.platform } : {}),
            fallbackPlatform: companionTab === "materials" ? "x" : companionTab,
            hasGlobalCrop: Boolean(activeCropMedia.originalCid),
            hasPlatformCrop: (pl) => Boolean(activeCropMedia.variants?.[pl]),
          };
        })()
      : cropTarget?.kind === "material" && cropTarget.item.cid
        ? {
            id: `mat:${cropTarget.item.id}:${cropTarget.segIdx}`,
            sourceCid: cropTarget.item.cid,
            sourceMime: cropTarget.item.mime ?? "image/jpeg",
            currentCid: cropTarget.item.cid,
            currentMime: cropTarget.item.mime ?? "image/jpeg",
            alt: cropTarget.item.title,
            origin: cropTarget.item.source === "private" ? "pod" : "archive",
            fromRef: cropTarget.item.ref,
            fallbackPlatform: companionTab === "materials" ? "x" : companionTab,
            hasGlobalCrop: false,
            hasPlatformCrop: () => false,
          }
        : undefined;

  const handleApplyCrop = async (result: CropResult): Promise<void> => {
    if (!cropTarget || !cropRequest) return;
    const uploaded = await saveCroppedMedia(result.bytes, result.mime, cropRequest.alt, {
      ...(cropRequest.origin ? { origin: cropRequest.origin } : {}),
      ...(cropRequest.fromRef ? { fromRef: cropRequest.fromRef } : {}),
    });

    if (cropTarget.kind === "segment") {
      saveLatestDraft((cur) => ({
        segments: cur.segments.map((s, sIdx) => {
          if (sIdx !== cropTarget.segIdx) return s;
          return {
            ...s,
            media: s.media.map((m, mIdx) => {
              if (mIdx !== cropTarget.mediaIdx) return m;
              if (result.scope === "all") {
                const orig = sourceMediaOf(m);
                const { variants: _droppedVariants, ...rest } = m;
                return {
                  ...rest,
                  cid: uploaded.cid,
                  mime: uploaded.mime,
                  originalCid: orig.cid,
                  originalMime: orig.mime,
                };
              }
              return {
                ...m,
                variants: {
                  ...m.variants,
                  [result.platform]: { cid: uploaded.cid, mime: uploaded.mime },
                },
              };
            }),
          };
        }),
      }));
    } else if (cropTarget.kind === "material") {
      const item = cropTarget.item;
      const baseCid = item.cid;
      if (!baseCid) return;
      const origin: MediaOrigin = item.source === "private" ? "pod" : "archive";
      const baseMime = item.mime ?? "image/jpeg";
      const nextAttachment: MediaAttachment =
        result.scope === "all"
          ? {
              cid: uploaded.cid,
              mime: uploaded.mime,
              alt: item.title,
              origin,
              fromRef: item.ref,
              originalCid: baseCid,
              originalMime: baseMime,
            }
          : {
              cid: baseCid,
              mime: baseMime,
              alt: item.title,
              origin,
              fromRef: item.ref,
              variants: {
                [result.platform]: { cid: uploaded.cid, mime: uploaded.mime },
              },
            };
      saveLatestDraft((cur) => {
        const safeIdx = Math.min(cropTarget.segIdx, cur.segments.length - 1);
        return {
          ...mergeProvenance(cur, [item.ref], item.eventRef),
          segments: cur.segments.map((s, sIdx) => {
            if (sIdx !== safeIdx) return s;
            const existingIdx = s.media.findIndex((m) => m.cid === baseCid || m.originalCid === baseCid);
            if (existingIdx >= 0) {
              return {
                ...s,
                media: s.media.map((m, mIdx) => {
                  if (mIdx !== existingIdx) return m;
                  if (result.scope === "all") {
                    const { variants: _droppedVariants, ...rest } = m;
                    return {
                      ...rest,
                      cid: uploaded.cid,
                      mime: uploaded.mime,
                      originalCid: baseCid,
                      originalMime: baseMime,
                    };
                  }
                  return {
                    ...m,
                    variants: {
                      ...m.variants,
                      [result.platform]: { cid: uploaded.cid, mime: uploaded.mime },
                    },
                  };
                }),
              };
            }
            return { ...s, media: [...s.media, nextAttachment].slice(0, 4) };
          }),
        };
      });
    }

    toast(
      result.scope === "all"
        ? t("Cropped and applied to all platforms")
        : t("Cropped and updated {name} preview", { name: targetLabel(result.platform) }),
    );
  };

  const handleRestoreCrop = async (scope: CropApplyScope, platform: SocialPlatform): Promise<void> => {
    if (cropTarget?.kind !== "segment") return;
    saveLatestDraft((cur) => ({
      segments: cur.segments.map((s, sIdx) => {
        if (sIdx !== cropTarget.segIdx) return s;
        return {
          ...s,
          media: s.media.map((m, mIdx) => {
            if (mIdx !== cropTarget.mediaIdx) return m;
            if (scope === "all") {
              const orig = sourceMediaOf(m);
              const { originalCid: _c, originalMime: _m, ...rest } = m;
              return { ...rest, cid: orig.cid, mime: orig.mime };
            }
            if (!m.variants || !(platform in m.variants)) return m;
            const { [platform]: _removed, ...remainingVariants } = m.variants;
            const { variants: _v, ...rest } = m;
            return Object.keys(remainingVariants).length > 0 ? { ...rest, variants: remainingVariants } : rest;
          }),
        };
      }),
    }));
    toast(scope === "all" ? t("Restored original image") : t("Restored original image for {name}", { name: targetLabel(platform) }));
  };

  const handleDestinationClick = (account: SocialAccount): void => {
    if (!activeDraft) return;
    if (account.broken) {
      if (account.owner === "city" && isCoordinator) {
        go("/embassy/foundations");
        return;
      }
      openConnect(account.platform);
      return;
    }
    const target: DraftTarget = {
      platform: account.platform,
      owner: account.owner,
      ...(account.owner === "delegated" && account.holder ? { holder: account.holder } : {}),
      account: account.id,
    };
    const nextTargets = isChosen(account)
      ? activeTargets.filter((x) => !sameTarget(snap.platforms, x, target))
      : [...activeTargets, target];
    updateDraft({ targets: nextTargets });
  };

  const formattedXPosts = activeDraft ? buildXSegmentTexts(activeDraft.segments, activeDraft.xNumbered) : [];
  const anyOverX = formattedXPosts.some((tx) => measureXPost(tx).over);
  const activeVideoIssues = activeDraft ? validateDraftVideo(activeDraft, [...activePlatforms], t) : [];

  const handlePublishClick = async (): Promise<void> => {
    if (!activeDraft || busy || !draftHasContent) return;
    if (activeTargets.length === 0) {
      if (connectedSet.size === 0) {
        openConnect("x");
      } else {
        toast(t("Choose at least one destination."), true);
      }
      return;
    }
    if (activePlatforms.has("x") && anyOverX) {
      toast(t("A post is over X’s character limit. Shorten it or split into a thread."), true);
      return;
    }
    if (activeVideoIssues.length > 0) {
      toast(activeVideoIssues[0]?.message ?? t("Video does not meet the selected platform requirements"), true);
      return;
    }
    if (!confirmPub) {
      setConfirmPub(true);
      return;
    }
    setBusy(true);
    setConfirmPub(false);
    try {
      const res = await publishNow({ ...activeDraft, targets: activeTargets }, cityName, (cid) => mediaUrlsRef.current.get(cid));
      tell(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const tell = (res: PublishOutcome): void => {
    if (res.results.some((r) => !r.ok)) {
      setSent(res.results);
      return;
    }
    setSent(undefined);
    if (res.sentCount > 0) toast(t("Published to {n} destinations", { n: res.sentCount }));
    else if (res.errors.length > 0) toast(res.errors[0] ?? t("Couldn’t publish to some platforms."), true);
  };

  const handleSendStopped = async (): Promise<void> => {
    if (!activeDraft || busy) return;
    setBusy(true);
    try {
      const res = await publishNow(activeDraft, cityName, (cid) => mediaUrlsRef.current.get(cid));
      tell(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const handleScheduleAt = async (epochMs: number): Promise<void> => {
    if (!activeDraft || busy) return;
    if (!draftHasContent || closed) {
      void newDraft(epochMs).then((id) => {
        setViewingNoteKey("");
        setSelectedId(id);
        setMode("write");
        toast(t("Draft created for this slot. Write your post."));
      });
      return;
    }
    if (activePlatforms.has("x") && anyOverX) {
      toast(t("A post is over X’s character limit. Shorten it or split into a thread."), true);
      return;
    }
    if (activeVideoIssues.length > 0) {
      toast(activeVideoIssues[0]?.message ?? t("Video does not meet the selected platform requirements"), true);
      return;
    }
    setBusy(true);
    try {
      const res = await scheduleAt({ ...activeDraft, targets: activeTargets }, epochMs, cityName, (cid) => mediaUrlsRef.current.get(cid));
      setSelectedId(activeDraft.id);
      setRailTab("queue");
      setSchedSheetOpen(false);
      if (res.errors.length > 0) toast(t("Couldn’t deliver the schedule: {reason}", { reason: res.errors[0] ?? "" }), true);
      else if (res.sentCount === 0) toast(t("Stopped partway through the thread. Click Publish Now to send the rest."), true);
      else toast(t("Added to the queue"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const handleAi = async (kind: "polish" | "continue"): Promise<void> => {
    if (!activeDraft || busy) return;
    const seg = activeDraft.segments[focusedIdx] ?? activeDraft.segments[0];
    if (!seg?.text.trim()) {
      toast(t("Write something first."), true);
      return;
    }
    setBusy(true);
    try {
      const out = await polishSegment(seg.text, kind);
      if (kind === "polish") updateSegment(focusedIdx, { text: out });
      else addSegmentAfter(focusedIdx, out);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const { cells: calendarDays, beyond: beyondScheduled } = buildCalendarGrid(snap.now, snap.slotTimes, snap.drafts);
  const noteSubTitle = viewingNote ? t("Published Posts") : undefined;
  const plainBar = (
    <PageBar
      title={noteSubTitle ?? appTitle}
      picture={null}
      back={
        viewingNote
          ? { label: t("Back to Editor"), go: () => setViewingNoteKey("") }
          : { label: backFrom === "/" ? t("Home") : t("Back"), go: goBack }
      }
    />
  );
  const cityBar =
    props.renderFactorySlot(
      "city.bar",
      {
        title: appTitle,
        ...(noteSubTitle ? { subTitle: noteSubTitle } : {}),
        picture: POST_PICTURE,
        ...(viewingNote ? { goBack: () => setViewingNoteKey(""), backLabel: t("Back to Editor") } : backFrom === "/" ? {} : { goBack }),
      },
      { fallback: plainBar },
    ) ?? plainBar;
  const cityLine = props.renderFactorySlot("city.line", {});

  return (
    <div className="frame ps-shell">
      {cityBar}
      {cityLine}
      {sent ? <SendResults results={sent} t={t} onClose={() => setSent(undefined)} /> : null}
      <div className={`ps-body${views.length > 0 ? " has-entities" : ""}`}>
        {mobileOpen ? (
          <button type="button" className="ps-mobile-mask" aria-label={t("Close")} onClick={() => setMobileOpen(false)} />
        ) : null}

        {views.length > 0 ? (
          <EntityRail
            views={views}
            scope={scope}
            onScope={pickScope}
            allWaiting={mineWaitingOf(snap.platforms, snap.drafts, snap.replies) + views.reduce((n, v) => n + v.waiting, 0)}
            mineWaiting={mineWaitingOf(snap.platforms, snap.drafts, snap.replies)}
            t={t}
          />
        ) : null}

        <PostRail
          title={appTitle}
          authorLabel={authorLabel}
          collapsed={collapsed}
          mobileOpen={mobileOpen}
          onCollapse={() => setCollapsed(true)}
          onCloseMobile={() => setMobileOpen(false)}
          mode={mode}
          onMode={(m) => {
            setMode(m);
            setViewingNoteKey("");
            if (m === "reply") void refreshReplies({ force: false }).catch(() => {});
          }}
          railTab={railTab}
          onRailTab={setRailTab}
          searchOpen={ui.searchOpen}
          onSearchOpen={uiActions.setSearchOpen}
          query={ui.query}
          onQuery={uiActions.setQuery}
          pinnedOnly={ui.pinnedOnly}
          onPinnedOnly={uiActions.setPinnedOnly}
          replyFilter={ui.replyFilter}
          onReplyFilter={uiActions.setReplyFilter}
          activeDraftId={activeDraft?.id ?? ""}
          activeNoteKey={viewingNote?.key ?? ""}
          currentDraftHasContent={draftHasContent && !closed}
          onSelectDraft={(id) => {
            setViewingNoteKey("");
            setSelectedId(id);
            setConfirmPub(false);
          }}
          onSelectNote={(key) => {
            setMode("write");
            setViewingNoteKey(key);
            setConfirmTakeDown(false);
          }}
          onNewDraft={(at) => {
            void newDraft(at).then((id) => {
              setViewingNoteKey("");
              setSelectedId(id);
              setMode("write");
            });
          }}
          onDuplicateDraft={(id) => {
            void duplicateDraft(id).then((copyId) => {
              setViewingNoteKey("");
              setSelectedId(copyId);
              toast(t("Draft duplicated"));
            });
          }}
          onDeleteDraft={(id) => void deleteDraft(id)}
          onTogglePin={(id) => void togglePinDraft(id)}
          onOpenTagSheet={(d) => {
            setTagTarget(d);
            setTagText(d.tag);
          }}
          onCopyLink={(id) => {
            void copyLink(`/post?draft=${encodeURIComponent(id)}`).then((ok) => toast(ok ? t("Link copied") : t("Couldn’t copy."), !ok));
          }}
          onFillSlot={(epochMs) => void handleScheduleAt(epochMs)}
          onUnschedule={(id) => void unscheduleDraft(id)}
          onOpenSlotsSheet={() => {
            setSlotsText(snap.slotTimes.join(", "));
            setSlotsSheetOpen(true);
          }}
          onOpenConnect={openConnect}
          activeReplyUid={activeReply?.uid ?? ""}
          onSelectReply={setActiveReplyUid}
          onRefreshReplies={() => void refreshReplies({ force: true })}
          loadingReplies={snap.loadingReplies}
          now={snap.now}
          platforms={snap.platforms}
          slotTimes={snap.slotTimes}
          drafts={scoped.drafts}
          posted={scoped.posted}
          replies={scoped.replies}
          go={go}
          t={t}
          tSocial={tSocial}
        />

        <section className="ps-stage">
          <header className="ps-topbar">
            <div className="ps-topbar-start">
              <button
                type="button"
                className="ps-ico-btn ps-only-mobile"
                aria-label={t("Show Sidebar")}
                onClick={() => setMobileOpen(true)}
              >
                ☰
              </button>
              {collapsed ? (
                <button
                  type="button"
                  className="ps-ico-btn ps-hide-mobile"
                  aria-label={t("Show Sidebar")}
                  onClick={() => setCollapsed(false)}
                >
                  ◨
                </button>
              ) : null}

              {viewingNote ? null : mode === "write" ? (
                <>
                  <span className="ps-stage-title ps-wide-title">{t("Composer")}</span>
                  <div className="ps-perspectives ps-compact-tabs" role="tablist" aria-label={t("Platform View")}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={compactPane === "edit"}
                      className={`ps-tab${compactPane === "edit" ? " on" : ""}`}
                      onClick={() => setCompactPane("edit")}
                    >
                      <span>{t("Edit")}</span>
                    </button>
                    {COMPANION_TABS.map((pv) => (
                      <button
                        key={pv}
                        type="button"
                        role="tab"
                        aria-selected={compactPane === pv}
                        className={`ps-tab${compactPane === pv ? " on" : ""}`}
                        onClick={() => {
                          setCompactPane(pv);
                          setCompanionTab(pv);
                        }}
                      >
                        <span>{previewTabLabel(pv)}</span>
                      </button>
                    ))}
                  </div>
                </>
              ) : mode === "plan" ? (
                <span className="ps-stage-title">{t("Two-Week Schedule")}</span>
              ) : (
                <span className="ps-stage-title">{t("Comments and Mentions")}</span>
              )}
            </div>

            {viewingNote ? (
              <div className="ps-pub-actions">
                <button
                  type="button"
                  className="ps-slot-pill"
                  onClick={() => {
                    void createDraft(viewingNote.segments).then((id) => {
                      setViewingNoteKey("");
                      setSelectedId(id);
                      toast(t("Copied to a new draft"));
                    });
                  }}
                >
                  {t("Copy to New Draft")}
                </button>
                {closed ? null : (
                  <button
                    type="button"
                    className="ps-slot-pill danger"
                    onClick={() => {
                      if (!confirmTakeDown) {
                        setConfirmTakeDown(true);
                        return;
                      }
                      const key = viewingNote.key;
                      setViewingNoteKey("");
                      setConfirmTakeDown(false);
                      void takeDownNote(key);
                    }}
                  >
                    {confirmTakeDown ? t("Select again to unpublish.") : t("Unpublish")}
                  </button>
                )}
              </div>
            ) : mode === "write" && activeDraft && closed ? null : mode === "write" && activeDraft ? (
              <div className="ps-pub-actions">
                <button type="button" className="ps-btn-sched" disabled={busy || !draftHasContent} onClick={() => openSchedulePicker()}>
                  {t("Schedule")} →
                </button>
                <button
                  type="button"
                  className={`ps-btn-pub${confirmPub ? " ps-btn-pub-confirm" : ""}`}
                  disabled={busy || !draftHasContent || !cityMe}
                  onClick={() => void handlePublishClick()}
                >
                  {confirmPub && activeTargets.length > 0 ? t("Publish to {n} Destinations", { n: activeTargets.length }) : t("Publish")}
                </button>
              </div>
            ) : mode === "plan" ? (
              <div className="ps-pub-actions">
                <button
                  type="button"
                  className="ps-slot-pill"
                  onClick={() => {
                    setSlotsText(snap.slotTimes.join(", "));
                    setSlotsSheetOpen(true);
                  }}
                >
                  ◷ {t("Edit Schedule")}
                </button>
                <button
                  type="button"
                  className="ps-btn-pub"
                  onClick={() => {
                    void newDraft().then((id) => {
                      setSelectedId(id);
                      setMode("write");
                    });
                  }}
                >
                  ＋ {t("New Draft")}
                </button>
              </div>
            ) : (
              <div className="ps-pub-actions">
                <button type="button" className="ps-slot-pill" onClick={() => openConnect()}>
                  {t("Connect Account")}
                </button>
                <button type="button" className="ps-slot-pill" onClick={() => void refreshReplies({ force: true })}>
                  {snap.loadingReplies ? t("Refreshing…") : t("Refresh")}
                </button>
              </div>
            )}
          </header>

          {viewingNote ? (
            <div className="ps-scroll">
              <div className="ps-canvas">
                <div className="ps-banner">
                  <span>
                    <b>{t("Published Posts")}</b> · {formatDateTime(viewingNote.at)}
                    {viewingNote.receipts.some((r) => r.owner === "delegated") && viewingNote.by
                      ? ` · ${t("By {name}", { name: names.of(viewingNote.by) })}`
                      : ""}
                  </span>
                  <span className="ps-banner-actions">
                    <Unsent pending={viewingNote.pending} />
                    {viewingNote.receipts.map((r) => (
                      <a key={`${r.platform}-${r.id}`} className="ps-plat-dot" href={r.url} target="_blank" rel="noreferrer">
                        {TARGET_BADGE[r.platform]}
                        {r.owner === "delegated" && r.handle ? ` @${r.handle}` : ""} ↗
                      </a>
                    ))}
                  </span>
                </div>
                {closed ? (
                  <div className="ps-banner">
                    <span>{t("This city has closed. You can no longer unpublish posts.")}</span>
                  </div>
                ) : null}

                {viewingNote.segments
                  .map((segText, idx) => ({ rowId: `${viewingNote.cid}:${idx + 1}:${segText.slice(0, 8)}`, segText, idx }))
                  .map((item) => (
                    <div key={item.rowId} className={`ps-t-row${item.idx === viewingNote.segments.length - 1 ? " last" : ""}`}>
                      <div className="ps-t-gutter">
                        <span className="ps-t-ava" aria-hidden="true">
                          {avatarGlyph}
                        </span>
                        <span className="ps-t-spine" aria-hidden="true" />
                      </div>
                      <div>
                        <div className="ps-t-head">
                          <b>{authorLabel}</b>
                          <span>#{item.idx + 1}</span>
                        </div>
                        <p className="ps-posted-body">{item.segText}</p>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          ) : mode === "write" && activeDraft ? (
            <div className={`ps-workbench pane-${compactPane}`}>
              <div className="ps-editor-col">
                <div className="ps-canvas">
                  {closed ? (
                    <div className="ps-banner">
                      <span>{t("This city has closed. You can no longer publish.")}</span>
                    </div>
                  ) : !cityMe ? (
                    <div className="ps-banner warn">
                      <span>
                        {t(
                          "You’re not signed in, so drafts are saved on this device. Sign in to connect accounts and publish to every platform.",
                        )}
                      </span>
                      <button type="button" className="ps-tool-link accent" onClick={() => go("/login")}>
                        {t("Sign In")}
                      </button>
                    </div>
                  ) : null}

                  {activeDraft.scheduledAt !== undefined ? (
                    <div className="ps-banner sched">
                      <span>
                        <b>◷ {t("Scheduled")}</b> · {formatDateTime(activeDraft.scheduledAt)}
                      </span>
                      <span className="ps-banner-actions">
                        {closed ? null : (
                          <button type="button" className="ps-tool-link accent" onClick={() => openSchedulePicker(activeDraft.scheduledAt)}>
                            {t("Reschedule")}
                          </button>
                        )}
                        <button type="button" className="ps-tool-link" onClick={() => void unscheduleDraft(activeDraft.id)}>
                          {t("Unschedule")}
                        </button>
                      </span>
                    </div>
                  ) : null}

                  {(activeDraft.outcomes?.length ?? 0) > 0 ? (
                    <StoppedNotice
                      outcomes={activeDraft.outcomes ?? []}
                      platforms={snap.platforms}
                      timeLeft={activeDraft.scheduledAt !== undefined && activeDraft.scheduledAt > snap.now}
                      busy={busy}
                      closed={closed}
                      onSendNow={() => void handleSendStopped()}
                      onResubmit={() => void handleScheduleAt(activeDraft.scheduledAt ?? snap.now)}
                      t={t}
                    />
                  ) : null}

                  {(() => {
                    const inViews = (a: SocialAccount): boolean =>
                      views.some((v) => v.accounts.some((x) => x.platform === a.platform && x.id === a.id && x.owner === a.owner));
                    const delegatedAccounts = ALL_PLATFORMS.flatMap((pl) =>
                      (snap.platforms.find((x) => x.platform === pl)?.accounts ?? []).filter((a) => a.owner !== "me" && !inViews(a)),
                    );
                    const accountPill = (pl: SocialPlatform, a: SocialAccount) => {
                      const isPrimary = pl === "x" || pl === "ins" || pl === "fb" || pl === "threads";
                      const key = targetKey({
                        platform: pl,
                        owner: a.owner,
                        ...(a.holder ? { holder: a.holder } : {}),
                        account: a.id,
                      });
                      const name = `${targetLabel(pl)} · @${a.handle || a.name}`;
                      const ownerMark =
                        a.owner === "city" ? (
                          <small className="ps-city-mark">{t("City")}</small>
                        ) : a.owner === "delegated" ? (
                          <small className="ps-delegated-mark">{t("Delegated")}</small>
                        ) : a.shared ? (
                          <small className="ps-shared-mark">{t("Shared")}</small>
                        ) : null;
                      if (a.broken) {
                        return (
                          <button key={key} type="button" className="ps-dest-pill broken" onClick={() => openConnect(pl)}>
                            <span>!</span>
                            <span>{name}</span>
                            {ownerMark}
                            <small>{tSocial("Reconnect needed")}</small>
                          </button>
                        );
                      }
                      const checked = isChosen(a);
                      const videoUnsupported = hasVideo && !platformSupportsVideo(pl);
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={checked}
                          title={videoUnsupported ? unsupportedVideoReason(pl, t) : undefined}
                          className={`ps-dest-pill${isPrimary ? " primary" : ""}${checked ? " on" : ""}${videoUnsupported ? " unsupported" : ""}`}
                          onClick={() => handleDestinationClick(a)}
                        >
                          <span>{checked ? "✓" : "○"}</span>
                          <span>{name}</span>
                          {ownerMark}
                          {videoUnsupported ? <small className="ps-dest-unsupported">{t("No video")}</small> : null}
                        </button>
                      );
                    };
                    const fcChannel = activePlatforms.has("farcaster") ? (
                      <button type="button" className="ps-chan-pill on" onClick={() => setFcPickerOpen((v) => !v)}>
                        /{activeDraft.channel}
                      </button>
                    ) : null;
                    if (scopeView) {
                      const elsewhere = activeTargets
                        .map((tg) => accountOf(snap.platforms, tg))
                        .filter(
                          (a): a is SocialAccount =>
                            a !== undefined &&
                            !scopeView.accounts.some((x) => x.platform === a.platform && x.id === a.id && x.owner === a.owner),
                        );
                      return (
                        <section className="ps-dest-bar" aria-label={t("Destinations")}>
                          <div className="ps-dest-group" data-entity-dest={scopeView.entity.key}>
                            <span className="ps-dest-label">
                              {t("Post as {name}", {
                                name: scopeView.entity.name,
                                $ctx: "Publish page sync target: lists only this entity's accounts",
                              })}
                            </span>
                            <div className="ps-dest-pills">
                              {scopeView.accounts.map((a) => accountPill(a.platform, a))}
                              {fcChannel}
                            </div>
                          </div>
                          {elsewhere.length > 0 ? (
                            <div className="ps-dest-group" data-dest-elsewhere="">
                              <span className="ps-dest-label">
                                {t("Also to", {
                                  $ctx: "Publish page sync target: this draft also has other entities or my own accounts selected",
                                })}
                              </span>
                              <div className="ps-dest-pills">{elsewhere.map((a) => accountPill(a.platform, a))}</div>
                            </div>
                          ) : null}
                        </section>
                      );
                    }
                    const entityGroups =
                      scope === "me"
                        ? []
                        : views.map((v) => (
                            <div key={v.entity.key} className="ps-dest-group" data-entity-dest={v.entity.key}>
                              <span className="ps-dest-label">{v.entity.name}</span>
                              <div className="ps-dest-pills">{v.accounts.map((a) => accountPill(a.platform, a))}</div>
                            </div>
                          ));
                    const others = scope === "me" ? [] : delegatedAccounts;
                    return (
                      <section className="ps-dest-bar" aria-label={t("Destinations")}>
                        <div className="ps-dest-group">
                          <span className="ps-dest-label">
                            {others.length > 0 || entityGroups.length > 0 || scope === "me" ? t("Personal Account") : t("Auto-sync")}
                          </span>
                          <div className="ps-dest-pills">
                            {ALL_PLATFORMS.flatMap((pl) => {
                              const st = snap.platforms.find((x) => x.platform === pl);
                              const accounts = st?.accounts ?? [];
                              const own = accounts.filter((a) => a.owner === "me");
                              const isPrimary = pl === "x" || pl === "ins" || pl === "fb" || pl === "threads";
                              if (own.length === 0) {
                                return [
                                  <button key={pl} type="button" className="ps-dest-pill unlinked" onClick={() => openConnect(pl)}>
                                    <span>＋</span>
                                    <span>{targetLabel(pl)}</span>
                                    {isPrimary ? <small>{t("Connect")}</small> : null}
                                  </button>,
                                ];
                              }
                              return own.map((a) => accountPill(pl, a));
                            })}

                            {fcChannel}
                          </div>
                        </div>

                        {entityGroups}

                        {others.length > 0 ? (
                          <div className="ps-dest-group">
                            <span className="ps-dest-label">{t("Delegated Accounts")}</span>
                            <div className="ps-dest-pills">{others.map((a) => accountPill(a.platform, a))}</div>
                          </div>
                        ) : null}
                      </section>
                    );
                  })()}

                  {activeVideoIssues.length > 0 ? (
                    <div className="ps-banner warn ps-video-issues" role="alert">
                      <ul>
                        {activeVideoIssues.map((issue) => (
                          <li key={`${issue.platform}:${issue.code}:${issue.message}`}>{issue.message}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {fcPickerOpen ? (
                    <div className="ps-banner">
                      <span>{t("Farcaster channel")}</span>
                      <div className="ps-chan-list">
                        {FARCASTER_CHANNELS.map((ch) => (
                          <button
                            key={ch}
                            type="button"
                            className={`ps-chan-pill${activeDraft.channel === ch ? " on" : ""}`}
                            onClick={() => updateDraft({ channel: ch })}
                          >
                            /{ch}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {activeDraft.event ? (
                    <div className="ps-prov-bar">
                      <span>
                        ◈ {t("Linked Echo event")}：<b>{channels.find((c) => c.id === activeDraft.event)?.title ?? activeDraft.event}</b>
                      </span>
                      <button
                        type="button"
                        className="ps-tool-link"
                        onClick={() => {
                          const { event: _dropped, ...withoutEvent } = activeDraft;
                          setConfirmPub(false);
                          void saveDraft(withoutEvent);
                        }}
                      >
                        {t("Unlink")}
                      </button>
                    </div>
                  ) : null}

                  <div className="ps-x-toolbar">
                    <button
                      type="button"
                      aria-pressed={activeDraft.xNumbered}
                      className={`ps-x-chip${activeDraft.xNumbered ? " on" : ""}`}
                      onClick={() => updateDraft({ xNumbered: !activeDraft.xNumbered })}
                    >
                      {t("Number posts 1/N")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={companionTab === "materials"}
                      className={`ps-x-chip${companionTab === "materials" ? " accent" : ""}`}
                      onClick={() => openMaterials()}
                    >
                      ⧉ {t("Items", { $ctx: "library tab" })}
                    </button>
                    {anyOverX ? (
                      <button type="button" className="ps-x-chip accent" onClick={handleAutoSplitAll}>
                        ✂ {t("Split by Sentence")}
                      </button>
                    ) : null}
                  </div>

                  {activeDraft.segments.map((seg, idx) => {
                    const isLast = idx === activeDraft.segments.length - 1;
                    const xInfo = measureXPost(formattedXPosts[idx] ?? seg.text);
                    const hasFirstPostUrl = idx === 0 && xInfo.urls.length > 0;
                    const ringPct = Math.min(1, xInfo.weighted / 280);
                    const circumference = 2 * Math.PI * 8;
                    const dashOffset = circumference * (1 - ringPct);

                    return (
                      <section
                        key={seg.id}
                        aria-label={t("Post {n}", { n: idx + 1 })}
                        className={`ps-t-row${isLast ? " last" : ""}`}
                        onDragOver={(e: DragEvent<HTMLElement>) => e.preventDefault()}
                        onDrop={(e: DragEvent<HTMLElement>) => {
                          e.preventDefault();
                          const dropped = [...(e.dataTransfer?.files ?? [])].filter(
                            (f) => f.type.startsWith("image/") || isLocalVideoFile(f),
                          );
                          if (dropped.length > 0) {
                            void uploadToSegment(idx, dropped);
                          }
                        }}
                      >
                        <div className="ps-t-gutter">
                          <span className="ps-t-ava" aria-hidden="true">
                            {avatarGlyph}
                          </span>
                          <span className="ps-t-spine" aria-hidden="true" />
                        </div>
                        <div>
                          <div className="ps-t-head">
                            <b>{authorLabel}</b>
                            <span>
                              #{idx + 1}
                              {activeDraft.xNumbered && activeDraft.segments.length > 1
                                ? ` · (${idx + 1}/${activeDraft.segments.length})`
                                : ""}
                            </span>
                            {activeDraft.segments.length > 1 ? (
                              <span className="ps-seg-move">
                                <button
                                  type="button"
                                  className="ps-move-btn"
                                  disabled={idx === 0}
                                  aria-label={t("Move Post Up")}
                                  onClick={() => moveSegment(idx, -1)}
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  className="ps-move-btn"
                                  disabled={isLast}
                                  aria-label={t("Move Post Down")}
                                  onClick={() => moveSegment(idx, 1)}
                                >
                                  ↓
                                </button>
                              </span>
                            ) : null}
                          </div>

                          <SegmentEditor
                            label={t("Post {n}", { n: idx + 1 })}
                            placeholder={
                              idx === 0
                                ? t("Write your post. Paste images, or press ⌘+Enter to add the next post…")
                                : t("Write the next post (X thread and Instagram card {n})…", { n: idx + 1 })
                            }
                            value={seg.text}
                            onFocus={() => setFocusedIdx(idx)}
                            onChange={(text) => updateSegment(idx, { text })}
                            onAddSegment={() => addSegmentAfter(idx)}
                            onPasteImage={(file) => void uploadToSegment(idx, [file])}
                          />

                          {hasFirstPostUrl ? (
                            <div className="ps-url-tip">
                              <span>{t("A link in the lead X post reduces its reach.")}</span>
                              <button type="button" className="ps-tool-link accent" onClick={moveFirstSegmentUrlsToEnd}>
                                {t("Move to Last Post")}
                              </button>
                            </div>
                          ) : null}

                          {seg.media.length > 0 ? (
                            <div className="ps-media-strip">
                              {seg.media.map((m, mediaIdx) => (
                                <MediaThumb
                                  key={m.cid}
                                  media={m}
                                  useFile={useFile}
                                  onResolvedUrl={(cid, url) => mediaUrlsRef.current.set(cid, url)}
                                  removeLabel={t("Remove Image")}
                                  cropLabel={t("Crop")}
                                  variantLabel={t("Custom")}
                                  {...(m.origin === "archive"
                                    ? { originLabel: t("Archive") }
                                    : m.origin === "pod"
                                      ? { originLabel: t("Private") }
                                      : {})}
                                  onCrop={() => setCropTarget({ kind: "segment", segIdx: idx, mediaIdx, media: m })}
                                  onRemove={() =>
                                    updateSegment(idx, {
                                      media: seg.media.filter((_, xIdx) => xIdx !== mediaIdx),
                                    })
                                  }
                                />
                              ))}
                            </div>
                          ) : null}

                          <div className="ps-t-tools">
                            <span className={`ps-x-meter${xInfo.over ? " over" : xInfo.remaining <= 24 ? " near" : ""}`}>
                              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                                <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="2.2" />
                                <circle
                                  cx="10"
                                  cy="10"
                                  r="8"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2.2"
                                  strokeDasharray={circumference}
                                  strokeDashoffset={dashOffset}
                                  transform="rotate(-90 10 10)"
                                />
                              </svg>
                              <span className="ps-count">{t("{weight}/280 characters", { n: xInfo.cjkUsed, weight: xInfo.weighted })}</span>
                            </span>

                            {activePlatforms.has("threads") && measureThreadsPost(seg.text).over ? (
                              <span className="ps-over-text">Threads {measureThreadsPost(seg.text).count}/500</span>
                            ) : null}
                            {activePlatforms.has("bsky") && measureBlueskyPost(seg.text).over ? (
                              <span className="ps-over-text">Bluesky {measureBlueskyPost(seg.text).count}/300</span>
                            ) : null}
                            {activePlatforms.has("farcaster") && measureFarcasterCast(seg.text).over ? (
                              <span className="ps-over-text">FC {measureFarcasterCast(seg.text).bytes}/1024B</span>
                            ) : null}

                            {xInfo.over ? (
                              <button
                                type="button"
                                className="ps-tool-link accent"
                                onClick={() => {
                                  const pieces = splitIntoXThread(seg.text, activeDraft.xNumbered ? 264 : 276);
                                  if (pieces.length > 1) {
                                    const [firstPiece = "", ...restPieces] = pieces;
                                    const injected: ThreadSegment[] = restPieces.map((p, k) => ({
                                      id: `seg-${snap.now}-${idx}-${k}`,
                                      text: p,
                                      media: [],
                                    }));
                                    const merged = [
                                      ...activeDraft.segments.slice(0, idx),
                                      { ...seg, text: firstPiece },
                                      ...injected,
                                      ...activeDraft.segments.slice(idx + 1),
                                    ];
                                    updateDraft({ segments: merged.slice(0, 25) });
                                  }
                                }}
                              >
                                ✂ {t("Split into Two")}
                              </button>
                            ) : null}

                            <button type="button" className="ps-tool-link accent" onClick={() => openMaterials(undefined, idx)}>
                              ⧉ {t("Items")}
                            </button>
                            <button
                              type="button"
                              className="ps-tool-link"
                              onClick={() => {
                                setUploadSegIdx(idx);
                                fileInputRef.current?.click();
                              }}
                            >
                              {t("Media")} ({seg.media.length}/4)
                            </button>
                            <button type="button" className="ps-tool-link" onClick={() => addSegmentAfter(idx)}>
                              ＋ {t("Add Post")}
                            </button>
                            {activeDraft.segments.length > 1 ? (
                              <button type="button" className="ps-tool-link" onClick={() => removeSegment(idx)}>
                                {t("Delete Post")}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </section>
                    );
                  })}
                </div>

                <div className="ps-ai-bar">
                  <button type="button" className="ps-ai-btn" disabled={!snap.aiAvailable || busy} onClick={() => void handleAi("polish")}>
                    ✦ {t("Polish")}
                  </button>
                  <button
                    type="button"
                    className="ps-ai-btn"
                    disabled={!snap.aiAvailable || busy}
                    onClick={() => void handleAi("continue")}
                  >
                    ＋ {t("Write Next Post")}
                  </button>
                </div>
              </div>

              <aside className="ps-companion" aria-label={t("Live Preview")}>
                <div className="ps-comp-head">
                  <div className="ps-comp-tabs" role="tablist" aria-label={t("Preview platform")}>
                    {COMPANION_TABS.map((pv) => (
                      <button
                        key={pv}
                        type="button"
                        role="tab"
                        aria-selected={companionTab === pv}
                        className={`ps-comp-tab${companionTab === pv ? " on" : ""}`}
                        onClick={() => setCompanionTab(pv)}
                      >
                        {previewTabLabel(pv)}
                      </button>
                    ))}
                  </div>
                </div>

                {companionTab === "materials" ? (
                  <MaterialTray
                    key={`tray-${trayNonce}`}
                    initialSource={traySource}
                    targetSegIdx={Math.min(focusedIdx, activeDraft.segments.length - 1)}
                    segmentIds={activeDraft.segments.map((s) => s.id)}
                    onSelectTargetSeg={setFocusedIdx}
                    channels={channels}
                    archiveMaterials={archiveMaterials}
                    privateMaterials={privateMaterials}
                    prefs={prefs}
                    tapeQuotes={tapeQuotes}
                    names={names}
                    useFile={useFile}
                    onRememberMediaUrl={(cid, url) => mediaUrlsRef.current.set(cid, url)}
                    onLoadTapeQuotes={loadTapeQuotes}
                    onInsertItem={handleInsertMaterialItem}
                    onSplitItem={handleSplitMaterialItem}
                    onInsertQuote={handleInsertQuote}
                    onMakeWaveCard={handleMakeWaveCard}
                    onBatchMerge={handleBatchMerge}
                    onBatchSplit={handleBatchSplit}
                    onUpdatePrefs={updateMaterialPrefs}
                    onCropItem={(item) =>
                      setCropTarget({
                        kind: "material",
                        item,
                        segIdx: Math.min(focusedIdx, activeDraft.segments.length - 1),
                      })
                    }
                    onPickLocalFile={() => {
                      setUploadSegIdx(Math.min(focusedIdx, activeDraft.segments.length - 1));
                      fileInputRef.current?.click();
                    }}
                    go={go}
                    t={t}
                  />
                ) : companionTab === "x" ? (
                  <XTimelinePreview
                    draft={activeDraft}
                    formattedPosts={formattedXPosts}
                    handle={xPreviewHandle}
                    authorLabel={authorLabel}
                    avatarGlyph={avatarGlyph}
                    useFile={useFile}
                    onCropMedia={(segIdx, mediaIdx, media) => setCropTarget({ kind: "segment", segIdx, mediaIdx, media, platform: "x" })}
                    t={t}
                  />
                ) : companionTab === "fb" ? (
                  <FacebookPagePreview
                    draft={activeDraft}
                    pageName={fbPreviewName}
                    handle={fbPreviewHandle}
                    avatarGlyph={avatarGlyph}
                    useFile={useFile}
                    onCropMedia={(segIdx, mediaIdx, media) => setCropTarget({ kind: "segment", segIdx, mediaIdx, media, platform: "fb" })}
                    t={t}
                  />
                ) : companionTab === "threads" ? (
                  <ThreadsTimelinePreview
                    draft={activeDraft}
                    handle={threadsPreviewHandle}
                    avatarGlyph={avatarGlyph}
                    useFile={useFile}
                    onCropMedia={(segIdx, mediaIdx, media) =>
                      setCropTarget({ kind: "segment", segIdx, mediaIdx, media, platform: "threads" })
                    }
                    t={t}
                  />
                ) : companionTab === "bsky" ? (
                  <BlueskyTimelinePreview
                    draft={activeDraft}
                    handle={bskyPreviewHandle}
                    authorLabel={authorLabel}
                    avatarGlyph={avatarGlyph}
                    useFile={useFile}
                    onCropMedia={(segIdx, mediaIdx, media) => setCropTarget({ kind: "segment", segIdx, mediaIdx, media, platform: "bsky" })}
                    t={t}
                  />
                ) : companionTab === "farcaster" ? (
                  <FarcasterCastPreview
                    draft={activeDraft}
                    handle={fcPreviewHandle}
                    authorLabel={authorLabel}
                    avatarGlyph={avatarGlyph}
                    useFile={useFile}
                    onUpdateChannel={(channel) => updateDraft({ channel })}
                    onCropMedia={(segIdx, mediaIdx, media) =>
                      setCropTarget({ kind: "segment", segIdx, mediaIdx, media, platform: "farcaster" })
                    }
                    t={t}
                  />
                ) : (
                  <InstagramStudioPane
                    compact
                    draft={activeDraft}
                    cardHandle={cardHandle}
                    cityName={cityName}
                    hasPhotos={draftHasAnyPhoto}
                    useFile={useFile}
                    onRememberMediaUrl={(cid, url) => mediaUrlsRef.current.set(cid, url)}
                    onUpdateDraft={updateDraft}
                    onCropMedia={(segIdx, mediaIdx, media) => setCropTarget({ kind: "segment", segIdx, mediaIdx, media, platform: "ins" })}
                    onAddTextSlide={() => addSegmentAfter(activeDraft.segments.length - 1)}
                    onOpenMaterials={() => openMaterials("archive", focusedIdx)}
                    onPickPhoto={() => {
                      setUploadSegIdx(focusedIdx);
                      fileInputRef.current?.click();
                    }}
                    t={t}
                  />
                )}
              </aside>
            </div>
          ) : mode === "plan" ? (
            <div className="ps-scroll">
              <div className="ps-cal-wrap">
                <div className="ps-cal-grid">
                  {calendarDays.map((cell) => (
                    <div key={cell.key} className="ps-cal-cell">
                      <span className={`ps-cal-day${cell.isToday ? " today" : ""}`}>
                        <b>{cell.dayNumber}</b>
                        <span>{cell.weekday}</span>
                      </span>
                      {cell.isToday ? (
                        <div className="ps-now-line">
                          <span className="ps-now-pill">{t("Now")}</span>
                        </div>
                      ) : null}
                      {cell.slots.map((s) =>
                        s.booked ? (
                          <button
                            key={s.booked.id}
                            type="button"
                            className="ps-cal-booked"
                            onClick={() => {
                              setViewingNoteKey("");
                              setSelectedId(s.booked?.id ?? "");
                              setMode("write");
                            }}
                          >
                            <b>{s.time}</b> · {(s.booked.segments[0]?.text ?? "").slice(0, 18) || t("Empty draft")}
                          </button>
                        ) : (
                          <button
                            key={`open-${s.epochMs}`}
                            type="button"
                            className="ps-cal-slot"
                            onClick={() => void handleScheduleAt(s.epochMs)}
                          >
                            {s.time}
                          </button>
                        ),
                      )}
                    </div>
                  ))}
                </div>
                {beyondScheduled.length > 0 ? (
                  <div className="ps-beyond-box">
                    <p className="ps-q-day-label">{t("Scheduled Later")}</p>
                    <div className="ps-beyond-list">
                      {beyondScheduled.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          className="ps-cal-booked"
                          onClick={() => {
                            setViewingNoteKey("");
                            setSelectedId(d.id);
                            setMode("write");
                          }}
                        >
                          <b>{formatDateTime(d.scheduledAt)}</b> · {(d.segments[0]?.text ?? "").slice(0, 32) || t("Empty draft")}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="ps-scroll">
              <div className="ps-canvas">
                {snap.replyErrors && Object.keys(snap.replyErrors).length > 0 ? (
                  <div className="ps-banner" role="status">
                    <span>
                      {Object.entries(snap.replyErrors)
                        .map(([who, msg]) => `${who}: ${msg}`)
                        .join(" · ")}
                    </span>
                  </div>
                ) : null}
                {activeReply ? (
                  <>
                    <div className="ps-reply-card">
                      <div className="ps-reply-meta">
                        <b>{activeReply.authorName}</b>
                        <span>{activeReply.authorHandle}</span>
                        <span>· {targetLabel(activeReply.platform)}</span>
                        {(() => {
                          const recv = activeReply.account
                            ? snap.platforms
                                .find((st) => st.platform === activeReply.platform)
                                ?.accounts.find(
                                  (a) =>
                                    a.id === activeReply.account &&
                                    (!activeReply.owner || a.owner === activeReply.owner) &&
                                    (!activeReply.holder || a.holder === activeReply.holder),
                                )
                            : undefined;
                          if (!recv || recv.owner === "me") return null;
                          return (
                            <>
                              <span>→ @{recv.handle}</span>
                              {recv.owner === "delegated" ? (
                                <small className="ps-delegated-mark">{t("Delegated")}</small>
                              ) : (
                                <small className="ps-city-mark">{t("City")}</small>
                              )}
                            </>
                          );
                        })()}
                        {activeReply.url ? (
                          <a className="ps-tool-link accent" href={activeReply.url} target="_blank" rel="noreferrer">
                            {t("Original Post")} ↗
                          </a>
                        ) : null}
                      </div>
                      <p className="ps-reply-body">{activeReply.text}</p>
                    </div>
                    <div className="ps-ig-caption">
                      <textarea
                        className="ps-t-editor"
                        aria-label={t("Reply text")}
                        placeholder={t("Write a reply to send back to the original platform…")}
                        value={replyDraft}
                        onChange={(e) => setReplyDraft(e.target.value)}
                      />
                      <div className="ps-t-tools">
                        {snap.aiAvailable ? (
                          <button
                            type="button"
                            className="ps-tool-link"
                            disabled={busy}
                            onClick={() => {
                              void polishSegment(activeReply.text, "continue")
                                .then((draft) => setReplyDraft(draft))
                                .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true));
                            }}
                          >
                            ✦ {t("Draft Reply")}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="ps-btn-pub"
                          disabled={busy || !replyDraft.trim()}
                          onClick={() => {
                            setBusy(true);
                            void sendReply(activeReply, replyDraft)
                              .then(() => {
                                setReplyDraft("");
                                toast(t("Reply sent"));
                              })
                              .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true))
                              .finally(() => setBusy(false));
                          }}
                        >
                          {t("Send Reply")}
                        </button>
                      </div>
                    </div>
                  </>
                ) : connectedSet.size === 0 ? (
                  <div className="ps-banner">
                    <span>{t("Connect your platform accounts to see comments and mentions from all of them here.")}</span>
                    <button type="button" className="ps-tool-link accent" onClick={() => openConnect("x")}>
                      {t("Connect Accounts")}
                    </button>
                  </div>
                ) : (
                  <div className="ps-banner">
                    <span>{t("No new comments or mentions. Choose Refresh to check again.")}</span>
                    <button type="button" className="ps-tool-link accent" onClick={() => void refreshReplies({ force: true })}>
                      {t("Refresh")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,.mp4,.mov"
        className="ps-hidden-file"
        tabIndex={-1}
        onChange={(e) => void onFilePicked(e)}
      />

      <Sheet
        className="ps-sheet"
        open={schedSheetOpen && !closed}
        onOpenChange={setSchedSheetOpen}
        title={t("Schedule Post")}
        description={t("At the scheduled time, the city’s server posts to your connected platforms, even if this page is closed.")}
        closeLabel={t("Close")}
        actions={
          <div className="ps-pub-actions">
            <Button variant="ghost" onClick={() => setSchedSheetOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={!schedInput || busy}
              onClick={() => {
                const ts = Date.parse(schedInput);
                if (Number.isFinite(ts)) void handleScheduleAt(ts);
              }}
            >
              {t("Schedule", { $ctx: "schedule picker confirm" })}
            </Button>
          </div>
        }
      >
        <Input label={t("Publish time")} type="datetime-local" value={schedInput} onChange={(e) => setSchedInput(e.target.value)} />
      </Sheet>

      <Sheet
        className="ps-sheet"
        open={slotsSheetOpen}
        onOpenChange={setSlotsSheetOpen}
        title={t("Edit Daily Time Slots")}
        description={t("Separate times with commas, like 12:00, 17:00.")}
        closeLabel={t("Close")}
        actions={
          <div className="ps-pub-actions">
            <Button variant="ghost" onClick={() => setSlotsSheetOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                void setSlotTimes(slotsText.split(","))
                  .then(() => {
                    setSlotsSheetOpen(false);
                    toast(t("Schedule updated"));
                  })
                  .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true));
              }}
            >
              {t("Save")}
            </Button>
          </div>
        }
      >
        <Input label={t("Time slots (HH:MM)")} value={slotsText} onChange={(e) => setSlotsText(e.target.value)} />
      </Sheet>

      <Sheet
        className="ps-sheet"
        open={tagTarget !== undefined}
        onOpenChange={(open) => {
          if (!open) setTagTarget(undefined);
        }}
        title={t("Edit Draft Tag")}
        closeLabel={t("Close")}
        actions={
          <div className="ps-pub-actions">
            <Button variant="ghost" onClick={() => setTagTarget(undefined)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (tagTarget) {
                  void saveDraft({ ...tagTarget, tag: tagText.trim() });
                  setTagTarget(undefined);
                }
              }}
            >
              {t("Save")}
            </Button>
          </div>
        }
      >
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (tagTarget) {
              void saveDraft({ ...tagTarget, tag: tagText.trim() });
              setTagTarget(undefined);
            }
          }}
        >
          <Input label={t("Tag name")} placeholder={t("Protocol Notes")} value={tagText} onChange={(e) => setTagText(e.target.value)} />
        </form>
      </Sheet>

      <ConnectPlatformSheet
        key={connectTarget ?? "closed"}
        target={connectTarget}
        initialError={connectError}
        platforms={snap.platforms}
        coordinator={isCoordinator}
        resident={isResident}
        residents={snap.residents ?? []}
        holders={snap.holders}
        grants={snap.grants ?? []}
        cityMe={cityMe ?? ""}
        cityDid={cityDid}
        names={names}
        onSelectPlatform={(pl) => {
          setConnectError("");
          setConnectTarget(pl);
        }}
        onClose={() => {
          setConnectError("");
          setConnectTarget(undefined);
        }}
        go={go}
        startPlatformAuth={startPlatformAuth}
        connectPlatform={connectPlatform}
        disconnectPlatform={disconnectPlatform}
        setAccountGrant={setAccountGrant}
        revokeAccountGrant={revokeAccountGrant}
        openExternal={openExternal}
        toast={toast}
        t={t}
        tSocial={tSocial}
      />

      <CropSheet
        request={cropRequest}
        useFile={useFile}
        onClose={() => setCropTarget(undefined)}
        onApply={handleApplyCrop}
        onRestore={handleRestoreCrop}
        t={t}
      />
    </div>
  );
}

function VideoSpecBanner({
  draft,
  platform,
  t,
}: {
  readonly draft: PostDraft;
  readonly platform: SocialPlatform;
  readonly t: PostTranslate;
}): ReactNode {
  const issues = validateDraftVideoForPlatform(draft, platform, t);
  if (issues.length === 0) return null;
  return (
    <div className="ps-banner warn ps-video-issues" role="status">
      <ul>
        {issues.map((issue) => (
          <li key={`${issue.platform}:${issue.code}:${issue.message}`}>{issue.message}</li>
        ))}
      </ul>
    </div>
  );
}

function InstagramStudioPane({
  compact = false,
  draft,
  cardHandle,
  cityName,
  hasPhotos,
  useFile,
  onRememberMediaUrl,
  onUpdateDraft,
  onCropMedia,
  onAddTextSlide,
  onOpenMaterials,
  onPickPhoto,
  t,
}: {
  readonly compact?: boolean;
  readonly draft: PostDraft;
  readonly cardHandle: string;
  readonly cityName: string;
  readonly hasPhotos: boolean;
  readonly useFile: PostPageProps["useFile"];
  readonly onRememberMediaUrl: (cid: string, url: string) => void;
  readonly onUpdateDraft: (patch: Partial<PostDraft>) => void;
  readonly onCropMedia: (segIdx: number, mediaIdx: number, media: MediaAttachment) => void;
  readonly onAddTextSlide: () => void;
  readonly onOpenMaterials: () => void;
  readonly onPickPhoto: () => void;
  readonly t: PostTranslate;
}): ReactNode {
  const captionStats = analyzeInsCaption(
    draft.caption,
    draft.segments.map((s) => s.text),
  );
  const videoAttachments = draft.segments.flatMap((s) => s.media.filter((m) => isVideoMime(m.mime)));
  const firstVideo = videoAttachments[0];
  if (firstVideo) {
    return (
      <div className={`ps-ins-pane${compact ? " compact" : ""}`}>
        <div className="ps-proto-head">
          <span className="ps-proto-badge ins">Instagram Reels</span>
          <span>{t("Short video will be published as a Reel with the caption below")}</span>
        </div>
        <VideoSpecBanner draft={draft} platform="ins" t={t} />
        <div className="ps-ig-reel-card">
          <div className="ps-ig-handle">
            <span>@{cardHandle.replace(/^@/, "")}</span>
            <span className="ps-ig-pager">REELS</span>
          </div>
          <VideoPreviewBox media={firstVideo} useFile={useFile} videoLabel={t("Short video")} />
          <div className="ps-ig-foot">
            <span>{cityName}</span>
            {firstVideo.durationMs ? <span>{formatVideoDuration(firstVideo.durationMs)}</span> : null}
          </div>
        </div>
        <div className="ps-ig-caption">
          <div className="ps-ig-caption-head">
            <span>{t("Instagram caption")}</span>
            <span className={captionStats.overChars || captionStats.overHashtags ? "ps-over-text" : ""}>
              {captionStats.length}/2200 · #{captionStats.hashtagCount}/30
            </span>
          </div>
          <textarea
            className="ps-caption-editor"
            aria-label={t("Instagram caption")}
            placeholder={t("Leave empty to combine the text of all posts, or add your own intro and #hashtags here.")}
            value={draft.caption}
            onChange={(e) => onUpdateDraft({ caption: e.target.value })}
          />
          <div className="ps-hashtag-bar">
            {QUICK_HASHTAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                className="ps-tag-insert"
                onClick={() => {
                  const base = draft.caption.trim() || captionStats.effective;
                  if (base.includes(tag)) return;
                  onUpdateDraft({ caption: base ? `${base}\n\n${tag}` : tag });
                }}
              >
                ＋ {tag}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }
  const previewSlides: Array<
    | { readonly key: string; readonly kind: "photo"; readonly segIdx: number; readonly mediaIdx: number; readonly media: MediaAttachment }
    | { readonly key: string; readonly kind: "text"; readonly text: string; readonly isCover: boolean }
  > = [];
  for (let segIdx = 0; segIdx < draft.segments.length; segIdx++) {
    const seg = draft.segments[segIdx];
    if (!seg || previewSlides.length >= 10) break;
    if (seg.media.length > 0) {
      for (let mediaIdx = 0; mediaIdx < seg.media.length; mediaIdx++) {
        const m = seg.media[mediaIdx];
        if (!m || previewSlides.length >= 10) break;
        previewSlides.push({ key: `${seg.id}:${m.cid}`, kind: "photo", segIdx, mediaIdx, media: m });
      }
    } else {
      previewSlides.push({
        key: seg.id,
        kind: "text",
        text: seg.text,
        isCover: draft.insCover && previewSlides.length === 0,
      });
    }
  }
  const totalSlides = Math.max(1, previewSlides.length);

  return (
    <div className={`ps-ins-pane${compact ? " compact" : ""}`}>
      <div className="ps-ins-controls">
        <section className="ps-theme-row" aria-label={t("Card theme")}>
          {INS_THEMES.map((th) => (
            <button
              key={th}
              type="button"
              aria-pressed={draft.insTheme === th}
              className={`ps-theme-chip theme-${th}${draft.insTheme === th ? " on" : ""}`}
              onClick={() => onUpdateDraft({ insTheme: th })}
            >
              <i className={`ps-swatch swatch-${th}`} aria-hidden="true" />
              <span>{themeLabel(th, t)}</span>
            </button>
          ))}
        </section>

        <div className="ps-ins-toggles">
          <button
            type="button"
            aria-pressed={draft.insCover}
            className={`ps-x-chip${draft.insCover ? " on" : ""}`}
            onClick={() => onUpdateDraft({ insCover: !draft.insCover })}
          >
            {t("Cover headline")}
          </button>
          {hasPhotos ? (
            <button
              type="button"
              className="ps-x-chip"
              onClick={() => onUpdateDraft({ insFrame: draft.insFrame === "matte" ? "crop" : "matte" })}
            >
              {draft.insFrame === "matte" ? t("Photo: Matte Frame") : t("Photo: 4:5 Fill")}
            </button>
          ) : null}
        </div>
      </div>

      <div className="ps-ig-strip">
        {previewSlides.map((slide, idx) => (
          <article
            key={slide.key}
            className={`ps-ig-slide theme-${draft.insTheme}${slide.kind === "text" && slide.isCover ? " cover" : ""}`}
          >
            <div className="ps-ig-handle">
              <span>@{cardHandle.replace(/^@/, "")}</span>
              {totalSlides > 1 ? (
                <span className="ps-ig-pager">
                  {String(idx + 1).padStart(2, "0")} / {String(totalSlides).padStart(2, "0")}
                </span>
              ) : null}
            </div>

            {slide.kind === "photo" ? (
              <SlidePhotoPreview
                media={slide.media}
                frame={draft.insFrame}
                useFile={useFile}
                onResolvedUrl={onRememberMediaUrl}
                cropLabel={t("Crop")}
                onCrop={() => onCropMedia(slide.segIdx, slide.mediaIdx, slide.media)}
              />
            ) : (
              <div className="ps-ig-body">
                {slide.isCover ? <span className="ps-ig-rule" aria-hidden="true" /> : null}
                <div className="ps-ig-text">{slide.text || t("Write your post…")}</div>
              </div>
            )}

            <div className="ps-ig-foot">
              <span>{cityName}</span>
              {idx < totalSlides - 1 ? <span className="ps-ig-swipe">SWIPE →</span> : null}
            </div>
          </article>
        ))}

        {previewSlides.length < 10 ? (
          <div className="ps-ig-add-card">
            <button type="button" className="ps-ig-add-btn" onClick={onOpenMaterials}>
              <span>⧉</span>
              <span>{t("Items", { $ctx: "library tab" })}</span>
            </button>
            <button type="button" className="ps-ig-add-btn" onClick={onPickPhoto}>
              <span>▣</span>
              <span>{t("Upload Photo")}</span>
            </button>
            <button type="button" className="ps-ig-add-btn" onClick={onAddTextSlide}>
              <span>＋</span>
              <span>{t("Text Card")}</span>
            </button>
          </div>
        ) : null}
      </div>

      <div className="ps-ig-caption">
        <div className="ps-ig-caption-head">
          <span>{t("Instagram caption")}</span>
          <span className={captionStats.overChars || captionStats.overHashtags ? "ps-over-text" : ""}>
            {captionStats.length}/2200 · #{captionStats.hashtagCount}/30
          </span>
        </div>
        <textarea
          className="ps-caption-editor"
          aria-label={t("Instagram caption")}
          placeholder={t("Leave empty to combine the text of all posts, or add your own intro and #hashtags here.")}
          value={draft.caption}
          onChange={(e) => onUpdateDraft({ caption: e.target.value })}
        />
        <div className="ps-hashtag-bar">
          {QUICK_HASHTAGS.map((tag) => (
            <button
              key={tag}
              type="button"
              className="ps-tag-insert"
              onClick={() => {
                const base = draft.caption.trim() || captionStats.effective;
                if (base.includes(tag)) return;
                onUpdateDraft({ caption: base ? `${base}\n\n${tag}` : tag });
              }}
            >
              ＋ {tag}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function SlidePhotoPreview({
  media,
  frame,
  useFile,
  onResolvedUrl,
  cropLabel,
  onCrop,
}: {
  readonly media: MediaAttachment;
  readonly frame: PostDraft["insFrame"];
  readonly useFile: PostPageProps["useFile"];
  readonly onResolvedUrl: (cid: string, url: string) => void;
  readonly cropLabel: string;
  readonly onCrop: () => void;
}) {
  const resolved = mediaForPlatform(media, "ins");
  const src = useFile(resolved.cid, resolved.mime);
  useLayoutEffect(() => {
    if (src) onResolvedUrl(resolved.cid, src);
  }, [resolved.cid, src, onResolvedUrl]);

  return (
    <div className={`ps-ig-photo ${frame}`}>
      {src ? <img src={src} alt={media.alt ?? ""} /> : null}
      <button type="button" className="ps-preview-crop-btn" onClick={onCrop}>
        {cropLabel}
      </button>
    </div>
  );
}

function XTimelinePreview({
  draft,
  formattedPosts,
  handle,
  authorLabel,
  avatarGlyph,
  useFile,
  onCropMedia,
  t,
}: {
  readonly draft: PostDraft;
  readonly formattedPosts: readonly string[];
  readonly handle: string;
  readonly authorLabel: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly onCropMedia: (segIdx: number, mediaIdx: number, media: MediaAttachment) => void;
  readonly t: PostTranslate;
}): ReactNode {
  return (
    <div className="ps-x-preview">
      <VideoSpecBanner draft={draft} platform="x" t={t} />
      {draft.segments.map((seg, idx) => {
        const display = formattedPosts[idx] ?? seg.text;
        const metrics = measureXPost(display);
        const isLast = idx === draft.segments.length - 1;
        return (
          <div key={seg.id} className={`ps-x-card${isLast ? " last" : ""}`}>
            <div className="ps-t-gutter">
              <span className="ps-t-ava x-ava" aria-hidden="true">
                {avatarGlyph}
              </span>
              <span className="ps-t-spine" aria-hidden="true" />
            </div>
            <div className="ps-x-card-main">
              <div className="ps-x-card-head">
                <b>{authorLabel.replace(/^@/, "")}</b>
                <span>@{handle.replace(/^@/, "")}</span>
                {metrics.over ? <span className="ps-over-text">· {t("Over limit")}</span> : null}
              </div>
              <p className="ps-x-card-body">{display || t("Write your post…")}</p>
              {seg.media.length > 0 ? (
                <div className={`ps-x-grid count-${Math.min(4, seg.media.length)}`}>
                  {seg.media.slice(0, 4).map((m, mediaIdx) => (
                    <XGridPhoto
                      key={m.cid}
                      media={m}
                      platform="x"
                      useFile={useFile}
                      cropLabel={t("Crop")}
                      onCrop={() => onCropMedia(idx, mediaIdx, m)}
                    />
                  ))}
                </div>
              ) : null}
              <div className="ps-x-card-actions" aria-hidden="true">
                <span>💬</span>
                <span>⇄</span>
                <span>♡</span>
                <span>ılı</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function VideoPreviewBox({
  media,
  useFile,
  videoLabel,
}: {
  readonly media: MediaAttachment;
  readonly useFile: PostPageProps["useFile"];
  readonly videoLabel: string;
}): ReactNode {
  const videoSrc = useFile(media.cid, media.mime);
  const posterSrc = useFile(media.posterCid ?? "", media.posterMime ?? "image/jpeg");
  return (
    <div className="ps-video-preview">
      {videoSrc ? (
        <video src={videoSrc} poster={posterSrc} controls muted playsInline preload="metadata" />
      ) : posterSrc ? (
        <img src={posterSrc} alt={media.alt ?? ""} />
      ) : (
        <span className="ps-video-fallback">{videoLabel}</span>
      )}
      <span className="ps-video-badge">
        {media.durationMs && media.durationMs > 0 ? formatVideoDuration(media.durationMs) : videoLabel}
      </span>
    </div>
  );
}

function XGridPhoto({
  media,
  platform,
  useFile,
  cropLabel,
  onCrop,
}: {
  readonly media: MediaAttachment;
  readonly platform: SocialPlatform;
  readonly useFile: PostPageProps["useFile"];
  readonly cropLabel: string;
  readonly onCrop: () => void;
}) {
  const isVideo = isVideoMime(media.mime);
  const resolved = mediaForPlatform(media, platform);
  const src = useFile(resolved.cid, resolved.mime);
  const posterSrc = useFile(isVideo ? (media.posterCid ?? "") : "", media.posterMime ?? "image/jpeg");
  if (isVideo) {
    return (
      <div className="ps-x-grid-cell video">
        {src ? (
          <video src={src} poster={posterSrc} controls muted playsInline preload="metadata" />
        ) : posterSrc ? (
          <img src={posterSrc} alt={media.alt ?? ""} />
        ) : null}
        {media.durationMs && media.durationMs > 0 ? <span className="ps-media-dur">{formatVideoDuration(media.durationMs)}</span> : null}
      </div>
    );
  }
  return (
    <div className="ps-x-grid-cell">
      {src ? <img src={src} alt={media.alt ?? ""} /> : null}
      <button type="button" className="ps-preview-crop-btn" onClick={onCrop}>
        {cropLabel}
      </button>
    </div>
  );
}

function FacebookPagePreview({
  draft,
  pageName,
  handle,
  avatarGlyph,
  useFile,
  onCropMedia,
  t,
}: {
  readonly draft: PostDraft;
  readonly pageName: string;
  readonly handle: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly onCropMedia: (segIdx: number, mediaIdx: number, media: MediaAttachment) => void;
  readonly t: PostTranslate;
}): ReactNode {
  const info = measureFacebookPost(draft.segments.map((s) => s.text));
  const mediaEntries = draft.segments
    .flatMap((seg, segIdx) => seg.media.map((media, mediaIdx) => ({ segIdx, mediaIdx, media })))
    .slice(0, 10);
  return (
    <div className="ps-x-preview ps-fb-preview">
      <div className="ps-proto-head">
        <span className="ps-proto-badge fb">Facebook</span>
        <span>
          {draftHasVideo(draft)
            ? t("All segments merge into the video caption and publish directly to the Facebook Page")
            : t("Combines posts into one Page update · up to 10 images")}
        </span>
      </div>
      <VideoSpecBanner draft={draft} platform="fb" t={t} />
      <div className="ps-x-card last">
        <div className="ps-t-gutter">
          <span className="ps-t-ava fb-ava" aria-hidden="true">
            {avatarGlyph}
          </span>
          <span className="ps-t-spine" aria-hidden="true" />
        </div>
        <div className="ps-x-card-main">
          <div className="ps-x-card-head">
            <b>{pageName.replace(/^@/, "")}</b>
            <span>@{handle.replace(/^@/, "")}</span>
            <span className={`ps-proto-meter${info.over ? " over" : info.folded ? " near" : ""}`}>
              {info.over ? `${info.length}/60000` : info.folded ? `${t("Folded")} · ${info.length}` : `${info.length}/480`}
            </span>
          </div>
          <p className="ps-x-card-body">{info.effective || t("Write your post…")}</p>
          {info.firstUrl && mediaEntries.length === 0 ? (
            <div className="ps-bsky-linkcard fb">
              <b>{info.firstHost ?? "link"}</b>
              <span>{info.firstUrl}</span>
            </div>
          ) : null}
          {mediaEntries.length > 0 ? (
            <div className={`ps-x-grid count-${Math.min(4, mediaEntries.length)}`}>
              {mediaEntries.slice(0, 4).map((entry) => (
                <XGridPhoto
                  key={`${entry.segIdx}:${entry.media.cid}`}
                  media={entry.media}
                  platform="fb"
                  useFile={useFile}
                  cropLabel={t("Crop")}
                  onCrop={() => onCropMedia(entry.segIdx, entry.mediaIdx, entry.media)}
                />
              ))}
            </div>
          ) : null}
          {mediaEntries.length > 4 ? (
            <p className="ps-proto-note">{t("{n} more images included.", { n: mediaEntries.length - 4 })}</p>
          ) : null}
          <div className="ps-x-card-actions" aria-hidden="true">
            <span>👍</span>
            <span>💬</span>
            <span>↗</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function ThreadsTimelinePreview({
  draft,
  handle,
  avatarGlyph,
  useFile,
  onCropMedia,
  t,
}: {
  readonly draft: PostDraft;
  readonly handle: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly onCropMedia: (segIdx: number, mediaIdx: number, media: MediaAttachment) => void;
  readonly t: PostTranslate;
}): ReactNode {
  return (
    <div className="ps-x-preview ps-threads-preview">
      <div className="ps-proto-head">
        <span className="ps-proto-badge threads">Threads</span>
        <span>{t("500 characters per post · Up to 10 images per post")}</span>
      </div>
      <VideoSpecBanner draft={draft} platform="threads" t={t} />
      {draft.segments.map((seg, idx) => {
        const info = measureThreadsPost(seg.text);
        const isLast = idx === draft.segments.length - 1;
        return (
          <div key={seg.id} className={`ps-x-card${isLast ? " last" : ""}`}>
            <div className="ps-t-gutter">
              <span className="ps-t-ava threads-ava" aria-hidden="true">
                {avatarGlyph}
              </span>
              <span className="ps-t-spine" aria-hidden="true" />
            </div>
            <div className="ps-x-card-main">
              <div className="ps-x-card-head">
                <b>{handle.replace(/^@/, "")}</b>
                <span className={`ps-proto-meter${info.over ? " over" : ""}`}>{info.count}/500</span>
              </div>
              <p className="ps-x-card-body">{seg.text || t("Write your post…")}</p>
              {seg.media.length > 0 ? (
                <div className={`ps-x-grid count-${Math.min(4, seg.media.length)}`}>
                  {seg.media.slice(0, 4).map((m, mediaIdx) => (
                    <XGridPhoto
                      key={m.cid}
                      media={m}
                      platform="threads"
                      useFile={useFile}
                      cropLabel={t("Crop")}
                      onCrop={() => onCropMedia(idx, mediaIdx, m)}
                    />
                  ))}
                </div>
              ) : null}
              <div className="ps-x-card-actions" aria-hidden="true">
                <span>♡</span>
                <span>💬</span>
                <span>⇄</span>
                <span>➤</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function BlueskyTimelinePreview({
  draft,
  handle,
  authorLabel,
  avatarGlyph,
  useFile,
  onCropMedia,
  t,
}: {
  readonly draft: PostDraft;
  readonly handle: string;
  readonly authorLabel: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly onCropMedia: (segIdx: number, mediaIdx: number, media: MediaAttachment) => void;
  readonly t: PostTranslate;
}): ReactNode {
  return (
    <div className="ps-x-preview ps-bsky-preview">
      <div className="ps-proto-head">
        <span className="ps-proto-badge bsky">Bluesky</span>
        <span>{t("300 characters per post · Links show as link cards")}</span>
      </div>
      <VideoSpecBanner draft={draft} platform="bsky" t={t} />
      {draft.segments.map((seg, idx) => {
        const info = measureBlueskyPost(seg.text);
        const isLast = idx === draft.segments.length - 1;
        return (
          <div key={seg.id} className={`ps-x-card${isLast ? " last" : ""}`}>
            <div className="ps-t-gutter">
              <span className="ps-t-ava bsky-ava" aria-hidden="true">
                {avatarGlyph}
              </span>
              <span className="ps-t-spine" aria-hidden="true" />
            </div>
            <div className="ps-x-card-main">
              <div className="ps-x-card-head">
                <b>{authorLabel.replace(/^@/, "")}</b>
                <span>@{handle.replace(/^@/, "")}</span>
                <span className={`ps-proto-meter${info.over ? " over" : ""}`}>{info.count}/300</span>
              </div>
              <p className="ps-x-card-body">{seg.text || t("Write your post…")}</p>
              {info.firstUrl && seg.media.length === 0 ? (
                <div className="ps-bsky-linkcard">
                  <b>{info.firstHost ?? "link"}</b>
                  <span>{info.firstUrl}</span>
                </div>
              ) : null}
              {seg.media.length > 0 ? (
                <div className={`ps-x-grid count-${Math.min(4, seg.media.length)}`}>
                  {seg.media.slice(0, 4).map((m, mediaIdx) => (
                    <XGridPhoto
                      key={m.cid}
                      media={m}
                      platform="bsky"
                      useFile={useFile}
                      cropLabel={t("Crop")}
                      onCrop={() => onCropMedia(idx, mediaIdx, m)}
                    />
                  ))}
                </div>
              ) : null}
              <div className="ps-x-card-actions" aria-hidden="true">
                <span>💬</span>
                <span>⇄</span>
                <span>♡</span>
                <span>···</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function FarcasterCastPreview({
  draft,
  handle,
  authorLabel,
  avatarGlyph,
  useFile,
  onUpdateChannel,
  onCropMedia,
  t,
}: {
  readonly draft: PostDraft;
  readonly handle: string;
  readonly authorLabel: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly onUpdateChannel: (channel: string) => void;
  readonly onCropMedia: (segIdx: number, mediaIdx: number, media: MediaAttachment) => void;
  readonly t: PostTranslate;
}): ReactNode {
  return (
    <div className="ps-x-preview ps-fc-preview">
      <div className="ps-fc-channel-box">
        <div className="ps-fc-channel-head">
          <span className="ps-proto-badge fc">Farcaster</span>
          <label className="ps-fc-custom">
            <span>/</span>
            <input
              type="text"
              aria-label={t("Farcaster channel")}
              value={draft.channel}
              placeholder="zuzalu"
              onChange={(e) => onUpdateChannel(e.target.value.replace(/^\/+/, ""))}
            />
          </label>
        </div>
        <div className="ps-chan-list">
          {FARCASTER_CHANNELS.map((ch) => (
            <button
              key={ch}
              type="button"
              className={`ps-chan-pill${draft.channel === ch ? " on" : ""}`}
              onClick={() => onUpdateChannel(ch)}
            >
              /{ch}
            </button>
          ))}
        </div>
      </div>
      <VideoSpecBanner draft={draft} platform="farcaster" t={t} />

      {draft.segments.map((seg, idx) => {
        const info = measureFarcasterCast(seg.text);
        const isLast = idx === draft.segments.length - 1;
        return (
          <div key={seg.id} className={`ps-x-card${isLast ? " last" : ""}`}>
            <div className="ps-t-gutter">
              <span className="ps-t-ava fc-ava" aria-hidden="true">
                {avatarGlyph}
              </span>
              <span className="ps-t-spine" aria-hidden="true" />
            </div>
            <div className="ps-x-card-main">
              <div className="ps-x-card-head">
                <b>{authorLabel.replace(/^@/, "")}</b>
                <span>@{handle.replace(/^@/, "")}</span>
                {idx === 0 && draft.channel ? <span className="ps-fc-in">/{draft.channel}</span> : null}
                <span className={`ps-proto-meter${info.over ? " over" : info.folded ? " near" : ""}`}>
                  {info.over ? `${info.bytes}/1024B` : info.folded ? `${t("Folded")} · ${info.bytes}B` : `${info.bytes}/320B`}
                </span>
              </div>
              <p className="ps-x-card-body">{seg.text || t("Write your post…")}</p>
              {seg.media.length > 0 ? (
                <div className={`ps-x-grid count-${Math.min(2, seg.media.length)}`}>
                  {seg.media.slice(0, 2).map((m, mediaIdx) => (
                    <XGridPhoto
                      key={m.cid}
                      media={m}
                      platform="farcaster"
                      useFile={useFile}
                      cropLabel={t("Crop")}
                      onCrop={() => onCropMedia(idx, mediaIdx, m)}
                    />
                  ))}
                </div>
              ) : null}
              {seg.media.length > 2 ? <p className="ps-proto-note">{t("Farcaster shows only the first 2 images in each cast.")}</p> : null}
              <div className="ps-x-card-actions" aria-hidden="true">
                <span>💬</span>
                <span>⇄</span>
                <span>♡</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SegmentEditor({
  label,
  placeholder,
  value,
  onFocus,
  onChange,
  onAddSegment,
  onPasteImage,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onFocus: () => void;
  readonly onChange: (next: string) => void;
  readonly onAddSegment: () => void;
  readonly onPasteImage: (file: File) => void;
}): ReactNode {
  const ref = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resize textarea whenever text value changes
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(84, el.scrollHeight)}px`;
  }, [value]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      onAddSegment();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (f?.type.startsWith("image/")) {
        e.preventDefault();
        onPasteImage(f);
        return;
      }
    }
  };

  return (
    <textarea
      ref={ref}
      className="ps-t-editor"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function StoppedNotice({
  outcomes,
  platforms,
  timeLeft,
  busy,
  closed,
  onSendNow,
  onResubmit,
  t,
}: {
  readonly outcomes: readonly TargetOutcome[];
  readonly platforms: readonly PlatformStatus[];
  readonly timeLeft: boolean;
  readonly busy: boolean;
  readonly closed: boolean;
  readonly onSendNow: () => void;
  readonly onResubmit: () => void;
  readonly t: PostTranslate;
}): ReactNode {
  const canSend = !closed && outcomes.some((o) => o.state !== "undelivered");
  const canResubmit = !closed && timeLeft && outcomes.some((o) => o.state === "undelivered");
  return (
    <div className="ps-banner stopped" role="status">
      <ul className="ps-stopped-list">
        {outcomes.map((o) => {
          const account = accountOf(platforms, o);
          const name = account ? `${targetLabel(o.platform)} · @${account.handle || account.name}` : targetLabel(o.platform);
          return (
            <li key={targetKey(o)}>
              <b>{name}</b>
              <span>{outcomeText(o, t)}</span>
              {o.error ? <span className="ps-stopped-why">{t("The platform said: “{text}”", { text: o.error })}</span> : null}
            </li>
          );
        })}
      </ul>
      <span className="ps-banner-actions">
        {canResubmit ? (
          <button type="button" className="ps-tool-link accent" disabled={busy} onClick={onResubmit}>
            {t("Submit Again")}
          </button>
        ) : null}
        {canSend ? (
          <button type="button" className="ps-tool-link accent" disabled={busy} onClick={onSendNow}>
            {t("Send Now")}
          </button>
        ) : null}
      </span>
    </div>
  );
}

function troubleLine(t: PostTranslate, name: string, trouble: string, known: boolean): string {
  const earlier = known ? t(" The accounts below are from the last time it was read.") : "";
  const line =
    trouble === "offline"
      ? t("This device can’t reach the city’s host right now, so the {name} connection status can’t be read.", { name })
      : trouble === "auth" || trouble === "deny"
        ? t(
            "The city’s host didn’t give your {name} connection status. Check that your identity is registered in this city; trying again won’t change this.",
            { name },
          )
        : t("The city’s host didn’t answer about {name} in time. It will be read again the next time you open this.", { name });
  return earlier ? `${line}${earlier}` : line;
}

function signInLine(t: PostTranslate, name: string, reason: string): string {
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

function serviceOffLine(t: PostTranslate, name: string, standing: { readonly resident: boolean; readonly coordinator: boolean }): string {
  if (!standing.resident) return t("Only residents of this city can connect a {name} account here.", { name });
  if (standing.coordinator) {
    return t(
      "Social posting is off in this city. Turn it on in Embassy, under Services and Keys → Server Services, then connect your {name} account here.",
      {
        name,
      },
    );
  }
  return t("Social Posting is off in this city. Ask a coordinator to turn it on in Embassy, then connect your {name} account here.", {
    name,
  });
}

function ConnectPlatformSheet({
  target,
  initialError,
  platforms,
  coordinator,
  resident,
  residents,
  holders,
  grants,
  cityMe,
  cityDid,
  names,
  onSelectPlatform,
  onClose,
  go,
  startPlatformAuth,
  connectPlatform,
  disconnectPlatform,
  setAccountGrant,
  revokeAccountGrant,
  openExternal,
  toast,
  t,
  tSocial,
}: {
  readonly target: SocialPlatform | undefined;
  readonly initialError?: string;
  readonly platforms: readonly PlatformStatus[];
  readonly coordinator: boolean;
  readonly resident: boolean;
  readonly residents: readonly string[];
  readonly holders: PostSnapshot["holders"];
  readonly grants: readonly SocialGrantEntry[];
  readonly cityMe: string;
  readonly cityDid: string;
  readonly names: PostNames;
  readonly onSelectPlatform: (p: SocialPlatform) => void;
  readonly onClose: () => void;
  readonly go: PostPageProps["go"];
  readonly startPlatformAuth: PostFace["startPlatformAuth"];
  readonly connectPlatform: PostFace["connectPlatform"];
  readonly disconnectPlatform: PostFace["disconnectPlatform"];
  readonly setAccountGrant: PostFace["setAccountGrant"];
  readonly revokeAccountGrant: PostFace["revokeAccountGrant"];
  readonly openExternal: PostFace["openExternal"];
  readonly toast: PostPageProps["toast"];
  readonly t: PostTranslate;
  readonly tSocial: PostTranslate;
}): ReactNode {
  const [handle, setHandle] = useState("");
  const [secret, setSecret] = useState("");
  const [extra, setExtra] = useState("");
  const [relayKey, setRelayKey] = useState("");
  const [confirmOut, setConfirmOut] = useState("");
  const [shareKey, setShareKey] = useState("");
  const [shareEnabled, setShareEnabled] = useState(true);
  const [shareRoles, setShareRoles] = useState<readonly SocialGrantRole[]>([]);
  const [shareMembers, setShareMembers] = useState<readonly string[]>([]);
  const [didInput, setDidInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(initialError ?? "");
  useEffect(() => {
    if (initialError) setErr(initialError);
  }, [initialError]);
  const formId = useId();
  if (!target) return null;
  const current: PlatformStatus = platforms.find((p) => p.platform === target) ?? {
    platform: target,
    available: false,
    known: false,
    connected: false,
    broken: false,
    authKind: target === "bsky" ? "password" : target === "farcaster" ? "signer" : "oauth",
    queued: 0,
    accounts: [],
  };

  const title = targetLabel(target);

  const viaCityApp = target === "x" || target === "ins" || target === "fb" || target === "threads";
  const cityAppOff = viaCityApp && current.known && current.authKind !== "oauth";
  const guide =
    target === "x"
      ? { summary: t("Once your X account is connected, choose Publish or Schedule to post threads with images, and manage replies here.") }
      : target === "ins"
        ? {
            summary: t(
              "Once an Instagram Creator or Business account is connected, choose Publish or Schedule to post 4:5 carousels with their captions.",
            ),
          }
        : target === "fb"
          ? {
              summary: t(
                "Once a Facebook Page you manage is connected, choose Publish or Schedule to post updates with images, and manage comments here.",
              ),
            }
          : target === "threads"
            ? {
                summary: t(
                  "Once your Threads account is connected, choose Publish or Schedule to post threads with images, and manage replies here.",
                ),
              }
            : target === "bsky"
              ? {
                  summary: t("No developer access needed. Connect with a Bluesky App Password to post, schedule and reply."),
                  linkLabel: t("1. Open Bluesky Settings to create an App Password ↗"),
                  linkUrl: "https://bsky.app/settings/app-passwords",
                  handleLabel: t("Bluesky handle"),
                  handlePlaceholder: "alice.bsky.social",
                  secretLabel: tSocial("App Password"),
                  secretPlaceholder: "xxxx-xxxx-xxxx-xxxx",
                }
              : {
                  summary: t("Enter your Farcaster username and an approved Signer UUID, not your recovery phrase."),
                  linkLabel: t("Open the Neynar dashboard to get a Signer ↗"),
                  linkUrl: "https://dev.neynar.com/",
                  handleLabel: t("Farcaster username"),
                  handlePlaceholder: "alice",
                  secretLabel: tSocial("Signer key or UUID"),
                  secretPlaceholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
                };

  const startOAuth = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await startPlatformAuth(target, "me");
      if (res.kind === "oauth" && res.url) {
        openExternal(res.url);
        return;
      }
      setErr(
        t("{name} isn’t available in this city yet. A coordinator needs to set up this platform’s app keys in Embassy first.", {
          name: title,
        }),
      );
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || !secret.trim()) return;
    setBusy(true);
    setErr("");
    try {
      await connectPlatform(target, {
        kind: target === "farcaster" ? "signer" : "password",
        ...(handle.trim() ? { handle: handle.trim().replace(/^@/, "") } : {}),
        secret: secret.trim(),
        ...(target === "bsky" && extra.trim() ? { pds: extra.trim() } : {}),
        ...(target === "farcaster" && extra.trim() ? { fid: extra.trim() } : {}),
        ...(target === "farcaster" && relayKey.trim() ? { apiKey: relayKey.trim() } : {}),
      });
      onClose();
      toast(tSocial("Connected to {name}", { name: title }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (account: SocialAccount): Promise<void> => {
    if (busy) return;
    const key = targetKey({
      platform: account.platform,
      owner: account.owner,
      ...(account.holder ? { holder: account.holder } : {}),
      account: account.id,
    });
    if (confirmOut !== key) {
      setConfirmOut(key);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await disconnectPlatform(target, {
        owner: account.owner,
        id: account.id,
        ...(account.holder ? { holder: account.holder } : {}),
      });
      setConfirmOut("");
      if (shareKey === key) setShareKey("");
      toast(tSocial("Disconnected from {name}", { name: `${title} @${account.handle || account.name}` }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const grantFor = (account: SocialAccount): SocialGrantEntry | undefined => {
    const holder = account.owner === "city" ? cityDid : account.owner === "me" ? cityMe : account.holder;
    if (!holder) return undefined;
    return grants.find((g) => g.platform === account.platform && g.holder === holder && g.account === account.id);
  };

  const openShare = (account: SocialAccount): void => {
    const key = targetKey({
      platform: account.platform,
      owner: account.owner,
      ...(account.holder ? { holder: account.holder } : {}),
      account: account.id,
    });
    if (shareKey === key) {
      setShareKey("");
      setErr("");
      return;
    }
    const existing = grantFor(account);
    setShareKey(key);
    setShareEnabled(existing ? existing.shared : true);
    setShareRoles(existing ? [...existing.roles] : []);
    setShareMembers(existing ? [...existing.members] : []);
    setDidInput("");
    setErr("");
  };

  const toggleRole = (role: SocialGrantRole): void => {
    setShareRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));
  };

  const toggleMember = (did: string): void => {
    setShareMembers((prev) => (prev.includes(did) ? prev.filter((m) => m !== did) : [...prev, did]));
  };

  const addManualDid = (): void => {
    const raw = didInput.trim();
    if (!raw) return;
    if (!/^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/.test(raw) || raw.length > 256) {
      setErr(t("Enter a valid DID, such as did:zu:..."));
      return;
    }
    if (!shareMembers.includes(raw)) setShareMembers((prev) => [...prev, raw]);
    setDidInput("");
    setErr("");
  };

  const saveShare = async (account: SocialAccount): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await setAccountGrant({
        platform: account.platform,
        owner: account.owner,
        account: account.id,
        ...(account.handle ? { handle: account.handle } : {}),
        ...(account.name ? { name: account.name } : {}),
        shared: shareEnabled,
        members: shareMembers,
        roles: shareRoles,
      });
      setShareKey("");
      toast(shareEnabled ? t("Team sharing updated.") : t("Team sharing disabled."));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const revokeShare = async (account: SocialAccount): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await revokeAccountGrant({
        platform: account.platform,
        owner: account.owner,
        id: account.id,
        ...(account.holder ? { holder: account.holder } : {}),
        ...(account.handle ? { handle: account.handle } : {}),
        ...(account.name ? { name: account.name } : {}),
      });
      setShareKey("");
      toast(t("All delegated access revoked."));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const accounts = current.accounts;
  const ownAccounts = accounts.filter((a) => a.owner === "me");
  const delegatedAccounts = accounts.filter((a) => a.owner !== "me");
  const coordinatorSet = new Set(holders?.coordinator ?? []);
  const curatorSet = new Set(holders?.curator ?? []);

  const renderAccountItem = (a: SocialAccount): ReactNode => {
    const key = targetKey({
      platform: a.platform,
      owner: a.owner,
      ...(a.holder ? { holder: a.holder } : {}),
      account: a.id,
    });
    const mayManage = a.owner === "me";
    const existingGrant = grantFor(a);
    const memberCandidates = residents.filter((did) => did !== cityMe);
    const extraMembers = shareMembers.filter((did) => !memberCandidates.includes(did));
    return (
      <li key={key} className="ps-conn-item">
        <div className="ps-conn-row">
          <span className="ps-conn-who">
            <b>@{a.handle || a.name}</b>
            {a.owner === "city" ? <small className="ps-city-mark">{t("City")}</small> : null}
            {a.owner === "delegated" ? <small className="ps-delegated-mark">{t("Delegated")}</small> : null}
            {a.owner === "delegated" && a.holder ? (
              <small className="ps-conn-holder">{t("Holder: {name}", { name: names.of(a.holder) })}</small>
            ) : null}
            {a.shared ? <small className="ps-shared-mark">{t("Shared")}</small> : null}
            {a.broken ? <small className="ps-conn-broken">{tSocial("Reconnect needed")}</small> : null}
          </span>
          {mayManage ? (
            <span className="ps-conn-actions">
              {cityMe && cityDid ? (
                <button
                  type="button"
                  className="ps-conn-share"
                  aria-expanded={shareKey === key}
                  disabled={busy}
                  onClick={() => openShare(a)}
                >
                  {t("Sharing")}
                </button>
              ) : null}
              <button type="button" className="ps-conn-out" disabled={busy} onClick={() => void disconnect(a)}>
                {confirmOut === key ? tSocial("Select again to disconnect") : tSocial("Disconnect")}
              </button>
            </span>
          ) : a.owner === "city" && coordinator ? (
            <button
              type="button"
              className="ps-conn-share"
              onClick={() => {
                onClose();
                go("/embassy/foundations");
              }}
            >
              {t("Manage in Embassy")}
            </button>
          ) : (
            <small className="ps-conn-readonly">{t("Delegated (read-only)")}</small>
          )}
        </div>

        {mayManage && shareKey === key ? (
          <div className="ps-share-panel">
            <label className="ps-share-toggle">
              <input type="checkbox" checked={shareEnabled} onChange={(e) => setShareEnabled(e.target.checked)} />
              <span>{t("Share with city team")}</span>
            </label>

            {shareEnabled ? (
              <>
                <div className="ps-share-label">{t("Share by role")}</div>
                <div className="ps-share-roles">
                  <label className="ps-share-member">
                    <input type="checkbox" checked={shareRoles.includes("coordinator")} onChange={() => toggleRole("coordinator")} />
                    <span>{t("Coordinator")}</span>
                  </label>
                  <label className="ps-share-member">
                    <input type="checkbox" checked={shareRoles.includes("curator")} onChange={() => toggleRole("curator")} />
                    <span>{t("Curator")}</span>
                  </label>
                </div>

                {memberCandidates.length > 0 || extraMembers.length > 0 ? (
                  <>
                    <div className="ps-share-label">{t("Specific members")}</div>
                    <div className="ps-share-members">
                      {memberCandidates.map((did) => (
                        <label key={did} className="ps-share-member">
                          <input type="checkbox" checked={shareMembers.includes(did)} onChange={() => toggleMember(did)} />
                          <span className="ps-share-member-name">{names.of(did)}</span>
                          {coordinatorSet.has(did) ? <small className="ps-city-mark">{t("Coordinator")}</small> : null}
                          {curatorSet.has(did) ? <small className="ps-delegated-mark">{t("Curator")}</small> : null}
                          <small className="ps-share-member-did">{shortName(did)}</small>
                        </label>
                      ))}
                      {extraMembers.map((did) => (
                        <label key={did} className="ps-share-member">
                          <input type="checkbox" checked={shareMembers.includes(did)} onChange={() => toggleMember(did)} />
                          <span className="ps-share-member-name">{names.of(did)}</span>
                          <small className="ps-share-member-did">{shortName(did)}</small>
                        </label>
                      ))}
                    </div>
                  </>
                ) : null}

                <div className="ps-share-did-row">
                  <Input
                    label={t("Add member by DID")}
                    placeholder="did:zu:..."
                    autoComplete="off"
                    value={didInput}
                    onChange={(e) => setDidInput(e.target.value)}
                  />
                  <button type="button" className="ps-share-did-add" disabled={busy || !didInput.trim()} onClick={addManualDid}>
                    {t("Add")}
                  </button>
                </div>
              </>
            ) : null}

            <div className="ps-share-actions">
              {existingGrant ? (
                <button type="button" className="ps-conn-out" disabled={busy} onClick={() => void revokeShare(a)}>
                  {t("Revoke All")}
                </button>
              ) : null}
              <button type="button" className="ps-conn-share-cancel" disabled={busy} onClick={() => setShareKey("")}>
                {t("Cancel")}
              </button>
              <button type="button" className="ps-conn-share-save" disabled={busy} onClick={() => void saveShare(a)}>
                {t("Save Sharing")}
              </button>
            </div>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <Sheet
      className="ps-sheet"
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t("Connect Social Accounts")}
      description={t(
        "Credentials are kept on the city’s server and never written to public records. Scheduled posts go out even when this page is closed.",
      )}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="ps-conn-foot">
          <div className="ps-pub-actions">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {current.available && !viaCityApp ? t("Cancel") : t("Close")}
            </Button>
            {current.available && !viaCityApp ? (
              <Button variant="primary" type="submit" form={formId} disabled={busy || !secret.trim()}>
                {tSocial("Save Connection")}
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      <div className="ps-conn-tabs" role="tablist" aria-label={tSocial("Social accounts")}>
        {ALL_PLATFORMS.map((pl) => {
          const st = platforms.find((x) => x.platform === pl);
          return (
            <button
              key={pl}
              type="button"
              role="tab"
              aria-selected={pl === target}
              className={`ps-conn-tab${pl === target ? " on" : ""}`}
              onClick={() => onSelectPlatform(pl)}
            >
              <span>{targetLabel(pl)}</span>
              {st?.accounts.some((a) => !a.broken) ? <span className="ps-conn-dot" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      {!current.available ? (
        <p className="ps-conn-off">{serviceOffLine(t, title, { resident, coordinator })}</p>
      ) : (
        <>
          {accounts.length > 0 ? (
            <section className="ps-conn-accounts" aria-label={t("Connected Accounts")}>
              <h3 className="ps-conn-head">{t("Connected Accounts")}</h3>
              {ownAccounts.length > 0 ? (
                <>
                  <h4 className="ps-conn-subhead">{t("Personal Account")}</h4>
                  <ul className="ps-conn-list">{ownAccounts.map(renderAccountItem)}</ul>
                </>
              ) : null}
              {delegatedAccounts.length > 0 ? (
                <>
                  <h4 className="ps-conn-subhead">{t("Delegated Accounts")}</h4>
                  <ul className="ps-conn-list">{delegatedAccounts.map(renderAccountItem)}</ul>
                </>
              ) : null}
            </section>
          ) : null}

          {!cityAppOff ? (
            <h3 className="ps-conn-head">
              {accounts.length > 0 ? t("Connect Another Account") : t("Connect Account", { $ctx: "connect section heading" })}
            </h3>
          ) : null}

          {coordinator && !cityAppOff ? (
            <p className="ps-conn-tip">
              {t("City organization accounts are connected and managed in Embassy: ")}
              <button
                type="button"
                className="ps-ext-link"
                onClick={() => {
                  onClose();
                  go("/embassy/foundations");
                }}
              >
                {t("Manage in Embassy ↗")}
              </button>
            </p>
          ) : null}

          {current.trouble ? <p className="ps-conn-off">{troubleLine(t, title, current.trouble, current.known)}</p> : null}

          {viaCityApp ? (
            cityAppOff ? (
              <p className="ps-conn-off">
                {t("{name} isn’t available in this city yet. A coordinator needs to set up this platform’s app keys in Embassy first.", {
                  name: title,
                })}
              </p>
            ) : (
              <div className="ps-conn-guide">
                <p>{guide.summary}</p>
                <Button variant="secondary" disabled={busy} onClick={() => void startOAuth()}>
                  {t("Authorize on {name} ↗", { name: title })}
                </Button>
              </div>
            )
          ) : (
            <>
              <div className="ps-conn-guide">
                <p>{guide.summary}</p>
                <a className="ps-ext-link" href={guide.linkUrl} target="_blank" rel="noreferrer">
                  {guide.linkLabel}
                </a>
              </div>
              <form id={formId} className="ps-conn-fields" onSubmit={(e) => void submit(e)}>
                <Input
                  label={guide.handleLabel ?? ""}
                  placeholder={guide.handlePlaceholder}
                  autoComplete="off"
                  value={handle}
                  onChange={(e) => {
                    setHandle(e.target.value);
                    if (err) setErr("");
                  }}
                />
                <Input
                  label={guide.secretLabel ?? ""}
                  type="password"
                  autoComplete="off"
                  placeholder={guide.secretPlaceholder}
                  value={secret}
                  onChange={(e) => {
                    setSecret(e.target.value);
                    if (err) setErr("");
                  }}
                />
                {target === "bsky" ? (
                  <Input
                    label={tSocial("PDS URL (optional)")}
                    placeholder="https://bsky.social"
                    autoComplete="off"
                    value={extra}
                    onChange={(e) => setExtra(e.target.value)}
                  />
                ) : (
                  <>
                    <Input
                      label={tSocial("FID (optional)")}
                      placeholder="12345"
                      autoComplete="off"
                      value={extra}
                      onChange={(e) => setExtra(e.target.value)}
                    />
                    <Input
                      label={t("Neynar API key (optional)")}
                      type="password"
                      placeholder="NEYNAR_..."
                      autoComplete="off"
                      value={relayKey}
                      onChange={(e) => setRelayKey(e.target.value)}
                    />
                  </>
                )}
              </form>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}

function MediaThumb({
  media,
  useFile,
  onResolvedUrl,
  removeLabel,
  cropLabel,
  variantLabel,
  originLabel,
  onCrop,
  onRemove,
}: {
  readonly media: MediaAttachment;
  readonly useFile: PostPageProps["useFile"];
  readonly onResolvedUrl: (cid: string, url: string) => void;
  readonly removeLabel: string;
  readonly cropLabel: string;
  readonly variantLabel: string;
  readonly originLabel?: string;
  readonly onCrop: () => void;
  readonly onRemove: () => void;
}) {
  const isVideo = isVideoMime(media.mime);
  const src = useFile(media.cid, media.mime);
  const posterSrc = useFile(isVideo ? (media.posterCid ?? "") : "", media.posterMime ?? "image/jpeg");
  const hasVariants = !isVideo && media.variants !== undefined && Object.keys(media.variants).length > 0;
  useLayoutEffect(() => {
    if (src) onResolvedUrl(media.cid, src);
  }, [media.cid, src, onResolvedUrl]);

  return (
    <div className={`ps-media-thumb${isVideo ? " video" : ""}`}>
      {isVideo ? (
        posterSrc ? (
          <img src={posterSrc} alt={media.alt ?? ""} />
        ) : src ? (
          <video src={src} muted playsInline preload="metadata" />
        ) : null
      ) : src ? (
        <img src={src} alt={media.alt ?? ""} />
      ) : null}
      {originLabel ? <span className="ps-media-origin">{originLabel}</span> : null}
      {isVideo && media.durationMs && media.durationMs > 0 ? (
        <span className="ps-media-dur">{formatVideoDuration(media.durationMs)}</span>
      ) : null}
      {hasVariants ? <span className="ps-media-variants">{variantLabel}</span> : null}
      {!isVideo ? (
        <button type="button" className="ps-media-crop" onClick={onCrop}>
          {cropLabel}
        </button>
      ) : null}
      <button type="button" className="ps-media-rm" aria-label={removeLabel} onClick={onRemove}>
        ×
      </button>
    </div>
  );
}

interface CalendarCell {
  readonly key: string;
  readonly dayNumber: string;
  readonly weekday: string;
  readonly isToday: boolean;
  readonly slots: readonly { readonly time: string; readonly epochMs: number; readonly booked?: PostDraft }[];
}

function buildCalendarGrid(
  now: number,
  slotTimes: readonly string[],
  drafts: readonly PostDraft[],
): {
  readonly cells: readonly CalendarCell[];
  readonly beyond: readonly (PostDraft & { readonly scheduledAt: number })[];
} {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const startMs = start.getTime();
  const endMs = startMs + 14 * 86_400_000;
  const shortDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const cells: CalendarCell[] = [];
  const matchedIds = new Set<string>();
  const scheduled = drafts
    .filter((dr): dr is PostDraft & { readonly scheduledAt: number } => dr.scheduledAt !== undefined)
    .sort((a, b) => a.scheduledAt - b.scheduledAt);
  const pad = (n: number) => String(n).padStart(2, "0");

  for (let i = 0; i < 14; i++) {
    const dayStartMs = startMs + i * 86_400_000;
    const dayEndMs = dayStartMs + 86_400_000;
    const d = new Date(dayStartMs);
    const dayScheduled = scheduled.filter((dr) => dr.scheduledAt >= dayStartMs && dr.scheduledAt < dayEndMs);

    const slots: { time: string; epochMs: number; booked?: PostDraft }[] = slotTimes.map((time) => {
      const [hh = "12", mm = "00"] = time.split(":");
      const dt = new Date(dayStartMs);
      dt.setHours(Number(hh), Number(mm), 0, 0);
      const epochMs = dt.getTime();
      const booked = dayScheduled.find((dr) => {
        if (matchedIds.has(dr.id)) return false;
        const drDt = new Date(dr.scheduledAt);
        return `${pad(drDt.getHours())}:${pad(drDt.getMinutes())}` === time;
      });
      if (booked) matchedIds.add(booked.id);
      return { time, epochMs, ...(booked ? { booked } : {}) };
    });

    for (const dr of dayScheduled) {
      if (matchedIds.has(dr.id)) continue;
      matchedIds.add(dr.id);
      const drDt = new Date(dr.scheduledAt);
      slots.push({
        time: `${pad(drDt.getHours())}:${pad(drDt.getMinutes())}`,
        epochMs: dr.scheduledAt,
        booked: dr,
      });
    }

    slots.sort((a, b) => a.epochMs - b.epochMs);

    cells.push({
      key: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`,
      dayNumber: `${d.getDate()}`,
      weekday: shortDays[d.getDay()] ?? "",
      isToday: i === 0,
      slots,
    });
  }

  const beyond = scheduled.filter((dr) => !matchedIds.has(dr.id) && (dr.scheduledAt >= endMs || dr.scheduledAt < startMs));
  return { cells, beyond };
}
