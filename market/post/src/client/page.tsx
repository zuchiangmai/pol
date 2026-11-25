// Pure-props main workspace for `@pol-market/post`: full-window `.frame` studio
// for direct multi-platform publishing with X and Instagram front-and-center:
//   - Adaptive container-query layout: side-by-side Composer + Live Preview on
//     wide stages (`≥ 960px`), single-column `编辑 | X 预览 | Instagram 4:5`
//     on compact panes and mobile (zero cramping, zero sticky overlap)
//   - Official X 280-weight / 140-Hanzi radial counter, sentence-boundary thread
//     splitter, 1/N numbering, first-post URL mover, clipboard paste & drag-drop
//   - Live Instagram 4:5 Studio (`paper`, `noir`, `sand`, `emerald` themes,
//     cover headline, `matte` vs `crop` photo aspect-ratio framing, #hashtags)

import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type ConnectPlatformInput,
  FARCASTER_CHANNELS,
  INS_THEMES,
  type InsTheme,
  type MediaAttachment,
  type PlatformStatus,
  type PostDraft,
  type PostSnapshot,
  type PostTarget,
  type PublishedNote,
  type ReplyEntry,
  type SocialPlatform,
  type ThreadSegment,
} from "../model.ts";
import { analyzeInsCaption, formatXPosts, measureBlueskyPost, measureFarcasterCast, measureXPost, splitIntoXThread } from "../x-text.ts";
import "./post.css";
import { buildUpcomingSlots, PostRail, type PostTranslate, type RailTab, TARGET_BADGE, type WorkMode } from "./rail.tsx";

export interface PostNames {
  readonly of: (did: string) => string;
}

export interface PostFace {
  readonly hooks: {
    readonly studio: Source<PostSnapshot>;
    readonly names: Source<PostNames>;
  };
  readonly origin: string;
  readonly createDraft: (initialText?: string | readonly string[], scheduledAt?: number) => Promise<string>;
  readonly saveDraft: (draft: PostDraft) => Promise<void>;
  readonly duplicateDraft: (draftId: string) => Promise<string>;
  readonly deleteDraft: (draftId: string) => Promise<void>;
  readonly togglePinDraft: (draftId: string) => Promise<void>;
  readonly setSlotTimes: (times: readonly string[]) => Promise<void>;
  readonly attachFile: (file: File) => Promise<MediaAttachment>;
  readonly publishNow: (
    draft: PostDraft,
    cityHost: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ) => Promise<{ readonly sentCount: number; readonly errors: readonly string[] }>;
  readonly scheduleAt: (
    draft: PostDraft,
    runAt: number,
    cityHost: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ) => Promise<void>;
  readonly unscheduleDraft: (draftId: string) => Promise<void>;
  readonly takeDownNote: (key: string) => Promise<void>;
  readonly refreshConnections: () => Promise<void>;
  readonly startPlatformAuth: (platform: SocialPlatform) => Promise<{ readonly kind: string; readonly url?: string }>;
  readonly connectPlatform: (platform: SocialPlatform, input: ConnectPlatformInput) => Promise<void>;
  readonly disconnectPlatform: (platform: SocialPlatform) => Promise<void>;
  readonly openExternal: (url: string) => void;
  readonly tSocial: PostTranslate;
  readonly refreshReplies: () => Promise<void>;
  readonly sendReply: (entry: ReplyEntry, text: string) => Promise<void>;
  readonly polishSegment: (text: string, mode: "polish" | "continue") => Promise<string>;
  readonly copyLink: (path: string) => Promise<boolean>;
}

export type PostPageProps = MainProps<PostFace, "post">;
type CompanionTab = "x" | "ins" | "bsky" | "farcaster";
type CompactPane = "edit" | CompanionTab;

/** Primary battlefield platforms shown first; Bluesky & Farcaster live under optional secondary channels. */
const PRIMARY_PLATFORMS: readonly SocialPlatform[] = ["x", "ins"];
const SECONDARY_PLATFORMS: readonly SocialPlatform[] = ["bsky", "farcaster"];
const QUICK_HASHTAGS = ["#Zuzalu", "#Creator", "#Web3", "#ChiangMai", "#BuildInPublic"] as const;

function targetLabel(target: PostTarget, t: PostTranslate): string {
  return {
    x: "X",
    ins: "Instagram",
    garden: t("园地"),
    bsky: "Bluesky",
    farcaster: "Farcaster",
  }[target];
}

