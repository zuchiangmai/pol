import type { AppCommandSummary } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Textarea } from "@pol/ui-kit/textarea";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useRef } from "react";
import {
  agentToneOf,
  DEMOS_ROLES,
  type DemosBot,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosMemoryItem,
  type DemosRoutineItem,
  type DemosTaskDetail,
  type DemosTaskSummary,
  SYSTEM_PLUGIN_APPS,
} from "../model.ts";
import {
  botMonogramOf,
  botSummaryOf,
  botTitleOf,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  formatRoutineSubtitle,
  outcomeErrorMessage,
  pluginTitleOf,
  roleLabel,
  stateLabel,
} from "./shared.ts";
import type { BotEditorDraft, DemosUiActions, DemosUiState, RoutineTriggerPreset } from "./store.ts";

const BOT_ICONS = ["📝", "📓", "🏛️", "✒️", "🗂️", "📅", "⚡"] as const;
const FALLBACK_PLUGIN_NAMES = ["archive", "bulletin", "curate", "events", "notes", "poap", "post", "role", "spaces", "who"] as const;

function routineTriggerPayload(preset: RoutineTriggerPreset): {
  readonly schedule?: string;
  readonly eventType?: string;
} {
  if (preset === "daily_08") return { schedule: "daily:08:00" };
  if (preset === "weekly_fri_09") return { schedule: "weekly:5:09:00" };
  if (preset === "event_archive") return { eventType: "arc/item" };
  return { eventType: "ev/event" };
}

