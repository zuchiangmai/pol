import { Unsent } from "@pol/ui-kit/unsent";
import { type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { computeReplaceBotSidebarPatch, projectDockSidebarBots } from "../bots.ts";
import { agentToneOf, type DemosBot, type DemosBotStatus, type DemosTaskSummary } from "../model.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { botTitleOf, copyToClipboardSafe, type DemosFace, type DemosProps, type DemosTranslator } from "./shared.ts";
import "./bot-lifecycle.css";

interface AgentRosterProps {
  readonly activeBot: DemosBot;
  readonly bots: readonly DemosBot[];
  readonly deletedBots: readonly DemosBot[];
  readonly locked: boolean;
  readonly onDeleteBot: (id: string) => void;
  readonly onRestoreBot: (bot: DemosBot) => void;
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly unreadBots: readonly string[];
  readonly botOrder: readonly string[];
  readonly mainBot?: string;
  readonly botGroups?: Readonly<Record<string, string>>;
  readonly groupChats?: ReactNode;
  readonly currentDraft: string;
  readonly draftsByBot: Readonly<Record<string, string>>;
  readonly botStatuses: Readonly<Record<string, DemosBotStatus>>;
  readonly tasks: readonly DemosTaskSummary[];
  readonly allAgentsOpen: boolean;
  readonly configure: DemosFace["configure"];
  readonly onSelectBot: (botId: string) => void;
  readonly onDuplicateBot: (bot: DemosBot) => void;
  readonly onCreateBot: (replaceSourceBotId?: string) => void;
  readonly onSetAllAgentsOpen: (open: boolean) => void;
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

type PresenceTone = "active" | "attention" | "idle";

interface DockHoverState {
  readonly botId: string;
  readonly top: number;
}

interface DockContextMenuState {
  readonly botId: string;
  readonly left: number;
  readonly top: number;
  readonly mode: "actions" | "replace";
}

function resolveBotPresence(
  botId: string,
  status: DemosBotStatus | undefined,
  tasks: readonly DemosTaskSummary[],
): { readonly presence: PresenceTone; readonly unread: number; readonly needsApproval: boolean; readonly summary?: string } {
  const botTasks = tasks.filter((tk) => tk.bot === botId);
  const needsApproval = status?.state === "waiting_approval" || botTasks.some((tk) => tk.state === "waiting_approval");
  const isRunning =
    status?.state === "running" || status?.state === "queued" || botTasks.some((tk) => tk.state === "running" || tk.state === "queued");
  const unread = status?.unread ?? 0;
  const presence: PresenceTone = needsApproval ? "attention" : isRunning || unread > 0 ? "active" : "idle";
  const summary = (status?.lastSummary ?? botTasks[0]?.ask)
    ?.replace(/^(?:\s*#+\s*|\s*[-*]\s+\[[ xX]\]\s*)/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return {
    presence,
    unread,
    needsApproval,
    ...(summary ? { summary } : {}),
  };
}

function clampPopoverTop(rawTop: number, estimatedHeight: number): number {
  const vh = typeof globalThis.innerHeight === "number" && globalThis.innerHeight > 0 ? globalThis.innerHeight : 820;
  return Math.max(10, Math.min(Math.round(rawTop), Math.max(10, vh - estimatedHeight - 12)));
}

function PinMenuIcon({ unpin }: { readonly unpin: boolean }): ReactNode {
  return (
    <svg className="dm-ctx-svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M9.8 2.4L13.6 6.2L12.2 7.6L10.9 7.2L8.1 10L8.5 11.8L7.3 13L4.9 10.6L2.4 13.1M5.4 8.7L3 6.3L4.2 5.1L6 5.5L8.8 2.7L8.4 1.4"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {unpin ? <path d="M2.3 2.3L13.7 13.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /> : null}
    </svg>
  );
}

function UnreadMenuIcon(): ReactNode {
  return (
    <svg className="dm-ctx-svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.6 6.8C11.7 7.4 11.8 8.1 12.1 8.8L12.9 10.5H3.1L3.9 8.8C4.3 7.9 4.5 7 4.5 6C4.5 4.1 6 2.6 7.9 2.6C8.4 2.6 8.9 2.7 9.3 2.9"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6.5 12.3C6.8 12.9 7.3 13.3 8 13.3C8.7 13.3 9.2 12.9 9.5 12.3"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
      <circle cx="11.9" cy="4.1" r="1.7" fill="currentColor" />
    </svg>
  );
}

function NewWindowMenuIcon(): ReactNode {
  return (
    <svg className="dm-ctx-svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.2" y="3" width="11.6" height="10" rx="2.1" stroke="currentColor" strokeWidth="1.45" />
      <path d="M2.4 6.1H13.6" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

function CopyLinkMenuIcon(): ReactNode {
  return (
    <svg className="dm-ctx-svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.3" y="5.3" width="8.2" height="8.2" rx="1.9" stroke="currentColor" strokeWidth="1.45" />
      <path
        d="M3.5 10.5H3.2C2.4 10.5 1.8 9.9 1.8 9.1V3.4C1.8 2.6 2.4 2 3.2 2H8.9C9.7 2 10.3 2.6 10.3 3.4V3.7"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

function HideSidebarMenuIcon(): ReactNode {
  return (
    <svg className="dm-ctx-svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.1 8C3.3 5.5 5.5 4.1 8 4.1C10.5 4.1 12.7 5.5 13.9 8C12.7 10.5 10.5 11.9 8 11.9C5.5 11.9 3.3 10.5 2.1 8Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.9" stroke="currentColor" strokeWidth="1.4" />
      <path d="M2.5 2.5L13.5 13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function ReplaceBotMenuIcon(): ReactNode {
  return (
    <svg className="dm-ctx-svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 5.3H12.6M10.2 3L12.7 5.3L10.2 7.6"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M13 10.7H3.4M5.8 8.4L3.3 10.7L5.8 13"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PinnedStarBadge(): ReactNode {
  return (
    <span className="dm-dock-pin-badge" data-pinned-badge="true" aria-hidden="true">
      <svg className="dm-dock-pin-svg" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M6 1.7L7.32 4.38L10.28 4.81L8.14 6.89L8.64 9.84L6 8.45L3.36 9.84L3.86 6.89L1.72 4.81L4.68 4.38L6 1.7Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

export function AgentRosterDock({
  activeBot,
  bots,
  deletedBots,
  locked,
  onDeleteBot,
  onRestoreBot,
  pinnedBots,
  hiddenBots,
  unreadBots,
  botOrder,
  mainBot,
  botGroups = {},
  groupChats,
  currentDraft,
  draftsByBot,
  botStatuses,
  tasks,
  allAgentsOpen,
  configure,
  onSelectBot,
  onDuplicateBot,
  onCreateBot,
  onSetAllAgentsOpen,
  toast,
  t,
}: AgentRosterProps): ReactNode {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const held = useRef(false);
  const touch = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [edit, setEdit] = useState<{ bot: string; name: string; main: boolean } | null>(null);
  const [hovered, setHovered] = useState<DockHoverState | null>(null);
  const [contextMenu, setContextMenu] = useState<DockContextMenuState | null>(null);

  const cancelPress = () => {
    if (touch.current) clearTimeout(touch.current.timer);
    touch.current = null;
  };
  useEffect(
    () => () => {
      if (touch.current) clearTimeout(touch.current.timer);
    },
    [],
  );
  const projected = useMemo(
    () =>
      projectDockSidebarBots({
        bots,
        pinnedBots,
        hiddenBots,
        botOrder,
        activeBotId: activeBot.id,
      }),
    [bots, pinnedBots, hiddenBots, botOrder, activeBot.id],
  );

  const pinnedSet = useMemo(() => new Set(pinnedBots), [pinnedBots]);
  const hiddenSet = useMemo(() => new Set(projected.hidden.map((b) => b.id)), [projected.hidden]);
  const unreadSet = useMemo(() => new Set(unreadBots), [unreadBots]);

  useEffect(() => {
    if (!allAgentsOpen) setEdit(null);
    if (allAgentsOpen) {
      sheetRef.current?.focus();
    }
  }, [allAgentsOpen]);

  useEffect(() => {
    if (contextMenu) {
      menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }
  }, [contextMenu]);

  const draftTextForBot = (botId: string): string => {
    const raw = botId === activeBot.id ? currentDraft : (draftsByBot[botId] ?? "");
    return raw.trim();
  };

  const openBotContextMenu = (botId: string, anchorEl: HTMLButtonElement): void => {
    cancelPress();
    anchor.current = anchorEl;
    const rect = anchorEl.getBoundingClientRect();
    setHovered(null);
    setContextMenu({
      botId,
      top: clampPopoverTop(rect.top + 2, 378),
      left: Math.max(0, Math.round(rect.right + 3)),
      mode: "actions",
    });
  };

  const handleTileContextMenu = (e: ReactMouseEvent<HTMLButtonElement>, botId: string): void => {
    e.preventDefault();
    e.stopPropagation();
    if (touch.current) held.current = true;
    openBotContextMenu(botId, e.currentTarget);
  };

  const renderDockButton = (bot: DemosBot): ReactNode => {
    const title = botTitleOf(bot, t);
    const tone = agentToneOf(bot);
    const isCurrent = activeBot.id === bot.id;
    const isPinned = pinnedSet.has(bot.id);
    const isManualUnread = unreadSet.has(bot.id);
    const isMenuOpen = contextMenu?.botId === bot.id;
    const meta = resolveBotPresence(bot.id, botStatuses[bot.id], tasks);

    return (
      <button
        key={bot.id}
        type="button"
        className="dm-dock-tile"
        data-bot-id={bot.id}
        data-tone={tone}
        data-pinned={isPinned ? "true" : "false"}
        data-unread={isManualUnread || meta.unread > 0 ? "true" : "false"}
        data-menu-open={isMenuOpen ? "true" : undefined}
        aria-current={isCurrent ? "true" : "false"}
        aria-haspopup="menu"
        aria-expanded={isMenuOpen ? "true" : undefined}
        aria-label={title}
        onPointerDown={(e) => {
          cancelPress();
          held.current = false;
          if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
          const tile = e.currentTarget;
          touch.current = {
            x: e.clientX,
            y: e.clientY,
            timer: setTimeout(() => {
              if (!tile.isConnected) return;
              held.current = true;
              openBotContextMenu(bot.id, tile);
            }, 500),
          };
        }}
        onPointerMove={(e) => {
          const start = touch.current;
          if (start && Math.hypot(start.x - e.clientX, start.y - e.clientY) > 9) cancelPress();
        }}
        onPointerCancel={cancelPress}
        onPointerUp={cancelPress}
        onClick={(event) => {
          if (event.detail > 1 || (event.detail && held.current)) return;
          setHovered(null);
          setContextMenu(null);
          onSelectBot(bot.id);
        }}
        onContextMenu={(e) => handleTileContextMenu(e, bot.id)}
        onMouseEnter={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setHovered({ botId: bot.id, top: clampPopoverTop(rect.top - 4, 96) });
        }}
        onMouseLeave={() => {
          setHovered((prev) => (prev?.botId === bot.id ? null : prev));
        }}
        onFocus={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setHovered({ botId: bot.id, top: clampPopoverTop(rect.top - 4, 96) });
        }}
        onBlur={() => {
          setHovered((prev) => (prev?.botId === bot.id ? null : prev));
        }}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            openBotContextMenu(bot.id, e.currentTarget);
          }
        }}
      >
        <span className="dm-dock-avatar" data-tone={tone}>
          <BotAvatar bot={bot} className="dm-dock-bot-svg" />
          {meta.unread > 0 ? (
            <span className="dm-dock-unread">{meta.unread > 9 ? "9+" : meta.unread}</span>
          ) : isManualUnread ? (
            <span className="dm-dock-unread-dot" data-unread-dot="true" />
          ) : meta.presence !== "idle" ? (
            <span className="dm-dock-dot" data-presence={meta.presence} />
          ) : isPinned ? (
            <PinnedStarBadge />
          ) : null}
        </span>
        {bot.pending ? <Unsent pending={true} /> : null}
        <span className="dm-sr-only">{title}</span>
      </button>
    );
  };

  const groups = new Map<string, DemosBot[]>();
  for (const bot of projected.orderedAll) {
    const group = Object.hasOwn(botGroups, bot.id) ? (botGroups[bot.id] ?? "") : "";
    const list = groups.get(group) ?? [];
    list.push(bot);
    groups.set(group, list);
  }
  const renderRosterCard = (bot: DemosBot): ReactNode => {
    const title = botTitleOf(bot, t);
    const tone = agentToneOf(bot);
    const isCurrent = activeBot.id === bot.id;
    const isHidden = hiddenSet.has(bot.id);
    const meta = resolveBotPresence(bot.id, botStatuses[bot.id], tasks);
    const draftSnippet = draftTextForBot(bot.id);
    const snippet = draftSnippet ? `${t("Draft:")} ${draftSnippet}` : meta.summary;

    return (
      <div key={bot.id} className="dm-roster-entry">
        <div className="dm-roster-card-row" data-roster-bot-id={bot.id}>
          <button
            type="button"
            className="dm-roster-card"
            aria-current={isCurrent ? "true" : "false"}
            onClick={() => {
              onSetAllAgentsOpen(false);
              onSelectBot(bot.id);
            }}
          >
            <span className="dm-dock-avatar" data-tone={tone}>
              <BotAvatar bot={bot} className="dm-dock-bot-svg" />
              <span className="dm-dock-dot" data-presence={meta.presence} />
            </span>
            <span className="dm-roster-info">
              <span className="dm-roster-top">
                <span className="dm-roster-name">{title}</span>
                <span className="dm-acts">
                  {bot.id === mainBot ? <span className="dm-badge">{t("Main")}</span> : null}
                  {bot.pending ? <Unsent pending={true} /> : null}
                  {isHidden ? (
                    <span className="dm-badge">{t("Hidden")}</span>
                  ) : meta.needsApproval ? (
                    <span className="dm-badge" data-tone="warn">
                      {t("Approve")}
                    </span>
                  ) : meta.unread > 0 || unreadSet.has(bot.id) ? (
                    <span className="dm-unread-pill">{meta.unread > 0 ? meta.unread : "•"}</span>
                  ) : null}
                </span>
              </span>
              {snippet ? (
                <span className="dm-roster-sub" dir="auto">
                  {snippet}
                </span>
              ) : null}
            </span>
          </button>
          {isHidden ? (
            <button
              type="button"
              className="dm-pill-btn"
              data-unhide-bot={bot.id}
              onClick={() => {
                void configure({ hiddenBots: hiddenBots.filter((id) => id !== bot.id) });
              }}
            >
              {t("Show in Sidebar")}
            </button>
          ) : null}
          <button
            type="button"
            className="dm-icon-pill"
            aria-label={t("Organize {name}", { name: title })}
            aria-expanded={edit?.bot === bot.id}
            disabled={locked}
            onClick={() =>
              setEdit(
                edit?.bot === bot.id
                  ? null
                  : { bot: bot.id, name: Object.hasOwn(botGroups, bot.id) ? (botGroups[bot.id] ?? "") : "", main: bot.id === mainBot },
              )
            }
          >
            •••
          </button>
        </div>
        {edit?.bot === bot.id ? (
          <form
            className="dm-roster-edit"
            onSubmit={async (e) => {
              e.preventDefault();
              const res = await configure({
                botGroup: { bot: bot.id, name: edit.name },
                ...(edit.main && mainBot !== bot.id ? { mainBot: bot.id } : {}),
              });
              if (res.ok) setEdit(null);
              else toast(t("Couldn’t save Agent settings. Try again."), true);
            }}
          >
            <code>@{bot.id}</code>
            <input
              className="dm-input"
              aria-label={t("Group")}
              placeholder={t("Group")}
              type="text"
              maxLength={48}
              list="dm-roster-group-names"
              value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })}
            />
            <label>
              <input
                type="checkbox"
                checked={edit.main}
                disabled={mainBot === bot.id}
                onChange={(e) => setEdit({ ...edit, main: e.target.checked })}
              />{" "}
              {t("Main Bot")}
            </label>
            <button type="button" className="dm-pill-btn" onClick={() => setEdit(null)}>
              {t("Cancel")}
            </button>
            <button type="submit" className="dm-pill-btn" disabled={locked}>
              {t("Save")}
            </button>
          </form>
        ) : null}
      </div>
    );
  };

  const previewBot = hovered && !contextMenu ? bots.find((b) => b.id === hovered.botId) : undefined;
  const previewDraft = previewBot ? draftTextForBot(previewBot.id) : "";
  const previewMeta = previewBot ? resolveBotPresence(previewBot.id, botStatuses[previewBot.id], tasks) : undefined;
  const previewSnippet = previewMeta?.summary;

  const menuBot = contextMenu ? bots.find((b) => b.id === contextMenu.botId) : undefined;
  const menuBotPinned = menuBot ? pinnedSet.has(menuBot.id) : false;
  const menuBotUnread = menuBot ? unreadSet.has(menuBot.id) || (botStatuses[menuBot.id]?.unread ?? 0) > 0 : false;
  const replaceCandidates = useMemo(() => {
    if (!menuBot) return [];
    return [...projected.hidden, ...projected.visible.filter((b) => b.id !== menuBot.id)];
  }, [menuBot, projected.hidden, projected.visible]);

  const handleTogglePin = (): void => {
    if (!menuBot) return;
    const nextPinned = menuBotPinned ? pinnedBots.filter((id) => id !== menuBot.id) : [...pinnedBots, menuBot.id];
    setContextMenu(null);
    void configure({ pinnedBots: nextPinned });
  };

  const handleToggleUnread = (): void => {
    if (!menuBot) return;
    const nextUnread = menuBotUnread
      ? unreadBots.filter((id) => id !== menuBot.id)
      : [...unreadBots.filter((id) => id !== menuBot.id), menuBot.id];
    setContextMenu(null);
    void configure({ unreadBots: nextUnread });
  };

  const botPath = (id: string) => `${globalThis.location?.pathname || "/demos"}?bot=${encodeURIComponent(id)}`;

  const handleOpenNewWindow = (): void => {
    if (!menuBot) return;
    setContextMenu(null);
    globalThis.open?.(botPath(menuBot.id), "_blank", "noopener,noreferrer");
  };

  const handleCopyLink = async (): Promise<void> => {
    if (!menuBot) return;
    setContextMenu(null);
    const origin = globalThis.location?.origin;
    const url = (origin && origin !== "null" ? origin : "") + botPath(menuBot.id);
    const copied = await copyToClipboardSafe(url);
    toast(copied ? t("Copied") : t("Couldn’t copy."), !copied);
  };

  const handleHideFromSidebar = (): void => {
    if (!menuBot) return;
    if (projected.visible.length <= 1) {
      setContextMenu(null);
      toast(t("Keep at least one Bot in the sidebar."), true);
      return;
    }
    const nextHidden = [...hiddenBots.filter((id) => id !== menuBot.id), menuBot.id];
    const fallbackBot = menuBot.id === activeBot.id ? projected.visible.find((b) => b.id !== menuBot.id) : undefined;
    setContextMenu(null);
    if (fallbackBot) {
      void configure({ bot: fallbackBot.id, hiddenBots: nextHidden });
    } else {
      void configure({ hiddenBots: nextHidden });
    }
  };

  const handleReplaceWithBot = (targetBot: DemosBot): void => {
    if (!menuBot) return;
    const patch = computeReplaceBotSidebarPatch({
      bots,
      pinnedBots,
      hiddenBots,
      botOrder,
      sourceBotId: menuBot.id,
      targetBotId: targetBot.id,
    });
    setContextMenu(null);
    void configure({
      bot: targetBot.id,
      ...patch,
    });
  };

  const sectionLabel = t("Agents");

  return (
    <>
      <aside className="dm-dock" aria-label={t("Agents")} onPointerDownCapture={() => setContextMenu(null)}>
        <div className="dm-dock-scroll" onScroll={() => setHovered(null)}>
          <nav className="dm-dock-group" aria-label={sectionLabel}>
            <span className="dm-sr-only">{sectionLabel}</span>
            {projected.pinned.map(renderDockButton)}
            {projected.pinned.length > 0 && projected.unpinned.length > 0 ? <div className="dm-dock-sep" aria-hidden="true" /> : null}
            {projected.unpinned.map(renderDockButton)}
          </nav>
        </div>

        <div className="dm-dock-foot">
          <button
            type="button"
            className="dm-dock-iconbtn"
            data-dock-action="all-bots"
            aria-label={t("All Bots")}
            title={t("All Bots")}
            onClick={() => onSetAllAgentsOpen(true)}
          >
            <span aria-hidden="true">⋯</span>
          </button>

          <button type="button" className="dm-dock-iconbtn" aria-label={t("New Bot")} title={t("New Bot")} onClick={() => onCreateBot()}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M10 3v14M3 10h14" />
            </svg>
            <span className="dm-sr-only">{t("New Bot")}</span>
          </button>
        </div>
      </aside>

      {!bots.length ? (
        <main className="dm-empty-bots">
          <button className="dm-pill-btn dm-pill-primary" type="button" disabled={locked} onClick={() => onCreateBot()}>
            {t("New Bot")}
          </button>
          <button className="dm-pill-btn" type="button" data-dock-action="restore-bot" onClick={() => onSetAllAgentsOpen(true)}>
            {t("Restore Bot")}
          </button>
        </main>
      ) : null}

      {previewBot && hovered ? (
        <div className="dm-dock-preview" data-dock-preview={previewBot.id} role="tooltip" style={{ top: `${hovered.top}px` }}>
          <div className="dm-dock-preview-head">
            <span className="dm-dock-preview-avatar" data-tone={agentToneOf(previewBot)}>
              <BotAvatar bot={previewBot} className="dm-dock-preview-svg" />
            </span>
            <span className="dm-dock-preview-title">{botTitleOf(previewBot, t)}</span>
          </div>
          {previewDraft || previewSnippet ? (
            <div className="dm-dock-preview-body" dir="auto">
              {previewDraft !== "" ? (
                <>
                  <span className="dm-dock-preview-draft">{t("Draft:")}</span> {previewDraft}
                </>
              ) : (
                previewSnippet
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {contextMenu && menuBot ? (
        <div className="dm-menu-backdrop" style={{ left: contextMenu.left }}>
          <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={() => setContextMenu(null)} />
          <div
            ref={menuRef}
            className="dm-dock-menu"
            data-dock-menu={menuBot.id}
            data-menu-mode={contextMenu.mode}
            role="menu"
            aria-label={botTitleOf(menuBot, t)}
            tabIndex={-1}
            style={{ top: contextMenu.top, left: contextMenu.left }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setContextMenu(null);
                anchor.current?.focus();
                return;
              }
              if (e.key === "Tab") {
                setContextMenu(null);
                return;
              }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
              const active = e.target instanceof HTMLButtonElement ? items.indexOf(e.target) : -1;
              const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : active + (e.key === "ArrowDown" ? 1 : -1);
              items[(next + items.length) % items.length]?.focus();
            }}
          >
            {contextMenu.mode === "actions" ? (
              <>
                <button type="button" className="dm-dock-menu-item" role="menuitem" data-menu-action="pin" onClick={handleTogglePin}>
                  <PinMenuIcon unpin={menuBotPinned} />
                  <span>{menuBotPinned ? t("Unpin") : t("Pin")}</span>
                </button>

                <button type="button" className="dm-dock-menu-item" role="menuitem" data-menu-action="unread" onClick={handleToggleUnread}>
                  <UnreadMenuIcon />
                  <span>{menuBotUnread ? t("Mark as Read") : t("Mark as Unread")}</span>
                </button>

                <button
                  type="button"
                  className="dm-dock-menu-item"
                  role="menuitem"
                  data-menu-action="new-window"
                  onClick={handleOpenNewWindow}
                >
                  <NewWindowMenuIcon />
                  <span>{t("New Window")}</span>
                </button>

                <hr className="dm-dock-menu-sep" />

                <button
                  type="button"
                  className="dm-dock-menu-item"
                  role="menuitem"
                  data-menu-action="copy-link"
                  onClick={() => void handleCopyLink()}
                >
                  <CopyLinkMenuIcon />
                  <span>{t("Copy Bot Link")}</span>
                </button>

                <button
                  type="button"
                  className="dm-dock-menu-item"
                  role="menuitem"
                  data-menu-action="duplicate"
                  disabled={locked}
                  onClick={() => {
                    setContextMenu(null);
                    onDuplicateBot(menuBot);
                  }}
                >
                  <svg className="dm-ctx-svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                    <rect x="2" y="2" width="9" height="9" rx="2" />
                    <path d="M5 6.5h3M6.5 5v3M6 14h6a2 2 0 0 0 2-2V6" strokeLinecap="round" />
                  </svg>
                  <span>{t("Duplicate Bot")}</span>
                </button>

                <hr className="dm-dock-menu-sep" />

                <button type="button" className="dm-dock-menu-item" role="menuitem" data-menu-action="hide" onClick={handleHideFromSidebar}>
                  <HideSidebarMenuIcon />
                  <span>{t("Hide from Sidebar")}</span>
                </button>

                <button
                  type="button"
                  className="dm-dock-menu-item"
                  role="menuitem"
                  data-menu-action="replace"
                  onClick={() => setContextMenu({ ...contextMenu, mode: "replace" })}
                >
                  <ReplaceBotMenuIcon />
                  <span>{t("Replace with Another Bot")}</span>
                </button>
                <hr className="dm-dock-menu-sep" />
                <button
                  type="button"
                  className="dm-dock-menu-item dm-delete-bot"
                  role="menuitem"
                  data-menu-action="delete"
                  disabled={locked}
                  onClick={() => {
                    setContextMenu(null);
                    anchor.current?.focus();
                    onDeleteBot(menuBot.id);
                  }}
                >
                  <svg
                    className="dm-ctx-svg"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M2 4h12M6 4V2h4v2M3.5 4l.6 9a1 1 0 0 0 1 1h5.8a1 1 0 0 0 1-1l.6-9M6.5 7v4M9.5 7v4" />
                  </svg>
                  <span>{t("Delete Bot…")}</span>
                </button>
              </>
            ) : (
              <>
                <div className="dm-dock-menu-head">
                  <button
                    type="button"
                    className="dm-dock-menu-back"
                    aria-label={t("Back")}
                    onClick={() => setContextMenu({ ...contextMenu, mode: "actions" })}
                  >
                    ←
                  </button>
                  <span className="dm-dock-menu-head-title">{t("Replace with Another Bot")}</span>
                </div>

                {replaceCandidates.length > 0 ? (
                  <div className="dm-dock-replace-list">
                    {replaceCandidates.map((cand) => {
                      const candTone = agentToneOf(cand);
                      const candHidden = hiddenSet.has(cand.id);
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          className="dm-dock-menu-item"
                          role="menuitem"
                          data-replace-target={cand.id}
                          onClick={() => handleReplaceWithBot(cand)}
                        >
                          <span className="dm-dock-preview-avatar" data-tone={candTone}>
                            <BotAvatar bot={cand} className="dm-dock-preview-svg" />
                          </span>
                          <span className="dm-dock-replace-name">{botTitleOf(cand, t)}</span>
                          {candHidden ? <span className="dm-badge">{t("Hidden")}</span> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                <hr className="dm-dock-menu-sep" />

                <button
                  type="button"
                  className="dm-dock-menu-item"
                  role="menuitem"
                  data-menu-action="replace-new"
                  onClick={() => {
                    const sourceId = menuBot.id;
                    setContextMenu(null);
                    onCreateBot(sourceId);
                  }}
                >
                  <span className="dm-dock-plus-glyph" aria-hidden="true">
                    +
                  </span>
                  <span>{t("New Bot")}</span>
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {allAgentsOpen ? (
        <div className="dm-modal-backdrop">
          <button
            type="button"
            className="dm-backdrop-close"
            aria-label={t("Close")}
            tabIndex={-1}
            onClick={() => onSetAllAgentsOpen(false)}
          />
          <div
            ref={sheetRef}
            className="dm-sheet dm-sheet-compact"
            role="dialog"
            aria-modal="true"
            aria-label={t("All Bots")}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                onSetAllAgentsOpen(false);
              }
            }}
          >
            <div className="dm-sheet-head">
              <h2 className="dm-action-title">{t("All Bots")}</h2>
              <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={() => onSetAllAgentsOpen(false)}>
                ×
              </button>
            </div>
            <div className="dm-sheet-body">
              {groupChats}
              <datalist id="dm-roster-group-names">
                {[...groups.keys()].filter(Boolean).map((group) => (
                  <option key={group} value={group} />
                ))}
              </datalist>
              {[...groups].map(([group, list]) => (
                <div className="dm-roster-section" key={group}>
                  <div className="dm-section-label" dir="auto">
                    {group || (groups.size > 1 ? t("Ungrouped") : sectionLabel)}
                  </div>
                  {list.map(renderRosterCard)}
                </div>
              ))}
              {deletedBots.length ? (
                <div className="dm-roster-section">
                  <div className="dm-section-label">{t("Deleted Bots")}</div>
                  {deletedBots.map((bot) => (
                    <div className="dm-roster-card-row dm-deleted-row" key={bot.id}>
                      <span className="dm-dock-avatar" data-tone={agentToneOf(bot)}>
                        <BotAvatar bot={bot} className="dm-dock-bot-svg" />
                      </span>
                      <span className="dm-roster-name" dir="auto">
                        {botTitleOf(bot, t)}
                      </span>
                      {bot.pending ? <Unsent pending={true} /> : null}
                      <button
                        type="button"
                        className="dm-pill-btn"
                        disabled={locked}
                        aria-label={t("Restore {name}", { name: botTitleOf(bot, t) })}
                        data-restore-bot={bot.id}
                        onClick={() => onRestoreBot(bot)}
                      >
                        {t("Restore")}
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="dm-sheet-foot">
              <button
                type="button"
                className="dm-pill-btn"
                onClick={() => {
                  onSetAllAgentsOpen(false);
                  onCreateBot();
                }}
              >
                + {t("New Bot")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
