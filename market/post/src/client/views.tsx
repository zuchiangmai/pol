import { type CreatorCredits, normalizeLegacyCompilerRole, personSlug, resolvedCreators } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import { CreatorEditor, type CreatorEditorProps } from "@pol/ui-kit/creator-editor";
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { EntityView, PostScope } from "../entities.ts";
import type {
  AccountOwner,
  ConnectPlatformInput,
  PlatformStatus,
  PostDraft,
  PostSnapshot,
  PublishedNote,
  ReplyEntry,
  SetAccountGrantInput,
  SocialAccount,
  SocialGrantEntry,
  SocialGrantRole,
  SocialPlatform,
} from "../model.ts";
import { creditsOf } from "../model.ts";
import type { PostTranslate } from "./loupe.tsx";

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

const EXTENDED_CHANNEL_NAMES: Readonly<Record<string, string>> = {
  ...PLATFORM_NAMES,
  "x-article": "X Articles",
  substack: "Substack",
  "substack-note": "Substack Notes",
  medium: "Medium",
  linkedin: "LinkedIn",
  "linkedin-article": "LinkedIn Article",
  instagram: "Instagram",
  reddit: "Reddit",
  youtube: "YouTube",
};

function receiptChannelLabel(platform: string): string {
  return EXTENDED_CHANNEL_NAMES[platform] ?? platform;
}

