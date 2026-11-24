// Pure-props main workspace for `@pol-market/post`: unifies the distraction-free
// thread composer (`写作`), two-week slot calendar (`排期`), Instagram 4:5
// typography card preview, Farcaster channel selector, and cross-platform reply
// composer (`回复`).

import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ChangeEvent, type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import {
  CHAR_LIMITS,
  type ConnectPlatformInput,
  FARCASTER_CHANNELS,
  type MediaAttachment,
  type PlatformStatus,
  type PostDraft,
  type PostSnapshot,
  type PostTarget,
  type ReplyEntry,
  type SocialPlatform,
  TARGETS,
  type ThreadSegment,
} from "../model.ts";
import "./post.css";
import { buildUpcomingSlots, PostRail, type PostTranslate, type RailTab, type WorkMode } from "./rail.tsx";

export interface PostFace {
  readonly hooks: { readonly studio: Source<PostSnapshot> };
  readonly createDraft: (initialText?: string, scheduledAt?: number) => Promise<string>;
  readonly saveDraft: (draft: PostDraft) => Promise<void>;
  readonly duplicateDraft: (draftId: string) => Promise<string>;
  readonly deleteDraft: (draftId: string) => Promise<void>;
  readonly togglePinDraft: (draftId: string) => Promise<void>;
  readonly setSlotTimes: (times: readonly string[]) => Promise<void>;
  readonly attachFile: (file: File) => Promise<MediaAttachment>;
  readonly publishNow: (draft: PostDraft, cityHost: string) => Promise<{ readonly sentCount: number; readonly errors: readonly string[] }>;
  readonly scheduleAt: (draft: PostDraft, runAt: number, cityHost: string) => Promise<void>;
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
type Perspective = "master" | PostTarget;

function targetLabel(target: PostTarget, t: PostTranslate): string {
  return {
    bsky: "Bluesky",
    farcaster: "Farcaster",
    x: "X",
    ins: "Instagram",
    garden: t("园地"),
  }[target];
}

function strictestLimit(targets: readonly PostTarget[], perspective: Perspective): number {
  if (perspective !== "master") return CHAR_LIMITS[perspective];
  const active = targets.length > 0 ? targets : (["x"] as const);
  return Math.min(...active.map((tg) => CHAR_LIMITS[tg]));
}

function splitAtBoundary(text: string, limit: number): [string, string] {
  if (text.length <= limit) return [text, ""];
  const slice = text.slice(0, limit);
  const cut = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf("。"), slice.lastIndexOf(" "), limit - 24);
  const idx = cut > 40 ? cut + 1 : limit;
  return [text.slice(0, idx).trimEnd(), text.slice(idx).trimStart()];
}

