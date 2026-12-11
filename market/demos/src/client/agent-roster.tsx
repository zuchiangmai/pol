import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useRef } from "react";
import { agentToneOf, type DemosBot, type DemosBotStatus, type DemosScope, type DemosTaskSummary } from "../model.ts";
import { botMonogramOf, botSummaryOf, botTitleOf, type DemosTranslator, roleLabel } from "./shared.ts";

interface AgentRosterProps {
  readonly me: string;
  readonly activeBot: DemosBot;
  readonly bots: readonly DemosBot[];
  readonly botStatuses: Readonly<Record<string, DemosBotStatus>>;
  readonly tasks: readonly DemosTaskSummary[];
  readonly canManageCity: boolean;
  readonly scope: DemosScope;
  readonly allAgentsOpen: boolean;
  readonly onSelectBot: (botId: string) => void;
  readonly onCreateBot: (defaultScope: DemosScope) => void;
  readonly onSetAllAgentsOpen: (open: boolean) => void;
  readonly t: DemosTranslator;
}

type PresenceTone = "active" | "attention" | "idle";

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
  const summary = status?.lastSummary ?? botTasks[0]?.ask;
  return {
    presence,
    unread,
    needsApproval,
    ...(summary ? { summary } : {}),
  };
}

function residentInitialOf(me: string): string {
  const clean = me.replace(/^did:zu:/, "").trim();
  if (!clean) return "R";
  return (clean[0] ?? "R").toUpperCase();
}

export function AgentRosterDock({
  me,
  activeBot,
  bots,
  botStatuses,
  tasks,
  canManageCity,
  scope,
  allAgentsOpen,
  onSelectBot,
  onCreateBot,
  onSetAllAgentsOpen,
  t,
}: AgentRosterProps): ReactNode {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (allAgentsOpen) {
      sheetRef.current?.focus();
    }
  }, [allAgentsOpen]);

  const personalBots = bots.filter((b) => b.scope === "self");
  const cityBots = canManageCity ? bots.filter((b) => b.scope === "city") : [];
  const defaultNewScope: DemosScope = canManageCity && scope === "city" ? "city" : "self";

  const renderDockButton = (bot: DemosBot): ReactNode => {
    const title = botTitleOf(bot, t);
    const tone = agentToneOf(bot);
    const isCurrent = activeBot.id === bot.id;
    const meta = resolveBotPresence(bot.id, botStatuses[bot.id], tasks);
    const tooltip = meta.summary ? `${title} · ${meta.summary}` : title;

    return (
      <button
        key={bot.id}
        type="button"
        className="dm-dock-tile"
        data-bot-id={bot.id}
        data-tone={tone}
        aria-current={isCurrent ? "true" : "false"}
        aria-label={title}
        title={tooltip}
        onClick={() => onSelectBot(bot.id)}
      >
        <span className="dm-dock-avatar" data-tone={tone}>
          <span aria-hidden="true">{botMonogramOf(bot)}</span>
          {meta.unread > 0 ? (
            <span className="dm-dock-unread">{meta.unread > 9 ? "9+" : meta.unread}</span>
          ) : meta.presence !== "idle" ? (
            <span className="dm-dock-dot" data-presence={meta.presence} />
          ) : null}
        </span>
        {bot.pending ? <Unsent pending={true} /> : null}
        <span className="dm-sr-only">{title}</span>
      </button>
    );
  };

  const renderRosterCard = (bot: DemosBot): ReactNode => {
    const title = botTitleOf(bot, t);
    const tone = agentToneOf(bot);
    const isCurrent = activeBot.id === bot.id;
    const meta = resolveBotPresence(bot.id, botStatuses[bot.id], tasks);
    const snippet = meta.summary || botSummaryOf(bot, t);

    return (
      <button
        key={bot.id}
        type="button"
        className="dm-roster-card"
        data-roster-bot-id={bot.id}
        aria-current={isCurrent ? "true" : "false"}
        onClick={() => {
          onSetAllAgentsOpen(false);
          onSelectBot(bot.id);
        }}
      >
        <span className="dm-dock-avatar" data-tone={tone}>
          <span aria-hidden="true">{botMonogramOf(bot)}</span>
          <span className="dm-dock-dot" data-presence={meta.presence} />
        </span>
        <span className="dm-roster-info">
          <span className="dm-roster-top">
            <span className="dm-roster-name">{title}</span>
            <span className="dm-acts">
              {bot.pending ? <Unsent pending={true} /> : null}
              {meta.needsApproval ? (
                <span className="dm-badge" data-tone="warn">
                  {t("Approve")}
                </span>
              ) : meta.unread > 0 ? (
                <span className="dm-unread-pill">{meta.unread}</span>
              ) : (
                <span className="dm-badge">{roleLabel(bot.role, t)}</span>
              )}
            </span>
          </span>
          <span className="dm-roster-sub" dir="auto">
            {snippet}
          </span>
        </span>
      </button>
    );
  };

  return (
    <>
      <aside className="dm-dock" aria-label={t("Agents")}>
        <div className="dm-dock-scroll">
          <nav className="dm-dock-group" aria-label={t("Personal Agents")}>
            <span className="dm-sr-only">{t("Personal Agents")}</span>
            {personalBots.map(renderDockButton)}
          </nav>

          {canManageCity && cityBots.length > 0 ? (
            <>
              <span className="dm-dock-sep" aria-hidden="true" />
              <nav className="dm-dock-group" aria-label={t("City Agents")}>
                <span className="dm-sr-only">{t("City Agents")}</span>
                {cityBots.map(renderDockButton)}
              </nav>
            </>
          ) : null}
        </div>

        <div className="dm-dock-foot">
          <button
            type="button"
            className="dm-dock-iconbtn"
            aria-label={t("New Agent")}
            title={t("New Agent")}
            onClick={() => onCreateBot(defaultNewScope)}
          >
            <span aria-hidden="true">+</span>
            <span className="dm-sr-only">{t("New Agent")}</span>
          </button>

          <button
            type="button"
            className="dm-dock-iconbtn"
            aria-label={t("All Agents")}
            aria-expanded={allAgentsOpen}
            title={t("All Agents")}
            onClick={() => onSetAllAgentsOpen(!allAgentsOpen)}
          >
            <span aria-hidden="true">⊞</span>
          </button>

          <span className="dm-resident-badge" aria-hidden="true" title={me || t("Personal Agents")}>
            {residentInitialOf(me)}
          </span>
        </div>
      </aside>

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
            aria-label={t("Agents")}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                onSetAllAgentsOpen(false);
              }
            }}
          >
            <div className="dm-sheet-head">
              <h2 className="dm-action-title">{t("Agents")}</h2>
              <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={() => onSetAllAgentsOpen(false)}>
                ×
              </button>
            </div>
            <div className="dm-sheet-body">
              <div className="dm-roster-section">
                <div className="dm-section-label">{t("Personal Agents")}</div>
                {personalBots.map(renderRosterCard)}
              </div>

              {canManageCity && cityBots.length > 0 ? (
                <div className="dm-roster-section">
                  <div className="dm-section-label">{t("City Agents")}</div>
                  {cityBots.map(renderRosterCard)}
                </div>
              ) : null}
            </div>
            <div className="dm-sheet-foot">
              <button
                type="button"
                className="dm-pill-btn"
                onClick={() => {
                  onSetAllAgentsOpen(false);
                  onCreateBot(defaultNewScope);
                }}
              >
                + {t("New Agent")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
