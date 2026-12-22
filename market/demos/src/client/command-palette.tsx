import { Unsent } from "@pol/ui-kit/unsent";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { GroupChat } from "../group-chat.ts";
import { agentToneOf, type DemosBot, type DemosBotStatus, type DemosTaskSummary } from "../model.ts";
import {
  cyclePaletteIndex,
  type DemosSettingsTab,
  type PaletteActionIcon,
  type PaletteActionId,
  type PaletteItem,
  type PaletteSettingIcon,
  type PaletteWorkRoomInput,
  projectCommandPalette,
} from "../palette-model.ts";
import type { MessageHit } from "../search.ts";
import { BotAvatar, GroupAvatar } from "./bot-avatar.tsx";
import { botTitleOf, type DemosFace, type DemosTranslator } from "./shared.ts";
import { formatModShortcut, scrollPaletteItemIntoView } from "./shortcuts.ts";

interface CommandPaletteProps {
  readonly open: boolean;
  readonly apple: boolean;
  readonly bots: readonly DemosBot[];
  readonly deletedBots: readonly DemosBot[];
  readonly activeBot: DemosBot;
  readonly activeRoomId?: string;
  readonly activeWorkRoomId?: string;
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly unreadBots: readonly string[];
  readonly attentionBots?: ReadonlySet<string>;
  readonly botOrder: readonly string[];
  readonly botGroups: Readonly<Record<string, string>>;
  readonly botStatuses: Readonly<Record<string, DemosBotStatus>>;
  readonly tasks: readonly DemosTaskSummary[];
  readonly groups?: readonly GroupChat[];
  readonly workRooms?: readonly PaletteWorkRoomInput[];
  readonly groupChatEnabled: boolean;
  readonly ownerDisplay?: string;
  readonly searchMessages?: DemosFace["search"];
  readonly locked: boolean;
  readonly onClose: () => void;
  readonly onSelectBot: (botId: string) => void;
  readonly onSelectGroup: (roomId: string) => void;
  readonly onSelectWorkRoom?: (roomId: string) => void;
  readonly onSelectChatHit: (botId: string, turnKey: string, conversationId?: string) => void;
  readonly onAction: (actionId: PaletteActionId) => void;
  readonly onOpenSettings: (tab: DemosSettingsTab) => void;
  readonly onUnhideBot: (botId: string) => void;
  readonly onRestoreBot: (bot: DemosBot) => void;
  readonly t: DemosTranslator;
}

function ActionIcon({ icon }: { readonly icon: PaletteActionIcon }): ReactNode {
  switch (icon) {
    case "plus":
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" aria-hidden="true">
          <path d="M10 4v12M4 10h12" />
        </svg>
      );
    case "users":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="7.4" cy="6.8" r="2.5" />
          <path d="M2.8 16c0-2.4 2.1-4.1 4.6-4.1S12 13.6 12 16" />
          <path d="M13.3 9.2a2.2 2.2 0 1 0 0-4.4" />
          <path d="M14.3 12.2c1.7.4 2.9 1.7 2.9 3.8" />
        </svg>
      );
    case "unread":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14.4 8.5c.1.8.3 1.7.7 2.6l.9 2H4l.9-2c.5-1.1.7-2.2.7-3.4a4.4 4.4 0 0 1 6-4.1" />
          <path d="M8.2 15.4c.4.8 1 1.3 1.8 1.3s1.4-.5 1.8-1.3" />
          <circle cx="14.7" cy="5.1" r="2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "keyboard":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2.4" y="4.6" width="15.2" height="10.8" rx="2.3" />
          <path d="M5.6 8.2h.01M8.5 8.2h.01M11.5 8.2h.01M14.4 8.2h.01M5.6 11.4h.01M14.4 11.4h.01M8 11.8h4" />
        </svg>
      );
    case "apps":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3.2" y="3.2" width="5.2" height="5.2" rx="1.2" />
          <rect x="11.6" y="3.2" width="5.2" height="5.2" rx="1.2" />
          <rect x="3.2" y="11.6" width="5.2" height="5.2" rx="1.2" />
          <path d="M14.2 11.5v5.4M11.5 14.2h5.4" />
        </svg>
      );
    case "refresh":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16.2 10a6.2 6.2 0 1 1-1.8-4.4l2 2" />
          <path d="M16.4 4.1v3.5h-3.5" />
        </svg>
      );
  }
}

