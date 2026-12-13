import { type AppCommandSummary, RECAP_BOT, recapDelay } from "@pol/app-kit";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  agentToneOf,
  CITY_PASS_SCOPE_OPTIONS,
  CORE_CITY_MCP_PLUGINS,
  DEMOS_AGENT_TONES,
  DEMOS_BOT_SHAPES,
  type DemosAgentTone,
  type DemosBot,
  type DemosBotShape,
  type DemosCityPass,
  type DemosDeliverable,
  type DemosMemoryItem,
  type DemosRoutineItem,
  type DemosTaskDetail,
  encodeBotIconSpec,
  parseBotIconSpec,
  resolveBotConnectedPlugins,
  SYSTEM_PLUGIN_APPS,
} from "../model.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { BotLibrary } from "./library.tsx";
import { RecapControl } from "./recap-control.tsx";
import {
  botSummaryOf,
  botTitleOf,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  formatRoutineSubtitle,
  outcomeErrorMessage,
  pluginTitleOf,
} from "./shared.ts";
import type { BotEditorDraft, DemosUiActions, DemosUiState } from "./store.ts";
import { Versions } from "./versions.tsx";

const SHAPE_ROWS: readonly (readonly DemosBotShape[])[] = [
  DEMOS_BOT_SHAPES.slice(0, 4),
  DEMOS_BOT_SHAPES.slice(4, 8),
  DEMOS_BOT_SHAPES.slice(8, 12),
];
const TONE_ROWS: readonly (readonly DemosAgentTone[])[] = [DEMOS_AGENT_TONES.slice(0, 6), DEMOS_AGENT_TONES.slice(6, 12)];

