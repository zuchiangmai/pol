import type { AppCommandSummary } from "@pol/app-kit";
import { Textarea } from "@pol/ui-kit/textarea";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useRef } from "react";
import {
  agentToneOf,
  blobUrlOf,
  DEMOS_AGENT_TONES,
  DEMOS_BOT_SHAPES,
  DEMOS_ROLES,
  type DemosAgentTone,
  type DemosBot,
  type DemosBotShape,
  type DemosDeliverable,
  type DemosMemoryItem,
  type DemosRoutineItem,
  type DemosTaskDetail,
  encodeBotIconSpec,
  parseBotIconSpec,
  previewDeliverable,
  SYSTEM_PLUGIN_APPS,
} from "../model.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import {
  botTitleOf,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  formatRoutineSubtitle,
  outcomeErrorMessage,
  pluginTitleOf,
  roleLabel,
} from "./shared.ts";
import type { BotEditorDraft, DemosUiActions, DemosUiState, LibraryFilter } from "./store.ts";

const SHAPE_ROWS: readonly (readonly DemosBotShape[])[] = [
  DEMOS_BOT_SHAPES.slice(0, 4),
  DEMOS_BOT_SHAPES.slice(4, 8),
  DEMOS_BOT_SHAPES.slice(8, 12),
];
const TONE_ROWS: readonly (readonly DemosAgentTone[])[] = [DEMOS_AGENT_TONES.slice(0, 6), DEMOS_AGENT_TONES.slice(6, 12)];
const FALLBACK_PLUGIN_NAMES = ["archive", "bulletin", "curate", "events", "notes", "poap", "post", "role", "spaces", "who"] as const;