export function BotEditorSheet({
  editor,
  canManageCity,
  availablePlugins,
  shellAppTitles,
  busy,
  onPatch,
  onSave,
  onClose,
  t,
}: {
  readonly editor: BotEditorDraft;
  readonly canManageCity: boolean;
  readonly availablePlugins: readonly AppCommandSummary[];
  readonly shellAppTitles: ReadonlyMap<string, string>;
  readonly busy: boolean;
  readonly onPatch: (patch: Partial<BotEditorDraft>) => void;
  readonly onSave: (remove?: boolean) => void;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const filteredAvailable = availablePlugins.filter((p) => !SYSTEM_PLUGIN_APPS.has(p.app));
  const pluginNames =
    filteredAvailable.length > 0
      ? filteredAvailable.map((p) => ({
          app: p.app,
          label: pluginTitleOf(p.app, p.title, shellAppTitles.get(p.app), t),
        }))
      : FALLBACK_PLUGIN_NAMES.map((name) => ({
          app: name,
          label: pluginTitleOf(name, undefined, shellAppTitles.get(name), t),
        }));

  const togglePlugin = (appName: string): void => {
    const has = editor.plugins.includes(appName);
    const next = has ? editor.plugins.filter((p) => p !== appName) : [...editor.plugins, appName];
    onPatch({ plugins: next });
  };

  const sheetTitle = editor.mode === "create" ? t("New Agent") : t("Agent Settings");

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={dialogRef}
        className="dm-sheet"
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
        <div className="dm-sheet-head">
          <h2 className="dm-action-title">{sheetTitle}</h2>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
        </div>

        <div className="dm-sheet-body">
          {canManageCity ? (
            <nav className="dm-filter-pills" aria-label={t("Scope")}>
              <button
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.scope === "self"}
                onClick={() => onPatch({ scope: "self" })}
              >
                {t("Personal Agents")}
              </button>
              <button
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.scope === "city"}
                onClick={() => onPatch({ scope: "city" })}
              >
                {t("City Agents")}
              </button>
            </nav>
          ) : null}

          <div className="dm-filter-pills">
            {BOT_ICONS.map((ic) => (
              <button
                key={ic}
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.icon === ic}
                onClick={() => onPatch({ icon: ic })}
              >
                {ic}
              </button>
            ))}
          </div>

          <label className="dm-schema-field">
            <span>{t("Name")}</span>
            <input
              className="dm-input"
              type="text"
              value={editor.name}
              placeholder={t("Agent name…")}
              onChange={(e) => onPatch({ name: e.target.value })}
            />
          </label>

          <nav className="dm-filter-pills" aria-label={t("Roles")}>
            {DEMOS_ROLES.map((r) => (
              <button
                key={r.id}
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.role === r.id}
                onClick={() => onPatch({ role: r.id })}
              >
                {roleLabel(r.id, t)}
              </button>
            ))}
          </nav>

          <div className="dm-schema-field">
            <label htmlFor="dm-bot-instructions">
              <span>{t("Soul & Instructions")}</span>
            </label>
            <Textarea
              id="dm-bot-instructions"
              value={editor.prompt}
              rows={3}
              placeholder={t("Standing instructions for this Agent…")}
              onChange={(e) => onPatch({ prompt: e.target.value })}
            />
          </div>

          <div className="dm-schema-field">
            <span>{t("Connected Plugins")}</span>
            <div className="dm-plugin-grid">
              {pluginNames.map((entry) => (
                <label key={entry.app} className="dm-plugin-toggle">
                  <input type="checkbox" checked={editor.plugins.includes(entry.app)} onChange={() => togglePlugin(entry.app)} />
                  <span>{entry.label}</span>
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="dm-sheet-foot">
          {editor.mode === "edit" && editor.custom ? (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => onSave(true)}>
              {t("Remove")}
            </Button>
          ) : (
            <span />
          )}
          <div className="dm-acts">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="button" variant="primary" disabled={busy || editor.name.trim() === ""} onClick={() => onSave(false)}>
              {t("Save Agent")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface AgentBrainDrawerProps {
  readonly activeBot: DemosBot;
  readonly activeTask?: DemosTaskDetail;
  readonly botTasks: readonly DemosTaskSummary[];
  readonly deliverables: readonly DemosDeliverable[];
  readonly checkpoints: readonly DemosCheckpoint[];
  readonly memories: readonly DemosMemoryItem[];
  readonly routines: readonly DemosRoutineItem[];
  readonly shellAppTitles: ReadonlyMap<string, string>;
  readonly webLocked: boolean;
  readonly busy: boolean;
  readonly mode: string;
  readonly ui: DemosUiState;
  readonly uiActions: DemosUiActions;
  readonly openTask: DemosFace["open"];
  readonly removeTask: DemosFace["remove"];
  readonly configure: DemosFace["configure"];
  readonly saveMemory: DemosFace["saveMemory"];
  readonly deleteMemory: DemosFace["deleteMemory"];
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly deleteRoutine: DemosFace["deleteRoutine"];
  readonly runRoutine: DemosFace["runRoutine"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function AgentBrainDrawer({
  activeBot,
  activeTask,
  botTasks,
  deliverables,
  checkpoints,
  memories,
  routines,
  shellAppTitles,
  webLocked,
  busy,
  mode,
  ui,
  uiActions,
  openTask,
  removeTask,
  configure,
  saveMemory,
  deleteMemory,
  saveRoutine,
  deleteRoutine,
  runRoutine,
  toast,
  t,
}: AgentBrainDrawerProps): ReactNode {
  const botTitle = botTitleOf(activeBot, t);
  const tone = agentToneOf(activeBot);
  const botMemories = memories.filter((m) => m.bot === activeBot.id);
  const botRoutines = routines.filter((r) => r.bot === activeBot.id);
  const latestCheckpoint = checkpoints.at(-1);

  const handleAddMemory = async (): Promise<void> => {
    const text = ui.memoryText.trim();
    if (!text) return;
    const res = await saveMemory({
      bot: activeBot.id,
      topic: ui.memoryTopic.trim() || "General",
      text,
    });
    if (res.ok) {
      uiActions.resetMemoryDraft();
    } else {
      toast(outcomeErrorMessage(res, t("Couldn’t save memory. Try again.")), true);
    }
  };

  const handleForgetMemory = async (id: string): Promise<void> => {
    const res = await deleteMemory({ id, bot: activeBot.id });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t remove memory. Try again.")), true);
    }
  };

  const handleSaveRoutine = async (): Promise<void> => {
    const name = ui.routineDraft.name.trim();
    const prompt = ui.routineDraft.prompt.trim();
    if (!name || !prompt) return;
    const trigger = routineTriggerPayload(ui.routineDraft.preset);
    const res = await saveRoutine({
      bot: activeBot.id,
      name,
      prompt,
      enabled: true,
      ...trigger,
    });
    if (res.ok) {
      uiActions.resetRoutineDraft();
    } else {
      toast(outcomeErrorMessage(res, t("Couldn’t save routine. Try again.")), true);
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

  const handleRunRoutine = async (routineId: string): Promise<void> => {
    const res = await runRoutine({ id: routineId, bot: activeBot.id });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again.")), true);
    }
  };

  const handleDeleteRoutine = async (routineId: string): Promise<void> => {
    const res = await deleteRoutine({ id: routineId, bot: activeBot.id });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t remove routine. Try again.")), true);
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
          ⚙
        </button>
        <div className="dm-acts">
          {deliverables.length > 0 && activeTask ? (
            <button
              type="button"
              className="dm-pill-btn"
              onClick={() => {
                const first = deliverables[0];
                if (first) uiActions.openCanvas({ job: activeTask.job, deliverableId: first.id });
              }}
            >
              {t("Canvas")}
            </button>
          ) : null}
          <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={() => uiActions.setDrawerOpen(false)}>
            ×
          </button>
        </div>
      </div>

      <div className="dm-brain-hero">
        <span className="dm-hero-avatar" data-tone={tone}>
          <span aria-hidden="true">{botMonogramOf(activeBot)}</span>
        </span>
        <div className="dm-acts">
          <strong className="dm-hero-name">{botTitle}</strong>
          {activeBot.pending ? <Unsent pending={true} /> : null}
        </div>
        <p className="dm-hero-soul" dir="auto">
          {botSummaryOf(activeBot, t)}
        </p>
        <div className="dm-hero-plugins">
          {activeBot.plugins.map((p) => (
            <span key={p} className="dm-badge">
              {pluginTitleOf(p, undefined, shellAppTitles.get(p), t)}
            </span>
          ))}
        </div>

        <nav className="dm-seg-bar" aria-label={t("Agent Brain")}>
          <button
            type="button"
            className="dm-seg-btn"
            aria-pressed={ui.drawerTab === "activity"}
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
        {ui.drawerTab === "activity" ? (
          <>
            <section className="dm-brain-section">
              <div className="dm-brain-head">
                <span>{t("Recent Work")}</span>
                {activeTask ? (
                  <button type="button" className="dm-mini-link" onClick={() => void configure({ clearActive: true })}>
                    {t("New Chat")}
                  </button>
                ) : null}
              </div>

              {deliverables.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="dm-work-row"
                  onClick={() => activeTask && uiActions.openCanvas({ job: activeTask.job, deliverableId: d.id })}
                >
                  <span className="dm-work-icon" aria-hidden="true">
                    ⑂
                  </span>
                  <span className="dm-work-main">
                    <span className="dm-work-title" dir="auto">
                      {d.title}
                    </span>
                    <span className="dm-work-sub">{deliverableKindLabel(d.kind, t)}</span>
                  </span>
                  <span aria-hidden="true">›</span>
                </button>
              ))}

              {botTasks.slice(0, 6).map((tk) => (
                <div key={tk.job} className="dm-work-row-wrap">
                  <button
                    type="button"
                    className="dm-work-row"
                    aria-current={activeTask?.job === tk.job ? "true" : "false"}
                    onClick={() => void openTask(tk.job)}
                  >
                    <span className="dm-work-icon" aria-hidden="true">
                      ⑂
                    </span>
                    <span className="dm-work-main">
                      <span className="dm-work-title" dir="auto">
                        {tk.ask}
                      </span>
                      <span className="dm-work-sub">{stateLabel(tk.state, t)}</span>
                    </span>
                    <span aria-hidden="true">›</span>
                  </button>
                  {ui.confirmRemoveJob === tk.job ? (
                    <div className="dm-acts" role="alertdialog" aria-label={t("Remove this task?")}>
                      <button
                        type="button"
                        className="dm-mini-link"
                        onClick={() => {
                          uiActions.askRemove(null);
                          void removeTask(tk.job);
                        }}
                      >
                        {t("Remove")}
                      </button>
                      <button type="button" className="dm-mini-link" onClick={() => uiActions.askRemove(null)}>
                        {t("Cancel")}
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}

              {deliverables.length === 0 && botTasks.length === 0 ? <p className="dm-empty">{t("No recent activity yet.")}</p> : null}
            </section>

            <section className="dm-brain-section">
              <div className="dm-brain-head">
                <span>
                  {t("Routines")} ({botRoutines.length})
                </span>
                <button type="button" className="dm-mini-link" onClick={() => uiActions.setRoutineFormOpen(!ui.routineFormOpen)}>
                  + {t("New Routine")}
                </button>
              </div>

              {ui.routineFormOpen ? (
                <div className="dm-inline-form">
                  <input
                    className="dm-input"
                    type="text"
                    value={ui.routineDraft.name}
                    placeholder={t("Routine name…")}
                    onChange={(e) => uiActions.patchRoutineDraft({ name: e.target.value })}
                  />
                  <select
                    className="dm-select"
                    aria-label={t("Trigger")}
                    value={ui.routineDraft.preset}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "daily_08" || val === "weekly_fri_09" || val === "event_archive" || val === "event_events") {
                        uiActions.patchRoutineDraft({ preset: val });
                      }
                    }}
                  >
                    <option value="daily_08">{t("Daily 08:00")}</option>
                    <option value="weekly_fri_09">{t("Weekly Fri 09:00")}</option>
                    <option value="event_archive">{t("On new Archive item")}</option>
                    <option value="event_events">{t("On new Event")}</option>
                  </select>
                  <Textarea
                    className="dm-textarea-compact"
                    rows={2}
                    value={ui.routineDraft.prompt}
                    placeholder={t("What should this routine check or draft?")}
                    onChange={(e) => uiActions.patchRoutineDraft({ prompt: e.target.value })}
                  />
                  <div className="dm-acts">
                    <Button
                      type="button"
                      variant="primary"
                      disabled={busy || !ui.routineDraft.name.trim() || !ui.routineDraft.prompt.trim()}
                      onClick={() => void handleSaveRoutine()}
                    >
                      {t("Save Routine")}
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => uiActions.resetRoutineDraft()}>
                      {t("Cancel")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {botRoutines.map((rt) => (
                <div key={rt.id} className="dm-routine-card" data-routine-id={rt.id}>
                  <div className="dm-routine-top">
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
                  <div className="dm-acts">
                    <button
                      type="button"
                      className="dm-mini-link"
                      disabled={busy || mode === "none"}
                      onClick={() => void handleRunRoutine(rt.id)}
                    >
                      {t("Run Now")}
                    </button>
                    <button type="button" className="dm-mini-link" disabled={busy} onClick={() => void handleDeleteRoutine(rt.id)}>
                      {t("Delete")}
                    </button>
                  </div>
                </div>
              ))}
            </section>

            <section className="dm-brain-section">
              <div className="dm-brain-head">
                <span>{t("Workspace")}</span>
              </div>
              <div className="dm-workspace-row">
                <span className="dm-work-main">
                  <span className="dm-work-title">{t("Agent Workspace")}</span>
                  <span className="dm-work-sub">
                    {webLocked ? t("Private · Web Locked") : latestCheckpoint ? `#${latestCheckpoint.seq} · ${t("Ready")}` : t("Ready")}
                  </span>
                </span>
                <button type="button" className="dm-mini-link" onClick={() => uiActions.openEditBot(activeBot, botTitle)}>
                  {t("Edit Soul")}
                </button>
              </div>
            </section>
          </>
        ) : (
          <>
            <section className="dm-brain-section">
              <div className="dm-brain-head">
                <span>
                  {t("Memory")} ({botMemories.length})
                </span>
                <button type="button" className="dm-mini-link" onClick={() => uiActions.setMemoryAddOpen(!ui.memoryAddOpen)}>
                  + {t("Add Memory")}
                </button>
              </div>

              {ui.memoryAddOpen ? (
                <div className="dm-inline-form">
                  <input
                    className="dm-input"
                    type="text"
                    value={ui.memoryTopic}
                    placeholder={t("Topic")}
                    onChange={(e) => uiActions.patchMemoryDraft({ topic: e.target.value })}
                  />
                  <Textarea
                    className="dm-textarea-compact"
                    rows={2}
                    value={ui.memoryText}
                    placeholder={t("Preference or standing fact to remember…")}
                    onChange={(e) => uiActions.patchMemoryDraft({ text: e.target.value })}
                  />
                  <div className="dm-acts">
                    <Button type="button" variant="primary" disabled={busy || !ui.memoryText.trim()} onClick={() => void handleAddMemory()}>
                      {t("Save Memory")}
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => uiActions.resetMemoryDraft()}>
                      {t("Cancel")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {botMemories.map((mem) => (
                <div key={mem.id} className="dm-mem-card" data-memory-id={mem.id}>
                  <div className="dm-mem-head">
                    <span className="dm-badge">{mem.topic}</span>
                    <button type="button" className="dm-mini-link" disabled={busy} onClick={() => void handleForgetMemory(mem.id)}>
                      {t("Forget")}
                    </button>
                  </div>
                  <div className="dm-mem-text" dir="auto">
                    {mem.text}
                  </div>
                </div>
              ))}

              {botMemories.length === 0 && !ui.memoryAddOpen ? <p className="dm-empty">{t("No saved memories yet.")}</p> : null}
            </section>

            <section className="dm-brain-section">
              <div className="dm-brain-head">
                <span>{t("Outputs & Checkpoints")}</span>
              </div>

              {deliverables.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="dm-work-row"
                  onClick={() => activeTask && uiActions.openCanvas({ job: activeTask.job, deliverableId: d.id })}
                >
                  <span className="dm-work-icon" aria-hidden="true">
                    📄
                  </span>
                  <span className="dm-work-main">
                    <span className="dm-work-title" dir="auto">
                      {d.title}
                    </span>
                    <span className="dm-work-sub">{deliverableKindLabel(d.kind, t)}</span>
                  </span>
                  <span aria-hidden="true">›</span>
                </button>
              ))}

              {checkpoints.map((cp) => (
                <div key={cp.seq} className="dm-work-row">
                  <span className="dm-work-icon" aria-hidden="true">
                    ⏱
                  </span>
                  <span className="dm-work-main">
                    <span className="dm-work-title" dir="auto">
                      #{cp.seq} · {cp.label}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="dm-mini-link"
                    disabled={busy || mode !== "agent"}
                    onClick={() => {
                      if (activeTask) {
                        uiActions.setDrawerOpen(false);
                        uiActions.openRestore({ job: activeTask.job, seq: cp.seq });
                      }
                    }}
                  >
                    {t("Restore")}
                  </button>
                </div>
              ))}

              {deliverables.length === 0 && checkpoints.length === 0 ? <p className="dm-empty">{t("No items in Library yet.")}</p> : null}
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