export function PostPage(props: PostPageProps): ReactNode {
  const {
    useStudio,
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
  const appTitle = useApps((apps) => apps.find((a) => a.name === "post")?.title ?? t("发布"));
  const cityName = useCity((c) => c.name || "zuzalu.ink");

  const [collapsed, setCollapsed] = useState(false);
  const [mode, setMode] = useState<WorkMode>("write");
  const [railTab, setRailTab] = useState<RailTab>("drafts");
  const [selectedId, setSelectedId] = useState<string>("");
  const [perspective, setPerspective] = useState<Perspective>("master");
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

  const activeDraft: PostDraft | undefined = snap.drafts.find((d) => d.id === selectedId) ?? snap.drafts[0];
  const activeReply: ReplyEntry | undefined = snap.replies.find((r) => r.uid === activeReplyUid) ?? snap.replies[0];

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

  const removeSegment = (idx: number): void => {
    if (!activeDraft || activeDraft.segments.length <= 1) return;
    const segments = activeDraft.segments.filter((_, i) => i !== idx);
    updateDraft({ segments });
    setFocusedIdx(Math.max(0, idx - 1));
  };

  const toggleTarget = (target: PostTarget): void => {
    if (!activeDraft) return;
    const has = activeDraft.targets.includes(target);
    const targets = has ? activeDraft.targets.filter((x) => x !== target) : [...activeDraft.targets, target];
    updateDraft({ targets });
  };

  const onFilePicked = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeDraft) return;
    try {
      const uploaded = await attachFile(file);
      const seg = activeDraft.segments[uploadSegIdx];
      if (!seg) return;
      updateSegment(uploadSegIdx, { media: [...seg.media, uploaded] });
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handlePublishClick = async (): Promise<void> => {
    if (!activeDraft || busy) return;
    if (!confirmPub) {
      setConfirmPub(true);
      return;
    }
    setBusy(true);
    setConfirmPub(false);
    try {
      const res = await publishNow(activeDraft, cityName);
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
    setBusy(true);
    try {
      await scheduleAt(activeDraft, epochMs, cityName);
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

  const charLimit = activeDraft ? strictestLimit(activeDraft.targets, perspective) : 280;
  const primaryAuthor = snap.platforms.find((p) => p.connected && p.handle)?.handle ?? snap.gardenName ?? "creator";
  const connectedCount = snap.platforms.filter((p) => p.connected && !p.broken).length;
  const openConnect = (pl?: SocialPlatform): void => {
    setConnectTarget(pl ?? snap.platforms.find((x) => !x.connected)?.platform ?? "bsky");
  };
  const calendarDays = buildCalendarGrid(snap.now, snap.slotTimes, snap.drafts);

  return (
    <div className="ps-shell">
      <PostRail
        title={appTitle}
        collapsed={collapsed}
        onCollapse={() => setCollapsed(true)}
        mode={mode}
        onMode={(m) => {
          setMode(m);
          if (m === "reply" && snap.replies.length === 0) void refreshReplies();
        }}
        railTab={railTab}
        onRailTab={setRailTab}
        activeDraftId={activeDraft?.id ?? ""}
        onSelectDraft={(id) => {
          setSelectedId(id);
          setConfirmPub(false);
        }}
        onNewDraft={(at) => {
          void createDraft("", at).then((id) => {
            setSelectedId(id);
            setMode("write");
          });
        }}
        onDuplicateDraft={(id) => {
          void duplicateDraft(id).then((copyId) => {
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
        onTakeDownNote={(key) => void takeDownNote(key)}
        activeReplyUid={activeReply?.uid ?? ""}
        onSelectReply={setActiveReplyUid}
        onRefreshReplies={() => void refreshReplies()}
        loadingReplies={snap.loadingReplies}
        now={snap.now}
        gardenName={snap.gardenName}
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
          <div className="ps-perspectives" role="tablist" aria-label={t("平台视角")}>
            {collapsed ? (
              <button type="button" className="ps-ico-btn" aria-label={t("展开侧栏")} onClick={() => setCollapsed(false)}>
                ◨
              </button>
            ) : null}
            <button
              type="button"
              role="tab"
              aria-selected={perspective === "master"}
              className={`ps-tab${perspective === "master" ? " on" : ""}`}
              onClick={() => setPerspective("master")}
            >
              <span>{t("主稿")}</span>
              <span>{activeDraft?.targets.length ?? 0}</span>
            </button>
            {TARGETS.map((tg) => {
              const included = activeDraft?.targets.includes(tg) ?? false;
              return (
                <button
                  key={tg}
                  type="button"
                  role="tab"
                  aria-selected={perspective === tg}
                  className={`ps-tab${perspective === tg ? " on" : ""}${included ? "" : " off-target"}`}
                  onClick={() => setPerspective(tg)}
                >
                  <span>{targetLabel(tg, t)}</span>
                </button>
              );
            })}
          </div>

          {mode === "write" && activeDraft ? (
            <div className="ps-pub-actions">
              <button
                type="button"
                className="ps-btn-sched"
                disabled={busy}
                onClick={() => {
                  const nextSlot = buildUpcomingSlots(snap.now, snap.slotTimes, snap.drafts, t)[0]?.slots[0];
                  const dt = new Date(nextSlot?.epochMs ?? snap.now + 3_600_000);
                  const pad = (n: number) => String(n).padStart(2, "0");
                  setSchedInput(
                    `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`,
                  );
                  setSchedSheetOpen(true);
                }}
              >
                {t("排期")} →
              </button>
              <button
                type="button"
                className={`ps-btn-pub${confirmPub ? " confirm" : ""}`}
                disabled={busy || activeDraft.targets.length === 0}
                onClick={() => void handlePublishClick()}
              >
                {confirmPub ? t("确认发往 {n} 处", { n: activeDraft.targets.length }) : t("发布")}
              </button>
            </div>
          ) : null}
        </header>

        {mode === "write" && activeDraft ? (
          <>
            <div className="ps-canvas">
              {perspective === "master" && connectedCount === 0 ? (
                <div className="ps-banner">
                  <span>
                    <b>{tSocial("社交平台账号")}</b> · {tSocial("未连接账号")}
                  </span>
                  <button type="button" className="ps-tool-link accent" onClick={() => openConnect("bsky")}>
                    {t("前往连接账号")}
                  </button>
                </div>
              ) : null}

              {perspective !== "master" ? (
                <div className="ps-banner">
                  <span>
                    <b>{targetLabel(perspective, t)}</b> ·{" "}
                    {perspective !== "garden"
                      ? (() => {
                          const plat = snap.platforms.find((p) => p.platform === perspective);
                          return plat?.connected && plat.handle
                            ? `${tSocial("已连接 @{handle}", { handle: plat.handle })} · `
                            : `${tSocial("未连接账号")} · `;
                        })()
                      : ""}
                    {activeDraft.targets.includes(perspective) ? t("已纳入本次同步目标") : t("当前未勾选此目标")}
                  </span>
                  <span className="ps-banner-actions">
                    {perspective !== "garden" ? (
                      <button type="button" className="ps-tool-link accent" onClick={() => openConnect(perspective)}>
                        {(() => {
                          const plat = snap.platforms.find((p) => p.platform === perspective);
                          return plat?.broken ? tSocial("需重连") : plat?.connected ? tSocial("已连接") : tSocial("连接");
                        })()}
                      </button>
                    ) : null}
                    <button type="button" className="ps-tool-link accent" onClick={() => toggleTarget(perspective)}>
                      {activeDraft.targets.includes(perspective) ? t("移出本次发布") : t("加入本次发布")}
                    </button>
                  </span>
                </div>
              ) : null}

              {perspective === "farcaster" ? (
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

              {perspective === "ins" ? (
                <div>
                  <div className="ps-banner">
                    <span>{t("无配图时自动将文字串渲染为 4:5 轮播卡片")}</span>
                    <button type="button" className="ps-tool-link accent" onClick={() => updateDraft({ insDark: !activeDraft.insDark })}>
                      {activeDraft.insDark ? t("切换浅色卡") : t("切换深色卡")}
                    </button>
                  </div>
                  <div className="ps-ig-strip">
                    {activeDraft.segments.map((seg, idx) => (
                      <div key={seg.id} className={`ps-ig-slide${activeDraft.insDark ? " dark" : ""}`}>
                        <div className="ps-ig-handle">
                          <span>@{primaryAuthor}</span>
                        </div>
                        <div className="ps-ig-text">{seg.text || t("在此输入正文…")}</div>
                        <div className="ps-ig-foot">
                          <span>{cityName}</span>
                          <span>
                            {idx + 1} / {activeDraft.segments.length}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="ps-ig-caption">
                    <div className="ps-ig-caption-head">
                      <span>{t("Instagram 正文说明（Caption）")}</span>
                      <span>{(activeDraft.caption || activeDraft.segments.map((s) => s.text).join("\n\n")).length} / 2200</span>
                    </div>
                    <textarea
                      className="ps-t-editor"
                      aria-label={t("Instagram 正文说明（Caption）")}
                      placeholder={t("留空则自动合并连帖各段正文")}
                      value={activeDraft.caption}
                      onChange={(e) => updateDraft({ caption: e.target.value })}
                    />
                  </div>
                </div>
              ) : (
                activeDraft.segments.map((seg, idx) => {
                  const isLast = idx === activeDraft.segments.length - 1;
                  const len = seg.text.length;
                  const over = len > charLimit;
                  return (
                    <div key={seg.id} className={`ps-t-row${isLast ? " last" : ""}`}>
                      <div className="ps-t-gutter">
                        <span className="ps-t-ava" aria-hidden="true">
                          @
                        </span>
                        <span className="ps-t-spine" aria-hidden="true" />
                      </div>
                      <div>
                        <div className="ps-t-head">
                          <b>{primaryAuthor}</b>
                          <span>#{idx + 1}</span>
                        </div>
                        <textarea
                          className="ps-t-editor"
                          aria-label={t("第 {n} 段正文", { n: idx + 1 })}
                          placeholder={idx === 0 ? t("写下第一段，支持多平台同步与拆段…") : t("继续写下一段…")}
                          value={seg.text}
                          onFocus={() => setFocusedIdx(idx)}
                          onChange={(e) => updateSegment(idx, { text: e.target.value })}
                        />
                        {seg.media.length > 0 ? (
                          <div className="ps-media-strip">
                            {seg.media.map((m) => (
                              <MediaThumb
                                key={m.cid}
                                media={m}
                                useFile={useFile}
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
                          <span className={`ps-count${over ? " over" : ""}`}>
                            {len}/{charLimit}
                          </span>
                          {over ? (
                            <button
                              type="button"
                              className="ps-tool-link accent"
                              onClick={() => {
                                const [head, tail] = splitAtBoundary(seg.text, charLimit);
                                updateSegment(idx, { text: head });
                                if (tail) addSegmentAfter(idx, tail);
                              }}
                            >
                              {t("自动拆成两段")}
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
                            {t("配图")}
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
                    </div>
                  );
                })
              )}
            </div>

            <div className="ps-ai-bar">
              <button type="button" className="ps-ai-btn" disabled={!snap.aiAvailable || busy} onClick={() => void handleAi("polish")}>
                ✦ {t("润色")}
              </button>
              <button type="button" className="ps-ai-btn" disabled={!snap.aiAvailable || busy} onClick={() => void handleAi("continue")}>
                ＋ {t("续写一段")}
              </button>
            </div>
          </>
        ) : mode === "plan" ? (
          <div className="ps-cal-wrap">
            <div className="ps-cal-head">
              <span className="ps-cal-title">{t("双周排期日历")}</span>
              <button
                type="button"
                className="ps-tool-link accent"
                onClick={() => {
                  setSlotsText(snap.slotTimes.join(", "));
                  setSlotsSheetOpen(true);
                }}
              >
                {t("编辑时间表")}
              </button>
            </div>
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
                        key={s.time}
                        type="button"
                        className="ps-cal-booked"
                        onClick={() => {
                          setSelectedId(s.booked?.id ?? "");
                          setMode("write");
                        }}
                      >
                        <b>{s.time}</b> · {(s.booked.segments[0]?.text ?? "").slice(0, 18)}
                      </button>
                    ) : (
                      <button key={s.time} type="button" className="ps-cal-slot" onClick={() => void handleScheduleAt(s.epochMs)}>
                        {s.time}
                      </button>
                    ),
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="ps-canvas">
            {activeReply ? (
              <>
                <div className="ps-reply-card">
                  <div className="ps-reply-meta">
                    <b>{activeReply.authorName}</b>
                    <span>{activeReply.authorHandle}</span>
                    <span>· {targetLabel(activeReply.platform, t)}</span>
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
            ) : (
              <div className="ps-banner">
                <span>{t("连接平台账号后，这里聚合各平台的评论与提及")}</span>
                <button type="button" className="ps-tool-link accent" onClick={() => openConnect("bsky")}>
                  {t("前往连接账号")}
                </button>
              </div>
            )}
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

const CONNECT_PLATFORMS: readonly SocialPlatform[] = ["bsky", "farcaster", "x", "ins"];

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
  const [confirmOut, setConfirmOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const formId = useId();

  if (!target || !current) return null;

  const title = targetLabel(target, t);
  const isOAuth = current.authKind === "oauth";
  const desc =
    target === "bsky"
      ? tSocial("填写 Bluesky 句柄与应用专用密码（在 bsky.app 设置中生成），凭据仅由主机加密保管。")
      : target === "farcaster"
        ? tSocial("填写 Farcaster 用户名与已授权的 Signer 密钥或 UUID。")
        : target === "ins"
          ? tSocial("支持 Instagram Creator / Business 专业号跳转授权，或直接填入长期访问令牌。")
          : tSocial("支持 X OAuth 2.0 跳转授权，或填入个人访问令牌。");
  const secretLabel =
    target === "bsky" ? tSocial("应用专用密码") : target === "farcaster" ? tSocial("Signer 密钥或 UUID") : tSocial("访问令牌");

  const startOAuth = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await startPlatformAuth(target);
      if (res.url) {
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
        ...(handle.trim() ? { handle: handle.trim() } : {}),
        secret: secret.trim(),
        ...(target === "bsky" && extra.trim() ? { pds: extra.trim() } : {}),
        ...(target === "farcaster" && extra.trim() ? { fid: extra.trim() } : {}),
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
      title={tSocial("社交平台账号")}
      description={desc}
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
            {isOAuth ? (
              <Button variant="secondary" disabled={busy} onClick={() => void startOAuth()}>
                {tSocial("跳转授权")}
              </Button>
            ) : null}
            <Button variant="primary" type="submit" form={formId} disabled={busy || !secret.trim()}>
              {tSocial("保存连接")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="ps-conn-tabs" role="tablist" aria-label={tSocial("社交平台账号")}>
        {CONNECT_PLATFORMS.map((pl) => {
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

      <form id={formId} className="ps-conn-fields" onSubmit={(e) => void submit(e)}>
        <Input
          label={tSocial("账号名（Handle）")}
          placeholder={target === "bsky" ? "alice.bsky.social" : "alice"}
          autoComplete="off"
          value={handle}
          onChange={(e) => {
            setHandle(e.target.value);
            if (err) setErr("");
          }}
        />
        <Input
          label={secretLabel}
          type="password"
          autoComplete="off"
          placeholder={tSocial("粘贴密码或令牌")}
          value={secret}
          onChange={(e) => {
            setSecret(e.target.value);
            if (err) setErr("");
          }}
        />
        {target === "bsky" ? (
          <Input
            label={tSocial("PDS 地址（可选）")}
            placeholder="https://bsky.social"
            autoComplete="off"
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
          />
        ) : target === "farcaster" ? (
          <Input
            label={tSocial("FID（可选）")}
            placeholder="12345"
            autoComplete="off"
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
          />
        ) : null}
      </form>
    </Sheet>
  );
}

function MediaThumb({
  media,
  useFile,
  removeLabel,
  onRemove,
}: {
  readonly media: MediaAttachment;
  readonly useFile: PostPageProps["useFile"];
  readonly removeLabel: string;
  readonly onRemove: () => void;
}) {
  const src = useFile(media.cid, media.mime);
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

function buildCalendarGrid(now: number, slotTimes: readonly string[], drafts: readonly PostDraft[]): readonly CalendarCell[] {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const shortDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const cells: CalendarCell[] = [];

  for (let i = 0; i < 14; i++) {
    const d = new Date(start.getTime() + i * 86_400_000);
    const slots = slotTimes.map((time) => {
      const [hh = "12", mm = "00"] = time.split(":");
      const dt = new Date(d.getTime());
      dt.setHours(Number(hh), Number(mm), 0, 0);
      const epochMs = dt.getTime();
      const booked = drafts.find((dr) => dr.scheduledAt !== undefined && Math.abs(dr.scheduledAt - epochMs) < 15 * 60_000);
      return { time, epochMs, ...(booked ? { booked } : {}) };
    });
    cells.push({
      key: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`,
      dayNumber: `${d.getDate()}`,
      weekday: shortDays[d.getDay()] ?? "",
      isToday: i === 0,
      slots,
    });
  }
  return cells;
}