export function BotEditorSheet({
  editor,
  availablePlugins,
  shellAppTitles,
  busy,
  onPatch,
  onSave,
  onClose,
  t,
}: {
  readonly editor: BotEditorDraft;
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
            <details className="dm-advanced-details">
              <summary className="dm-advanced-summary">{t("Permissions & Instructions")}</summary>
              <div className="dm-advanced-fields">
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
                    <span>{t("Standing Instructions")}</span>
                  </label>
                  <Textarea
                    id="dm-bot-instructions"
                    value={editor.prompt}
                    rows={3}
                    placeholder={t("Standing instructions…")}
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
            </details>
          ) : null}
        </div>

        <div className="dm-creator-foot">
          {editor.mode === "edit" && editor.custom ? (
            <button type="button" className="dm-creator-btn dm-creator-cancel" disabled={busy} onClick={() => onSave(true)}>
              {t("Remove")}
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

interface LibraryEntry {
  readonly id: string;
  readonly category: "pages" | "files";
  readonly iconKind: "page" | "image" | "file" | "memory";
  readonly title: string;
  readonly subtitle?: string;
  readonly href?: string;
  readonly deliverableId?: string;
  readonly memoryId?: string;
}

function collectLibraryEntries(
  deliverables: readonly DemosDeliverable[],
  activeTask: DemosTaskDetail | undefined,
  botMemories: readonly DemosMemoryItem[],
  t: DemosTranslator,
): readonly LibraryEntry[] {
  const entries: LibraryEntry[] = [];
  const seenCids = new Set<string>();
  const seenFiles = new Set<string>();

  for (const d of deliverables) {
    entries.push({
      id: `page-${d.id}`,
      category: "pages",
      iconKind: "page",
      title: d.title,
      subtitle: deliverableKindLabel(d.kind, t),
      deliverableId: d.id,
    });

    const parsed = previewDeliverable(d);
    if (parsed.kind === "post_article") {
      let slideIdx = 0;
      for (const block of parsed.blocks) {
        if (block.kind === "image" && block.blob && !seenCids.has(block.blob.cid)) {
          seenCids.add(block.blob.cid);
          slideIdx += 1;
          const ext = block.blob.mime.includes("svg") ? "svg" : block.blob.mime.includes("jpeg") ? "jpg" : "png";
          entries.push({
            id: `file-${d.id}-${block.blob.cid}`,
            category: "files",
            iconKind: "image",
            title: block.caption || block.blob.alt || `slide-${slideIdx}.${ext}`,
            href: blobUrlOf(block.blob.cid),
            deliverableId: d.id,
          });
        }
      }
    }

    for (const blob of d.blobs) {
      if (seenCids.has(blob.cid)) continue;
      seenCids.add(blob.cid);
      const ext = blob.mime.includes("svg") ? "svg" : blob.mime.includes("jpeg") ? "jpg" : "png";
      entries.push({
        id: `blob-${d.id}-${blob.cid}`,
        category: "files",
        iconKind: "image",
        title: blob.alt || `image.${ext}`,
        href: blobUrlOf(blob.cid),
        deliverableId: d.id,
      });
    }
  }

  if (activeTask) {
    for (const ev of activeTask.events) {
      if (ev.kind !== "user") continue;
      try {
        const parsed = JSON.parse(ev.data) as { readonly attachments?: unknown };
        if (!Array.isArray(parsed.attachments)) continue;
        for (const rawName of parsed.attachments) {
          if (typeof rawName !== "string") continue;
          const fileName = rawName.trim();
          if (!fileName || seenFiles.has(fileName)) continue;
          seenFiles.add(fileName);
          const isImg = /\.(?:png|jpe?g|webp|svg|gif)$/i.test(fileName);
          entries.push({
            id: `att-${fileName}`,
            category: "files",
            iconKind: isImg ? "image" : "file",
            title: fileName,
          });
        }
      } catch {}
    }
  }

  for (const mem of botMemories) {
    entries.push({
      id: `mem-${mem.id}`,
      category: "pages",
      iconKind: "memory",
      title: mem.text,
      subtitle: mem.topic,
      memoryId: mem.id,
    });
  }

  return entries;
}

interface AgentBrainDrawerProps {
  readonly activeBot: DemosBot;
  readonly activeTask?: DemosTaskDetail;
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
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function AgentBrainDrawer({
  activeBot,
  activeTask,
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
  toast,
  t,
}: AgentBrainDrawerProps): ReactNode {
  const botTitle = botTitleOf(activeBot, t);
  const tone = agentToneOf(activeBot);
  const botMemories = memories.filter((m) => m.bot === activeBot.id);
  const botRoutines = routines.filter((r) => r.bot === activeBot.id);
  const isRunning = activeTask?.state === "running" || activeTask?.state === "queued";
  const isSleeping = mode === "agent" && !isRunning;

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
    uiActions.setDraft(promptText);
  };

  const computerStatusLabel = webLocked
    ? t("Private · Web Locked")
    : mode === "none"
      ? t("Unavailable")
      : isRunning
        ? t("Active")
        : t("Sleeping");

  const allLibraryEntries = collectLibraryEntries(deliverables, activeTask, botMemories, t);
  const normalizedQuery = ui.libraryQuery.trim().toLowerCase();
  const filteredLibraryEntries = allLibraryEntries.filter((item) => {
    if (ui.libraryFilter !== "all" && item.category !== ui.libraryFilter) return false;
    if (!normalizedQuery) return true;
    return item.title.toLowerCase().includes(normalizedQuery) || (item.subtitle?.toLowerCase().includes(normalizedQuery) ?? false);
  });

  const filterChoices: readonly { readonly id: LibraryFilter; readonly label: string }[] = [
    { id: "all", label: t("All") },
    { id: "pages", label: t("Pages") },
    { id: "files", label: t("Files") },
  ];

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
                        ⑂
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

            {botRoutines.length > 0 ? (
              <section className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Routines")}</span>
                </div>
                <div className="dm-drawer-card">
                  {botRoutines.map((rt) => (
                    <div key={rt.id} className="dm-drawer-routine-row" data-routine-id={rt.id}>
                      <span className="dm-drawer-glyph" aria-hidden="true">
                        ◷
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
                        ◷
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
                        📄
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
                      📅
                    </span>
                    <span className="dm-work-title">{t("Connect to Events")}</span>
                  </button>
                </div>
              </section>
            ) : null}

            <section className="dm-brain-section">
              <div className="dm-brain-head">
                <span>{t("Computer")}</span>
              </div>
              <div className="dm-computer-card">
                <div className="dm-work-main">
                  <strong className="dm-work-title">{t("Bot’s Computer")}</strong>
                  <span className="dm-work-sub">{computerStatusLabel}</span>
                </div>
                <div className="dm-computer-screen" data-sleeping={isSleeping ? "true" : "false"} aria-hidden="true">
                  <BotAvatar bot={activeBot} className="dm-computer-bot-svg" />
                  {isSleeping ? <span className="dm-computer-zzz">z z</span> : null}
                </div>
              </div>
            </section>
          </>
        ) : (
          <section className="dm-lib-pane">
            <div className="dm-lib-search">
              <span className="dm-lib-search-icon" aria-hidden="true">
                ⌕
              </span>
              <input
                type="search"
                className="dm-lib-search-input"
                value={ui.libraryQuery}
                placeholder={t("Search")}
                aria-label={t("Search")}
                onChange={(e) => uiActions.setLibraryQuery(e.target.value)}
              />
            </div>

            <div className="dm-lib-filters" role="tablist" aria-label={t("Library")}>
              {filterChoices.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  className="dm-lib-pill"
                  aria-pressed={ui.libraryFilter === choice.id}
                  onClick={() => uiActions.setLibraryFilter(choice.id)}
                >
                  {choice.label}
                </button>
              ))}
            </div>

            {filteredLibraryEntries.length > 0 ? (
              <div className="dm-brain-section">
                <div className="dm-brain-head">
                  <span>{t("Today")}</span>
                </div>
                <div className="dm-drawer-card">
                  {filteredLibraryEntries.map((item) => {
                    if (item.memoryId) {
                      const memId = item.memoryId;
                      return (
                        <div key={item.id} className="dm-lib-entry" data-memory-id={memId}>
                          <span className="dm-lib-icon-tile" aria-hidden="true">
                            📌
                          </span>
                          <span className="dm-work-main">
                            <span className="dm-work-title" dir="auto">
                              {item.title}
                            </span>
                            {item.subtitle ? <span className="dm-work-sub">{item.subtitle}</span> : null}
                          </span>
                          <button type="button" className="dm-mini-link" disabled={busy} onClick={() => void handleForgetMemory(memId)}>
                            {t("Forget")}
                          </button>
                        </div>
                      );
                    }

                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="dm-drawer-item"
                        onClick={() => {
                          if (item.deliverableId && activeTask) {
                            uiActions.openCanvas({ job: activeTask.job, deliverableId: item.deliverableId });
                          }
                        }}
                      >
                        <span className="dm-lib-icon-tile" aria-hidden="true">
                          {item.iconKind === "image" ? "🖼" : "📄"}
                        </span>
                        <span className="dm-work-main">
                          <span className="dm-work-title" dir="auto">
                            {item.title}
                          </span>
                          {item.subtitle ? <span className="dm-work-sub">{item.subtitle}</span> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <p className="dm-empty">{t("No items in Library yet.")}</p>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
