import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useState } from "react";
import {
  accountOf,
  type PlatformStatus,
  type PostDraft,
  type PostTarget,
  type PublishedNote,
  type ReplyEntry,
  replyWaiting,
  type SocialPlatform,
  TARGETS,
  type TargetOutcome,
} from "../model.ts";

export type PostTranslate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

export type WorkMode = "write" | "plan" | "reply";
export type RailTab = "drafts" | "queue" | "posted";

export const TARGET_BADGE: Readonly<Record<PostTarget, string>> = {
  x: "X",
  ins: "Ins",
  fb: "FB",
  threads: "Threads",
  bsky: "Bsky",
  farcaster: "FC",
};

const PLATFORM_LABEL: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

/** One account's state in words. */
export function outcomeText(o: TargetOutcome, t: PostTranslate): string {
  if (o.state === "undelivered") return t("Not delivered. The schedule didn’t reach the city’s server.");
  if (o.state === "missed") return t("Time passed. The city’s server didn’t receive this schedule. Choose a new time.");
  if (o.state === "failed") return t("Couldn’t send");
  return o.total !== undefined
    ? t("Stopped after {n} of {total} posts. Sending again sends only the rest.", { n: o.sent ?? 0, total: o.total })
    : t("Stopped after {n} posts. Sending again sends only the rest.", { n: o.sent ?? 0 });
}

function stoppedWord(outcomes: readonly TargetOutcome[] | undefined, t: PostTranslate): string {
  const first = outcomes?.[0];
  if (!first) return "";
  return first.state === "undelivered"
    ? t("Not delivered")
    : first.state === "missed"
      ? t("Time passed")
      : first.state === "failed"
        ? t("Couldn’t send")
        : t("Stopped partway");
}

interface QueueDaySlot {
  readonly dayLabel: string;
  readonly dateLabel: string;
  readonly time: string;
  readonly epochMs: number;
  readonly booked?: PostDraft;
}

function formatHHMM(epochMs: number): string {
  const dt = new Date(epochMs);
  return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
}

function dayStartOf(epochMs: number): Date {
  const d = new Date(epochMs);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function buildUpcomingSlots(
  now: number,
  slotTimes: readonly string[],
  drafts: readonly PostDraft[],
  t: PostTranslate,
): readonly { readonly dayLabel: string; readonly dateLabel: string; readonly slots: readonly QueueDaySlot[] }[] {
  const baseDay = dayStartOf(now);
  const weekdayNames = [t("Sun"), t("Mon"), t("Tue"), t("Wed"), t("Thu"), t("Fri"), t("Sat")];
  const dayLabelFor = (dayStartMs: number): { readonly dayLabel: string; readonly dateLabel: string } => {
    const d = new Date(dayStartMs);
    const offset = Math.round((dayStartMs - baseDay.getTime()) / 86_400_000);
    const dayLabel =
      offset === 0
        ? t("Today")
        : offset === 1
          ? t("Tomorrow")
          : offset >= 2 && offset < 7
            ? (weekdayNames[d.getDay()] ?? "")
            : `${d.getMonth() + 1}/${d.getDate()}`;
    const dateLabel = `${d.getMonth() + 1}/${d.getDate()}`;
    return { dayLabel, dateLabel };
  };

  const dayMap = new Map<number, { dayLabel: string; dateLabel: string; slots: QueueDaySlot[] }>();
  const matchedIds = new Set<string>();
  const scheduledDrafts = drafts
    .filter((d): d is PostDraft & { readonly scheduledAt: number } => d.scheduledAt !== undefined)
    .sort((a, b) => a.scheduledAt - b.scheduledAt);

  for (let offset = 0; offset < 5; offset++) {
    const dayStart = new Date(baseDay.getTime() + offset * 86_400_000);
    const dayMs = dayStart.getTime();
    const { dayLabel, dateLabel } = dayLabelFor(dayMs);
    const slots: QueueDaySlot[] = [];

    for (const time of slotTimes) {
      const [hh = "12", mm = "00"] = time.split(":");
      const dt = new Date(dayMs);
      dt.setHours(Number(hh), Number(mm), 0, 0);
      const epochMs = dt.getTime();
      if (epochMs <= now - 60_000) continue;
      const booked = scheduledDrafts.find(
        (d) => !matchedIds.has(d.id) && dayStartOf(d.scheduledAt).getTime() === dayMs && formatHHMM(d.scheduledAt) === time,
      );
      if (booked) matchedIds.add(booked.id);
      slots.push({
        dayLabel,
        dateLabel,
        time,
        epochMs,
        ...(booked ? { booked } : {}),
      });
    }
    if (slots.length > 0) dayMap.set(dayMs, { dayLabel, dateLabel, slots });
  }

  for (const d of scheduledDrafts) {
    if (matchedIds.has(d.id)) continue;
    const dayMs = dayStartOf(d.scheduledAt).getTime();
    const { dayLabel, dateLabel } = dayLabelFor(dayMs);
    let bucket = dayMap.get(dayMs);
    if (!bucket) {
      bucket = { dayLabel, dateLabel, slots: [] };
      dayMap.set(dayMs, bucket);
    }
    bucket.slots.push({
      dayLabel,
      dateLabel,
      time: formatHHMM(d.scheduledAt),
      epochMs: d.scheduledAt,
      booked: d,
    });
  }

  return [...dayMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, group]) => ({
      dayLabel: group.dayLabel,
      dateLabel: group.dateLabel,
      slots: [...group.slots].sort((a, b) => a.epochMs - b.epochMs),
    }));
}

