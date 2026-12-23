import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import type { PostDraft, PublishedNote, ReplyEntry, SocialPlatform } from "../model.ts";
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
  readonly loading: boolean;
  readonly activeReplyUid: string;
  readonly replyErrors?: Readonly<Record<string, string>>;
  readonly aiAvailable?: boolean;
  readonly t: PostTranslate;
  readonly onSelectReply: (uid: string) => void;
  readonly onRefresh: () => void;
  readonly onSendReply: (entry: ReplyEntry, text: string) => Promise<void>;
  readonly onDraftReply?: (commentText: string) => Promise<string>;
}

export function RepliesShelf(props: RepliesShelfProps): ReactNode {
  const {
    replies,
    posted,
    loading,
    activeReplyUid,
    replyErrors,
    aiAvailable = false,
    t,
    onSelectReply,
    onRefresh,
    onSendReply,
    onDraftReply,
  } = props;
  const [platformFilter, setPlatformFilter] = useState<"all" | SocialPlatform>("all");
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [draftingReply, setDraftingReply] = useState(false);
  const errorEntries = useMemo(() => Object.entries(replyErrors ?? {}), [replyErrors]);

  const visibleReplies = useMemo(
    () => (platformFilter === "all" ? replies : replies.filter((r) => r.platform === platformFilter)),
    [platformFilter, replies],
  );

  const selected = useMemo(
    () => visibleReplies.find((r) => r.uid === activeReplyUid) ?? visibleReplies[0],
    [activeReplyUid, visibleReplies],
  );

  const matchedOriginalNote = useMemo(() => {
    if (!selected) return undefined;
    return posted.find((n) =>
      n.receipts.some((rec) => rec.platform === selected.platform && (rec.id === selected.postId || rec.url.includes(selected.postId))),
    );
  }, [posted, selected]);

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!selected || !replyText.trim() || sending) return;
    setSending(true);
    try {
      await onSendReply(selected, replyText.trim());
      setReplyText("");
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="ps-shelf-replies" aria-label={t("Replies")}>
      <div className="ps-shelf-reply-list">
        <div className="ps-shelf-reply-bar">
          <div className="ps-shelf-reply-pills">
            <button
              type="button"
              className="ps-shelf-reply-pill"
              aria-pressed={platformFilter === "all"}
              onClick={() => setPlatformFilter("all")}
            >
              {t("All")} ({replies.length})
            </button>
            {(["x", "bsky", "threads", "farcaster", "ins", "fb"] as const).map((pl) => {
              const cnt = replies.filter((r) => r.platform === pl).length;
              if (cnt === 0) return null;
              return (
                <button
                  key={pl}
                  type="button"
                  className="ps-shelf-reply-pill"
                  aria-pressed={platformFilter === pl}
                  onClick={() => setPlatformFilter(pl)}
                >
                  {PLATFORM_NAMES[pl]}
                </button>
              );
            })}
          </div>
          <button type="button" className="ps-shelf-btn" disabled={loading} onClick={onRefresh}>
            {loading ? t("Syncing…") : t("Refresh")}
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

        {visibleReplies.length === 0 ? (
          <p className="ps-shelf-empty">{t("No comments yet.")}</p>
        ) : (
          visibleReplies.map((r) => (
            <button
              key={r.uid}
              type="button"
              className="ps-shelf-reply-item"
              aria-pressed={selected?.uid === r.uid}
              onClick={() => onSelectReply(r.uid)}
            >
              <div className="ps-shelf-reply-meta">
                <span className="ps-shelf-state">{PLATFORM_NAMES[r.platform]}</span>
                <strong>{r.authorName}</strong>
                <span>{r.authorHandle}</span>
                <time>{formatStamp(r.at)}</time>
              </div>
              <div className="ps-shelf-reply-text">{r.text}</div>
              {r.repliedText ? <div className="ps-shelf-reply-done">✓ {r.repliedText.slice(0, 72)}</div> : null}
            </button>
          ))
        )}
      </div>

      <div className="ps-shelf-reply-detail">
        {selected ? (
          <>
            <div className="ps-shelf-reply-origin">
              <strong>{t("Original Post")}</strong>
              <span>
                {matchedOriginalNote
                  ? matchedOriginalNote.segments.join(" ").slice(0, 220)
                  : `${PLATFORM_NAMES[selected.platform]} · #${selected.postId.slice(0, 24)}`}
              </span>
              {selected.url ? (
                <a href={selected.url} target="_blank" rel="noopener noreferrer">
                  {t("Open on {platform}", { platform: PLATFORM_NAMES[selected.platform] })} ↗
                </a>
              ) : null}
            </div>

            <div className="ps-shelf-reply-meta">
              <strong>{selected.authorName}</strong>
              <span>{selected.authorHandle}</span>
              <time>{formatStamp(selected.at)}</time>
            </div>
            <div className="ps-shelf-reply-text">{selected.text}</div>

            {selected.repliedText ? (
              <div className="ps-shelf-reply-origin">
                <strong>{t("Sent Reply")}</strong>
                <span>{selected.repliedText}</span>
              </div>
            ) : null}

            <form onSubmit={(e) => void handleSubmit(e)}>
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
                      void onDraftReply(selected.text)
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
                <button type="submit" className="ps-shelf-btn is-primary" disabled={sending || !replyText.trim()}>
                  {sending ? t("Sending…") : t("Reply")}
                </button>
              </div>
            </form>
          </>
        ) : (
          <p className="ps-shelf-empty">{t("Select a comment to reply.")}</p>
        )}
      </div>
    </section>
  );
}