function SettingIcon({ icon }: { readonly icon: PaletteSettingIcon }): ReactNode {
  switch (icon) {
    case "settings":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8.4 2.6h3.2l.5 1.8 1.6.7 1.6-.7 1.8 2.9-1.3 1.5v2.4l1.3 1.5-1.8 2.9-1.6-.7-1.6.7-.5 1.8H8.4l-.5-1.8-1.6-.7-1.6.7-1.8-2.9 1.3-1.5V8.8L2.9 7.3l1.8-2.9 1.6.7 1.6-.7Z" />
          <circle cx="10" cy="10" r="2.5" />
        </svg>
      );
    case "user":
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="10" cy="6.8" r="3" />
          <path d="M4.2 16.5c0-2.9 2.6-4.7 5.8-4.7s5.8 1.8 5.8 4.7" />
        </svg>
      );
    case "usage":
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M5.5 15.8v-3.6M10 15.8V6.2M14.5 15.8v-6.2" />
        </svg>
      );
  }
}

export function CommandPalette({
  open,
  apple,
  bots,
  deletedBots,
  activeBot,
  activeRoomId,
  activeWorkRoomId,
  pinnedBots,
  hiddenBots,
  unreadBots,
  attentionBots,
  botOrder,
  botGroups,
  botStatuses,
  tasks,
  groups,
  workRooms,
  groupChatEnabled,
  ownerDisplay,
  searchMessages,
  locked,
  onClose,
  onSelectBot,
  onSelectGroup,
  onSelectWorkRoom,
  onSelectChatHit,
  onAction,
  onOpenSettings,
  onUnhideBot,
  onRestoreBot,
  t,
}: CommandPaletteProps): ReactNode {
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const usedKeyboardRef = useRef(false);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [chatHits, setChatHits] = useState<readonly MessageHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    if (open) {
      searchRef.current?.focus();
    } else {
      setQuery("");
      setActiveIndex(0);
      setChatHits([]);
      setSearching(false);
      setComposing(false);
      usedKeyboardRef.current = false;
    }
  }, [open]);

  const trimmed = query.trim();

  useEffect(() => {
    if (!open || composing || trimmed.length < 2 || !searchMessages) {
      setChatHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void searchMessages({ query: trimmed, limit: 12 })
        .then((res) => {
          if (cancelled) return;
          setChatHits(res.ok ? res.data.items : []);
          setSearching(false);
        })
        .catch(() => {
          if (cancelled) return;
          setChatHits([]);
          setSearching(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, composing, trimmed, searchMessages]);

  const projection = useMemo(
    () =>
      projectCommandPalette({
        query,
        bots,
        deletedBots,
        activeBotId: activeBot.id,
        ...(activeRoomId !== undefined ? { activeRoomId } : {}),
        ...(activeWorkRoomId !== undefined ? { activeWorkRoomId } : {}),
        pinnedBots,
        hiddenBots,
        unreadBots,
        ...(attentionBots !== undefined ? { attentionBots } : {}),
        botOrder,
        botGroups,
        botStatuses,
        tasks,
        ...(groups !== undefined ? { groups } : {}),
        ...(workRooms !== undefined ? { workRooms } : {}),
        groupChatEnabled,
        ...(ownerDisplay !== undefined ? { ownerDisplay } : {}),
        chatHits,
        locked,
        botTitle: (bot) => botTitleOf(bot, t),
        labels: {
          sectionBot: t("Bot"),
          sectionChats: t("Chats"),
          sectionActions: t("Actions", { $ctx: "palette.section" }),
          sectionSettings: t("Settings"),
          sectionDeleted: t("Deleted Bots"),
          newBot: t("New Bot", { $ctx: "palette.action" }),
          createGroupChat: t("Create Group Chat"),
          markAsUnread: t("Mark as Unread"),
          markAsRead: t("Mark as Read"),
          currentBot: t("Current Bot"),
          keyboardShortcuts: t("Keyboard Shortcuts"),
          help: t("Help"),
          connectApps: t("Connect Apps"),
          searchAppsAndSkills: t("Search apps and skills"),
          checkForUpdates: t("Check for Updates"),
          updates: t("Updates"),
          settings: t("Settings"),
          general: t("General"),
          account: t("Account", { $ctx: "palette.settings" }),
          usage: t("Usage"),
        },
      }),
    [
      query,
      bots,
      deletedBots,
      activeBot.id,
      activeRoomId,
      activeWorkRoomId,
      pinnedBots,
      hiddenBots,
      unreadBots,
      attentionBots,
      botOrder,
      botGroups,
      botStatuses,
      tasks,
      groups,
      workRooms,
      groupChatEnabled,
      ownerDisplay,
      chatHits,
      locked,
      t,
    ],
  );

  const safeIndex = projection.items.length === 0 ? -1 : Math.min(Math.max(0, activeIndex), projection.items.length - 1);

  useEffect(() => {
    if (!open || !usedKeyboardRef.current || safeIndex < 0) return;
    scrollPaletteItemIntoView(listRef.current, safeIndex);
  }, [open, safeIndex]);

  if (!open) return null;

  const executeItem = (item: PaletteItem): void => {
    switch (item.kind) {
      case "bot":
        onClose();
        onSelectBot(item.bot.id);
        return;
      case "group":
        onClose();
        onSelectGroup(item.room.id);
        return;
      case "work-room":
        onClose();
        onSelectWorkRoom?.(item.roomId);
        return;
      case "chat-hit":
        onClose();
        onSelectChatHit(item.botId, item.turnKey, item.conversationId);
        return;
      case "action":
        if (item.disabled) return;
        onAction(item.id);
        return;
      case "setting":
        onOpenSettings(item.tab);
        return;
      case "deleted-bot":
        if (locked) return;
        onRestoreBot(item.bot);
        return;
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      usedKeyboardRef.current = true;
      const next = cyclePaletteIndex(safeIndex, projection.items.length, event.key === "ArrowDown" ? 1 : -1);
      if (next >= 0) setActiveIndex(next);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = safeIndex >= 0 ? projection.items[safeIndex] : undefined;
      if (target) executeItem(target);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const renderRow = (item: PaletteItem, flatIndex: number): ReactNode => {
    const selected = flatIndex === safeIndex;
    const optionId = `${listId}-${flatIndex}`;
    const onPointerMove = () => {
      usedKeyboardRef.current = false;
      if (activeIndex !== flatIndex) setActiveIndex(flatIndex);
    };

    if (item.kind === "bot") {
      const tone = agentToneOf(item.bot);
      return (
        <div
          key={item.key}
          className="dm-palette-row"
          data-active={selected || undefined}
          data-palette-idx={flatIndex}
          data-roster-bot-id={item.bot.id}
          onPointerMove={onPointerMove}
        >
          <button
            id={optionId}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={selected}
            aria-current={item.isCurrent ? "true" : "false"}
            className="dm-palette-item dm-roster-card"
            onClick={() => executeItem(item)}
          >
            <span className="dm-palette-lead" data-tone={tone}>
              <BotAvatar bot={item.bot} className="dm-palette-avatar" />
            </span>
            <span className="dm-palette-title" dir="auto">
              {item.title}
            </span>
            <span className="dm-palette-meta">
              {item.bot.pending ? <Unsent pending={true} /> : null}
              {item.isHidden ? (
                <span className="dm-palette-pill">{t("Hidden")}</span>
              ) : item.needsApproval ? (
                <span className="dm-palette-pill" data-tone="warn">
                  {t("Needs you")}
                </span>
              ) : item.isUnread ? (
                <span className="dm-unread-pill">{item.unreadCount > 0 ? (item.unreadCount > 9 ? "9+" : item.unreadCount) : "•"}</span>
              ) : null}
              {item.shortcutIndex ? <kbd className="dm-palette-kbd">{formatModShortcut(apple, String(item.shortcutIndex))}</kbd> : null}
            </span>
          </button>
          {item.isHidden ? (
            <button
              type="button"
              className="dm-pill-btn dm-palette-unhide"
              data-unhide-bot={item.bot.id}
              onClick={() => onUnhideBot(item.bot.id)}
            >
              {t("Show in Sidebar")}
            </button>
          ) : null}
        </div>
      );
    }

    if (item.kind === "group") {
      return (
        <button
          key={item.key}
          id={optionId}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={selected}
          aria-current={item.isCurrent ? "true" : "false"}
          data-active={selected || undefined}
          data-palette-idx={flatIndex}
          data-palette-group-id={item.room.id}
          className="dm-palette-item"
          onPointerMove={onPointerMove}
          onClick={() => executeItem(item)}
        >
          <GroupAvatar memberBots={item.memberBots} ownerInitials={item.ownerInitials} />
          <span className="dm-palette-title" dir="auto">
            {item.title}
          </span>
          <span className="dm-palette-meta">
            {item.room.status === "working" ? <span className="dm-palette-pill">{t("Working…")}</span> : null}
            {item.shortcutIndex ? <kbd className="dm-palette-kbd">{formatModShortcut(apple, String(item.shortcutIndex))}</kbd> : null}
          </span>
        </button>
      );
    }

    if (item.kind === "work-room") {
      return (
        <button
          key={item.key}
          id={optionId}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={selected}
          aria-current={item.isCurrent ? "true" : "false"}
          data-active={selected || undefined}
          data-palette-idx={flatIndex}
          data-palette-work-room-id={item.roomId}
          className="dm-palette-item"
          onPointerMove={onPointerMove}
          onClick={() => executeItem(item)}
        >
          <GroupAvatar memberBots={item.memberBots} ownerInitials={item.ownerInitials} />
          <span className="dm-palette-title" dir="auto">
            {item.title}
          </span>
          {item.needsAttention ? (
            <span className="dm-palette-meta">
              <span className="dm-palette-pill" data-tone="warn">
                {t("Needs you")}
              </span>
            </span>
          ) : null}
        </button>
      );
    }

    if (item.kind === "chat-hit") {
      return (
        <button
          key={item.key}
          id={optionId}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={selected}
          data-active={selected || undefined}
          data-palette-idx={flatIndex}
          data-palette-chat-hit={item.turnKey}
          className="dm-palette-item dm-palette-twoline"
          onPointerMove={onPointerMove}
          onClick={() => executeItem(item)}
        >
          <span className="dm-palette-lead" data-tone={item.bot ? agentToneOf(item.bot) : undefined}>
            <BotAvatar {...(item.bot ? { bot: item.bot } : {})} className="dm-palette-avatar" />
          </span>
          <span className="dm-palette-copy">
            <span className="dm-palette-title" dir="auto">
              {item.botTitle}
            </span>
            <span className="dm-palette-sub" dir="auto">
              {item.snippet}
            </span>
          </span>
        </button>
      );
    }

    if (item.kind === "action") {
      return (
        <button
          key={item.key}
          id={optionId}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={selected}
          disabled={item.disabled}
          data-active={selected || undefined}
          data-palette-idx={flatIndex}
          data-palette-action={item.id}
          className={`dm-palette-item${item.subtitle ? " dm-palette-twoline" : ""}`}
          onPointerMove={onPointerMove}
          onClick={() => executeItem(item)}
        >
          <span className="dm-palette-icon">
            <ActionIcon icon={item.icon} />
          </span>
          <span className="dm-palette-copy">
            <span className="dm-palette-title" dir="auto">
              {item.title}
            </span>
            {item.subtitle ? (
              <span className="dm-palette-sub" dir="auto">
                {item.subtitle}
              </span>
            ) : null}
          </span>
          {item.badge ? (
            <span className="dm-palette-meta">
              <span className="dm-unread-pill">{item.badge}</span>
            </span>
          ) : null}
        </button>
      );
    }

    if (item.kind === "setting") {
      return (
        <button
          key={item.key}
          id={optionId}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={selected}
          data-active={selected || undefined}
          data-palette-idx={flatIndex}
          data-palette-setting={item.id}
          className="dm-palette-item"
          onPointerMove={onPointerMove}
          onClick={() => executeItem(item)}
        >
          <span className="dm-palette-icon">
            <SettingIcon icon={item.icon} />
          </span>
          <span className="dm-palette-title" dir="auto">
            {item.prefix ? (
              <>
                <span className="dm-palette-crumb">
                  {item.prefix}
                  <span aria-hidden="true"> &gt; </span>
                </span>
                <span>{item.title}</span>
              </>
            ) : (
              item.title
            )}
          </span>
        </button>
      );
    }

    return (
      <button
        key={item.key}
        id={optionId}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={selected}
        disabled={locked}
        aria-label={t("Restore {name}", { name: item.title })}
        data-active={selected || undefined}
        data-palette-idx={flatIndex}
        data-restore-bot={item.bot.id}
        className="dm-palette-item"
        onPointerMove={onPointerMove}
        onClick={() => executeItem(item)}
      >
        <span className="dm-palette-lead" data-tone={agentToneOf(item.bot)}>
          <BotAvatar bot={item.bot} className="dm-palette-avatar" />
        </span>
        <span className="dm-palette-title" dir="auto">
          {item.title}
        </span>
        <span className="dm-palette-meta">
          {item.bot.pending ? <Unsent pending={true} /> : null}
          <span className="dm-palette-pill">{t("Restore")}</span>
        </span>
      </button>
    );
  };

  return (
    <div className="dm-modal-backdrop dm-palette-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        className="dm-sheet dm-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t("All Bots")}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-palette-search">
          <span className="dm-palette-search-icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" aria-hidden="true">
              <circle cx="9" cy="9" r="5.6" />
              <path d="m13.2 13.2 3.8 3.8" />
            </svg>
          </span>
          <input
            ref={searchRef}
            className="dm-palette-input"
            type="search"
            role="combobox"
            aria-controls={listId}
            aria-expanded={open}
            aria-activedescendant={safeIndex >= 0 ? `${listId}-${safeIndex}` : undefined}
            aria-label={t("Search bots, chats, settings…")}
            placeholder={t("Search bots, chats, settings…")}
            autoComplete="off"
            maxLength={200}
            value={query}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
          />
        </div>
        <div ref={listRef} id={listId} className="dm-palette-list" role="listbox" aria-label={t("All Bots")} aria-busy={searching}>
          {projection.sections.length === 0 ? (
            <p role="status" className="dm-palette-empty">
              {searching || composing ? t("Searching…") : t("No results.")}
            </p>
          ) : (
            projection.sections.map((section) => (
              <div className="dm-palette-section" key={section.id} data-palette-section={section.id}>
                <div className="dm-palette-heading" dir="auto">
                  {section.title}
                </div>
                {section.items.map(({ item, flatIndex }) => renderRow(item, flatIndex))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