interface PostRailProps {
  readonly title: string;
  readonly authorLabel: string;
  readonly collapsed: boolean;
  readonly mobileOpen: boolean;
  readonly onCollapse: () => void;
  readonly onCloseMobile: () => void;
  readonly mode: WorkMode;
  readonly onMode: (mode: WorkMode) => void;
  readonly railTab: RailTab;
  readonly onRailTab: (tab: RailTab) => void;
  readonly searchOpen: boolean;
  readonly onSearchOpen: (open: boolean) => void;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly pinnedOnly: boolean;
  readonly onPinnedOnly: (pinned: boolean) => void;
  readonly replyFilter: "all" | SocialPlatform;
  readonly onReplyFilter: (filter: "all" | SocialPlatform) => void;
  readonly activeDraftId: string;
  readonly activeNoteKey: string;
  readonly currentDraftHasContent: boolean;
  readonly onSelectDraft: (id: string) => void;
  readonly onSelectNote: (key: string) => void;
  readonly onNewDraft: (scheduledAt?: number) => void;
  readonly onDuplicateDraft: (id: string) => void;
  readonly onDeleteDraft: (id: string) => void;
  readonly onTogglePin: (id: string) => void;
  readonly onOpenTagSheet: (draft: PostDraft) => void;
  readonly onCopyLink: (id: string) => void;
  readonly onFillSlot: (epochMs: number) => void;
  readonly onUnschedule: (id: string) => void;
  readonly onOpenSlotsSheet: () => void;
  readonly onOpenConnect: (platform?: SocialPlatform) => void;
  readonly activeReplyUid: string;
  readonly onSelectReply: (uid: string) => void;
  readonly onRefreshReplies: () => void;
  readonly loadingReplies: boolean;
  readonly now: number;
  readonly platforms: readonly PlatformStatus[];
  readonly slotTimes: readonly string[];
  readonly drafts: readonly PostDraft[];
  readonly posted: readonly PublishedNote[];
  readonly replies: readonly ReplyEntry[];
  readonly go: (path: string) => void;
  readonly t: PostTranslate;
  readonly tSocial: PostTranslate;
}