export function BotEditorSheet({
  editor,
  availablePlugins,
  disabledPlugins,
  cityPass,
  busy,
  onPatch,
  onOpenConnectors,
  onGrantPass,
  onRevokePass,
  onSave,
  onClose,
  t,
}: {
  readonly editor: BotEditorDraft;
  readonly availablePlugins: readonly AppCommandSummary[];
  readonly disabledPlugins: readonly string[];
  readonly cityPass?: DemosCityPass;
  readonly busy: boolean;
  readonly onPatch: (patch: Partial<BotEditorDraft>) => void;
  readonly onOpenConnectors: () => void;
  readonly onGrantPass?: (botId: string, can: readonly string[]) => Promise<void> | void;
  readonly onRevokePass?: (botId: string) => Promise<void> | void;
  readonly onSave: (remove?: boolean) => void;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [selectedScopes, setSelectedScopes] = useState<readonly string[]>(() =>
    cityPass && cityPass.can.length > 0 ? cityPass.can : CITY_PASS_SCOPE_OPTIONS.map((item) => item.scope),
  );
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);
  const cityPassCap = cityPass?.cap;
  const cityPassCan = cityPass?.can;
  useEffect(() => {
    if (cityPassCap && cityPassCan && cityPassCan.length > 0) {
      setSelectedScopes(cityPassCan);
    }
  }, [cityPassCap, cityPassCan]);

  const toggleScope = (scope: string): void => {
    setSelectedScopes((prev) => (prev.includes(scope) ? prev.filter((item) => item !== scope) : [...prev, scope]));
  };

  const connectedCount = resolveBotConnectedPlugins({ plugins: editor.plugins }, availablePlugins, disabledPlugins).length;

  const parsedIcon = parseBotIconSpec({
    id: editor.id ?? "new-bot",
    role: editor.role,
    icon: editor.icon,
  });
  const selectedShape = parsedIcon.shape;
  const selectedTone = parsedIcon.tone;

  const selectShape = (nextShape: DemosBotShape): void => {
    onPatch({ icon: encodeBotIconSpec(nextShape, selectedTone) });
  };

  const selectTone = (nextTone: DemosAgentTone): void => {
    onPatch({ icon: encodeBotIconSpec(selectedShape, nextTone) });
  };

  const sheetTitle = editor.mode === "create" ? t("New Bot") : t("Bot Settings");

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={dialogRef}
        className="dm-sheet dm-creator-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={sheetTitle}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-creator-head">
          <h2 className="dm-action-title">{sheetTitle}</h2>
          <button type="button" className="dm-creator-close" aria-label={t("Close")} onClick={onClose}>
            ×
          </button>
        </div>

        <div className="dm-creator-body">
          <div className="dm-creator-preview">
            <BotAvatar shape={selectedShape} tone={selectedTone} className="dm-creator-preview-svg" />
          </div>

          <input
            className="dm-creator-input"
            type="text"
            aria-label={t("Bot name")}
            value={editor.name}
            placeholder={t("Bot name")}
            onChange={(e) => onPatch({ name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && editor.name.trim() !== "" && !busy) {
                e.preventDefault();
                onSave(false);
              }
            }}
          />

          {editor.mode === "edit" ? (
            <div className="dm-bot-meta-block">
              <input
                className="dm-creator-desc-input"
                type="text"
                aria-label={t("Description")}
                value={editor.description}
                disabled={!editor.custom}
                placeholder={t("Add a one-line description…")}
                onChange={(e) => onPatch({ description: e.target.value })}
              />
              <span className="dm-visibility-pill">{t("Only visible to coordinators")}</span>
            </div>
          ) : null}

          <fieldset className="dm-shape-picker" aria-label={t("Character")}>
            {SHAPE_ROWS.map((row, rowIdx) => (
              <div key={row[0] ?? rowIdx} className="dm-shape-row">
                {row.map((shapeId) => (
                  <button
                    key={shapeId}
                    type="button"
                    className="dm-shape-btn"
                    data-shape-choice={shapeId}
                    aria-label={shapeId}
                    aria-pressed={selectedShape === shapeId}
                    onClick={() => selectShape(shapeId)}
                  >
                    <BotAvatar shape={shapeId} tone={selectedTone} className="dm-shape-choice-svg" />
                  </button>
                ))}
              </div>
            ))}
          </fieldset>

          <fieldset className="dm-color-picker" aria-label={t("Color")}>
            {TONE_ROWS.map((row, rowIdx) => (
              <div key={row[0] ?? rowIdx} className="dm-color-row">
                {row.map((toneId) => (
                  <button
                    key={toneId}
                    type="button"
                    className="dm-color-dot"
                    data-tone={toneId}
                    data-tone-choice={toneId}
                    aria-label={toneId}
                    aria-pressed={selectedTone === toneId}
                    onClick={() => selectTone(toneId)}
                  >
                    <span className="dm-color-swatch" />
                  </button>
                ))}
              </div>
            ))}
          </fieldset>

          {editor.mode === "edit" ? (
            <section className="dm-bot-connectors-box" aria-label={t("Bot Connectors")}>
              <div className="dm-brain-head">
                <span>{t("Bot Connectors")}</span>
                <button type="button" className="dm-brain-link" onClick={onOpenConnectors}>
                  {t("Connect Apps")}
                </button>
              </div>
              <button type="button" className="dm-connector-notice-card" onClick={onOpenConnectors}>
                <span className="dm-drawer-glyph" aria-hidden="true">
                  ⚯
                </span>
                <span className="dm-work-main">
                  <span className="dm-work-title">{t("Uses all connected city MCP plugins")}</span>
                  <span className="dm-work-sub">{t("{count} connected", { count: connectedCount })}</span>
                </span>
                <span className="dm-drawer-chev" aria-hidden="true">
                  ›
                </span>
              </button>
            </section>
          ) : null}

          {editor.mode === "edit" && editor.id
            ? (() => {
                const editorBotId = editor.id;
                return (
                  <section className="dm-bot-connectors-box" aria-label={t("City Pass")}>
                    <div className="dm-brain-head">
                      <span>{t("City Pass")}</span>
                      <span className="dm-visibility-pill">{cityPass?.active ? t("Active") : t("Not issued")}</span>
                    </div>
                    {cityPass?.active ? (
                      <div className="dm-pass-meta">
                        <span className="dm-pass-id">{`${cityPass.who.slice(0, 18)}…`}</span>
                        <span className="dm-pass-id">{`${cityPass.cap.slice(0, 14)}…`}</span>
                      </div>
                    ) : null}
                    <div className="dm-lib-filters">
                      {CITY_PASS_SCOPE_OPTIONS.map((item) => (
                        <button
                          key={item.scope}
                          type="button"
                          className="dm-lib-pill"
                          aria-pressed={selectedScopes.includes(item.scope)}
                          onClick={() => toggleScope(item.scope)}
                        >
                          {t(item.label)}
                        </button>
                      ))}
                    </div>
                    <div className="dm-acts dm-pass-actions">
                      <button
                        type="button"
                        className="dm-pill-btn dm-pill-primary"
                        disabled={busy || selectedScopes.length === 0}
                        onClick={() => void onGrantPass?.(editorBotId, selectedScopes)}
                      >
                        {cityPass?.active ? t("Reissue") : t("Grant Pass")}
                      </button>
                      {cityPass?.active ? (
                        <button type="button" className="dm-pill-btn" disabled={busy} onClick={() => void onRevokePass?.(editorBotId)}>
                          {t("Revoke")}
                        </button>
                      ) : null}
                    </div>
                  </section>
                );
              })()
            : null}
        </div>

        <div className="dm-creator-foot">
          {editor.mode === "edit" && editor.id ? (
            <button type="button" className="dm-creator-btn dm-creator-cancel dm-delete-bot" disabled={busy} onClick={() => onSave(true)}>
              {t("Delete Bot…")}
            </button>
          ) : (
            <span />
          )}
          <div className="dm-acts">
            <button type="button" className="dm-creator-btn dm-creator-cancel" onClick={onClose}>
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="dm-creator-btn dm-creator-submit"
              disabled={busy || editor.name.trim() === ""}
              onClick={() => onSave(false)}
            >
              {editor.mode === "create" ? t("Create") : t("Save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ConnectorsSheet({
  availablePlugins,
  disabledPlugins,
  shellAppTitles,
  webEnabled,
  webLocked,
  mode,
  busy,
  configure,
  go,
  onClose,
  t,
}: {
  readonly availablePlugins: readonly AppCommandSummary[];
  readonly disabledPlugins: readonly string[];
  readonly shellAppTitles: ReadonlyMap<string, string>;
  readonly webEnabled: boolean;
  readonly webLocked: boolean;
  readonly mode: string;
  readonly busy: boolean;
  readonly configure: DemosFace["configure"];
  readonly go: DemosProps["go"];
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    sheetRef.current?.focus();
  }, []);

  const disabledSet = new Set(disabledPlugins);
  const byApp = new Map<string, { readonly app: string; readonly label: string; readonly commandCount: number }>();

  for (const p of availablePlugins) {
    if (SYSTEM_PLUGIN_APPS.has(p.app)) continue;
    byApp.set(p.app, {
      app: p.app,
      label: pluginTitleOf(p.app, p.title, shellAppTitles.get(p.app), t),
      commandCount: Object.keys(p.commands).length,
    });
  }
  if (byApp.size === 0) {
    for (const coreApp of CORE_CITY_MCP_PLUGINS) {
      byApp.set(coreApp, {
        app: coreApp,
        label: pluginTitleOf(coreApp, undefined, shellAppTitles.get(coreApp), t),
        commandCount: 0,
      });
    }
  }

  const pluginEntries = [...byApp.values()].sort((a, b) => a.label.localeCompare(b.label));
  const effectiveWeb = webEnabled && !webLocked;

  const togglePluginGlobal = (appName: string): void => {
    const nextDisabled = disabledSet.has(appName) ? disabledPlugins.filter((p) => p !== appName) : [...disabledPlugins, appName];
    void configure({ disabledPlugins: nextDisabled });
  };

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={sheetRef}
        className="dm-sheet dm-connectors-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t("Connect Apps")}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-sheet-head">
          <h2 className="dm-action-title">{t("Connect Apps")}</h2>
          <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={onClose}>
            ×
          </button>
        </div>

        <div className="dm-sheet-body">
          <section className="dm-brain-section">
            <div className="dm-brain-head">
              <span>{t("Capabilities & Services")}</span>
            </div>
            <div className="dm-drawer-card">
              <div className="dm-drawer-routine-row">
                <span className="dm-drawer-glyph" aria-hidden="true">
                  🌐
                </span>
                <div className="dm-work-main">
                  <strong className="dm-work-title">{t("Web Search")}</strong>
                  <span className="dm-work-sub">{webLocked ? t("Private · Web Locked") : effectiveWeb ? t("On") : t("Off")}</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  className="dm-switch"
                  aria-checked={effectiveWeb}
                  aria-label={t("Web Search")}
                  disabled={busy || webLocked}
                  onClick={() => void configure({ webEnabled: !webEnabled })}
                >
                  <span className="dm-switch-thumb" />
                </button>
              </div>

              <div className="dm-drawer-routine-row">
                <span className="dm-drawer-glyph" aria-hidden="true">
                  ☁
                </span>
                <div className="dm-work-main">
                  <strong className="dm-work-title">{t("Cloud Computer & AI")}</strong>
                  <span className="dm-work-sub">{mode === "agent" ? t("Active") : t("Unavailable")}</span>
                </div>
                <button
                  type="button"
                  className="dm-pill-btn"
                  onClick={() => {
                    onClose();
                    go("/embassy/capabilities");
                  }}
                >
                  {t("Embassy")}
                </button>
              </div>
            </div>
          </section>

          <section className="dm-brain-section">
            <div className="dm-brain-head">
              <span>{t("City MCP Plugins")}</span>
              <span className="dm-badge" data-tone="ok">
                {t("Auto-Ready")}
              </span>
            </div>
            <div className="dm-drawer-card">
              {pluginEntries.map((entry) => {
                const isConnected = !disabledSet.has(entry.app);
                return (
                  <div key={entry.app} className="dm-drawer-routine-row dm-plugin-toggle" data-plugin-app={entry.app}>
                    <div className="dm-work-main">
                      <span className="dm-work-title">{entry.label}</span>
                      <span className="dm-work-sub">
                        {entry.commandCount > 0 ? t("{count} MCP commands", { count: entry.commandCount }) : t("MCP Ready")}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      className="dm-switch"
                      aria-checked={isConnected}
                      aria-label={entry.label}
                      disabled={busy}
                      onClick={() => togglePluginGlobal(entry.app)}
                    >
                      <span className="dm-switch-thumb" />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

interface AgentBrainDrawerProps {
  readonly restore: DemosFace["restore"];
  readonly branchCheckpoint: DemosFace["branchCheckpoint"];
  readonly activeBot: DemosBot;
  readonly activeTask?: DemosTaskDetail;
  readonly libraryTasks: readonly DemosTaskDetail[];
  readonly starredItems: readonly string[];
  readonly configure: DemosFace["configure"];
  readonly useFile: DemosProps["useFile"];
  readonly deliverables: readonly DemosDeliverable[];
  readonly memories: readonly DemosMemoryItem[];
  readonly routines: readonly DemosRoutineItem[];
  readonly webLocked: boolean;
  readonly busy: boolean;
  readonly mode: string;
  readonly ui: DemosUiState;
  readonly uiActions: DemosUiActions;
  readonly deleteMemory: DemosFace["deleteMemory"];
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly runRoutine: DemosFace["runRoutine"];
  readonly canManageCity: boolean;
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function AgentBrainDrawer({
  restore,
  branchCheckpoint,
  activeBot,
  activeTask,
  libraryTasks,
  starredItems,
  configure,
  useFile,
  deliverables,
  memories,
  routines,
  webLocked,
  busy,
  mode,
  ui,
  uiActions,
  deleteMemory,
  saveRoutine,
  runRoutine,
  canManageCity,
  go,
  toast,
  t,
}: AgentBrainDrawerProps): ReactNode {
  const botTitle = botTitleOf(activeBot, t);
  const tone = agentToneOf(activeBot);
  const botMemories = memories.filter((m) => m.bot === activeBot.id);
  const botRoutines = routines.filter((r) => r.bot === activeBot.id);
  const canRecap = activeBot.id === RECAP_BOT && activeBot.scope === "city" && mode === "agent" && canManageCity;
  const recap = botRoutines.find((r) => recapDelay(r.schedule) !== undefined);

  const handleForgetMemory = async (id: string): Promise<void> => {
    const res = await deleteMemory({ id, bot: activeBot.id });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t remove memory. Try again.")), true);
    }
  };

  const handleToggleRoutine = async (routine: DemosRoutineItem): Promise<void> => {
    const res = await saveRoutine({
      id: routine.id,
      bot: routine.bot,
      name: routine.name,
      prompt: routine.prompt,
      enabled: !routine.enabled,
      ...(routine.schedule ? { schedule: routine.schedule } : {}),
      ...(routine.eventType ? { eventType: routine.eventType } : {}),
    });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t save routine. Try again.")), true);
    }
  };

  const prefillSuggestion = (promptText: string): void => {
    uiActions.setDraft(activeBot.id, promptText);
  };

  const taskStatus = () => {
    if (mode === "none") return t("Unavailable");
    switch (activeTask?.state) {
      case "queued":
        return t("Task queued");
      case "running":
        return t("Task in progress");
      case "waiting_approval":
        return activeTask.question || activeTask.pending?.tool === "ask_owner" ? t("Waiting for your answer") : t("Waiting for approval");
      case "done":
        return t("Task completed");
      case "failed":
        return t("Task failed");
      case "stopped":
        return t("Task stopped");
      default:
        return t("No task selected");
    }
  };

  return (
    <aside className="dm-drawer" aria-label={t("Agent Brain")}>
      <div className="dm-drawer-top">
        <button
          type="button"
          className="dm-icon-pill"
          aria-label={t("Settings")}
          title={t("Settings")}
          onClick={() => uiActions.openEditBot(activeBot, botTitle, botSummaryOf(activeBot, t))}
        >
          <DrawerIcon icon="settings" />
        </button>
        <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={() => uiActions.setDrawerOpen(false)}>
          <DrawerIcon icon="close" />
        </button>
      </div>

      <div className="dm-brain-hero">
        <span className="dm-hero-avatar" data-tone={tone}>
          <BotAvatar bot={activeBot} className="dm-drawer-bot-svg" />
        </span>
        <div className="dm-acts">
          <strong className="dm-hero-name">{botTitle}</strong>
          {activeBot.pending ? <Unsent pending={true} /> : null}
        </div>

        <nav className="dm-seg-bar" aria-label={t("Agent Brain")}>
          <button
            type="button"
            className="dm-seg-btn"
            aria-pressed={ui.drawerTab !== "library"}
            onClick={() => uiActions.setDrawerTab("activity")}
          >
            {t("Activity")}
          </button>
          <button
            type="button"
            className="dm-seg-btn"
            aria-pressed={ui.drawerTab === "library"}
            onClick={() => uiActions.setDrawerTab("library")}
          >
            {t("Library")}
          </button>
        </nav>
      </div>

      <div className="dm-drawer-scroll">
        {ui.drawerTab !== "library" ? (
          <>
            {deliverables.length > 0 && activeTask ? (
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Outputs")}</span>
                </div>
                <div className="dm-drawer-card">
                  {deliverables.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className="dm-drawer-item"
                      onClick={() => uiActions.openCanvas({ job: activeTask.job, deliverableId: d.id })}
                    >
                      <span className="dm-drawer-glyph" aria-hidden="true">
                        <DrawerIcon icon="page" />
                      </span>
                      <span className="dm-work-main">
                        <span className="dm-work-title" dir="auto">
                          {d.title}
                        </span>
                        <span className="dm-work-sub">{deliverableKindLabel(d.kind, t)}</span>
                      </span>
                      <span className="dm-drawer-chev" aria-hidden="true">
                        ›
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {activeTask?.checkpoints.length ? (
              <Versions
                key={activeTask.job}
                task={activeTask}
                busy={busy || mode !== "agent"}
                restore={restore}
                branchCheckpoint={branchCheckpoint}
                toast={toast}
                t={t}
              />
            ) : null}

            {canRecap || botRoutines.length > 0 ? (
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Routines")}</span>
                </div>
                <div className="dm-drawer-card">
                  {botRoutines
                    .filter((r) => r !== recap)
                    .map((rt) => (
                      <div key={rt.id} className="dm-drawer-routine-row" data-routine-id={rt.id}>
                        <span className="dm-drawer-glyph" aria-hidden="true">
                          <DrawerIcon icon="routine" />
                        </span>
                        <div className="dm-work-main">
                          <strong className="dm-work-title" dir="auto">
                            {rt.name}
                          </strong>
                          <span className="dm-work-sub">{formatRoutineSubtitle(rt, t)}</span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          className="dm-switch"
                          aria-checked={rt.enabled}
                          aria-label={rt.name}
                          disabled={busy}
                          onClick={() => void handleToggleRoutine(rt)}
                        >
                          <span className="dm-switch-thumb" />
                        </button>
                      </div>
                    ))}
                  {canRecap ? (
                    <RecapControl
                      {...(recap ? { routine: recap } : {})}
                      save={saveRoutine}
                      run={runRoutine}
                      busy={busy}
                      go={go}
                      toast={toast}
                      t={t}
                    />
                  ) : null}
                </div>
              </section>
            ) : null}

            {!ui.suggestionsHidden ? (
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Suggestions")}</span>
                  <button type="button" className="dm-drawer-hide-btn" onClick={() => uiActions.setSuggestionsHidden(true)}>
                    {t("Hide")}
                  </button>
                </div>
                <div className="dm-drawer-card">
                  {botRoutines.length === 0 ? (
                    <button
                      type="button"
                      className="dm-drawer-item"
                      onClick={() =>
                        prefillSuggestion(
                          t("Help me set up a routine. Ask me what it should do, when it should run, and suggest a few ideas."),
                        )
                      }
                    >
                      <span className="dm-drawer-glyph" aria-hidden="true">
                        <DrawerIcon icon="routine" />
                      </span>
                      <span className="dm-work-title">{t("Create Routine")}</span>
                    </button>
                  ) : null}

                  {activeBot.id === "content" || activeBot.role === "editor" ? (
                    <button
                      type="button"
                      className="dm-drawer-item"
                      onClick={() =>
                        prefillSuggestion(
                          t(
                            "Synthesize this talk recording and slide deck into an illustrated article. Let’s align on the editorial angle first.",
                          ),
                        )
                      }
                    >
                      <span className="dm-drawer-glyph" aria-hidden="true">
                        <DrawerIcon icon="page" />
                      </span>
                      <span className="dm-work-title">{t("Synthesize Recording & Slides")}</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="dm-drawer-item"
                    onClick={() =>
                      prefillSuggestion(t("Check upcoming city events and ask me which session needs notices, room checks, or materials."))
                    }
                  >
                    <span className="dm-drawer-glyph" aria-hidden="true">
                      <DrawerIcon icon="calendar" />
                    </span>
                    <span className="dm-work-title">{t("Connect to Events")}</span>
                  </button>
                </div>
              </section>
            ) : null}

            <section className="dm-brain-section">
              <div className="dm-brain-head">
                <span>{t("Task Status")}</span>
              </div>
              <div className="dm-computer-card">
                <div className="dm-work-main">
                  <strong className="dm-work-title">{t("Bot’s Computer")}</strong>
                  <span className="dm-work-sub">{taskStatus()}</span>
                  {webLocked ? <span className="dm-work-sub">{t("Private · Web Locked")}</span> : null}
                </div>
              </div>
            </section>
          </>
        ) : (
          <BotLibrary
            bot={activeBot.id}
            tasks={libraryTasks}
            activeJob={activeTask?.job}
            memories={botMemories}
            starredItems={starredItems}
            useFile={useFile}
            busy={busy}
            ui={ui}
            uiActions={uiActions}
            configure={configure}
            forget={handleForgetMemory}
            toast={toast}
            t={t}
          />
        )}
      </div>
    </aside>
  );
}
