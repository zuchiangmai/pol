import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { projectDockSidebarBots } from "../bots.ts";
import { agentToneOf, type DemosBot, type DemosSnapshot } from "../model.ts";
import type { DemosSettingsTab } from "../palette-model.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { botTitleOf, type DemosFace, type DemosProps, type DemosTranslator } from "./shared.ts";
import { formatModShortcut } from "./shortcuts.ts";

export function KeyboardShortcutsDialog({
  open,
  apple,
  onClose,
  t,
}: {
  readonly open: boolean;
  readonly apple: boolean;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) dialogRef.current?.focus();
  }, [open]);

  if (!open) return null;

  const rows: readonly { readonly id: string; readonly label: string; readonly keys: readonly string[] }[] = [
    { id: "palette", label: t("Open Command Palette"), keys: [formatModShortcut(apple, "K")] },
    {
      id: "switch",
      label: t("Switch Bot or Group Chat"),
      keys: [`${formatModShortcut(apple, "1")}–${formatModShortcut(apple, "9")}`],
    },
    { id: "navigate", label: t("Navigate Items"), keys: ["↑", "↓"] },
    { id: "select", label: t("Open Selected"), keys: ["↵"] },
    { id: "find", label: t("Find in Chat"), keys: [formatModShortcut(apple, "F")] },
    { id: "shortcuts", label: t("Keyboard Shortcuts"), keys: [formatModShortcut(apple, "/")] },
    { id: "close", label: t("Close Dialog"), keys: ["Esc"] },
  ];

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={dialogRef}
        className="dm-sheet dm-shortcuts-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t("Keyboard Shortcuts")}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-sheet-head">
          <h2 className="dm-action-title">{t("Keyboard Shortcuts")}</h2>
          <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={onClose}>
            <DrawerIcon icon="close" />
          </button>
        </div>
        <div className="dm-sheet-body">
          <div className="dm-drawer-card dm-shortcuts-list">
            {rows.map((row) => (
              <div key={row.id} className="dm-shortcut-row" data-shortcut-id={row.id}>
                <span className="dm-work-title">{row.label}</span>
                <span className="dm-shortcut-keys">
                  {row.keys.map((key) => (
                    <kbd key={key} className="dm-palette-kbd">
                      {key}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function isGeneratedBotId(id: string): boolean {
  return id.startsWith("self-bot-") || /^self-[a-z0-9-]+-[0-9a-f]{24}$/.test(id);
}

function BotOrganizationRow({
  bot,
  groupName,
  isHidden,
  canHide,
  activeBotId,
  fallbackBotId,
  hiddenBots,
  locked,
  configure,
  toast,
  t,
}: {
  readonly bot: DemosBot;
  readonly groupName: string;
  readonly isHidden: boolean;
  readonly canHide: boolean;
  readonly activeBotId: string;
  readonly fallbackBotId: string | undefined;
  readonly hiddenBots: readonly string[];
  readonly locked: boolean;
  readonly configure: DemosFace["configure"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}): ReactNode {
  const [draftGroup, setDraftGroup] = useState(groupName);
  useEffect(() => {
    setDraftGroup(groupName);
  }, [groupName]);

  const title = botTitleOf(bot, t);

  const commitGroup = async (raw: string): Promise<void> => {
    const trimmed = raw.trim();
    setDraftGroup(trimmed);
    if (locked || trimmed === groupName) return;
    const res = await configure({ botGroup: { bot: bot.id, name: trimmed } });
    if (!res.ok) {
      setDraftGroup(groupName);
      toast(t("Couldn’t save Agent settings. Try again."), true);
    }
  };

  const toggleVisibility = (): void => {
    if (locked) return;
    if (isHidden) {
      void configure({ hiddenBots: hiddenBots.filter((id) => id !== bot.id) });
      return;
    }
    if (!canHide) {
      toast(t("Keep at least one Bot in the sidebar."), true);
      return;
    }
    const nextHidden = [...hiddenBots.filter((id) => id !== bot.id), bot.id];
    if (bot.id === activeBotId && fallbackBotId) {
      void configure({ bot: fallbackBotId, hiddenBots: nextHidden });
    } else {
      void configure({ hiddenBots: nextHidden });
    }
  };

  return (
    <div className="dm-settings-bot-row" data-settings-bot={bot.id}>
      <span className="dm-palette-lead" data-tone={agentToneOf(bot)}>
        <BotAvatar bot={bot} className="dm-palette-avatar" />
      </span>
      <div className="dm-settings-bot-main">
        <span className="dm-work-title" dir="auto">
          {title}
        </span>
        {!isGeneratedBotId(bot.id) ? <code className="dm-code-chip">@{bot.id}</code> : null}
      </div>
      <input
        type="text"
        className="dm-input dm-settings-group-input"
        aria-label={t("Group")}
        placeholder={t("Group")}
        list="dm-settings-group-names"
        maxLength={48}
        disabled={locked}
        value={draftGroup}
        onChange={(event) => setDraftGroup(event.target.value)}
        onBlur={(event) => void commitGroup(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void commitGroup(event.currentTarget.value);
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraftGroup(groupName);
            event.currentTarget.blur();
          }
        }}
      />
      <button
        type="button"
        role="switch"
        className="dm-switch"
        aria-checked={!isHidden}
        aria-label={isHidden ? t("Show in Sidebar") : t("Hide from Sidebar")}
        title={isHidden ? t("Show in Sidebar") : t("Hide from Sidebar")}
        disabled={locked}
        onClick={toggleVisibility}
      >
        <span className="dm-switch-thumb" />
      </button>
    </div>
  );
}

export function DemosSettingsDialog({
  tab,
  snap,
  ownerDisplay,
  ownerHandle,
  cityName,
  groupChatEnabled,
  locked,
  onChangeTab,
  onClose,
  configure,
  onOpenConnectors,
  workConsent,
  onToggleWorkConsent,
  go,
  toast,
  t,
}: {
  readonly tab: DemosSettingsTab | null;
  readonly snap: DemosSnapshot;
  readonly ownerDisplay: string;
  readonly ownerHandle?: string;
  readonly cityName: string;
  readonly groupChatEnabled: boolean;
  readonly locked: boolean;
  readonly onChangeTab: (tab: DemosSettingsTab) => void;
  readonly onClose: () => void;
  readonly configure: DemosFace["configure"];
  readonly onOpenConnectors: () => void;
  readonly workConsent?: boolean | undefined;
  readonly onToggleWorkConsent?: ((nextEnabled: boolean) => Promise<boolean>) | undefined;
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}): ReactNode {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [consentBusy, setConsentBusy] = useState(false);

  useEffect(() => {
    if (tab) dialogRef.current?.focus();
  }, [tab]);

  const projected = useMemo(
    () =>
      projectDockSidebarBots({
        bots: snap.bots,
        pinnedBots: snap.pinnedBots,
        hiddenBots: snap.hiddenBots,
        botOrder: snap.botOrder,
        activeBotId: snap.activeBot.id,
      }),
    [snap.bots, snap.pinnedBots, snap.hiddenBots, snap.botOrder, snap.activeBot.id],
  );

  if (!tab) return null;

  const hiddenSet = new Set(projected.hidden.map((b) => b.id));
  const botGroups = snap.botGroups ?? {};
  const groupNames = [
    ...new Set(
      Object.values(botGroups)
        .map((g) => g.trim())
        .filter(Boolean),
    ),
  ];
  const resolvedMainBot =
    (snap.mainBot && snap.bots.some((b) => b.id === snap.mainBot) ? snap.mainBot : undefined) ??
    snap.bots.find((b) => b.id === "pol")?.id ??
    snap.bots[0]?.id ??
    "";

  const personalTelegramRows = (snap.imChannels ?? []).filter((c) => c.platform === "telegram" && c.owner === snap.me && c.bot !== "city");
  const connectedTelegram = personalTelegramRows.filter((c) => c.enabled && c.status === "connected");

  const activeTasksCount = snap.tasks.filter((tk) => tk.state === "running" || tk.state === "queued").length;
  const reviewTasksCount = snap.tasks.filter((tk) => tk.state === "waiting_approval").length;
  const enabledRoutinesCount = snap.routines.filter((rt) => rt.enabled).length;

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={dialogRef}
        className="dm-sheet dm-settings-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t("Settings")}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-sheet-head">
          <h2 className="dm-action-title">{t("Settings")}</h2>
          <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={onClose}>
            <DrawerIcon icon="close" />
          </button>
        </div>

        <div className="dm-settings-tabs-wrap">
          <nav className="dm-seg-bar" aria-label={t("Settings")}>
            <button
              type="button"
              className="dm-seg-btn"
              data-settings-tab="general"
              aria-pressed={tab === "general"}
              onClick={() => onChangeTab("general")}
            >
              {t("General")}
            </button>
            <button
              type="button"
              className="dm-seg-btn"
              data-settings-tab="account"
              aria-pressed={tab === "account"}
              onClick={() => onChangeTab("account")}
            >
              {t("Account", { $ctx: "palette.settings" })}
            </button>
            <button
              type="button"
              className="dm-seg-btn"
              data-settings-tab="usage"
              aria-pressed={tab === "usage"}
              onClick={() => onChangeTab("usage")}
            >
              {t("Usage")}
            </button>
          </nav>
        </div>

        <div className="dm-sheet-body">
          {tab === "general" ? (
            <>
              {snap.bots.length > 0 ? (
                <section className="dm-brain-section">
                  <div className="dm-brain-head">
                    <span>{t("Main Bot")}</span>
                  </div>
                  <div className="dm-drawer-card">
                    <div className="dm-drawer-routine-row">
                      <span className="dm-work-title">{t("Main Bot")}</span>
                      <select
                        className="dm-settings-select"
                        aria-label={t("Main Bot")}
                        disabled={locked}
                        value={resolvedMainBot}
                        onChange={(event) => {
                          const nextMain = event.target.value;
                          void configure({ mainBot: nextMain }).then((res) => {
                            if (!res.ok) toast(t("Couldn’t save Agent settings. Try again."), true);
                          });
                        }}
                      >
                        {snap.bots.map((bot) => (
                          <option key={bot.id} value={bot.id}>
                            {botTitleOf(bot, t)}
                          </option>
                        ))}
                      </select>
                    </div>
                    {snap.canManageCity && !snap.cityClosed && onToggleWorkConsent && workConsent !== undefined ? (
                      <div className="dm-drawer-routine-row">
                        <span className="dm-work-title">{t("Public Work Replies")}</span>
                        <button
                          type="button"
                          role="switch"
                          className="dm-switch"
                          data-settings-work-consent="true"
                          aria-checked={workConsent}
                          aria-label={t("Public Work Replies")}
                          disabled={locked || consentBusy || !resolvedMainBot}
                          onClick={() => {
                            if (consentBusy || !resolvedMainBot) return;
                            setConsentBusy(true);
                            void onToggleWorkConsent(!workConsent)
                              .then((ok) => {
                                if (!ok) toast(t("Couldn’t save Agent settings. Try again."), true);
                              })
                              .finally(() => setConsentBusy(false));
                          }}
                        >
                          <span className="dm-switch-thumb" />
                        </button>
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : null}

              {projected.orderedAll.length > 0 ? (
                <section className="dm-brain-section">
                  <div className="dm-brain-head">
                    <span>{t("Sidebar")}</span>
                  </div>
                  <datalist id="dm-settings-group-names">
                    {groupNames.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                  <div className="dm-drawer-card">
                    {projected.orderedAll.map((bot) => {
                      const isHidden = hiddenSet.has(bot.id);
                      const fallback = projected.visible.find((item) => item.id !== bot.id)?.id;
                      const groupName = Object.hasOwn(botGroups, bot.id) ? (botGroups[bot.id] ?? "") : "";
                      return (
                        <BotOrganizationRow
                          key={bot.id}
                          bot={bot}
                          groupName={groupName}
                          isHidden={isHidden}
                          canHide={projected.visible.length > 1}
                          activeBotId={snap.activeBot.id}
                          fallbackBotId={fallback}
                          hiddenBots={snap.hiddenBots}
                          locked={locked}
                          configure={configure}
                          toast={toast}
                          t={t}
                        />
                      );
                    })}
                  </div>
                </section>
              ) : null}

              <section className="dm-brain-section">
                <div className="dm-drawer-card">
                  <button
                    type="button"
                    className="dm-drawer-item"
                    onClick={() => {
                      onClose();
                      go("/settings/hall/lang");
                    }}
                  >
                    <span className="dm-work-title">{t("Language")}</span>
                    <span className="dm-drawer-chev" aria-hidden="true">
                      ›
                    </span>
                  </button>
                  <button
                    type="button"
                    className="dm-drawer-item"
                    onClick={() => {
                      onClose();
                      go("/settings");
                    }}
                  >
                    <span className="dm-work-title">{t("City Settings")}</span>
                    <span className="dm-drawer-chev" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </div>
              </section>
            </>
          ) : tab === "account" ? (
            <>
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Account", { $ctx: "palette.settings" })}</span>
                </div>
                <div className="dm-drawer-card">
                  <div className="dm-drawer-routine-row">
                    <div className="dm-work-main">
                      <strong className="dm-work-title" dir="auto">
                        {ownerDisplay}
                      </strong>
                      {ownerHandle || cityName ? (
                        <span className="dm-work-sub" dir="auto">
                          {[ownerHandle ? `@${ownerHandle.replace(/^@+/, "")}` : "", cityName].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="dm-pill-btn"
                      onClick={() => {
                        onClose();
                        go("/me");
                      }}
                    >
                      {t("Open Account")}
                    </button>
                  </div>
                </div>
              </section>

              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>Telegram</span>
                </div>
                <div className="dm-drawer-card">
                  <div className="dm-drawer-routine-row">
                    <span className="dm-drawer-glyph" aria-hidden="true">
                      <DrawerIcon icon="telegram" />
                    </span>
                    <div className="dm-work-main">
                      <strong className="dm-work-title">Telegram</strong>
                      <span className="dm-work-sub" dir="auto">
                        {connectedTelegram.length > 0
                          ? connectedTelegram.map((c) => (c.botUsername ? `@${c.botUsername}` : c.bot)).join(", ")
                          : t("Not connected")}
                      </span>
                    </div>
                    <button type="button" className="dm-pill-btn" onClick={onOpenConnectors}>
                      {t("Connect Apps")}
                    </button>
                  </div>
                </div>
              </section>
            </>
          ) : (
            <>
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Usage")}</span>
                </div>
                <div className="dm-drawer-card">
                  <div className="dm-drawer-routine-row">
                    <span className="dm-work-title">{t("Bots")}</span>
                    <strong className="dm-settings-stat">{snap.bots.length}</strong>
                  </div>
                  <div className="dm-drawer-routine-row">
                    <span className="dm-work-title">{t("Active Tasks")}</span>
                    <strong className="dm-settings-stat">{activeTasksCount}</strong>
                  </div>
                  <div className="dm-drawer-routine-row">
                    <span className="dm-work-title">{t("Waiting for Review")}</span>
                    <strong className="dm-settings-stat">{reviewTasksCount}</strong>
                  </div>
                  <div className="dm-drawer-routine-row">
                    <span className="dm-work-title">{t("Routines")}</span>
                    <strong className="dm-settings-stat">{enabledRoutinesCount}</strong>
                  </div>
                  {groupChatEnabled ? (
                    <div className="dm-drawer-routine-row">
                      <span className="dm-work-title">{t("Group Chats")}</span>
                      <strong className="dm-settings-stat">{(snap.groups ?? []).length}</strong>
                    </div>
                  ) : null}
                </div>
              </section>

              <section className="dm-brain-section">
                <div className="dm-drawer-card">
                  <button
                    type="button"
                    className="dm-drawer-item"
                    onClick={() => {
                      onClose();
                      go("/embassy/quota");
                    }}
                  >
                    <span className="dm-work-title">{t("AI Quota")}</span>
                    <span className="dm-drawer-chev" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
