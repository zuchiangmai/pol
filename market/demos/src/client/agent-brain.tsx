import { type AppCommandSummary, draftSchedule, recapDelay } from "@pol/app-kit";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  ARTICLE_OPENINGS,
  agentToneOf,
  CORE_CITY_MCP_PLUGINS,
  DEMOS_AGENT_TONES,
  DEMOS_BOT_SHAPES,
  type DemosAgentTone,
  type DemosBot,
  type DemosBotShape,
  type DemosDeliverable,
  type DemosMemoryItem,
  type DemosMemoryKind,
  type DemosRoutineItem,
  type DemosTaskDetail,
  encodeBotIconSpec,
  isLearnedMemory,
  MEMORY_KINDS,
  parseBotIconSpec,
  resolveBotConnectedPlugins,
  SYSTEM_PLUGIN_APPS,
} from "../model.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { EventDrafts } from "./event-drafts.tsx";
import { LearningPanel, type LearningPanelProps } from "./learning-panel.tsx";
import { BotLibrary } from "./library.tsx";
import { memoryKindLabel, openingLabel } from "./memory-review.tsx";
import {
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
  busy,
  onPatch,
  onOpenConnectors,
  onSave,
  onClose,
  t,
}: {
  readonly editor: BotEditorDraft;
  readonly availablePlugins: readonly AppCommandSummary[];
  readonly disabledPlugins: readonly string[];
  readonly busy: boolean;
  readonly onPatch: (patch: Partial<BotEditorDraft>) => void;
  readonly onOpenConnectors: () => void;
  readonly onSave: (remove?: boolean) => void;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const nameRef = useRef<HTMLInputElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (avatarRef.current?.ariaExpanded === "true") avatarRef.current.focus();
    else {
      nameRef.current?.focus();
      nameRef.current?.select();
    }
  }, []);
  const connectedCount = resolveBotConnectedPlugins(editor, availablePlugins, disabledPlugins).length;

  const parsedIcon = parseBotIconSpec({
    id: editor.id ?? "new-bot",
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
        className="dm-sheet dm-creator-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={sheetTitle}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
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
          <button
            ref={avatarRef}
            type="button"
            className="dm-creator-preview"
            aria-label={t("Edit Bot avatar")}
            aria-expanded={editor.choosingAvatar ?? false}
            onClick={() => onPatch({ choosingAvatar: !editor.choosingAvatar })}
          >
            <BotAvatar shape={selectedShape} tone={selectedTone} className="dm-creator-preview-svg" />
            <span className="dm-avatar-pencil">
              <DrawerIcon icon="edit" />
            </span>
          </button>

          <input
            ref={nameRef}
            maxLength={120}
            dir="auto"
            className="dm-creator-input"
            type="text"
            aria-label={t("Bot name")}
            value={editor.name}
            placeholder={t("Bot name")}
            onChange={(e) => onPatch({ name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && editor.name.trim() !== "" && !busy) {
                e.preventDefault();
                onSave(false);
              }
            }}
          />

          {editor.choosingAvatar ? (
            <>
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
            </>
          ) : null}

          <label className="dm-creator-field">
            <span className="dm-creator-label">{t("Instructions")}</span>
            <textarea
              className="dm-creator-prompt"
              rows={3}
              maxLength={4000}
              dir="auto"
              aria-label={t("Instructions")}
              placeholder={t("Add an instruction…")}
              value={editor.prompt}
              onChange={(e) => onPatch({ prompt: e.target.value })}
            />
          </label>

          {editor.mode === "edit" && editor.id ? (
            <div className="dm-bot-connectors-box">
              <button type="button" className="dm-bot-setting" onClick={onOpenConnectors}>
                <DrawerIcon icon="apps" />
                <span>{t("Connect Apps")}</span>
                <span className="dm-work-sub">{t("{count} connected", { count: connectedCount })}</span>
                <DrawerIcon icon="chevron" />
              </button>
            </div>
          ) : null}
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

  const [connectionError, setConnectionError] = useState("");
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
    void configure({ disabledPlugins: nextDisabled }).then((r) =>
      setConnectionError(r.ok ? "" : t(outcomeErrorMessage(r, "Couldn’t save Agent settings. Try again."))),
    );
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
              {connectionError ? <div role="alert">{connectionError}</div> : null}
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

function MemoryContent({ item, t }: { readonly item: DemosMemoryItem; readonly t: DemosTranslator }): ReactNode {
  const kind = memoryKindLabel(item.kind ?? "general", t);
  const source = item.origin === "owner" ? t("Via your account") : item.origin === "agent" ? t("From Bot") : t("Unknown source");
  const hasTopic = item.kind !== "article" && item.topic !== "General" && item.topic !== "";
  return (
    <div className="dm-work-main">
      <strong className="dm-work-title" dir="auto">
        {hasTopic ? item.topic : kind}
      </strong>
      <span className="dm-memory-body" dir="auto">
        {item.kind === "article" ? openingLabel(item.text, t) : item.text}
      </span>
      <span className="dm-work-sub">{hasTopic ? [kind, source].join(" · ") : source}</span>
      {item.tainted ? (
        <span className="dm-badge" data-tone="warn">
          {t("Private")}
        </span>
      ) : null}
    </div>
  );
}

function LearnedMemory({
  item,
  disabled,
  saveMemory,
  remove,
  toast,
  t,
}: Pick<AgentBrainDrawerProps, "saveMemory" | "toast" | "t"> & {
  readonly item: DemosMemoryItem;
  readonly disabled: boolean;
  readonly remove: (id: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const editing = draft !== undefined;
  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);
  const title =
    item.topic === "Work habits"
      ? t("Work habits")
      : item.topic === "People"
        ? t("People")
        : item.topic === "Long-term goals"
          ? t("Long-term goals")
          : t("Preferences");
  const text = draft?.trim();
  const save = async () => {
    if (!text || saving || disabled || item.text === text) return;
    setSaving(true);
    try {
      const result = await saveMemory({ bot: item.bot, id: item.id, text });
      if (result.ok) setDraft(undefined);
      else toast(t(outcomeErrorMessage(result, "Couldn’t save memory. Try again.")), true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="dm-work-main">
      <strong className="dm-work-title">{title}</strong>
      {editing ? (
        <textarea
          ref={field}
          className="dm-memory-text"
          dir="auto"
          rows={3}
          maxLength={240}
          aria-label={title}
          value={draft}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value.replace(/[\r\n]+/g, " "))}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.stopPropagation();
            setDraft(undefined);
          }}
        />
      ) : (
        <span className="dm-memory-body" dir="auto">
          {item.text}
        </span>
      )}
      <div className="dm-brain-head">
        <span className="dm-work-sub">{item.origin === "owner" ? t("Edited by you") : t("From chats and tasks")}</span>
        <div className="dm-acts">
          {editing ? (
            <>
              <button type="button" className="dm-mini-link" disabled={saving} onClick={() => setDraft(undefined)}>
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="dm-mini-link"
                disabled={disabled || saving || !text || text === item.text}
                onClick={() => void save()}
              >
                {t("Save")}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => setDraft(item.text)}>
                {t("Edit")}
              </button>
              <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => void remove(item.id)}>
                {t("Remove")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface AgentBrainDrawerProps {
  readonly learning: Omit<LearningPanelProps, "t"> | undefined;
  readonly onRename: (name: string) => Promise<boolean>;
  readonly renameDisabled: boolean;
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
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly runRoutine: DemosFace["runRoutine"];
  readonly saveMemory: DemosFace["saveMemory"];
  readonly deleteMemory: DemosFace["deleteMemory"];
  readonly canManageCity: boolean;
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function AgentBrainDrawer({
  learning,
  onRename,
  renameDisabled,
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
  saveRoutine,
  runRoutine,
  saveMemory,
  deleteMemory,
  canManageCity,
  toast,
  t,
}: AgentBrainDrawerProps): ReactNode {
  const botTitle = botTitleOf(activeBot, t);
  const tone = agentToneOf(activeBot);
  const botRoutines = routines.filter((r) => r.bot === activeBot.id && recapDelay(r.schedule) === undefined && !draftSchedule(r.schedule));
  const eventRule = routines.find((r) => r.bot === activeBot.id && draftSchedule(r.schedule));

  const canEditMemories = activeBot.scope === "self" && canManageCity;
  const panel = ui.drawerTab === "learning" ? learning : undefined;

  const [memoryFormOpen, setMemoryFormOpen] = useState(false);
  const [kind, setKind] = useState<DemosMemoryKind>("general");
  const [opening, setOpening] = useState("");
  const [memoryTopic, setMemoryTopic] = useState("");
  const [memoryText, setMemoryText] = useState("");
  const [memorySaving, setMemorySaving] = useState(false);
  const [removingMemoryId, setRemovingMemoryId] = useState<string | null>(null);

  const closeMemoryForm = () => {
    setKind("general");
    setOpening("");
    setMemoryTopic("");
    setMemoryText("");
    setMemoryFormOpen(false);
  };
  const text = kind === "article" ? opening : memoryText.trim();
  const handleSaveMemory = async (): Promise<void> => {
    if (!text || memorySaving || removingMemoryId !== null || busy || !canEditMemories) return;
    setMemorySaving(true);
    try {
      const topic = kind === "article" ? "" : memoryTopic.trim();
      const res = await saveMemory({
        bot: activeBot.id,
        text,
        ...(kind !== "general" ? { kind } : {}),
        ...(topic ? { topic } : {}),
      });
      if (!res.ok) {
        toast(t(outcomeErrorMessage(res, "Couldn’t save memory. Try again.")), true);
        return;
      }
      closeMemoryForm();
    } finally {
      setMemorySaving(false);
    }
  };

  const handleDeleteMemory = async (id: string): Promise<void> => {
    if (removingMemoryId || memorySaving || busy || !canEditMemories) return;
    setRemovingMemoryId(id);
    try {
      const res = await deleteMemory({ id, bot: activeBot.id });
      if (!res.ok) {
        toast(t(outcomeErrorMessage(res, "Couldn’t remove memory. Try again.")), true);
      }
    } finally {
      setRemovingMemoryId(null);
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
          onClick={() => uiActions.openEditBot(activeBot, botTitle)}
        >
          <DrawerIcon icon="settings" />
        </button>
        <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={() => uiActions.setDrawerOpen(false)}>
          <DrawerIcon icon="close" />
        </button>
      </div>

      <div className="dm-brain-hero">
        <button
          type="button"
          className="dm-hero-avatar"
          data-tone={tone}
          aria-label={t("Edit Bot avatar")}
          onClick={() => uiActions.openEditBot(activeBot, botTitle, "avatar")}
        >
          <BotAvatar bot={activeBot} className="dm-drawer-bot-svg" />
          <span className="dm-avatar-pencil">
            <DrawerIcon icon="edit" />
          </span>
        </button>
        <div className="dm-acts">
          <input
            key={botTitle}
            className="dm-hero-name"
            type="text"
            aria-label={t("Bot name")}
            dir="auto"
            maxLength={120}
            defaultValue={botTitle}
            readOnly={renameDisabled}
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key !== "Enter" && event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Escape") event.currentTarget.value = botTitle;
              event.currentTarget.blur();
            }}
            onBlur={async (event) => {
              const field = event.currentTarget;
              const name = field.value.trim();
              field.value = name || botTitle;
              if (name && name !== botTitle && !(await onRename(name))) field.value = botTitle;
            }}
          />
          {activeBot.pending ? <Unsent pending={true} /> : null}
        </div>

        <nav className="dm-seg-bar" aria-label={t("Agent Brain")}>
          <button
            type="button"
            className="dm-seg-btn"
            aria-pressed={ui.drawerTab !== "library" && !panel}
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
          {learning ? (
            <button type="button" className="dm-seg-btn" aria-pressed={!!panel} onClick={() => uiActions.setDrawerTab("learning")}>
              {t("Learning")}
            </button>
          ) : null}
        </nav>
      </div>

      <div className="dm-drawer-scroll">
        {panel ? (
          <LearningPanel key={panel.view.current ?? ""} {...panel} t={t} />
        ) : ui.drawerTab !== "library" ? (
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

            {canEditMemories && (mode === "agent" || eventRule) ? (
              <EventDrafts
                bot={activeBot.id}
                rule={eventRule}
                busy={busy || mode !== "agent" || !!learning?.disabled}
                save={saveRoutine}
                preview={runRoutine}
                t={t}
              />
            ) : null}
            {botRoutines.length > 0 ? (
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Routines")}</span>
                </div>
                <div className="dm-drawer-card">
                  {botRoutines.map((rt) => (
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
                </div>
              </section>
            ) : null}

            {memories.length > 0 || canEditMemories ? (
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Memories")}</span>
                  {canEditMemories ? (
                    <button
                      type="button"
                      className="dm-mini-link"
                      disabled={busy || memorySaving || removingMemoryId !== null}
                      onClick={() => (memoryFormOpen ? closeMemoryForm() : setMemoryFormOpen(true))}
                    >
                      {memoryFormOpen ? t("Cancel") : t("Add")}
                    </button>
                  ) : null}
                </div>
                {memoryFormOpen ? (
                  <form
                    className="dm-drawer-card dm-memory-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveMemory();
                    }}
                  >
                    <select
                      className="dm-memory-input"
                      aria-label={t("Memory type")}
                      value={kind}
                      disabled={memorySaving}
                      onChange={(event) => setKind(MEMORY_KINDS.find((value) => value === event.target.value) ?? "general")}
                    >
                      {MEMORY_KINDS.map((value) => (
                        <option key={value} value={value}>
                          {memoryKindLabel(value, t)}
                        </option>
                      ))}
                    </select>
                    {kind === "article" ? (
                      <select
                        className="dm-memory-input"
                        aria-label={t("Article opening")}
                        value={opening}
                        disabled={memorySaving}
                        onChange={(event) => setOpening(event.target.value)}
                      >
                        <option value="" disabled>
                          {t("Choose an opening")}
                        </option>
                        {ARTICLE_OPENINGS.map((value) => (
                          <option key={value} value={value}>
                            {openingLabel(value, t)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <>
                        <input
                          type="text"
                          className="dm-memory-input"
                          dir="auto"
                          disabled={memorySaving}
                          maxLength={80}
                          aria-label={t("Topic")}
                          placeholder={t("Topic")}
                          value={memoryTopic}
                          onChange={(e) => setMemoryTopic(e.target.value)}
                        />
                        <textarea
                          className="dm-memory-text"
                          rows={2}
                          dir="auto"
                          disabled={memorySaving}
                          maxLength={2000}
                          aria-label={t("Memory")}
                          placeholder={t("Memory")}
                          value={memoryText}
                          onChange={(e) => setMemoryText(e.target.value)}
                        />
                      </>
                    )}
                    <div className="dm-acts dm-memory-actions">
                      <button type="button" className="dm-pill-btn" disabled={memorySaving} onClick={closeMemoryForm}>
                        {t("Cancel")}
                      </button>
                      <button
                        type="submit"
                        className="dm-pill-btn dm-pill-primary"
                        disabled={busy || memorySaving || removingMemoryId !== null || !text}
                      >
                        {t("Save")}
                      </button>
                    </div>
                  </form>
                ) : null}
                {memories.length > 0 ? (
                  <div className="dm-drawer-card">
                    {memories.map((mem) => (
                      <div key={mem.id} className="dm-drawer-memory-row" data-memory-id={mem.id}>
                        {isLearnedMemory(mem.id) ? (
                          <LearnedMemory
                            key={mem.updatedAt}
                            item={mem}
                            t={t}
                            saveMemory={saveMemory}
                            remove={handleDeleteMemory}
                            toast={toast}
                            disabled={busy || memorySaving || !canEditMemories || removingMemoryId !== null}
                          />
                        ) : (
                          <>
                            <MemoryContent item={mem} t={t} />
                            <button
                              type="button"
                              className="dm-mini-link"
                              disabled={busy || memorySaving || !canEditMemories || removingMemoryId !== null}
                              onClick={() => void handleDeleteMemory(mem.id)}
                            >
                              {t("Remove")}
                            </button>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}

            {webLocked ? <p className="dm-activity-empty">{t("Private · Web Locked")}</p> : null}
            {mode === "none" || activeTask ? (
              <p className="dm-activity-empty">{taskStatus()}</p>
            ) : !botRoutines.length && !deliverables.length && !memories.length && !webLocked ? (
              <p className="dm-activity-empty">{t("No activity yet")}</p>
            ) : null}
          </>
        ) : (
          <BotLibrary
            bot={activeBot.id}
            tasks={libraryTasks}
            activeJob={activeTask?.job}
            starredItems={starredItems}
            useFile={useFile}
            ui={ui}
            uiActions={uiActions}
            configure={configure}
            toast={toast}
            t={t}
          />
        )}
      </div>
    </aside>
  );
}