function formatStamp(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getMonth() + 1}/${dt.getDate()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function dayStartLocal(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function slotTimestamp(dayMs: number, hhmm: string): number {
  const [h = "12", m = "00"] = hhmm.split(":");
  const d = new Date(dayMs);
  d.setHours(Number.parseInt(h, 10) || 12, Number.parseInt(m, 10) || 0, 0, 0);
  return d.getTime();
}

interface ScheduleModuleProps {
  readonly now: number;
  readonly slotTimes: readonly string[];
  readonly drafts: readonly PostDraft[];
  readonly activeDraft: PostDraft | undefined;
  readonly closed?: boolean;
  readonly t: PostTranslate;
  readonly onOpenDraft: (draftId: string) => void;
  readonly onResumePartial: (draft: PostDraft) => void;
  readonly onQueueActiveAt: (runAt: number) => void;
  readonly onWithdraw: (draftId: string) => void;
  readonly onSaveSlotTimes: (times: readonly string[]) => Promise<void>;
}

export function ScheduleModule(props: ScheduleModuleProps): ReactNode {
  const {
    now,
    slotTimes,
    drafts,
    activeDraft,
    closed = false,
    t,
    onOpenDraft,
    onResumePartial,
    onQueueActiveAt,
    onWithdraw,
    onSaveSlotTimes,
  } = props;
  const baseDay = useMemo(() => dayStartLocal(now), [now]);
  const [selectedDayOffset, setSelectedDayOffset] = useState(0);
  const [editingSlots, setEditingSlots] = useState(false);
  const [slotsInput, setSlotsInput] = useState(slotTimes.join(", "));

  const days = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const start = baseDay + i * 86_400_000;
        const end = start + 86_400_000;
        const count = drafts.filter((d) => d.scheduledAt !== undefined && d.scheduledAt >= start && d.scheduledAt < end).length;
        return { offset: i, start, end, count };
      }),
    [baseDay, drafts],
  );

  const selectedDay = days[selectedDayOffset] ?? days[0]!;
  const partialDrafts = useMemo(
    () => drafts.filter((d) => (d.outcomes ?? []).some((o) => o.state === "partial" || o.state === "failed" || o.state === "undelivered")),
    [drafts],
  );

  const dayScheduled = useMemo(
    () =>
      drafts
        .filter((d) => d.scheduledAt !== undefined && d.scheduledAt >= selectedDay.start && d.scheduledAt < selectedDay.end)
        .sort((a, b) => (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0)),
    [drafts, selectedDay.end, selectedDay.start],
  );

  const usedTimes = new Set(
    dayScheduled.map((d) => {
      const dt = new Date(d.scheduledAt ?? 0);
      return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
    }),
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
    <div className="ps-module-page">
      <div className="ps-module-head">
        <div>
          <h2 style={{ margin: 0, fontSize: 19 }}>{t("Schedule")}</h2>
        </div>
        <button
          type="button"
          className="ps-ghost-btn"
          onClick={() => {
            setSlotsInput(slotTimes.join(", "));
            setEditingSlots((v) => !v);
          }}
        >
          {t("Slot Times")} ({slotTimes.join(" · ")})
        </button>
      </div>

      {editingSlots ? (
        <form onSubmit={(e) => void handleSaveSlots(e)} className="ps-sent-card" style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <input
            type="text"
            className="ps-filter-select"
            value={slotsInput}
            onChange={(e) => setSlotsInput(e.target.value)}
            placeholder="12:00, 17:30, 21:00"
          />
          <button type="submit" className="ps-primary-cta">
            {t("Save")}
          </button>
        </form>
      ) : null}

      {partialDrafts.map((pd) => {
        const partial = pd.outcomes?.find((o) => o.state === "partial") ?? pd.outcomes?.[0];
        return (
          <div key={pd.id} className="ps-recovery-card">
            <div>
              <strong>
                {partial?.state === "partial"
                  ? t("Interrupted thread ({sent}/{total} sent)", { sent: partial.sent ?? 0, total: partial.total ?? pd.segments.length })
                  : t("Delivery paused")}
              </strong>
              <div style={{ fontSize: 12.5, marginTop: 2 }}>
                {(pd.title ?? pd.segments[0]?.text ?? "").slice(0, 80)}
                {partial?.error ? ` — ${partial.error}` : ""}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="ps-ghost-btn clay" onClick={() => onOpenDraft(pd.id)}>
                {t("Inspect")}
              </button>
              {!closed ? (
                <button type="button" className="ps-primary-cta" onClick={() => onResumePartial(pd)}>
                  {t("Resume")} →
                </button>
              ) : null}
            </div>
          </div>
        );
      })}

      <div className="ps-week-strip">
        {days.map((d) => {
          const dt = new Date(d.start);
          const label = d.offset === 0 ? t("Today") : d.offset === 1 ? t("Tomorrow") : `${dt.getMonth() + 1}/${dt.getDate()}`;
          return (
            <button
              key={d.start}
              type="button"
              className={`ps-day-pill${d.offset === selectedDayOffset ? " on" : ""}`}
              onClick={() => setSelectedDayOffset(d.offset)}
            >
              <span style={{ fontSize: 12, fontWeight: 640 }}>{label}</span>
              <span style={{ fontSize: 11.5, color: "var(--ps-ink-2)" }}>{d.count > 0 ? t("{n} queued", { n: d.count }) : t("Open")}</span>
            </button>
          );
        })}
      </div>

      {dayScheduled.map((d) => {
        const dt = new Date(d.scheduledAt ?? 0);
        const hhmm = `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
        const summary = d.format === "article" ? d.title || d.lead || "" : d.segments[0]?.text || "";
        return (
          <div key={d.id} className="ps-slot-card">
            <span style={{ fontFamily: "var(--ps-mono)", fontSize: 14, fontWeight: 650 }}>{hhmm}</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {summary || t("Untitled Draft")}
              </div>
              <div style={{ fontSize: 12, color: "var(--ps-ink-2)", marginTop: 2 }}>
                {d.targets.map((tg) => PLATFORM_NAMES[tg.platform]).join(" · ")}
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="ps-ghost-btn" onClick={() => onOpenDraft(d.id)}>
                {t("Edit")}
              </button>
              <button type="button" className="ps-ghost-btn danger" onClick={() => onWithdraw(d.id)}>
                {t("Withdraw")}
              </button>
            </div>
          </div>
        );
      })}

      {slotTimes
        .filter((tm) => !usedTimes.has(tm))
        .map((tm) => {
          const runAt = slotTimestamp(selectedDay.start, tm);
          const inFuture = runAt > now;
          return (
            <div key={tm} className="ps-slot-card empty">
              <span style={{ fontFamily: "var(--ps-mono)", fontSize: 14, color: "var(--ps-ink-2)" }}>{tm}</span>
              <span style={{ fontSize: 13, color: "var(--ps-ink-2)" }}>{inFuture ? t("Open slot") : t("Passed")}</span>
              {inFuture && activeDraft && !closed ? (
                <button type="button" className="ps-ghost-btn accent" onClick={() => onQueueActiveAt(runAt)}>
                  + {t("Queue Draft")}
                </button>
              ) : (
                <span />
              )}
            </div>
          );
        })}
    </div>
  );
}

interface InboxModuleProps {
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
  readonly onOpenExternal: (url: string) => void;
}

export function InboxModule(props: InboxModuleProps): ReactNode {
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
    <div className="ps-inbox-grid">
      <div className="ps-inbox-list">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
          <div className="ps-cat-pills" style={{ marginTop: 0 }}>
            <button
              type="button"
              className={`ps-cat-pill${platformFilter === "all" ? " on" : ""}`}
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
                  className={`ps-cat-pill${platformFilter === pl ? " on" : ""}`}
                  onClick={() => setPlatformFilter(pl)}
                >
                  {PLATFORM_NAMES[pl]}
                </button>
              );
            })}
          </div>
          <button type="button" className="ps-ghost-btn ps-slot-pill" disabled={loading} onClick={onRefresh}>
            {loading ? t("Syncing…") : t("Refresh")}
          </button>
        </div>

        {errorEntries.length > 0 ? (
          <div className="ps-alert-strip" style={{ marginBottom: 10, borderRadius: 6 }}>
            <div style={{ display: "grid", gap: 2 }}>
              {errorEntries.map(([label, msg]) => (
                <span key={label}>
                  <strong>{label}:</strong> {msg}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {visibleReplies.length === 0 ? (
          <div style={{ padding: "24px 12px", fontSize: 13.5, color: "var(--ps-ink-2)" }}>{t("No comments yet.")}</div>
        ) : (
          visibleReplies.map((r) => (
            <button
              key={r.uid}
              type="button"
              className={`ps-inbox-item${selected?.uid === r.uid ? " on" : ""}`}
              onClick={() => onSelectReply(r.uid)}
            >
              <div className="ps-row-meta">
                <span className="ps-kind-tag">{PLATFORM_NAMES[r.platform]}</span>
                <strong>{r.authorName}</strong>
                <span>{r.authorHandle}</span>
                <span style={{ marginLeft: "auto" }}>{formatStamp(r.at)}</span>
              </div>
              <div style={{ fontSize: 13.5, lineHeight: 1.48 }}>{r.text}</div>
              {r.repliedText ? (
                <div style={{ marginTop: 6, fontSize: 12, color: "var(--ps-ok)" }}>✓ {r.repliedText.slice(0, 72)}</div>
              ) : null}
            </button>
          ))
        )}
      </div>

      <div className="ps-inbox-detail">
        {selected ? (
          <div className="ps-paper-card">
            <div className="ps-context-box">
              <div style={{ fontSize: 11.5, fontWeight: 640, marginBottom: 4 }}>{t("Original Post")}</div>
              <div>
                {matchedOriginalNote
                  ? matchedOriginalNote.segments.join(" ").slice(0, 220)
                  : `${PLATFORM_NAMES[selected.platform]} · #${selected.postId.slice(0, 24)}`}
              </div>
              {selected.url ? (
                <a
                  href={selected.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ps-ghost-btn accent"
                  style={{ padding: "2px 0", minHeight: 24, marginTop: 4, textDecoration: "none" }}
                >
                  {t("Open on {platform}", { platform: PLATFORM_NAMES[selected.platform] })} ↗
                </a>
              ) : null}
            </div>

            <div className="ps-row-meta">
              <strong>{selected.authorName}</strong>
              <span>{selected.authorHandle}</span>
              <span>· {formatStamp(selected.at)}</span>
            </div>
            <p style={{ fontSize: 15.5, lineHeight: 1.65, margin: "10px 0 18px" }}>{selected.text}</p>

            {selected.repliedText ? (
              <div className="ps-context-box" style={{ color: "var(--ps-ink)" }}>
                <div style={{ fontSize: 11.5, color: "var(--ps-ok)", fontWeight: 640, marginBottom: 4 }}>{t("Sent Reply")}</div>
                <div>{selected.repliedText}</div>
              </div>
            ) : null}

            <form onSubmit={(e) => void handleSubmit(e)}>
              <textarea
                className="ps-node-textarea"
                style={{ background: "var(--ps-pane)", padding: "10px 12px", borderRadius: 4 }}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder={t("Write a reply…")}
              />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 10 }}>
                {aiAvailable && onDraftReply ? (
                  <button
                    type="button"
                    className="ps-ghost-btn accent"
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
                    ✦ {draftingReply ? t("Polishing…") : t("Draft Reply")}
                  </button>
                ) : (
                  <span />
                )}
                <button type="submit" className="ps-primary-cta" disabled={sending || !replyText.trim()}>
                  {sending ? t("Sending…") : t("Reply")}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div style={{ fontSize: 14, color: "var(--ps-ink-2)" }}>{t("Select a comment to reply.")}</div>
        )}
      </div>
    </div>
  );
}