export function PostRail(p: PostRailProps): ReactNode {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const { searchOpen, query, pinnedOnly, replyFilter } = p;

  const connectedList = p.platforms.filter((pl) => pl.accounts.some((a) => !a.broken)).map((pl) => pl.platform);
  const connectedSet = new Set(connectedList);
  const connectedCount = connectedSet.size;
  const connectedBadgeText = connectedList
    .slice(0, 2)
    .map((pl) => TARGET_BADGE[pl])
    .join(" · ");
  const avatarGlyph = (p.authorLabel.replace(/^@/, "").trim()[0] ?? "@").toUpperCase();

  const unrepliedCount = p.replies.filter(replyWaiting).length;
  const scheduledCount = p.drafts.filter((d) => d.scheduledAt !== undefined).length;
  const unscheduledDrafts = p.drafts.filter((d) => {
    if (d.scheduledAt !== undefined) return false;
    if (pinnedOnly && !d.pinned) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return d.segments.some((s) => s.text.toLowerCase().includes(q)) || d.tag.toLowerCase().includes(q);
  });

  const upcomingGroups = buildUpcomingSlots(p.now, p.slotTimes, p.drafts, p.t);
  const visibleReplies = replyFilter === "all" ? p.replies : p.replies.filter((r) => r.platform === replyFilter);

  return (
    <aside className={`ps-rail${p.collapsed ? " collapsed" : ""}${p.mobileOpen ? " mobile-open" : ""}`} aria-label={p.title}>
      <div className="ps-rail-top">
        <span className="ps-rail-icons">
          <button type="button" className="ps-ico-btn" aria-label={p.t("Search drafts")} onClick={() => p.onSearchOpen(!searchOpen)}>
            ⌕
          </button>
          <button
            type="button"
            className="ps-ico-btn"
            aria-label={p.t("New Draft")}
            onClick={() => {
              setMenuFor(null);
              p.onNewDraft();
              p.onCloseMobile();
            }}
          >
            ＋
          </button>
          <button type="button" className="ps-ico-btn ps-hide-mobile" aria-label={p.t("Hide Sidebar")} onClick={p.onCollapse}>
            ◧
          </button>
          <button type="button" className="ps-ico-btn ps-only-mobile" aria-label={p.t("Close")} onClick={p.onCloseMobile}>
            ×
          </button>
        </span>
      </div>

      {searchOpen ? (
        <div className="ps-search-row">
          <input
            type="search"
            className="ps-search-input"
            aria-label={p.t("Search drafts")}
            placeholder={p.t("Filter by keyword or tag")}
            value={query}
            onChange={(e) => p.onQuery(e.target.value)}
          />
        </div>
      ) : null}

      <nav className="ps-nav" aria-label={p.t("Mode")}>
        <button
          type="button"
          className={`ps-nav-btn${p.mode === "write" ? " on" : ""}`}
          onClick={() => {
            p.onMode("write");
            p.onCloseMobile();
          }}
        >
          <span>✎</span>
          <span>{p.t("Write")}</span>
        </button>
        <button
          type="button"
          className={`ps-nav-btn${p.mode === "plan" ? " on" : ""}`}
          onClick={() => {
            p.onMode("plan");
            p.onCloseMobile();
          }}
        >
          <span>▦</span>
          <span>{p.t("Schedule")}</span>
          {scheduledCount > 0 ? <span className="ps-nav-badge">{scheduledCount}</span> : null}
        </button>
        <button
          type="button"
          className={`ps-nav-btn${p.mode === "reply" ? " on" : ""}`}
          onClick={() => {
            p.onMode("reply");
            p.onCloseMobile();
          }}
        >
          <span>✉</span>
          <span>{p.t("Replies")}</span>
          {unrepliedCount > 0 ? <span className="ps-nav-badge">{unrepliedCount}</span> : null}
        </button>
      </nav>

      <div className="ps-acct-bar">
        <span className="ps-acct-ava" aria-hidden="true">
          {avatarGlyph}
        </span>
        <span className="ps-acct-name">{p.authorLabel}</span>
        <button
          type="button"
          className={`ps-acct-connect${connectedCount > 0 ? " linked" : ""}`}
          onClick={() => {
            p.onOpenConnect();
            p.onCloseMobile();
          }}
        >
          {connectedCount > 0 ? `✓ ${connectedBadgeText}${connectedCount > 2 ? ` +${connectedCount - 2}` : ""}` : p.t("Connect Account")}
        </button>
      </div>

      {p.mode === "reply" ? (
        <>
          <div className="ps-q-head">
            <div className="ps-chan-list">
              <button type="button" className={`ps-chan-pill${replyFilter === "all" ? " on" : ""}`} onClick={() => p.onReplyFilter("all")}>
                {p.t("All")}
              </button>
              {TARGETS.map((pl) => (
                <button
                  key={pl}
                  type="button"
                  className={`ps-chan-pill${replyFilter === pl ? " on" : ""}`}
                  onClick={() => p.onReplyFilter(pl)}
                >
                  {TARGET_BADGE[pl]}
                </button>
              ))}
            </div>
            <button type="button" className="ps-q-link" onClick={p.onRefreshReplies}>
              {p.loadingReplies ? p.t("Refreshing…") : p.t("Refresh")}
            </button>
          </div>
          <div className="ps-rail-scroll">
            {visibleReplies.length === 0 ? (
              <div className="ps-q-head">{p.t("No replies yet")}</div>
            ) : (
              visibleReplies.map((r) => {
                const recv = r.account
                  ? p.platforms
                      .find((st) => st.platform === r.platform)
                      ?.accounts.find(
                        (a) => a.id === r.account && (!r.owner || a.owner === r.owner) && (!r.holder || a.holder === r.holder),
                      )
                  : undefined;
                return (
                  <div key={r.uid} className={`ps-draft-item${p.activeReplyUid === r.uid ? " on" : ""}`}>
                    <button
                      type="button"
                      className="ps-pop-item"
                      onClick={() => {
                        p.onSelectReply(r.uid);
                        p.onCloseMobile();
                      }}
                    >
                      <span>
                        <b>{r.authorName}</b> · {PLATFORM_LABEL[r.platform]}
                        {recv && recv.owner !== "me" ? <small className="ps-reply-acct"> · @{recv.handle}</small> : null}
                      </span>
                      {recv?.owner === "delegated" ? (
                        <span className="ps-delegated-mark">{p.t("Delegated")}</span>
                      ) : recv?.owner === "city" ? (
                        <span className="ps-city-mark">{p.t("City")}</span>
                      ) : null}
                      {r.repliedText ? <span className="ps-tag-chip">{p.t("Replied")}</span> : null}
                    </button>
                    <p className="ps-draft-text">{r.text}</p>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          <div className="ps-seg-wrap">
            <div className="ps-seg" role="tablist" aria-label={p.t("Content list")}>
              <button
                type="button"
                role="tab"
                aria-selected={p.railTab === "drafts"}
                className={`ps-seg-btn${p.railTab === "drafts" ? " on" : ""}`}
                onClick={() => p.onRailTab("drafts")}
              >
                {p.t("Drafts")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={p.railTab === "queue"}
                className={`ps-seg-btn${p.railTab === "queue" ? " on" : ""}`}
                onClick={() => p.onRailTab("queue")}
              >
                {p.t("Queue")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={p.railTab === "posted"}
                className={`ps-seg-btn${p.railTab === "posted" ? " on" : ""}`}
                onClick={() => p.onRailTab("posted")}
              >
                {p.t("Published")}
              </button>
            </div>
            <button
              type="button"
              className={`ps-filter-btn${pinnedOnly ? " on" : ""}`}
              aria-label={p.t("Pinned Only")}
              onClick={() => p.onPinnedOnly(!pinnedOnly)}
            >
              ☰
            </button>
          </div>

          <button
            type="button"
            className="ps-new-row"
            onClick={() => {
              setMenuFor(null);
              p.onNewDraft();
              p.onCloseMobile();
            }}
          >
            <span>＋</span>
            <span>{p.t("New Draft")}</span>
          </button>

          <div className="ps-rail-scroll">
            {p.railTab === "drafts" ? (
              unscheduledDrafts.length === 0 ? (
                <div className="ps-q-head">{p.t("No matching drafts")}</div>
              ) : (
                unscheduledDrafts.map((d) => {
                  const preview = d.segments.map((s) => s.text.trim()).find(Boolean) ?? "";
                  const menuOpen = menuFor === d.id;
                  const activeBadges = [
                    ...new Set(d.targets.filter((tg) => accountOf(p.platforms, tg)?.broken === false).map((tg) => tg.platform)),
                  ];
                  const isCurrent = p.activeNoteKey === "" && p.activeDraftId === d.id;
                  return (
                    <div key={d.id} className={`ps-draft-item${isCurrent ? " on" : ""}`}>
                      <button
                        type="button"
                        className={`ps-draft-select ps-draft-text${preview ? "" : " empty"}`}
                        onClick={() => {
                          setMenuFor(null);
                          p.onSelectDraft(d.id);
                          p.onMode("write");
                          p.onCloseMobile();
                        }}
                      >
                        {preview || p.t("Empty draft")}
                      </button>
                      <div className="ps-draft-meta">
                        {d.pinned ? <span className="ps-tag-chip">{p.t("Pinned")}</span> : null}
                        {d.segments.length > 1 ? <span className="ps-tag-chip">{p.t("{n} posts", { n: d.segments.length })}</span> : null}
                        {activeBadges.map((tg) => (
                          <span key={tg} className="ps-plat-dot">
                            {TARGET_BADGE[tg]}
                          </span>
                        ))}
                        {d.tag ? <span className="ps-tag-chip">{d.tag}</span> : null}
                        <button
                          type="button"
                          className="ps-more-btn"
                          aria-label={p.t("Draft menu")}
                          aria-expanded={menuOpen}
                          onClick={() => setMenuFor(menuOpen ? null : d.id)}
                        >
                          ⋯
                        </button>
                      </div>
                      {menuOpen ? (
                        <div className="ps-pop-menu">
                          <button
                            type="button"
                            className="ps-pop-item"
                            onClick={() => {
                              setMenuFor(null);
                              p.onTogglePin(d.id);
                            }}
                          >
                            <span>{d.pinned ? p.t("Unpin Draft") : p.t("Pin Draft")}</span>
                          </button>
                          <button
                            type="button"
                            className="ps-pop-item"
                            onClick={() => {
                              setMenuFor(null);
                              p.onDuplicateDraft(d.id);
                            }}
                          >
                            <span>{p.t("Duplicate")}</span>
                          </button>
                          <button
                            type="button"
                            className="ps-pop-item"
                            onClick={() => {
                              setMenuFor(null);
                              p.onOpenTagSheet(d);
                            }}
                          >
                            <span>{p.t("Edit Tag")}</span>
                          </button>
                          <button
                            type="button"
                            className="ps-pop-item"
                            onClick={() => {
                              setMenuFor(null);
                              p.onCopyLink(d.id);
                            }}
                          >
                            <span>{p.t("Copy City Link")}</span>
                          </button>
                          <button
                            type="button"
                            className="ps-pop-item danger"
                            onClick={() => {
                              setMenuFor(null);
                              p.onDeleteDraft(d.id);
                            }}
                          >
                            <span>{p.t("Delete")}</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )
            ) : p.railTab === "queue" ? (
              <>
                <div className="ps-q-head">
                  <button type="button" className="ps-q-link" onClick={p.onOpenSlotsSheet}>
                    ◷ {p.t("Edit Schedule")}
                  </button>
                </div>
                {upcomingGroups.map((g) => (
                  <div key={`${g.dayLabel}-${g.dateLabel}`} className="ps-q-day">
                    <p className="ps-q-day-label">
                      {g.dayLabel}
                      <span>{g.dateLabel}</span>
                    </p>
                    {g.slots.map((slot) =>
                      slot.booked ? (
                        <div key={slot.booked.id} className="ps-slot-card filled">
                          <div className="ps-slot-top">
                            <button
                              type="button"
                              className="ps-q-link accent"
                              onClick={() => {
                                if (slot.booked) {
                                  p.onSelectDraft(slot.booked.id);
                                  p.onMode("write");
                                  p.onCloseMobile();
                                }
                              }}
                            >
                              {slot.time}
                            </button>
                            <button type="button" className="ps-q-link" onClick={() => p.onUnschedule(slot.booked?.id ?? "")}>
                              {p.t("Unschedule")}
                            </button>
                          </div>
                          <p className="ps-draft-text">{slot.booked.segments[0]?.text || p.t("Empty draft")}</p>
                          {slot.booked.outcomes && slot.booked.outcomes.length > 0 ? (
                            <span className="ps-slot-stopped">{stoppedWord(slot.booked.outcomes, p.t)}</span>
                          ) : null}
                        </div>
                      ) : (
                        <div key={`open-${slot.epochMs}`} className="ps-slot-card">
                          <span className="ps-slot-time">{slot.time}</span>
                          <span className="ps-slot-actions">
                            {p.currentDraftHasContent ? (
                              <button type="button" className="ps-slot-pill" onClick={() => p.onFillSlot(slot.epochMs)}>
                                {p.t("Use Draft")}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="ps-slot-pill"
                              onClick={() => {
                                p.onNewDraft(slot.epochMs);
                                p.onCloseMobile();
                              }}
                            >
                              ＋ {p.t("New")}
                            </button>
                          </span>
                        </div>
                      ),
                    )}
                  </div>
                ))}
              </>
            ) : p.posted.length === 0 ? (
              <div className="ps-q-head">{p.t("No published posts yet")}</div>
            ) : (
              p.posted.map((n) => (
                <div key={n.cid} className={`ps-draft-item${p.activeNoteKey === n.key ? " on" : ""}`}>
                  <button
                    type="button"
                    className="ps-draft-select ps-draft-text"
                    onClick={() => {
                      p.onSelectNote(n.key);
                      p.onCloseMobile();
                    }}
                  >
                    {n.segments[0] ?? ""}
                  </button>
                  <div className="ps-draft-meta">
                    <Unsent pending={n.pending} />
                    {n.receipts.map((r) => (
                      <span key={`${r.platform}-${r.id}`} className="ps-plat-dot">
                        {TARGET_BADGE[r.platform]}
                      </span>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}

      <div className="ps-rail-foot">
        <button type="button" className="ps-foot-btn" onClick={() => p.go("/settings/hall/services")}>
          <span>⚙</span>
          <span>{p.t("Settings and Platforms")}</span>
        </button>
      </div>
    </aside>
  );
}
