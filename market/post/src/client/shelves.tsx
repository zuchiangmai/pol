import { ExternalLink, MessageCircle } from "lucide-react";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import { type ExternalReceipt, type PostDraft, type PublishedNote, type ReplyEntry, replyWaiting, type SocialPlatform } from "../model.ts";
import type { PostTranslate } from "./loupe.tsx";
import "./shelves.css";

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  ...PLATFORM_NAMES,
  substack: "Substack",
  medium: "Medium",
  linkedin: "LinkedIn",
  reddit: "Reddit",
};

function channelDisplayName(platform: string): string {
  return CHANNEL_NAMES[platform] ?? (platform ? platform.charAt(0).toUpperCase() + platform.slice(1) : platform);
}

function normalizePostUrl(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin.toLowerCase()}${path}`;
  } catch {
    return trimmed
      .replace(/[#?].*$/, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  }
}

interface ReplyPostThread {
  readonly id: string;
  readonly title: string;
  readonly at: number;
  readonly receipts: readonly ExternalReceipt[];
  readonly comments: readonly ReplyEntry[];
  readonly unreadCount: number;
  readonly latestCommentAt: number;
}

function receiptMatchesReply(receipt: ExternalReceipt, reply: ReplyEntry): boolean {
  if (receipt.platform !== reply.platform) return false;
  if (receipt.id && reply.postId && receipt.id === reply.postId) return true;
  const recUrl = normalizePostUrl(receipt.url);
  if (recUrl && reply.url && normalizePostUrl(reply.url) === recUrl) return true;
  if (reply.postId && receipt.url && receipt.url.includes(reply.postId)) return true;
  return false;
}

function formatStamp(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getMonth() + 1}/${dt.getDate()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function toLocalDatetimeValue(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

interface ScheduleQueueProps {
  readonly now: number;
  readonly slotTimes: readonly string[];
  readonly drafts: readonly PostDraft[];
  readonly closed: boolean;
  readonly t: PostTranslate;
  readonly onOpenDraft: (draftId: string) => void;
  readonly onReschedule: (draft: PostDraft, runAt: number) => Promise<void>;
  readonly onWithdraw: (draftId: string) => Promise<void>;
  readonly onResumePartial: (draft: PostDraft) => void;
  readonly onSaveSlotTimes: (times: readonly string[]) => Promise<void>;
}

export function ScheduleQueue(props: ScheduleQueueProps): ReactNode {
  const { now, slotTimes, drafts, closed, t, onOpenDraft, onReschedule, onWithdraw, onResumePartial, onSaveSlotTimes } = props;
  const [editingSlots, setEditingSlots] = useState(false);
  const [slotsInput, setSlotsInput] = useState(slotTimes.join(", "));
  const [reschedDraftId, setReschedDraftId] = useState("");
  const [reschedInput, setReschedInput] = useState("");

  const queueDrafts = useMemo(
    () =>
      drafts
        .filter((d) => {
          const hasOutcome = (d.outcomes ?? []).some((o) => o.state === "partial" || o.state === "failed" || o.state === "undelivered");
          return d.scheduledAt !== undefined || hasOutcome;
        })
        .sort((a, b) => (a.scheduledAt ?? a.updatedAt) - (b.scheduledAt ?? b.updatedAt)),
    [drafts],
  );

  const handleSaveSlots = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const list = slotsInput
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await onSaveSlotTimes(list);
    setEditingSlots(false);
  };

  return (
    <section className="ps-shelf-panel" aria-label={t("Schedule")}>
      <div className="ps-shelf-panel-head">
        <h2>{t("Schedule")}</h2>
        <button
          type="button"
          className="ps-shelf-btn"
          onClick={() => {
            setSlotsInput(slotTimes.join(", "));
            setEditingSlots((v) => !v);
          }}
        >
          {t("Slot Times")} ({slotTimes.join(" · ")})
        </button>
      </div>

      {editingSlots ? (
        <form className="ps-shelf-slots-form" onSubmit={(e) => void handleSaveSlots(e)}>
          <input
            type="text"
            className="ps-shelf-input"
            value={slotsInput}
            onChange={(e) => setSlotsInput(e.target.value)}
            placeholder="12:00, 17:30, 21:00"
          />
          <button type="submit" className="ps-shelf-btn is-primary">
            {t("Save")}
          </button>
        </form>
      ) : null}

      {queueDrafts.length === 0 ? (
        <p className="ps-shelf-empty">{t("No scheduled posts yet.")}</p>
      ) : (
        <div className="ps-shelf-queue">
          {queueDrafts.map((d) => {
            const alertOutcome = d.outcomes?.find((o) => o.state === "partial" || o.state === "failed" || o.state === "undelivered");
            const summary = (d.format === "article" ? d.title || d.lead : d.title || d.segments[0]?.text) || t("Untitled Draft");
            const targetLabels = d.targets.map((tg) => PLATFORM_NAMES[tg.platform]).join(" · ");
            const isEditing = reschedDraftId === d.id;
            const stateLabel = alertOutcome
              ? alertOutcome.state === "partial"
                ? t("Interrupted thread ({sent}/{total} sent)", {
                    sent: alertOutcome.sent ?? 0,
                    total: alertOutcome.total ?? d.segments.length,
                  })
                : t("Delivery paused")
              : t("Scheduled");

            return (
              <div key={d.id} className={alertOutcome ? "ps-shelf-queue-row is-alert" : "ps-shelf-queue-row"}>
                <span className="ps-shelf-queue-time">{d.scheduledAt !== undefined ? formatStamp(d.scheduledAt) : "—"}</span>
                <div className="ps-shelf-queue-meta">
                  <button type="button" className="ps-shelf-queue-title" onClick={() => onOpenDraft(d.id)}>
                    {summary.slice(0, 80)}
                  </button>
                  <div className="ps-shelf-queue-sub">
                    <span className={alertOutcome ? "ps-shelf-state is-alert" : "ps-shelf-state is-ok"}>{stateLabel}</span>
                    {targetLabels ? <span>{targetLabels}</span> : null}
                    {alertOutcome?.error ? <span>{alertOutcome.error}</span> : null}
                  </div>
                </div>
                <div className="ps-shelf-actions">
                  {alertOutcome && !closed ? (
                    <button type="button" className="ps-shelf-btn is-primary" onClick={() => onResumePartial(d)}>
                      {t("Resume")}
                    </button>
                  ) : null}
                  {!closed && d.scheduledAt !== undefined ? (
                    <>
                      <button
                        type="button"
                        className="ps-shelf-btn"
                        onClick={() => {
                          if (isEditing) {
                            setReschedDraftId("");
                            return;
                          }
                          setReschedDraftId(d.id);
                          setReschedInput(toLocalDatetimeValue(d.scheduledAt ?? now + 3_600_000));
                        }}
                      >
                        {t("Reschedule")}
                      </button>
                      <button type="button" className="ps-shelf-btn is-danger" onClick={() => void onWithdraw(d.id)}>
                        {t("Withdraw")}
                      </button>
                    </>
                  ) : null}
                </div>
                {isEditing ? (
                  <form
                    className="ps-shelf-reschedule"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const parsed = Date.parse(reschedInput);
                      if (!Number.isFinite(parsed)) return;
                      void onReschedule(d, parsed).then(() => setReschedDraftId(""));
                    }}
                  >
                    <input
                      type="datetime-local"
                      className="ps-shelf-input"
                      value={reschedInput}
                      onChange={(e) => setReschedInput(e.target.value)}
                    />
                    <button type="button" className="ps-shelf-btn" onClick={() => setReschedDraftId("")}>
                      {t("Cancel")}
                    </button>
                    <button type="submit" className="ps-shelf-btn is-primary">
                      {t("Save")}
                    </button>
                  </form>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

interface RepliesShelfProps {
  readonly replies: readonly ReplyEntry[];
  readonly posted: readonly PublishedNote[];
  readonly activeReplyUid: string;
  readonly replyErrors?: Readonly<Record<string, string>>;
  readonly aiAvailable?: boolean;
  readonly t: PostTranslate;
  readonly onSelectReply: (uid: string) => void;
  readonly onSendReply: (entry: ReplyEntry, text: string) => Promise<void>;
  readonly onDraftReply?: (commentText: string) => Promise<string>;
}

export function RepliesShelf(props: RepliesShelfProps): ReactNode {
  const { replies, posted, activeReplyUid, replyErrors, aiAvailable = false, t, onSelectReply, onSendReply, onDraftReply } = props;
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [withCommentsOnly, setWithCommentsOnly] = useState(false);
  const [selectedThreadId, setSelectedThreadId] = useState("");
  const [replyingUid, setReplyingUid] = useState("");
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [draftingReply, setDraftingReply] = useState(false);
  const errorEntries = useMemo(() => Object.entries(replyErrors ?? {}), [replyErrors]);

  const allThreads = useMemo((): readonly ReplyPostThread[] => {
    const matchedReplyUids = new Set<string>();
    const threads: ReplyPostThread[] = posted.map((note) => {
      const comments = replies.filter((r) => note.receipts.some((rec) => receiptMatchesReply(rec, r))).sort((a, b) => b.at - a.at);
      for (const c of comments) matchedReplyUids.add(c.uid);
      const text = (note.text || note.segments.join(" ")).trim() || t("Untitled Post");
      return {
        id: `note:${note.by}:${note.key}`,
        title: text,
        at: note.at,
        receipts: note.receipts,
        comments,
        unreadCount: comments.filter(replyWaiting).length,
        latestCommentAt: comments[0]?.at ?? 0,
      };
    });
    const unmatchedByPost = new Map<string, ReplyEntry[]>();
    for (const r of replies) {
      if (matchedReplyUids.has(r.uid)) continue;
      const key = `${r.platform}:${r.postId}`;
      const list = unmatchedByPost.get(key);
      if (list) list.push(r);
      else unmatchedByPost.set(key, [r]);
    }
    for (const [key, list] of unmatchedByPost) {
      const sorted = [...list].sort((a, b) => b.at - a.at);
      const head = sorted[0]!;
      threads.push({
        id: `post:${key}`,
        title: `${channelDisplayName(head.platform)} · #${head.postId.slice(0, 24)}`,
        at: head.at,
        receipts: [{ platform: head.platform, id: head.postId, url: head.url ?? "" }],
        comments: sorted,
        unreadCount: sorted.filter(replyWaiting).length,
        latestCommentAt: head.at,
      });
    }
    return threads.sort((a, b) => {
      const unreadDiff = (b.unreadCount > 0 ? 1 : 0) - (a.unreadCount > 0 ? 1 : 0);
      if (unreadDiff !== 0) return unreadDiff;
      if (b.latestCommentAt !== a.latestCommentAt) return b.latestCommentAt - a.latestCommentAt;
      return b.at - a.at;
    });
  }, [posted, replies, t]);

  const availablePlatforms = useMemo(() => {
    const seen = new Set<string>();
    for (const th of allThreads) {
      for (const rec of th.receipts) seen.add(rec.platform);
      for (const c of th.comments) seen.add(c.platform);
    }
    return [...seen];
  }, [allThreads]);

  const visibleThreads = useMemo(() => {
    const out: ReplyPostThread[] = [];
    for (const th of allThreads) {
      const hasPlatform =
        platformFilter === "all" ||
        th.receipts.some((rec) => rec.platform === platformFilter) ||
        th.comments.some((c) => c.platform === platformFilter);
      if (!hasPlatform) continue;
      const comments = platformFilter === "all" ? th.comments : th.comments.filter((c) => c.platform === platformFilter);
      if (withCommentsOnly && comments.length === 0) continue;
      out.push({
        ...th,
        comments,
        unreadCount: comments.filter(replyWaiting).length,
      });
    }
    return out;
  }, [allThreads, platformFilter, withCommentsOnly]);

  const selectedThread = useMemo(() => {
    if (selectedThreadId) {
      const chosen = visibleThreads.find((th) => th.id === selectedThreadId);
      if (chosen) return chosen;
    }
    if (activeReplyUid) {
      const byReply = visibleThreads.find((th) => th.comments.some((c) => c.uid === activeReplyUid));
      if (byReply) return byReply;
    }
    return visibleThreads[0];
  }, [activeReplyUid, selectedThreadId, visibleThreads]);

  const handleSubmit = async (e: FormEvent, target: ReplyEntry): Promise<void> => {
    e.preventDefault();
    if (!replyText.trim() || sending) return;
    setSending(true);
    try {
      await onSendReply(target, replyText.trim());
      setReplyText("");
      setReplyingUid("");
    } finally {
      setSending(false);
    }
  };

  if (allThreads.length === 0) {
    return (
      <section className="ps-replies-empty-wrap" aria-label={t("Replies")}>
        {errorEntries.length > 0 ? (
          <div className="ps-shelf-reply-errors">
            {errorEntries.map(([label, msg]) => (
              <span key={label}>
                <strong>{label}:</strong> {msg}
              </span>
            ))}
          </div>
        ) : null}
        <p className="ps-shelf-empty">{t("No published posts yet.")}</p>
      </section>
    );
  }

  return (
    <section className="ps-replies-wrap" aria-label={t("Replies")}>
      <div className="ps-replies-filter-bar">
        <div className="ps-shelf-reply-pills">
          <button
            type="button"
            className="ps-shelf-reply-pill"
            aria-pressed={platformFilter === "all"}
            onClick={() => setPlatformFilter("all")}
          >
            {t("All")} ({allThreads.length})
          </button>
          {availablePlatforms.map((pl) => (
            <button
              key={pl}
              type="button"
              className="ps-shelf-reply-pill"
              aria-pressed={platformFilter === pl}
              onClick={() => setPlatformFilter(pl)}
            >
              {channelDisplayName(pl)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ps-shelf-reply-pill"
          aria-pressed={withCommentsOnly}
          onClick={() => setWithCommentsOnly((v) => !v)}
        >
          {t("With comments")}
        </button>
      </div>

      {errorEntries.length > 0 ? (
        <div className="ps-shelf-reply-errors">
          {errorEntries.map(([label, msg]) => (
            <span key={label}>
              <strong>{label}:</strong> {msg}
            </span>
          ))}
        </div>
      ) : null}

      <div className="ps-replies-grid">
        <div className="ps-replies-posts">
          {visibleThreads.length === 0 ? (
            <p className="ps-shelf-empty ps-replies-pad">{t("No comments yet.")}</p>
          ) : (
            visibleThreads.map((thread) => {
              const platforms = [...new Set(thread.receipts.map((rec) => rec.platform))];
              return (
                <button
                  key={thread.id}
                  type="button"
                  className="ps-replies-post-row"
                  aria-pressed={selectedThread?.id === thread.id}
                  onClick={() => {
                    setSelectedThreadId(thread.id);
                    setReplyingUid("");
                    setReplyText("");
                  }}
                >
                  <span className="ps-replies-post-title">{thread.title}</span>
                  <span className="ps-replies-post-meta">
                    <time>{formatStamp(thread.at)}</time>
                    {platforms.map((pl) => (
                      <span key={pl} className="ps-replies-plat-tag">
                        {channelDisplayName(pl)}
                      </span>
                    ))}
                    <span className={thread.unreadCount > 0 ? "ps-replies-count has-unread" : "ps-replies-count"}>
                      <MessageCircle size={12} aria-hidden="true" />
                      <span>{thread.comments.length}</span>
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="ps-replies-detail">
          {selectedThread ? (
            <>
              <div className="ps-replies-origin">
                <p className="ps-replies-origin-text">{selectedThread.title}</p>
                <div className="ps-replies-origin-meta">
                  <time>{formatStamp(selectedThread.at)}</time>
                  <div className="ps-replies-origin-links">
                    {selectedThread.receipts.map((rec) => {
                      const label = rec.handle
                        ? `${channelDisplayName(rec.platform)} @${rec.handle.replace(/^@/, "")}`
                        : channelDisplayName(rec.platform);
                      return rec.url ? (
                        <a
                          key={`${rec.platform}:${rec.id}:${rec.url}`}
                          href={rec.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ps-replies-ext-link"
                        >
                          <span>{label}</span>
                          <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      ) : (
                        <span key={`${rec.platform}:${rec.id}`} className="ps-replies-plat-tag">
                          {label}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="ps-replies-comments">
                <div className="ps-replies-comments-head">
                  <h2>
                    {t("Comments")}
                    {selectedThread.comments.length > 0 ? ` (${selectedThread.comments.length})` : ""}
                  </h2>
                </div>
                {selectedThread.comments.length === 0 ? (
                  <p className="ps-shelf-empty ps-replies-pad">{t("No comments yet.")}</p>
                ) : (
                  selectedThread.comments.map((comment) => {
                    const isReplying = replyingUid === comment.uid;
                    const isUnread = replyWaiting(comment);
                    return (
                      <article
                        key={comment.uid}
                        className={isUnread ? "ps-replies-comment is-unread" : "ps-replies-comment"}
                        data-reply-uid={comment.uid}
                      >
                        <button
                          type="button"
                          className="ps-replies-comment-body"
                          aria-expanded={isReplying}
                          onClick={() => {
                            onSelectReply(comment.uid);
                            setReplyingUid(isReplying ? "" : comment.uid);
                            setReplyText("");
                          }}
                        >
                          <span className="ps-shelf-reply-meta">
                            <strong>{comment.authorName}</strong>
                            <span>{comment.authorHandle}</span>
                            <span className="ps-replies-plat-tag">{channelDisplayName(comment.platform)}</span>
                            <time>{formatStamp(comment.at)}</time>
                          </span>
                          <span className="ps-shelf-reply-text">{comment.text}</span>
                          {comment.repliedText ? (
                            <span className="ps-shelf-reply-done">
                              {t("Sent Reply")}: {comment.repliedText}
                            </span>
                          ) : null}
                        </button>
                        <div className="ps-replies-comment-actions">
                          <button
                            type="button"
                            className="ps-shelf-btn"
                            onClick={() => {
                              onSelectReply(comment.uid);
                              setReplyingUid(isReplying ? "" : comment.uid);
                              setReplyText("");
                            }}
                          >
                            {t("Reply")}
                          </button>
                          {comment.url ? (
                            <a href={comment.url} target="_blank" rel="noopener noreferrer" className="ps-replies-ext-link">
                              <span>{t("Open on {platform}", { platform: channelDisplayName(comment.platform) })}</span>
                              <ExternalLink size={12} aria-hidden="true" />
                            </a>
                          ) : null}
                        </div>
                        {isReplying ? (
                          <form className="ps-replies-inline-form" onSubmit={(e) => void handleSubmit(e, comment)}>
                            <textarea
                              className="ps-shelf-reply-textarea"
                              value={replyText}
                              onChange={(e) => setReplyText(e.target.value)}
                              placeholder={t("Write a reply…")}
                            />
                            <div className="ps-shelf-reply-foot">
                              {aiAvailable && onDraftReply ? (
                                <button
                                  type="button"
                                  className="ps-shelf-btn"
                                  disabled={draftingReply || sending}
                                  onClick={() => {
                                    setDraftingReply(true);
                                    void onDraftReply(comment.text)
                                      .then((drafted) => {
                                        if (drafted.trim()) setReplyText(drafted.trim());
                                      })
                                      .finally(() => setDraftingReply(false));
                                  }}
                                >
                                  {draftingReply ? t("Polishing…") : t("Draft Reply")}
                                </button>
                              ) : (
                                <span />
                              )}
                              <div className="ps-shelf-actions">
                                <button
                                  type="button"
                                  className="ps-shelf-btn"
                                  onClick={() => {
                                    setReplyingUid("");
                                    setReplyText("");
                                  }}
                                >
                                  {t("Cancel")}
                                </button>
                                <button type="submit" className="ps-shelf-btn is-primary" disabled={sending || !replyText.trim()}>
                                  {sending ? t("Sending…") : t("Send")}
                                </button>
                              </div>
                            </div>
                          </form>
                        ) : null}
                      </article>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <p className="ps-shelf-empty ps-replies-pad">{t("No comments yet.")}</p>
          )}
        </div>
      </div>
    </section>
  );
}