interface SentModuleProps {
  readonly target?: { readonly key: string; readonly by: string; readonly move: number } | undefined;
  readonly people: CreatorEditorProps["people"];
  readonly city: PostSnapshot;
  readonly setCredits: ((key: string, credits: CreatorCredits) => Promise<void>) | undefined;
  readonly notes: readonly PublishedNote[];
  readonly closed?: boolean;
  readonly t: PostTranslate;
  readonly onRepurposeToThread: (note: PublishedNote) => void;
  readonly onDeleteNote: (key: string) => void;
  readonly onOpenExternal: (url: string) => void;
}

export function SentModule(props: SentModuleProps): ReactNode {
  const { notes, closed = false, t, onRepurposeToThread, onDeleteNote, target } = props;
  const selected = notes.find((note) => note.key === target?.key && note.by === target.by);
  const selectedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected && target?.move !== undefined) selectedRef.current?.scrollIntoView?.({ block: "center" });
  }, [selected, target?.move]);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState("");
  const { city, people, setCredits } = props;
  const [editing, setEditing] = useState<{ key: string; value: CreatorCredits }>();
  const [saving, setSaving] = useState(false);
  const [creditError, setCreditError] = useState("");
  const save = async () => {
    if (!setCredits || !editing || saving) return;
    setSaving(true);
    try {
      await setCredits(editing.key, editing.value);
      setEditing(undefined);
    } catch (err) {
      setCreditError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ps-module-page">
      <div className="ps-module-head">
        <h2 style={{ margin: 0, fontSize: 19 }}>{t("Sent")}</h2>
        {closed ? (
          <span style={{ fontSize: 13, color: "var(--ps-ink-2)" }}>{t("This city has closed. You can no longer unpublish posts.")}</span>
        ) : null}
      </div>
      {notes.length === 0 ? (
        <div className="ps-sent-card" style={{ color: "var(--ps-ink-2)" }}>
          {t("Published posts and signed receipts appear here.")}
        </div>
      ) : (
        notes.map((n) => (
          <div
            key={n.key}
            ref={n === selected ? selectedRef : undefined}
            aria-current={n === selected ? "true" : undefined}
            className="ps-sent-card"
          >
            {editing?.key === n.key && !closed && city.me === n.by ? (
              <>
                <CreatorEditor
                  value={editing.value}
                  people={people}
                  disabled={saving}
                  onChange={(value) => setEditing({ key: n.key, value })}
                />
                {creditError ? <p role="alert">{creditError}</p> : null}
                <button type="button" className="ps-ghost-btn accent" disabled={saving} onClick={() => void save()}>
                  {t("Save")}
                </button>
                <button type="button" className="ps-ghost-btn" disabled={saving} onClick={() => setEditing(undefined)}>
                  {t("Cancel")}
                </button>
              </>
            ) : n.creator?.length || n.creditText ? (
              <div className="ps-sent-credits">
                {resolvedCreators(creditsOf(n).creator, city).map((creator) => {
                  const person = people.find((p) => p.did === creator.did);
                  const label =
                    creator.name && !creator.name.startsWith("did:") ? creator.name : (person?.name ?? creator.name ?? creator.did);
                  const role = normalizeLegacyCompilerRole(creator.roleName);
                  const text = role ? `${t(role)} · ${label}` : label;
                  const href = creator.did ? `/@${personSlug(creator.did, person?.handle, city.residents).replace(/^@/, "")}` : creator.url;
                  const key = JSON.stringify(creator);
                  return href ? (
                    <a key={key} href={href}>
                      {text}
                    </a>
                  ) : (
                    <span key={key}>{text}</span>
                  );
                })}
                {n.creditText ? <small>{n.creditText}</small> : null}
              </div>
            ) : null}
            <div
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}
            >
              <div className="ps-row-meta" style={{ marginBottom: 0 }}>
                <span>{formatStamp(n.at)}</span>
                <span className="ps-tag-used">{n.pending ? t("Syncing") : t("Signed")}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                {n.receipts.map((r) => (
                  <a
                    key={`${r.platform}-${r.id}-${r.url}`}
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ps-mat-btn"
                    style={{ textDecoration: "none" }}
                  >
                    {receiptChannelLabel(r.platform)} {r.handle ? `@${r.handle.replace(/^@/, "")}` : ""} ↗
                  </a>
                ))}
              </div>
            </div>
            <div style={{ fontSize: 14.5, lineHeight: 1.62, whiteSpace: "pre-wrap" }}>{n.segments.join("\n\n").slice(0, 420)}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
              {!closed && setCredits && city.me === n.by && !editing ? (
                <button
                  type="button"
                  className="ps-ghost-btn"
                  onClick={() => {
                    setEditing({ key: n.key, value: creditsOf(n) });
                    setCreditError("");
                  }}
                >
                  {t("Edit Credits")}
                </button>
              ) : null}
              <button type="button" className="ps-ghost-btn accent" onClick={() => onRepurposeToThread(n)}>
                {t("To Thread")}
              </button>
              {!closed ? (
                confirmDeleteKey === n.key ? (
                  <>
                    <button type="button" className="ps-ghost-btn" onClick={() => setConfirmDeleteKey("")}>
                      {t("Cancel")}
                    </button>
                    <button
                      type="button"
                      className="ps-ghost-btn danger"
                      onClick={() => {
                        setConfirmDeleteKey("");
                        onDeleteNote(n.key);
                      }}
                    >
                      {t("Confirm Delete")}
                    </button>
                  </>
                ) : (
                  <button type="button" className="ps-ghost-btn danger" onClick={() => setConfirmDeleteKey(n.key)}>
                    {t("Delete")}
                  </button>
                )
              ) : null}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

interface EntityMatrixModalProps {
  readonly platforms: readonly PlatformStatus[];
  readonly entityViews: readonly EntityView[];
  readonly grants: readonly SocialGrantEntry[];
  readonly scope: PostScope;
  readonly isCoordinator: boolean;
  readonly cityName?: string;
  readonly canManageCity?: boolean;
  readonly me?: string | null;
  readonly residents?: readonly string[];
  readonly holders?: {
    readonly coordinator: readonly string[];
    readonly curator: readonly string[];
  };
  readonly nameOf?: (did: string) => string;
  readonly t: PostTranslate;
  readonly onClose: () => void;
  readonly onSelectScope: (scope: PostScope) => void;
  readonly onStartOAuth: (platform: SocialPlatform, owner: AccountOwner) => Promise<void>;
  readonly onConnectPassword: (platform: SocialPlatform, input: ConnectPlatformInput) => Promise<void>;
  readonly onDisconnect: (platform: SocialPlatform, account: SocialAccount) => Promise<void>;
  readonly onToggleTeamShare: (input: SetAccountGrantInput) => Promise<void>;
  readonly onRevokeGrant?: (input: {
    readonly platform: SocialPlatform;
    readonly owner: AccountOwner;
    readonly account: string;
  }) => Promise<void>;
  readonly onGoEmbassy: (to: InternalRoute) => void;
}

export function EntityMatrixModal(props: EntityMatrixModalProps): ReactNode {
  const {
    platforms,
    entityViews,
    grants,
    scope,
    isCoordinator,
    cityName,
    canManageCity = false,
    me,
    residents = [],
    holders,
    nameOf,
    t,
    onClose,
    onSelectScope,
    onStartOAuth,
    onConnectPassword,
    onDisconnect,
    onToggleTeamShare,
    onRevokeGrant,
    onGoEmbassy,
  } = props;

  const maskRef = useRef<HTMLDivElement>(null);
  const [ownerMode, setOwnerMode] = useState<"me" | "city">(() => (scope === "city" || scope.startsWith("entity:") ? "city" : "me"));
  const [credFormPlatform, setCredFormPlatform] = useState<SocialPlatform | null>(null);
  const [handleInput, setHandleInput] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [pdsInput, setPdsInput] = useState("");
  const [fidInput, setFidInput] = useState("");
  const [neynarKeyInput, setNeynarKeyInput] = useState("");
  const [errText, setErrText] = useState("");
  const [confirmDisconnectKey, setConfirmDisconnectKey] = useState("");
  const [openShareKey, setOpenShareKey] = useState("");
  const [shareRoles, setShareRoles] = useState<readonly SocialGrantRole[]>([]);
  const [shareMembers, setShareMembers] = useState<readonly string[]>([]);
  const [manualDidInput, setManualDidInput] = useState("");

  useEffect(() => {
    maskRef.current?.focus();
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  };

  const handleConnectSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!credFormPlatform) return;
    setErrText("");
    try {
      await onConnectPassword(credFormPlatform, {
        kind: credFormPlatform === "farcaster" ? "signer" : "password",
        owner: ownerMode,
        handle: handleInput.trim(),
        secret: secretInput.trim(),
        ...(credFormPlatform === "bsky" && pdsInput.trim() ? { pds: pdsInput.trim() } : {}),
        ...(credFormPlatform === "farcaster" && fidInput.trim() ? { fid: fidInput.trim() } : {}),
        ...(credFormPlatform === "farcaster" && (neynarKeyInput.trim() || fidInput.trim())
          ? { apiKey: neynarKeyInput.trim() || secretInput.trim() }
          : {}),
      });
      setCredFormPlatform(null);
      setHandleInput("");
      setSecretInput("");
      setPdsInput("");
      setFidInput("");
      setNeynarKeyInput("");
    } catch (err) {
      setErrText(err instanceof Error ? err.message : String(err));
    }
  };

  const openShareDrawer = (accKey: string, grant: SocialGrantEntry | undefined): void => {
    if (openShareKey === accKey) {
      setOpenShareKey("");
      return;
    }
    setOpenShareKey(accKey);
    setShareRoles(grant?.roles ?? ["coordinator", "curator"]);
    setShareMembers(grant?.members ?? []);
    setManualDidInput("");
  };

  return (
    <div
      ref={maskRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={t("Entities & Accounts")}
      className="ps-loupe-mask"
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ps-loupe-box">
        <div className="ps-loupe-head">
          <strong>{t("Entities & Accounts")}</strong>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="ps-ghost-btn accent" onClick={() => onGoEmbassy("/embassy")}>
              {t("Manage in Embassy")} ↗
            </button>
            <button type="button" className="ps-ghost-btn" onClick={onClose}>
              {t("Done")}
            </button>
          </div>
        </div>

        <div className="ps-loupe-scroll">
          <div
            style={{
              padding: "14px 18px 0",
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {canManageCity || entityViews.length > 0 ? (
                <button type="button" className={`ps-dest-pill${scope === "all" ? " on" : ""}`} onClick={() => onSelectScope("all")}>
                  {t("All Accounts")}
                </button>
              ) : null}
              <button
                type="button"
                className={`ps-dest-pill${scope === "me" || scope === "" ? " on" : ""}`}
                onClick={() => {
                  setOwnerMode("me");
                  onSelectScope("me");
                }}
              >
                {t("Personal")}
              </button>
              {canManageCity ? (
                <button
                  type="button"
                  className={`ps-dest-pill${scope === "city" ? " on" : ""}`}
                  onClick={() => {
                    setOwnerMode("city");
                    onSelectScope("city");
                  }}
                >
                  {cityName || t("City")} ({platforms.flatMap((p) => p.accounts.filter((a) => a.owner === "city")).length})
                </button>
              ) : null}
              {entityViews.map((ev) => (
                <button
                  key={ev.scope}
                  type="button"
                  className={`ps-dest-pill${scope === ev.scope ? " on" : ""}`}
                  onClick={() => {
                    setOwnerMode("city");
                    onSelectScope(ev.scope);
                  }}
                >
                  {ev.entity.name} ({ev.accounts.length})
                </button>
              ))}
            </div>

            {isCoordinator ? (
              <div className="ps-mode-group">
                <button type="button" className={`ps-mode-pill${ownerMode === "me" ? " on" : ""}`} onClick={() => setOwnerMode("me")}>
                  {t("Personal")}
                </button>
                <button type="button" className={`ps-mode-pill${ownerMode === "city" ? " on" : ""}`} onClick={() => setOwnerMode("city")}>
                  {t("City")}
                </button>
              </div>
            ) : null}
          </div>

          {credFormPlatform ? (
            <form onSubmit={(e) => void handleConnectSubmit(e)} className="ps-sent-card" style={{ margin: "14px 18px 0" }}>
              <div style={{ fontWeight: 640, marginBottom: 8 }}>
                {t("Connect {platform}", { platform: PLATFORM_NAMES[credFormPlatform] })}
              </div>
              <div style={{ display: "grid", gap: 8 }}>
                <input
                  type="text"
                  className="ps-filter-select"
                  value={handleInput}
                  onChange={(e) => setHandleInput(e.target.value)}
                  placeholder={credFormPlatform === "bsky" ? "alice.bsky.social" : "@handle"}
                />
                {credFormPlatform === "bsky" ? (
                  <input
                    type="url"
                    className="ps-filter-select"
                    value={pdsInput}
                    onChange={(e) => setPdsInput(e.target.value)}
                    placeholder={t("PDS URL (optional, defaults to https://bsky.social)")}
                  />
                ) : null}
                {credFormPlatform === "farcaster" ? (
                  <input
                    type="text"
                    className="ps-filter-select"
                    value={fidInput}
                    onChange={(e) => setFidInput(e.target.value)}
                    placeholder="FID"
                  />
                ) : null}
                <input
                  type="password"
                  className="ps-filter-select"
                  value={secretInput}
                  onChange={(e) => setSecretInput(e.target.value)}
                  placeholder={
                    credFormPlatform === "bsky"
                      ? t("App Password")
                      : credFormPlatform === "farcaster"
                        ? t("Signer UUID")
                        : t("Token or Signer Key")
                  }
                />
                {credFormPlatform === "farcaster" ? (
                  <input
                    type="password"
                    className="ps-filter-select"
                    value={neynarKeyInput}
                    onChange={(e) => setNeynarKeyInput(e.target.value)}
                    placeholder={t("Neynar API key (optional if set by host)")}
                  />
                ) : null}
              </div>
              {errText ? <div style={{ color: "var(--ps-danger)", fontSize: 12.5, marginTop: 6 }}>{errText}</div> : null}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
                <button type="button" className="ps-ghost-btn" onClick={() => setCredFormPlatform(null)}>
                  {t("Cancel")}
                </button>
                <button type="submit" className="ps-primary-cta">
                  {t("Connect")}
                </button>
              </div>
            </form>
          ) : null}

          <div className="ps-matrix-grid">
            {platforms.map((pl) => {
              const visibleAccs = pl.accounts.filter((a) => (ownerMode === "city" ? a.owner === "city" : a.owner !== "city"));
              return (
                <div key={pl.platform} className="ps-matrix-card">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                    <strong>{PLATFORM_NAMES[pl.platform]}</strong>
                    {pl.available ? (
                      <button
                        type="button"
                        className="ps-mat-btn"
                        onClick={() => {
                          if (pl.authKind === "oauth") {
                            void onStartOAuth(pl.platform, ownerMode);
                          } else {
                            setCredFormPlatform(pl.platform);
                          }
                        }}
                      >
                        + {t("Connect")}
                      </button>
                    ) : (
                      <span style={{ fontSize: 11.5, color: "var(--ps-ink-2)" }}>{t("Unavailable")}</span>
                    )}
                  </div>

                  {visibleAccs.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--ps-ink-2)" }}>{t("Not connected")}</div>
                  ) : (
                    visibleAccs.map((acc) => {
                      const grant = grants.find((g) => g.platform === pl.platform && g.account === acc.id);
                      const isShared = Boolean(grant?.shared);
                      const accKey = `${pl.platform}:${acc.owner}:${acc.id}`;
                      const shareOpen = openShareKey === accKey;
                      const eligibleResidents = residents.filter((did) => did && did !== me);
                      return (
                        <div
                          key={`${acc.owner}-${acc.id}`}
                          style={{
                            padding: "8px 0",
                            boxShadow: "0 1px 0 var(--ps-edge)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                            <span style={{ fontSize: 13, fontWeight: 600 }}>@{acc.handle.replace(/^@/, "")}</span>
                            {acc.broken ? <span className="ps-dot-alert" title={t("Authorization expired")} /> : null}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                            {acc.broken && acc.owner !== "delegated" ? (
                              <button
                                type="button"
                                className="ps-mat-btn"
                                onClick={() => {
                                  if (pl.authKind === "oauth") void onStartOAuth(pl.platform, acc.owner);
                                  else setCredFormPlatform(pl.platform);
                                }}
                              >
                                {t("Reconnect")}
                              </button>
                            ) : null}
                            {acc.owner !== "delegated" ? (
                              <>
                                <button
                                  type="button"
                                  className={`ps-mat-btn${isShared ? " on" : ""}`}
                                  onClick={() =>
                                    void onToggleTeamShare({
                                      platform: pl.platform,
                                      owner: acc.owner,
                                      account: acc.id,
                                      handle: acc.handle,
                                      name: acc.name,
                                      shared: !isShared,
                                      members: grant?.members ?? [],
                                      roles: !isShared ? ["coordinator", "curator"] : [],
                                    })
                                  }
                                >
                                  {isShared ? t("Shared") : t("Share with city team")}
                                </button>
                                <button
                                  type="button"
                                  className={`ps-mat-btn${shareOpen ? " on" : ""}`}
                                  onClick={() => openShareDrawer(accKey, grant)}
                                >
                                  {t("Permissions…")}
                                </button>
                                {confirmDisconnectKey === accKey ? (
                                  <>
                                    <button
                                      type="button"
                                      className="ps-ghost-btn"
                                      style={{ minHeight: 24, padding: "0 6px", fontSize: 11.5 }}
                                      onClick={() => setConfirmDisconnectKey("")}
                                    >
                                      {t("Cancel")}
                                    </button>
                                    <button
                                      type="button"
                                      className="ps-ghost-btn danger"
                                      style={{ minHeight: 24, padding: "0 6px", fontSize: 11.5 }}
                                      onClick={() => {
                                        setConfirmDisconnectKey("");
                                        void onDisconnect(pl.platform, acc);
                                      }}
                                    >
                                      {t("Confirm Disconnect")}
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="ps-ghost-btn danger"
                                    style={{ minHeight: 24, padding: "0 6px", fontSize: 11.5 }}
                                    onClick={() => setConfirmDisconnectKey(accKey)}
                                  >
                                    {t("Disconnect")}
                                  </button>
                                )}
                              </>
                            ) : (
                              <span style={{ fontSize: 11.5, color: "var(--ps-ink-2)" }}>{t("Delegated")}</span>
                            )}
                          </div>

                          {shareOpen && acc.owner !== "delegated" ? (
                            <div className="ps-context-box" style={{ marginTop: 6, display: "grid", gap: 8 }}>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 12.5 }}>
                                {(["coordinator", "curator"] as const).map((role) => {
                                  const checked = shareRoles.includes(role);
                                  return (
                                    <label key={role} style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setShareRoles((prev) => (checked ? prev.filter((r) => r !== role) : [...prev, role]))
                                        }
                                      />
                                      <span>{role === "coordinator" ? t("Coordinator") : t("Curator")}</span>
                                    </label>
                                  );
                                })}
                              </div>

                              {eligibleResidents.length > 0 || shareMembers.length > 0 ? (
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                  {[...new Set([...eligibleResidents, ...shareMembers])].slice(0, 24).map((did) => {
                                    const checked = shareMembers.includes(did);
                                    const roleBadge = holders?.coordinator.includes(did)
                                      ? t("Coordinator")
                                      : holders?.curator.includes(did)
                                        ? t("Curator")
                                        : "";
                                    const label = nameOf ? nameOf(did) : did.slice(0, 18);
                                    return (
                                      <button
                                        key={did}
                                        type="button"
                                        className={`ps-cat-pill${checked ? " on" : ""}`}
                                        onClick={() =>
                                          setShareMembers((prev) => (checked ? prev.filter((m) => m !== did) : [...prev, did]))
                                        }
                                      >
                                        {checked ? "✓ " : "+ "}
                                        {label}
                                        {roleBadge ? ` · ${roleBadge}` : ""}
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : null}

                              <div style={{ display: "flex", gap: 6 }}>
                                <input
                                  type="text"
                                  className="ps-filter-select"
                                  value={manualDidInput}
                                  onChange={(e) => setManualDidInput(e.target.value)}
                                  placeholder="did:zu:…"
                                />
                                <button
                                  type="button"
                                  className="ps-mat-btn"
                                  onClick={() => {
                                    const cleanDid = manualDidInput.trim();
                                    if (!cleanDid) return;
                                    if (!shareMembers.includes(cleanDid)) setShareMembers((prev) => [...prev, cleanDid]);
                                    setManualDidInput("");
                                  }}
                                >
                                  {t("Add")}
                                </button>
                              </div>

                              <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                                {isShared ? (
                                  <button
                                    type="button"
                                    className="ps-ghost-btn danger"
                                    style={{ minHeight: 26, padding: "0 8px", fontSize: 12 }}
                                    onClick={() => {
                                      if (onRevokeGrant) {
                                        void onRevokeGrant({ platform: pl.platform, owner: acc.owner, account: acc.id });
                                      } else {
                                        void onToggleTeamShare({
                                          platform: pl.platform,
                                          owner: acc.owner,
                                          account: acc.id,
                                          handle: acc.handle,
                                          name: acc.name,
                                          shared: false,
                                          members: [],
                                          roles: [],
                                        });
                                      }
                                      setOpenShareKey("");
                                    }}
                                  >
                                    {t("Revoke All")}
                                  </button>
                                ) : (
                                  <span />
                                )}
                                <button
                                  type="button"
                                  className="ps-primary-cta"
                                  style={{ minHeight: 28, padding: "0 10px", fontSize: 12 }}
                                  onClick={() => {
                                    const nextShared = shareRoles.length > 0 || shareMembers.length > 0;
                                    void onToggleTeamShare({
                                      platform: pl.platform,
                                      owner: acc.owner,
                                      account: acc.id,
                                      handle: acc.handle,
                                      name: acc.name,
                                      shared: nextShared,
                                      members: shareMembers,
                                      roles: shareRoles,
                                    });
                                    setOpenShareKey("");
                                  }}
                                >
                                  {t("Save")}
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