function themeLabel(theme: InsTheme, t: PostTranslate): string {
  return {
    paper: t("素白"),
    noir: t("深曜"),
    sand: t("暖砂"),
    emerald: t("松石"),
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
    useApps,
    useCity,
    useFile,
    origin,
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
    publishNow,
    scheduleAt,
    unscheduleDraft,
    takeDownNote,
    startPlatformAuth,
    connectPlatform,
    disconnectPlatform,
    openExternal,
    tSocial,
    refreshReplies,
    sendReply,
    polishSegment,
    copyLink,
  } = props;

  const snap = useStudio((s) => s);
  const names = useNames((n) => n);
  const appTitle = useApps((apps) => apps.find((a) => a.name === "post")?.title ?? t("发布"));
  const cityName = useCity((c) => c.name || "zuzalu.ink");
  const cityMe = snap.me;

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mode, setMode] = useState<WorkMode>("write");
  const [railTab, setRailTab] = useState<RailTab>("drafts");
  const [selectedId, setSelectedId] = useState<string>("");
  const [viewingNoteKey, setViewingNoteKey] = useState<string>("");
  const [confirmTakeDown, setConfirmTakeDown] = useState(false);
  const [compactPane, setCompactPane] = useState<CompactPane>("edit");
  const [companionTab, setCompanionTab] = useState<CompanionTab>("ins");
  const [fcPickerOpen, setFcPickerOpen] = useState(false);
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [confirmPub, setConfirmPub] = useState(false);
  const [busy, setBusy] = useState(false);

  const [schedSheetOpen, setSchedSheetOpen] = useState(false);
  const [schedInput, setSchedInput] = useState("");
  const [slotsSheetOpen, setSlotsSheetOpen] = useState(false);
  const [slotsText, setSlotsText] = useState("");
  const [tagTarget, setTagTarget] = useState<PostDraft | undefined>(undefined);
  const [tagText, setTagText] = useState("");
  const [connectTarget, setConnectTarget] = useState<SocialPlatform | undefined>(undefined);

  const [activeReplyUid, setActiveReplyUid] = useState("");
  const [replyDraft, setReplyDraft] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadSegIdx, setUploadSegIdx] = useState(0);
  const mediaUrlsRef = useRef<Map<string, string>>(new Map());

  const activeDraft: PostDraft | undefined = snap.drafts.find((d) => d.id === selectedId) ?? snap.drafts[0];
  const viewingNote: PublishedNote | undefined = viewingNoteKey ? snap.posted.find((n) => n.key === viewingNoteKey) : undefined;
  const activeReply: ReplyEntry | undefined = snap.replies.find((r) => r.uid === activeReplyUid) ?? snap.replies[0];

  const connectedSet = new Set(snap.platforms.filter((p) => p.connected && !p.broken).map((p) => p.platform));
  const activeTargets: PostTarget[] = activeDraft ? activeDraft.targets.filter((tg) => tg === "garden" || connectedSet.has(tg)) : [];
  const draftHasContent = activeDraft?.segments.some((s) => s.text.trim().length > 0 || s.media.length > 0) ?? false;
  const draftHasAnyPhoto = activeDraft?.segments.some((s) => s.media.length > 0) ?? false;

  const xHandle = snap.platforms.find((p) => p.platform === "x" && p.connected)?.handle;
  const insHandle = snap.platforms.find((p) => p.platform === "ins" && p.connected)?.handle;
  const bskyHandle = snap.platforms.find((p) => p.platform === "bsky" && p.connected)?.handle;
  const fcHandle = snap.platforms.find((p) => p.platform === "farcaster" && p.connected)?.handle;
  const anyHandle = snap.platforms.find((p) => p.connected && p.handle)?.handle;
  const authorLabel = snap.gardenName ? `@${snap.gardenName}` : anyHandle ? `@${anyHandle}` : cityMe ? names.of(cityMe) : t("访客草稿");
  const cardHandle = insHandle ?? xHandle ?? snap.gardenName ?? (cityMe ? names.of(cityMe) : "zuzalu");
  const xPreviewHandle = xHandle ?? snap.gardenName ?? (cityMe ? names.of(cityMe) : "creator");
  const bskyPreviewHandle = bskyHandle ?? (snap.gardenName ? `${snap.gardenName}.bsky.social` : "creator.bsky.social");
  const fcPreviewHandle = fcHandle ?? snap.gardenName ?? (cityMe ? names.of(cityMe) : "creator");
  const avatarGlyph = (authorLabel.replace(/^@/, "").trim()[0] ?? "@").toUpperCase();

  const visiblePreviews: readonly CompanionTab[] = [
    "x",
    "ins",
    ...(connectedSet.has("bsky") ? (["bsky"] as const) : []),
    ...(connectedSet.has("farcaster") ? (["farcaster"] as const) : []),
  ];
  const hasSecondaryPreview = visiblePreviews.length > 2;
  const activeCompanion: CompanionTab = visiblePreviews.includes(companionTab) ? companionTab : "ins";
  const activeCompactPane: CompactPane = compactPane === "edit" || visiblePreviews.includes(compactPane) ? compactPane : "edit";

  const previewTabLabel = (tab: CompanionTab): string => {
    if (tab === "x") return hasSecondaryPreview ? "X" : `X ${t("预览")}`;
    if (tab === "ins") return hasSecondaryPreview ? "Ins 4:5" : "Instagram 4:5";
    if (tab === "bsky") return "Bluesky";
    return "Farcaster";
  };

  const openConnect = (pl?: SocialPlatform): void => {
    setConnectTarget(pl ?? PRIMARY_PLATFORMS.find((k) => !connectedSet.has(k)) ?? "x");
  };

  const openSchedulePicker = (presetMs?: number): void => {
    const nextSlot = buildUpcomingSlots(snap.now, snap.slotTimes, snap.drafts, t)[0]?.slots[0];
    const dt = new Date(presetMs ?? nextSlot?.epochMs ?? snap.now + 3_600_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    setSchedInput(`${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`);
    setSchedSheetOpen(true);
  };

  const updateDraft = (patch: Partial<PostDraft>): void => {
    if (!activeDraft) return;
    setConfirmPub(false);
    void saveDraft({ ...activeDraft, ...patch });
  };

  const updateSegment = (idx: number, patch: Partial<ThreadSegment>): void => {
    if (!activeDraft) return;
    const segments = activeDraft.segments.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    updateDraft({ segments });
  };

  const addSegmentAfter = (idx: number, initial = ""): void => {
    if (!activeDraft) return;
    const nextSeg: ThreadSegment = {
      id: `seg-${snap.now}-${activeDraft.segments.length + 1}`,
      text: initial,
      media: [],
    };
    const segments = [...activeDraft.segments.slice(0, idx + 1), nextSeg, ...activeDraft.segments.slice(idx + 1)];
    updateDraft({ segments });
    setFocusedIdx(idx + 1);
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
      toast(t("已按 X 字数规则拆成 {n} 段连帖", { n: Math.min(25, nextSegments.length) }));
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
    toast(t("已将外链移至连帖末段"));
  };

  const uploadToSegment = async (idx: number, file: File): Promise<void> => {
    if (!activeDraft) return;
    try {
      const uploaded = await attachFile(file);
      const latestSeg = activeDraft.segments[idx];
      if (!latestSeg) return;
      updateSegment(idx, { media: [...latestSeg.media, uploaded].slice(0, 4) });
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const onFilePicked = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await uploadToSegment(uploadSegIdx, file);
  };

  const handleDestinationClick = (target: PostTarget): void => {
    if (!activeDraft) return;
    if (target !== "garden") {
      const plat = snap.platforms.find((p) => p.platform === target);
      if (!plat?.connected || plat.broken) {
        openConnect(target);
        return;
      }
    }
    const has = activeTargets.includes(target);
    const nextTargets = has ? activeTargets.filter((x) => x !== target) : [...activeTargets, target];
    updateDraft({ targets: nextTargets });
  };

  const formattedXPosts = activeDraft
    ? formatXPosts({
        texts: activeDraft.segments
          .map((s) => s.text)
          .filter((tx, i) => tx.trim().length > 0 || (activeDraft.segments[i]?.media.length ?? 0) > 0),
        numbered: activeDraft.xNumbered,
        ...(activeDraft.xLinkLast && snap.gardenName && origin
          ? { trailingLink: `${origin.replace(/\/+$/, "")}/@${snap.gardenName}` }
          : {}),
      })
    : [];

  const handlePublishClick = async (): Promise<void> => {
    if (!activeDraft || busy || !draftHasContent || activeTargets.length === 0) return;
    if (!confirmPub) {
      setConfirmPub(true);
      return;
    }
    setBusy(true);
    setConfirmPub(false);
    try {
      const res = await publishNow({ ...activeDraft, targets: activeTargets }, cityName, (cid) => mediaUrlsRef.current.get(cid));
      if (res.sentCount > 0) {
        toast(t("已发往 {n} 处", { n: res.sentCount }));
      }
      if (res.errors.length > 0) {
        toast(res.errors[0] ?? t("部分平台发送失败"), true);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const handleScheduleAt = async (epochMs: number): Promise<void> => {
    if (!activeDraft || busy) return;
    if (!draftHasContent) {
      void createDraft("", epochMs).then((id) => {
        setViewingNoteKey("");
        setSelectedId(id);
        setMode("write");
        toast(t("已创建该时间槽草稿，请填写正文"));
      });
      return;
    }
    setBusy(true);
    try {
      await scheduleAt({ ...activeDraft, targets: activeTargets }, epochMs, cityName, (cid) => mediaUrlsRef.current.get(cid));
      setSelectedId(activeDraft.id);
      setRailTab("queue");
      setSchedSheetOpen(false);
      toast(t("已加入排期队列"));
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
      toast(t("请先输入正文内容"), true);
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

  const anyOverX = activeDraft?.segments.some((s) => measureXPost(s.text).over) ?? false;
  const { cells: calendarDays, beyond: beyondScheduled } = buildCalendarGrid(snap.now, snap.slotTimes, snap.drafts);

  return (
    <div className="frame ps-shell">
      {mobileOpen ? <button type="button" className="ps-mobile-mask" aria-label={t("关闭")} onClick={() => setMobileOpen(false)} /> : null}

      <PostRail
        title={appTitle}
        switcher={props.renderFactorySlot("city.switcher", {
          title: appTitle,
          picture: { app: { icon: "a-quote", color: "blue" } },
          named: false,
          compact: collapsed,
        })}
        authorLabel={authorLabel}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onCollapse={() => setCollapsed(true)}
        onCloseMobile={() => setMobileOpen(false)}
        mode={mode}
        onMode={(m) => {
          setMode(m);
          setViewingNoteKey("");
          if (m === "reply" && snap.replies.length === 0) void refreshReplies();
        }}
        railTab={railTab}
        onRailTab={setRailTab}
        activeDraftId={activeDraft?.id ?? ""}
        activeNoteKey={viewingNote?.key ?? ""}
        currentDraftHasContent={draftHasContent}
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
          void createDraft("", at).then((id) => {
            setViewingNoteKey("");
            setSelectedId(id);
            setMode("write");
          });
        }}
        onDuplicateDraft={(id) => {
          void duplicateDraft(id).then((copyId) => {
            setViewingNoteKey("");
            setSelectedId(copyId);
            toast(t("已复制草稿"));
          });
        }}
        onDeleteDraft={(id) => void deleteDraft(id)}
        onTogglePin={(id) => void togglePinDraft(id)}
        onOpenTagSheet={(d) => {
          setTagTarget(d);
          setTagText(d.tag);
        }}
        onCopyLink={(id) => {
          void copyLink(`/post?draft=${encodeURIComponent(id)}`).then((ok) => toast(ok ? t("已复制链接") : t("复制失败"), !ok));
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
        onRefreshReplies={() => void refreshReplies()}
        loadingReplies={snap.loadingReplies}
        now={snap.now}
        platforms={snap.platforms}
        slotTimes={snap.slotTimes}
        drafts={snap.drafts}
        posted={snap.posted}
        replies={snap.replies}
        go={go}
        t={t}
        tSocial={tSocial}
      />

      <section className="ps-stage">
        <header className="ps-topbar">
          <div className="ps-topbar-start">
            <button type="button" className="ps-home-btn ps-only-mobile" data-home aria-label={t("返回桌面")}>
              <Chevron />
            </button>
            <button type="button" className="ps-ico-btn ps-only-mobile" aria-label={t("展开侧栏")} onClick={() => setMobileOpen(true)}>
              ☰
            </button>
            {collapsed ? (
              <button type="button" className="ps-ico-btn ps-hide-mobile" aria-label={t("展开侧栏")} onClick={() => setCollapsed(false)}>
                ◨
              </button>
            ) : null}

            {viewingNote ? (
              <button type="button" className="ps-back-pill" onClick={() => setViewingNoteKey("")}>
                ← {t("返回写作")}
              </button>
            ) : mode === "write" ? (
              <>
                <span className="ps-stage-title ps-wide-title">{t("多端创作")}</span>
                <div className="ps-perspectives ps-compact-tabs" role="tablist" aria-label={t("平台视角")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeCompactPane === "edit"}
                    className={`ps-tab${activeCompactPane === "edit" ? " on" : ""}`}
                    onClick={() => setCompactPane("edit")}
                  >
                    <span>{t("编辑")}</span>
                  </button>
                  {visiblePreviews.map((pv) => (
                    <button
                      key={pv}
                      type="button"
                      role="tab"
                      aria-selected={activeCompactPane === pv}
                      className={`ps-tab${activeCompactPane === pv ? " on" : ""}`}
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
              <span className="ps-stage-title">{t("双周排期日历")}</span>
            ) : (
              <span className="ps-stage-title">{t("跨平台评论与提及")}</span>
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
                    toast(t("已复制为新草稿"));
                  });
                }}
              >
                {t("复制为新草稿")}
              </button>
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
                {confirmTakeDown ? t("再点一次确认撤下") : t("撤下")}
              </button>
            </div>
          ) : mode === "write" && activeDraft ? (
            <div className="ps-pub-actions">
              <button type="button" className="ps-btn-sched" disabled={busy || !draftHasContent} onClick={() => openSchedulePicker()}>
                {t("排期")} →
              </button>
              <button
                type="button"
                className={`ps-btn-pub${confirmPub ? " confirm" : ""}`}
                disabled={busy || !draftHasContent || activeTargets.length === 0 || !cityMe}
                onClick={() => void handlePublishClick()}
              >
                {confirmPub ? t("确认发往 {n} 处", { n: activeTargets.length }) : t("发布")}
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
                ◷ {t("编辑时间表")}
              </button>
              <button
                type="button"
                className="ps-btn-pub"
                onClick={() => {
                  void createDraft("").then((id) => {
                    setSelectedId(id);
                    setMode("write");
                  });
                }}
              >
                ＋ {t("新草稿")}
              </button>
            </div>
          ) : (
            <div className="ps-pub-actions">
              <button type="button" className="ps-slot-pill" onClick={() => openConnect()}>
                {t("绑定账号")}
              </button>
              <button type="button" className="ps-slot-pill" onClick={() => void refreshReplies()}>
                {snap.loadingReplies ? t("刷新中") : t("刷新")}
              </button>
            </div>
          )}
        </header>

        {viewingNote ? (
          <div className="ps-scroll">
            <div className="ps-canvas">
              <div className="ps-banner">
                <span>
                  <b>{t("已发布记录")}</b> · {formatDateTime(viewingNote.at)}
                </span>
                <span className="ps-banner-actions">
                  <Unsent pending={viewingNote.pending} />
                  {viewingNote.gardenSlug ? (
                    <a className="ps-plat-dot" href={snap.gardenName ? `/@${snap.gardenName}` : "/garden"}>
                      {t("园地")} ↗
                    </a>
                  ) : null}
                  {viewingNote.receipts.map((r) => (
                    <a key={`${r.platform}-${r.id}`} className="ps-plat-dot" href={r.url} target="_blank" rel="noreferrer">
                      {TARGET_BADGE[r.platform]} ↗
                    </a>
                  ))}
                </span>
              </div>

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
          <div className={`ps-workbench pane-${activeCompactPane}`}>
            <div className="ps-editor-col">
              <div className="ps-canvas">
                {!cityMe ? (
                  <div className="ps-banner warn">
                    <span>{t("当前未登录城邦身份，草稿保存在本机；登录后即可绑定账号并多端直接发布")}</span>
                    <button type="button" className="ps-tool-link accent" onClick={() => go("/login")}>
                      {t("登录身份")}
                    </button>
                  </div>
                ) : null}

                {activeDraft.scheduledAt !== undefined ? (
                  <div className="ps-banner sched">
                    <span>
                      <b>◷ {t("已排期")}</b> · {formatDateTime(activeDraft.scheduledAt)}
                    </span>
                    <span className="ps-banner-actions">
                      <button type="button" className="ps-tool-link accent" onClick={() => openSchedulePicker(activeDraft.scheduledAt)}>
                        {t("改时间")}
                      </button>
                      <button type="button" className="ps-tool-link" onClick={() => void unscheduleDraft(activeDraft.id)}>
                        {t("取消排期")}
                      </button>
                    </span>
                  </div>
                ) : null}

                <section className="ps-dest-bar" aria-label={t("同步目标")}>
                  <span className="ps-dest-label">{t("自动同步")}</span>
                  <div className="ps-dest-pills">
                    {(["x", "ins"] as const).map((pl) => {
                      const st = snap.platforms.find((x) => x.platform === pl);
                      const checked = activeTargets.includes(pl);
                      if (st?.broken) {
                        return (
                          <button key={pl} type="button" className="ps-dest-pill broken" onClick={() => openConnect(pl)}>
                            <span>!</span>
                            <span>{targetLabel(pl, t)}</span>
                            <small>{tSocial("需重连")}</small>
                          </button>
                        );
                      }
                      if (st?.connected) {
                        return (
                          <button
                            key={pl}
                            type="button"
                            aria-pressed={checked}
                            className={`ps-dest-pill primary${checked ? " on" : ""}`}
                            onClick={() => handleDestinationClick(pl)}
                          >
                            <span>{checked ? "✓" : "○"}</span>
                            <span>{targetLabel(pl, t)}</span>
                          </button>
                        );
                      }
                      return (
                        <button key={pl} type="button" className="ps-dest-pill unlinked" onClick={() => openConnect(pl)}>
                          <span>＋</span>
                          <span>{targetLabel(pl, t)}</span>
                          <small>{t("绑定")}</small>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      aria-pressed={activeTargets.includes("garden")}
                      className={`ps-dest-pill${activeTargets.includes("garden") ? " on" : ""}`}
                      onClick={() => handleDestinationClick("garden")}
                    >
                      <span>{activeTargets.includes("garden") ? "✓" : "○"}</span>
                      <span>{t("园地")}</span>
                    </button>

                    {SECONDARY_PLATFORMS.map((pl) => {
                      const st = snap.platforms.find((x) => x.platform === pl);
                      const checked = activeTargets.includes(pl);
                      if (st?.broken) {
                        return (
                          <button key={pl} type="button" className="ps-dest-pill broken" onClick={() => openConnect(pl)}>
                            <span>!</span>
                            <span>{targetLabel(pl, t)}</span>
                            <small>{tSocial("需重连")}</small>
                          </button>
                        );
                      }
                      if (st?.connected) {
                        return (
                          <button
                            key={pl}
                            type="button"
                            aria-pressed={checked}
                            className={`ps-dest-pill${checked ? " on" : ""}`}
                            onClick={() => handleDestinationClick(pl)}
                          >
                            <span>{checked ? "✓" : "○"}</span>
                            <span>{targetLabel(pl, t)}</span>
                          </button>
                        );
                      }
                      return null;
                    })}

                    {activeTargets.includes("farcaster") ? (
                      <button type="button" className="ps-chan-pill on" onClick={() => setFcPickerOpen((v) => !v)}>
                        /{activeDraft.channel}
                      </button>
                    ) : null}

                    {SECONDARY_PLATFORMS.some((pl) => !connectedSet.has(pl)) ? (
                      <button
                        type="button"
                        className="ps-dest-more"
                        onClick={() => openConnect(SECONDARY_PLATFORMS.find((pl) => !connectedSet.has(pl)) ?? "bsky")}
                      >
                        ＋ {t("更多渠道")}
                      </button>
                    ) : null}
                  </div>
                </section>

                {fcPickerOpen ? (
                  <div className="ps-banner">
                    <span>{t("Farcaster 频道")}</span>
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

                <div className="ps-x-toolbar">
                  <button
                    type="button"
                    aria-pressed={activeDraft.xNumbered}
                    className={`ps-x-chip${activeDraft.xNumbered ? " on" : ""}`}
                    onClick={() => updateDraft({ xNumbered: !activeDraft.xNumbered })}
                  >
                    {t("连帖序号 1/N")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={activeDraft.xLinkLast}
                    className={`ps-x-chip${activeDraft.xLinkLast ? " on" : ""}`}
                    onClick={() => updateDraft({ xLinkLast: !activeDraft.xLinkLast })}
                  >
                    {t("尾段附园地原文链接")}
                  </button>
                  {anyOverX ? (
                    <button type="button" className="ps-x-chip accent" onClick={handleAutoSplitAll}>
                      ✂ {t("按句拆成连帖")}
                    </button>
                  ) : null}
                </div>

                {activeDraft.segments.map((seg, idx) => {
                  const isLast = idx === activeDraft.segments.length - 1;
                  const xInfo = measureXPost(seg.text);
                  const hasFirstPostUrl = idx === 0 && xInfo.urls.length > 0;
                  const ringPct = Math.min(1, xInfo.weighted / 280);
                  const circumference = 2 * Math.PI * 8;
                  const dashOffset = circumference * (1 - ringPct);

                  return (
                    <section
                      key={seg.id}
                      aria-label={t("第 {n} 段正文", { n: idx + 1 })}
                      className={`ps-t-row${isLast ? " last" : ""}`}
                      onDragOver={(e: DragEvent<HTMLElement>) => e.preventDefault()}
                      onDrop={(e: DragEvent<HTMLElement>) => {
                        e.preventDefault();
                        const file = e.dataTransfer?.files?.[0];
                        if (file?.type.startsWith("image/")) {
                          void uploadToSegment(idx, file);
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
                                aria-label={t("上移此段")}
                                onClick={() => moveSegment(idx, -1)}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="ps-move-btn"
                                disabled={isLast}
                                aria-label={t("下移此段")}
                                onClick={() => moveSegment(idx, 1)}
                              >
                                ↓
                              </button>
                            </span>
                          ) : null}
                        </div>

                        <SegmentEditor
                          label={t("第 {n} 段正文", { n: idx + 1 })}
                          placeholder={
                            idx === 0
                              ? t("写下内容，支持直接粘贴图片、⌘+Enter 新增下一段…")
                              : t("继续写下一段（同步对应 X 连帖与 Ins 第 {n} 张卡片）…", { n: idx + 1 })
                          }
                          value={seg.text}
                          onFocus={() => setFocusedIdx(idx)}
                          onChange={(text) => updateSegment(idx, { text })}
                          onAddSegment={() => addSegmentAfter(idx)}
                          onPasteImage={(file) => void uploadToSegment(idx, file)}
                        />

                        {hasFirstPostUrl ? (
                          <div className="ps-url-tip">
                            <span>{t("X 主推含外链会降低推荐权重")}</span>
                            <button type="button" className="ps-tool-link accent" onClick={moveFirstSegmentUrlsToEnd}>
                              {t("移至尾段")}
                            </button>
                          </div>
                        ) : null}

                        {seg.media.length > 0 ? (
                          <div className="ps-media-strip">
                            {seg.media.map((m) => (
                              <MediaThumb
                                key={m.cid}
                                media={m}
                                useFile={useFile}
                                onResolvedUrl={(cid, url) => mediaUrlsRef.current.set(cid, url)}
                                removeLabel={t("移除配图")}
                                onRemove={() =>
                                  updateSegment(idx, {
                                    media: seg.media.filter((x) => x.cid !== m.cid),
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
                            <span className="ps-count">
                              {xInfo.cjkUsed}/140 {t("字")}
                            </span>
                          </span>

                          {activeTargets.includes("bsky") && measureBlueskyPost(seg.text).over ? (
                            <span className="ps-over-text">Bluesky {measureBlueskyPost(seg.text).count}/300</span>
                          ) : null}
                          {activeTargets.includes("farcaster") && measureFarcasterCast(seg.text).over ? (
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
                              ✂ {t("自动拆成两段")}
                            </button>
                          ) : null}

                          <button
                            type="button"
                            className="ps-tool-link"
                            onClick={() => {
                              setUploadSegIdx(idx);
                              fileInputRef.current?.click();
                            }}
                          >
                            {t("配图")} ({seg.media.length}/4)
                          </button>
                          <button type="button" className="ps-tool-link" onClick={() => addSegmentAfter(idx)}>
                            ＋ {t("加一段")}
                          </button>
                          {activeDraft.segments.length > 1 ? (
                            <button type="button" className="ps-tool-link" onClick={() => removeSegment(idx)}>
                              {t("删段")}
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
                  ✦ {t("润色")}
                </button>
                <button type="button" className="ps-ai-btn" disabled={!snap.aiAvailable || busy} onClick={() => void handleAi("continue")}>
                  ＋ {t("续写一段")}
                </button>
              </div>
            </div>

            <aside className="ps-companion" aria-label={t("实时预览工坊")}>
              <div className="ps-comp-head">
                <div className="ps-comp-tabs" role="tablist" aria-label={t("预览平台")}>
                  {visiblePreviews.map((pv) => (
                    <button
                      key={pv}
                      type="button"
                      role="tab"
                      aria-selected={activeCompanion === pv}
                      className={`ps-comp-tab${activeCompanion === pv ? " on" : ""}`}
                      onClick={() => setCompanionTab(pv)}
                    >
                      {previewTabLabel(pv)}
                    </button>
                  ))}
                </div>
              </div>

              {activeCompanion === "x" ? (
                <XTimelinePreview
                  draft={activeDraft}
                  formattedPosts={formattedXPosts}
                  handle={xPreviewHandle}
                  authorLabel={authorLabel}
                  avatarGlyph={avatarGlyph}
                  useFile={useFile}
                  t={t}
                />
              ) : activeCompanion === "bsky" ? (
                <BlueskyTimelinePreview
                  draft={activeDraft}
                  handle={bskyPreviewHandle}
                  authorLabel={authorLabel}
                  avatarGlyph={avatarGlyph}
                  useFile={useFile}
                  t={t}
                />
              ) : activeCompanion === "farcaster" ? (
                <FarcasterCastPreview
                  draft={activeDraft}
                  handle={fcPreviewHandle}
                  authorLabel={authorLabel}
                  avatarGlyph={avatarGlyph}
                  useFile={useFile}
                  onUpdateChannel={(channel) => updateDraft({ channel })}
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
                  onAddTextSlide={() => addSegmentAfter(activeDraft.segments.length - 1)}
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
                        <span className="ps-now-pill">{t("现在")}</span>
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
                          <b>{s.time}</b> · {(s.booked.segments[0]?.text ?? "").slice(0, 18) || t("空白草稿")}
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
                  <p className="ps-q-day-label">{t("更远日期排期")}</p>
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
                        <b>{formatDateTime(d.scheduledAt)}</b> · {(d.segments[0]?.text ?? "").slice(0, 32) || t("空白草稿")}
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
              {activeReply ? (
                <>
                  <div className="ps-reply-card">
                    <div className="ps-reply-meta">
                      <b>{activeReply.authorName}</b>
                      <span>{activeReply.authorHandle}</span>
                      <span>· {targetLabel(activeReply.platform, t)}</span>
                      {activeReply.url ? (
                        <a className="ps-tool-link accent" href={activeReply.url} target="_blank" rel="noreferrer">
                          {t("原帖")} ↗
                        </a>
                      ) : null}
                    </div>
                    <p className="ps-reply-body">{activeReply.text}</p>
                  </div>
                  <div className="ps-ig-caption">
                    <textarea
                      className="ps-t-editor"
                      aria-label={t("回复内容")}
                      placeholder={t("写下回复，直接发回原平台…")}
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
                          ✦ {t("拟定回复")}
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
                              toast(t("回复已发出"));
                            })
                            .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true))
                            .finally(() => setBusy(false));
                        }}
                      >
                        {t("发送回复")}
                      </button>
                    </div>
                  </div>
                </>
              ) : connectedSet.size === 0 ? (
                <div className="ps-banner">
                  <span>{t("连接平台账号后，这里聚合各平台的评论与提及")}</span>
                  <button type="button" className="ps-tool-link accent" onClick={() => openConnect("x")}>
                    {t("前往连接账号")}
                  </button>
                </div>
              ) : (
                <div className="ps-banner">
                  <span>{t("暂无新的评论或提及，点击右上角「刷新」拉取最新互动")}</span>
                  <button type="button" className="ps-tool-link accent" onClick={() => void refreshReplies()}>
                    {t("刷新")}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="ps-hidden-file"
        tabIndex={-1}
        onChange={(e) => void onFilePicked(e)}
      />

      <Sheet
        open={schedSheetOpen}
        onOpenChange={setSchedSheetOpen}
        title={t("排入定时队列")}
        description={t("到点后由城邦主机自动发往已连接的平台，关掉网页也照常执行。")}
        closeLabel={t("关闭")}
        actions={
          <div className="ps-pub-actions">
            <Button variant="ghost" onClick={() => setSchedSheetOpen(false)}>
              {t("取消")}
            </Button>
            <Button
              variant="primary"
              disabled={!schedInput || busy}
              onClick={() => {
                const ts = Date.parse(schedInput);
                if (Number.isFinite(ts)) void handleScheduleAt(ts);
              }}
            >
              {t("确认排期")}
            </Button>
          </div>
        }
      >
        <Input label={t("发送时间")} type="datetime-local" value={schedInput} onChange={(e) => setSchedInput(e.target.value)} />
      </Sheet>

      <Sheet
        open={slotsSheetOpen}
        onOpenChange={setSlotsSheetOpen}
        title={t("编辑每日预设时间槽")}
        description={t("多个时间用英文逗号分隔，如 12:00, 17:00")}
        closeLabel={t("关闭")}
        actions={
          <div className="ps-pub-actions">
            <Button variant="ghost" onClick={() => setSlotsSheetOpen(false)}>
              {t("取消")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                void setSlotTimes(slotsText.split(","))
                  .then(() => {
                    setSlotsSheetOpen(false);
                    toast(t("已更新时间表"));
                  })
                  .catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true));
              }}
            >
              {t("保存")}
            </Button>
          </div>
        }
      >
        <Input label={t("时间槽（HH:MM）")} value={slotsText} onChange={(e) => setSlotsText(e.target.value)} />
      </Sheet>

      <Sheet
        open={tagTarget !== undefined}
        onOpenChange={(open) => {
          if (!open) setTagTarget(undefined);
        }}
        title={t("设置草稿标签")}
        closeLabel={t("关闭")}
        actions={
          <div className="ps-pub-actions">
            <Button variant="ghost" onClick={() => setTagTarget(undefined)}>
              {t("取消")}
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
              {t("保存")}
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
          <Input
            label={t("标签名称")}
            placeholder={t("例如：协议思考、播客投递")}
            value={tagText}
            onChange={(e) => setTagText(e.target.value)}
          />
        </form>
      </Sheet>

      <ConnectPlatformSheet
        key={connectTarget ?? "closed"}
        target={connectTarget}
        platforms={snap.platforms}
        onSelectPlatform={setConnectTarget}
        onClose={() => setConnectTarget(undefined)}
        startPlatformAuth={startPlatformAuth}
        connectPlatform={connectPlatform}
        disconnectPlatform={disconnectPlatform}
        openExternal={openExternal}
        toast={toast}
        t={t}
        tSocial={tSocial}
      />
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
  onAddTextSlide,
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
  readonly onAddTextSlide: () => void;
  readonly onPickPhoto: () => void;
  readonly t: PostTranslate;
}): ReactNode {
  const captionStats = analyzeInsCaption(
    draft.caption,
    draft.segments.map((s) => s.text),
  );
  const previewSlides: Array<
    | { readonly key: string; readonly kind: "photo"; readonly media: MediaAttachment }
    | { readonly key: string; readonly kind: "text"; readonly text: string; readonly isCover: boolean }
  > = [];
  for (const seg of draft.segments) {
    if (previewSlides.length >= 10) break;
    if (seg.media.length > 0) {
      for (const m of seg.media) {
        if (previewSlides.length >= 10) break;
        previewSlides.push({ key: `${seg.id}:${m.cid}`, kind: "photo", media: m });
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
        <section className="ps-theme-row" aria-label={t("卡片视觉主题")}>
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
            {t("首张封面大字")}
          </button>
          {hasPhotos ? (
            <button
              type="button"
              className="ps-x-chip"
              onClick={() => onUpdateDraft({ insFrame: draft.insFrame === "matte" ? "crop" : "matte" })}
            >
              {draft.insFrame === "matte" ? t("照片：留白画框") : t("照片：4:5 满幅")}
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
              <SlidePhotoPreview media={slide.media} frame={draft.insFrame} useFile={useFile} onResolvedUrl={onRememberMediaUrl} />
            ) : (
              <div className="ps-ig-body">
                {slide.isCover ? <span className="ps-ig-rule" aria-hidden="true" /> : null}
                <div className="ps-ig-text">{slide.text || t("在此输入正文…")}</div>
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
            <button type="button" className="ps-ig-add-btn" onClick={onPickPhoto}>
              <span>▣</span>
              <span>{t("上传照片")}</span>
            </button>
            <button type="button" className="ps-ig-add-btn" onClick={onAddTextSlide}>
              <span>＋</span>
              <span>{t("文字卡片")}</span>
            </button>
          </div>
        ) : null}
      </div>

      <div className="ps-ig-caption">
        <div className="ps-ig-caption-head">
          <span>{t("Instagram 正文说明（Caption）")}</span>
          <span className={captionStats.overChars || captionStats.overHashtags ? "ps-over-text" : ""}>
            {captionStats.length}/2200 · #{captionStats.hashtagCount}/30
          </span>
        </div>
        <textarea
          className="ps-caption-editor"
          aria-label={t("Instagram 正文说明（Caption）")}
          placeholder={t("留空则自动合并各段文字；可在此单独补充引言或 #标签")}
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
}: {
  readonly media: MediaAttachment;
  readonly frame: PostDraft["insFrame"];
  readonly useFile: PostPageProps["useFile"];
  readonly onResolvedUrl: (cid: string, url: string) => void;
}) {
  const src = useFile(media.cid, media.mime);
  useLayoutEffect(() => {
    if (src) onResolvedUrl(media.cid, src);
  }, [media.cid, src, onResolvedUrl]);

  return <div className={`ps-ig-photo ${frame}`}>{src ? <img src={src} alt={media.alt ?? ""} /> : null}</div>;
}

function XTimelinePreview({
  draft,
  formattedPosts,
  handle,
  authorLabel,
  avatarGlyph,
  useFile,
  t,
}: {
  readonly draft: PostDraft;
  readonly formattedPosts: readonly string[];
  readonly handle: string;
  readonly authorLabel: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly t: PostTranslate;
}): ReactNode {
  return (
    <div className="ps-x-preview">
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
                {metrics.over ? <span className="ps-over-text">· {t("超出上限")}</span> : null}
              </div>
              <p className="ps-x-card-body">{display || t("在此输入正文…")}</p>
              {seg.media.length > 0 ? (
                <div className={`ps-x-grid count-${Math.min(4, seg.media.length)}`}>
                  {seg.media.slice(0, 4).map((m) => (
                    <XGridPhoto key={m.cid} media={m} useFile={useFile} />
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

function XGridPhoto({ media, useFile }: { readonly media: MediaAttachment; readonly useFile: PostPageProps["useFile"] }) {
  const src = useFile(media.cid, media.mime);
  return <div className="ps-x-grid-cell">{src ? <img src={src} alt={media.alt ?? ""} /> : null}</div>;
}

function BlueskyTimelinePreview({
  draft,
  handle,
  authorLabel,
  avatarGlyph,
  useFile,
  t,
}: {
  readonly draft: PostDraft;
  readonly handle: string;
  readonly authorLabel: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly t: PostTranslate;
}): ReactNode {
  return (
    <div className="ps-x-preview ps-bsky-preview">
      <div className="ps-proto-head">
        <span className="ps-proto-badge bsky">Bluesky</span>
        <span>{t("单段上限 300 字 · 外链自动解析为链接卡片")}</span>
      </div>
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
              <p className="ps-x-card-body">{seg.text || t("在此输入正文…")}</p>
              {info.firstUrl && seg.media.length === 0 ? (
                <div className="ps-bsky-linkcard">
                  <b>{info.firstHost ?? "link"}</b>
                  <span>{info.firstUrl}</span>
                </div>
              ) : null}
              {seg.media.length > 0 ? (
                <div className={`ps-x-grid count-${Math.min(4, seg.media.length)}`}>
                  {seg.media.slice(0, 4).map((m) => (
                    <XGridPhoto key={m.cid} media={m} useFile={useFile} />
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
  t,
}: {
  readonly draft: PostDraft;
  readonly handle: string;
  readonly authorLabel: string;
  readonly avatarGlyph: string;
  readonly useFile: PostPageProps["useFile"];
  readonly onUpdateChannel: (channel: string) => void;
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
              aria-label={t("Farcaster 频道")}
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
                  {info.over ? `${info.bytes}/1024B` : info.folded ? `${t("折叠")} · ${info.bytes}B` : `${info.bytes}/320B`}
                </span>
              </div>
              <p className="ps-x-card-body">{seg.text || t("在此输入正文…")}</p>
              {seg.media.length > 0 ? (
                <div className={`ps-x-grid count-${Math.min(2, seg.media.length)}`}>
                  {seg.media.slice(0, 2).map((m) => (
                    <XGridPhoto key={m.cid} media={m} useFile={useFile} />
                  ))}
                </div>
              ) : null}
              {seg.media.length > 2 ? <p className="ps-proto-note">{t("Farcaster 每条 Cast 最多展示前 2 张配图")}</p> : null}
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

function ConnectPlatformSheet({
  target,
  platforms,
  onSelectPlatform,
  onClose,
  startPlatformAuth,
  connectPlatform,
  disconnectPlatform,
  openExternal,
  toast,
  t,
  tSocial,
}: {
  readonly target: SocialPlatform | undefined;
  readonly platforms: readonly PlatformStatus[];
  readonly onSelectPlatform: (p: SocialPlatform) => void;
  readonly onClose: () => void;
  readonly startPlatformAuth: PostFace["startPlatformAuth"];
  readonly connectPlatform: PostFace["connectPlatform"];
  readonly disconnectPlatform: PostFace["disconnectPlatform"];
  readonly openExternal: PostFace["openExternal"];
  readonly toast: PostPageProps["toast"];
  readonly t: PostTranslate;
  readonly tSocial: PostTranslate;
}): ReactNode {
  const current = platforms.find((p) => p.platform === target);
  const [handle, setHandle] = useState(current?.handle ?? "");
  const [secret, setSecret] = useState("");
  const [extra, setExtra] = useState("");
  const [relayKey, setRelayKey] = useState("");
  const [confirmOut, setConfirmOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const formId = useId();

  if (!target || !current) return null;

  const title = targetLabel(target, t);
  const isOAuth = current.authKind === "oauth";

  const guide =
    target === "x"
      ? {
          summary: t("连接 X 账号后，点击右上角「发布」或「排期」即可直接同步图文连帖与管理回复。"),
          linkLabel: t("打开 X 开发者后台获取个人访问令牌 ↗"),
          linkUrl: "https://developer.x.com/en/portal/dashboard",
          handleLabel: t("X 用户名（可选）"),
          handlePlaceholder: "alice",
          secretLabel: tSocial("访问令牌"),
          secretPlaceholder: t("粘贴 OAuth 2.0 User Access Token（勿填登录密码）"),
        }
      : target === "ins"
        ? {
            summary: t("连接 Instagram 创作者或专业号后，点击「发布」或「排期」即可直接同步 4:5 轮播图与正文。"),
            linkLabel: t("打开 Meta 开发者后台获取长期访问令牌 ↗"),
            linkUrl: "https://developers.facebook.com/apps/",
            handleLabel: t("Instagram 用户名（可选）"),
            handlePlaceholder: "alice.studio",
            secretLabel: tSocial("访问令牌"),
            secretPlaceholder: t("IGQVJ...（勿填登录密码）"),
          }
        : target === "bsky"
          ? {
              summary: t("无需开发者权限：用 Bluesky「应用专用密码」即可连接发帖、排期与回复。"),
              linkLabel: t("① 打开 Bluesky 设置生成应用专用密码 ↗"),
              linkUrl: "https://bsky.app/settings/app-passwords",
              handleLabel: t("Bluesky 用户名"),
              handlePlaceholder: "alice.bsky.social",
              secretLabel: tSocial("应用专用密码"),
              secretPlaceholder: "xxxx-xxxx-xxxx-xxxx",
            }
          : {
              summary: t("填入 Farcaster 用户名与已授权的 Signer UUID（非助记词）。"),
              linkLabel: t("打开 Neynar 控制台获取 Signer ↗"),
              linkUrl: "https://dev.neynar.com/",
              handleLabel: t("Farcaster 用户名"),
              handlePlaceholder: "alice",
              secretLabel: tSocial("Signer 密钥或 UUID"),
              secretPlaceholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
            };

  const startOAuth = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await startPlatformAuth(target);
      if (res.kind === "oauth" && res.url) {
        openExternal(res.url);
        return;
      }
      setErr(tSocial("当前节点未配置跳转授权，请在下方填入访问令牌"));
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
      toast(tSocial("已连接 {name}", { name: title }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (): Promise<void> => {
    if (busy) return;
    if (!confirmOut) {
      setConfirmOut(true);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await disconnectPlatform(target);
      onClose();
      toast(tSocial("已断开 {name}", { name: title }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t("绑定社交平台账号")}
      description={t("凭据按你的身份隔离保存在城邦主机，不写入公开记录，并支持关掉网页后的定时排期。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="ps-conn-foot">
          {current.connected ? (
            <Button variant="danger" disabled={busy} onClick={() => void disconnect()}>
              {confirmOut ? tSocial("再点一次确认断开") : tSocial("断开连接")}
            </Button>
          ) : null}
          <div className="ps-pub-actions">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("取消")}
            </Button>
            <Button variant="primary" type="submit" form={formId} disabled={busy || !secret.trim()}>
              {tSocial("保存连接")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="ps-conn-tabs" role="tablist" aria-label={tSocial("社交平台账号")}>
        {PRIMARY_PLATFORMS.map((pl) => {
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
              <span>{targetLabel(pl, t)}</span>
              {st?.connected && !st.broken ? <span className="ps-conn-dot" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      {current.connected && current.handle ? (
        <div className="ps-conn-meta">
          <span>{tSocial("当前账号")}</span>
          <b>@{current.handle}</b>
        </div>
      ) : null}

      <div className="ps-conn-guide">
        <p>{guide.summary}</p>
        {isOAuth ? (
          <Button variant="secondary" disabled={busy} onClick={() => void startOAuth()}>
            {t("前往 {name} 官方页面授权 ↗", { name: title })}
          </Button>
        ) : (
          <a className="ps-ext-link" href={guide.linkUrl} target="_blank" rel="noreferrer">
            {guide.linkLabel}
          </a>
        )}
      </div>

      <form id={formId} className="ps-conn-fields" onSubmit={(e) => void submit(e)}>
        <Input
          label={guide.handleLabel}
          placeholder={guide.handlePlaceholder}
          autoComplete="off"
          value={handle}
          onChange={(e) => {
            setHandle(e.target.value);
            if (err) setErr("");
          }}
        />
        <Input
          label={guide.secretLabel}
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
          <details className="ps-conn-adv">
            <summary>{t("使用自建 PDS 服务器（可选）")}</summary>
            <div className="ps-conn-adv-body">
              <Input
                label={tSocial("PDS 地址（可选）")}
                placeholder="https://bsky.social"
                autoComplete="off"
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
            </div>
          </details>
        ) : target === "farcaster" ? (
          <details className="ps-conn-adv">
            <summary>{t("填写 FID 或个人 Neynar 密钥（可选）")}</summary>
            <div className="ps-conn-adv-body">
              <Input
                label={tSocial("FID（可选）")}
                placeholder="12345"
                autoComplete="off"
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
              <Input
                label={t("Neynar API 密钥（可选）")}
                type="password"
                placeholder="NEYNAR_..."
                autoComplete="off"
                value={relayKey}
                onChange={(e) => setRelayKey(e.target.value)}
              />
            </div>
          </details>
        ) : isOAuth ? (
          <a className="ps-ext-link" href={guide.linkUrl} target="_blank" rel="noreferrer">
            {guide.linkLabel}
          </a>
        ) : null}
      </form>

      <details className="ps-conn-more" open={target === "bsky" || target === "farcaster"}>
        <summary>{t("更多同步渠道（Bluesky / Farcaster，可选）")}</summary>
        <div className="ps-conn-subtabs">
          {SECONDARY_PLATFORMS.map((pl) => {
            const st = platforms.find((x) => x.platform === pl);
            return (
              <button key={pl} type="button" className={`ps-conn-subtab${pl === target ? " on" : ""}`} onClick={() => onSelectPlatform(pl)}>
                <span>{targetLabel(pl, t)}</span>
                {st?.connected && !st.broken ? <span className="ps-conn-dot" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      </details>
    </Sheet>
  );
}

function MediaThumb({
  media,
  useFile,
  onResolvedUrl,
  removeLabel,
  onRemove,
}: {
  readonly media: MediaAttachment;
  readonly useFile: PostPageProps["useFile"];
  readonly onResolvedUrl: (cid: string, url: string) => void;
  readonly removeLabel: string;
  readonly onRemove: () => void;
}) {
  const src = useFile(media.cid, media.mime);
  useLayoutEffect(() => {
    if (src) onResolvedUrl(media.cid, src);
  }, [media.cid, src, onResolvedUrl]);

  return (
    <div className="ps-media-thumb">
      {src ? <img src={src} alt={media.alt ?? ""} /> : null}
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

    // Inject any custom-timed scheduled drafts falling on this calendar day.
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
