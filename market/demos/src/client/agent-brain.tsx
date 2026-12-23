import { type AppCommandSummary, draftSchedule, recapDelay } from "@pol/app-kit";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  agentToneOf,
  DEMOS_AGENT_TONES,
  DEMOS_BOT_SHAPES,
  type DemosAgentTone,
  type DemosBot,
  type DemosBotShape,
  type DemosDeliverable,
  type DemosImChannel,
  type DemosRoutineItem,
  type DemosTaskDetail,
  encodeBotIconSpec,
  parseBotIconSpec,
  resolveBotConnectedPlugins,
  SYSTEM_PLUGIN_APPS,
} from "../model.ts";
import type { BotMethod } from "../team.ts";
import type { PrivateSkill } from "../work.ts";
import { AppBadge, type ShellAppLike } from "./app-badge.tsx";
import { BotAvatar, taskFaceState } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { ToggleDrafts } from "./event-drafts.tsx";
import { BotLibrary } from "./library.tsx";
import {
  botTitleOf,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  formatRoutineSubtitle,
  isRecapDeliverable,
  outcomeErrorMessage,
  pluginTitleOf,
} from "./shared.ts";
import type { BotEditorDraft, BotEditorPatch, DemosUiActions, DemosUiState } from "./store.ts";
import { type StartTelegram, TelegramChannelSection } from "./telegram-connector.tsx";
import "./bot-lifecycle.css";

const SHAPE_ROWS: readonly (readonly DemosBotShape[])[] = [
  DEMOS_BOT_SHAPES.slice(0, 4),
  DEMOS_BOT_SHAPES.slice(4, 8),
  DEMOS_BOT_SHAPES.slice(8, 12),
];
const TONE_ROWS: readonly (readonly DemosAgentTone[])[] = [DEMOS_AGENT_TONES.slice(0, 6), DEMOS_AGENT_TONES.slice(6, 12)];

export function BotEditorSheet({
  editor,
  replyMode,
  busy,
  onPatch,
  onSave,
  onClose,
  t,
}: {
  readonly editor: BotEditorDraft;
  readonly replyMode: DemosBot["replyMode"];
  readonly busy: boolean;
  readonly onPatch: (patch: BotEditorPatch) => void;
  readonly onSave: (remove?: boolean) => void;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const creating = editor.mode === "create";
  const nameRef = useRef<HTMLInputElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (creating) {
      nameRef.current?.focus();
      return;
    }
    if (avatarRef.current?.ariaExpanded === "true") avatarRef.current.focus();
    else {
      nameRef.current?.focus();
      nameRef.current?.select();
    }
  }, [creating]);

  const parsedIcon = parseBotIconSpec({
    id: editor.id ?? "new-bot",
    icon: editor.icon,
  });
  const selectedShape = parsedIcon.shape;
  const selectedTone = parsedIcon.tone;

  const selectShape = (nextShape: DemosBotShape): void => {
    onPatch((cur) => {
      const curTone = parseBotIconSpec({ id: cur.id ?? "new-bot", icon: cur.icon }).tone;
      return { icon: encodeBotIconSpec(nextShape, curTone) };
    });
  };

  const selectTone = (nextTone: DemosAgentTone): void => {
    onPatch((cur) => {
      const curShape = parseBotIconSpec({ id: cur.id ?? "new-bot", icon: cur.icon }).shape;
      return { icon: encodeBotIconSpec(curShape, nextTone) };
    });
  };

  const hasName = editor.name.trim() !== "";
  const sheetTitle = creating ? t("New Bot") : t("Edit");
  const emblemPalette = (
    <div className="dm-creator-avatar">
      <div className="dm-creator-palette">
        <fieldset className="dm-shape-picker" aria-label={t("Emblem")}>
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
      </div>
    </div>
  );

  const nameField = (
    <label className="dm-creator-name">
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
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && hasName && !busy) {
            e.preventDefault();
            onSave(false);
          }
        }}
      />
    </label>
  );

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        className="dm-sheet dm-creator-sheet"
        data-manage={!creating || undefined}
        data-create={creating || undefined}
        data-tone={selectedTone}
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
            <DrawerIcon icon="close" />
          </button>
        </div>

        <div className="dm-creator-body">
          {creating ? (
            <>
              <BotAvatar shape={selectedShape} tone={selectedTone} state="idle" className="dm-creator-preview-svg" />
              {nameField}
              {emblemPalette}
            </>
          ) : (
            <>
              <button
                ref={avatarRef}
                type="button"
                className="dm-creator-preview"
                aria-label={t("Edit Bot avatar")}
                aria-expanded={editor.choosingAvatar ?? false}
                onClick={() => onPatch({ choosingAvatar: !editor.choosingAvatar })}
              >
                <BotAvatar shape={selectedShape} tone={selectedTone} state="idle" className="dm-creator-preview-svg" />
                <span className="dm-avatar-pencil">
                  <DrawerIcon icon="edit" />
                </span>
              </button>
              {nameField}
              {editor.choosingAvatar ? emblemPalette : null}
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
              {replyMode ? (
                <button
                  className="dm-drawer-routine-row dm-review-switch"
                  role="switch"
                  type="button"
                  disabled={busy}
                  aria-checked={replyMode === "messages"}
                  onClick={() => onPatch({ replyMode: replyMode === "messages" ? "chat" : "messages" })}
                >
                  <span className="dm-work-main">
                    <span className="dm-work-title">{t("Short texts on this device")}</span>
                  </span>
                  <span className="dm-switch" aria-hidden="true">
                    <span className="dm-switch-thumb" />
                  </span>
                </button>
              ) : null}
            </>
          )}
        </div>

        <div className="dm-creator-foot">
          {!creating && editor.id ? (
            <button type="button" className="dm-creator-btn dm-creator-cancel dm-delete-bot" disabled={busy} onClick={() => onSave(true)}>
              {t("Delete Bot…")}
            </button>
          ) : null}
          <div className="dm-acts">
            <button type="button" className="dm-creator-btn dm-creator-cancel" disabled={creating ? busy : undefined} onClick={onClose}>
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="dm-creator-btn dm-creator-submit"
              data-creator-create={creating ? "true" : undefined}
              disabled={busy || !hasName}
              onClick={() => onSave(false)}
            >
              {creating ? t("Create") : t("Save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface AppPermissionsProps {
  readonly activeBot: DemosBot;
  readonly onSelectApps: (plugins: string[]) => void;
  readonly availablePlugins: readonly AppCommandSummary[];
  readonly disabledPlugins: readonly string[];
  readonly shellAppTitles: ReadonlyMap<string, string>;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly filterQuery?: string;
  readonly busy: boolean;
  readonly configure: DemosFace["configure"];
  readonly t: DemosTranslator;
}

function AppPermissions({
  activeBot,
  availablePlugins,
  disabledPlugins,
  shellAppTitles,
  shellApps,
  filterQuery = "",
  onSelectApps,
  busy,
  configure,
  t,
}: AppPermissionsProps): ReactNode {
  const [connectionError, setConnectionError] = useState("");
  const disabledSet = new Set(disabledPlugins);
  const byApp = new Map<string, { readonly app: string; readonly label: string }>();

  for (const p of availablePlugins) {
    if (SYSTEM_PLUGIN_APPS.has(p.app)) continue;
    byApp.set(p.app, {
      app: p.app,
      label: pluginTitleOf(p.app, p.title, shellAppTitles.get(p.app), t),
    });
  }
  if (byApp.size === 0) return null;
  const perBot = activeBot.scope === "self" && (activeBot.restored || activeBot.plugins.length > 0 || activeBot.custom);
  const connected = resolveBotConnectedPlugins(activeBot, availablePlugins, disabledPlugins);
  const preferred = new Set(activeBot.preferredApps);
  const needle = filterQuery.trim().toLowerCase();
  const pluginEntries = [...byApp.values()]
    .filter((entry) => !needle || `${entry.label} ${entry.app}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(preferred.has(b.app)) - Number(preferred.has(a.app)) || a.label.localeCompare(b.label));
  if (pluginEntries.length === 0) return null;
  const scope = perBot ? botTitleOf(activeBot, t) : t("Account");

  const togglePlugin = (appName: string): void => {
    if (perBot) {
      const local = activeBot.plugins.length ? activeBot.plugins : connected;
      onSelectApps(local.includes(appName) ? local.filter((id) => id !== appName) : [...local, appName]);
      return;
    }
    const nextDisabled = disabledSet.has(appName) ? disabledPlugins.filter((p) => p !== appName) : [...disabledPlugins, appName];
    void configure({ disabledPlugins: nextDisabled }).then((r) =>
      setConnectionError(r.ok ? "" : t(outcomeErrorMessage(r, "Couldn’t save Agent settings. Try again."))),
    );
  };

  return (
    <section className="dm-brain-section">
      <div className="dm-manage-head">
        <h2>
          {t("Apps")}
          <span aria-hidden="true"> · </span>
          <bdi>{scope}</bdi>
        </h2>
      </div>
      <div className="dm-drawer-card">
        {connectionError ? <div role="alert">{connectionError}</div> : null}
        {pluginEntries.map((entry) => {
          const isConnected = perBot ? connected.includes(entry.app) : !disabledSet.has(entry.app);
          return (
            <div key={entry.app} className="dm-drawer-routine-row dm-plugin-toggle" data-plugin-app={entry.app}>
              <span className="dm-drawer-glyph">
                <AppBadge app={entry.app} plugins={availablePlugins} shellApps={shellApps} size="lg" />
              </span>
              <span className="dm-work-title">{entry.label}</span>
              <button
                type="button"
                role="switch"
                className="dm-switch"
                aria-checked={isConnected}
                aria-label={entry.label}
                disabled={busy || (perBot && disabledSet.has(entry.app))}
                onClick={() => togglePlugin(entry.app)}
              >
                <span className="dm-switch-thumb" />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ConnectorsSheet({
  activeBot,
  me,
  cityId = "",
  imChannels,
  bots,
  onStartTelegram,
  onSelectApps,
  availablePlugins,
  disabledPlugins,
  shellAppTitles,
  shellApps,
  webEnabled,
  mode,
  busy,
  configure,
  refreshChannels,
  toggleChannel,
  workApi,
  onOpenMySkills,
  onOpenBotSkills,
  go,
  onClose,
  t,
}: AppPermissionsProps & {
  readonly me: string;
  readonly cityId?: string;
  readonly imChannels: readonly DemosImChannel[];
  readonly bots: readonly DemosBot[];
  readonly onStartTelegram: StartTelegram;
  readonly webEnabled: boolean;
  readonly mode: string;
  readonly refreshChannels?: DemosFace["channels"] | undefined;
  readonly toggleChannel?: DemosFace["toggleChannel"] | undefined;
  readonly workApi?: DemosFace["work"] | undefined;
  readonly onOpenMySkills?: (() => void) | undefined;
  readonly onOpenBotSkills?: (() => void) | undefined;
  readonly go: DemosProps["go"];
  readonly onClose: () => void;
}): ReactNode {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [privateSkills, setPrivateSkills] = useState<readonly PrivateSkill[]>([]);
  const [assistantSkills, setAssistantSkills] = useState<readonly BotMethod[]>([]);

  useEffect(() => {
    sheetRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!workApi) return;
    let live = true;
    void workApi
      .skills({})
      .then((res) => {
        if (live && res.ok) setPrivateSkills(res.data.items);
      })
      .catch(() => undefined);
    if (cityId && me) {
      void workApi
        .botSkills({ owner: me, cityId, cityBot: false, bot: activeBot.id })
        .then((res) => {
          if (live && res.ok) setAssistantSkills(res.data.skills);
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [workApi, cityId, me, activeBot.id]);

  const needle = query.trim().toLowerCase();
  const showTelegram =
    Boolean(refreshChannels && toggleChannel) &&
    (!needle ||
      `telegram ${t("Messaging")}`.toLowerCase().includes(needle) ||
      imChannels.some((c) => `${c.botUsername ?? ""} ${c.chatTitle ?? ""} ${c.bot}`.toLowerCase().includes(needle)));
  const showWebSearch = !needle || `${t("Account")} ${t("Web Search")} ${t("Embassy")} web search`.toLowerCase().includes(needle);

  const matchingPrivateSkills = privateSkills.filter(
    (sk) => !needle || `${sk.name} ${sk.steps} ${t("My Skills")} ${t("Skills")}`.toLowerCase().includes(needle),
  );
  const matchingAssistantSkills = assistantSkills.filter(
    (sk) => !needle || `${sk.name} ${sk.summary} ${t("Assistant Skills")} ${t("Skills")}`.toLowerCase().includes(needle),
  );
  const showMySkillsEntry =
    Boolean(onOpenMySkills) &&
    (!needle || `${t("My Skills")} ${t("Skills")} skills`.toLowerCase().includes(needle) || matchingPrivateSkills.length > 0);
  const showBotSkillsEntry =
    Boolean(onOpenBotSkills) &&
    (!needle || `${t("Assistant Skills")} ${t("Skills")} skills`.toLowerCase().includes(needle) || matchingAssistantSkills.length > 0);
  const showSkillsSection = showMySkillsEntry || showBotSkillsEntry;

  const hasMatchingApps = availablePlugins.some((p) => {
    if (SYSTEM_PLUGIN_APPS.has(p.app)) return false;
    if (!needle) return true;
    const label = pluginTitleOf(p.app, p.title, shellAppTitles.get(p.app), t);
    return `${label} ${p.app}`.toLowerCase().includes(needle);
  });

  const nothingMatched = Boolean(needle) && !showTelegram && !showWebSearch && !showSkillsSection && !hasMatchingApps;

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
          if (e.key === "Tab") {
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled), a[href]"),
            ).filter((item) => !item.hidden && item.tabIndex >= 0);
            const first = items[0];
            const last = items.at(-1);
            if (first && last && (e.target === e.currentTarget || e.target === (e.shiftKey ? first : last))) {
              e.preventDefault();
              (e.shiftKey ? last : first).focus();
            }
          }
          if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-sheet-head">
          <h2 className="dm-action-title">{t("Connect Apps")}</h2>
          <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={onClose}>
            <DrawerIcon icon="close" />
          </button>
        </div>

        <div className="dm-sheet-body">
          <input
            type="search"
            className="dm-input dm-connectors-search"
            aria-label={t("Search apps and skills")}
            placeholder={t("Search apps and skills")}
            maxLength={120}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />

          {showTelegram && refreshChannels && toggleChannel ? (
            <TelegramChannelSection
              activeBot={activeBot}
              me={me}
              channels={imChannels}
              bots={bots}
              onStart={onStartTelegram}
              mode={mode}
              busy={busy}
              refreshChannels={refreshChannels}
              toggleChannel={toggleChannel}
              t={t}
            />
          ) : null}

          {showWebSearch ? (
            <section className="dm-brain-section">
              <div className="dm-manage-head">
                <h2>{t("Account")}</h2>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    go("/embassy/capabilities");
                  }}
                >
                  {t("Embassy")} <DrawerIcon icon="chevron" />
                </button>
              </div>
              <div className="dm-drawer-card">
                <div className="dm-drawer-routine-row dm-directory-web">
                  <span className="dm-drawer-glyph">
                    <DrawerIcon icon="search" />
                  </span>
                  <span className="dm-work-title">{t("Web Search")}</span>
                  <button
                    type="button"
                    role="switch"
                    className="dm-switch"
                    aria-checked={webEnabled}
                    aria-label={t("Web Search")}
                    disabled={busy}
                    onClick={() => void configure({ webEnabled: !webEnabled })}
                  >
                    <span className="dm-switch-thumb" />
                  </button>
                </div>
              </div>
            </section>
          ) : null}

          {showSkillsSection ? (
            <section className="dm-brain-section" data-connectors-skills="true">
              <div className="dm-brain-head">
                <span>{t("Skills")}</span>
              </div>
              <div className="dm-drawer-card">
                {showMySkillsEntry && onOpenMySkills ? (
                  <button
                    type="button"
                    className="dm-drawer-item"
                    data-open-skills="personal"
                    onClick={() => {
                      onClose();
                      onOpenMySkills();
                    }}
                  >
                    <span className="dm-drawer-glyph">
                      <DrawerIcon icon="skill" />
                    </span>
                    <span className="dm-work-main">
                      <span className="dm-work-title">{t("My Skills")}</span>
                    </span>
                    <span className="dm-drawer-chev" aria-hidden="true">
                      ›
                    </span>
                  </button>
                ) : null}
                {needle && onOpenMySkills
                  ? matchingPrivateSkills.map((sk) => (
                      <button
                        key={`priv-${sk.id}`}
                        type="button"
                        className="dm-drawer-item"
                        data-skill-hit={sk.id}
                        onClick={() => {
                          onClose();
                          onOpenMySkills();
                        }}
                      >
                        <span className="dm-drawer-glyph">
                          <DrawerIcon icon="skill" />
                        </span>
                        <span className="dm-work-main">
                          <span className="dm-work-title" dir="auto">
                            {sk.name}
                          </span>
                          <span className="dm-work-sub">{t("My Skills")}</span>
                        </span>
                        <span className="dm-drawer-chev" aria-hidden="true">
                          ›
                        </span>
                      </button>
                    ))
                  : null}
                {showBotSkillsEntry && onOpenBotSkills ? (
                  <button
                    type="button"
                    className="dm-drawer-item"
                    data-open-skills="assistant"
                    onClick={() => {
                      onClose();
                      onOpenBotSkills();
                    }}
                  >
                    <span className="dm-drawer-glyph">
                      <DrawerIcon icon="skill" />
                    </span>
                    <span className="dm-work-main">
                      <span className="dm-work-title">{t("Assistant Skills")}</span>
                    </span>
                    <span className="dm-drawer-chev" aria-hidden="true">
                      ›
                    </span>
                  </button>
                ) : null}
                {needle && onOpenBotSkills
                  ? matchingAssistantSkills.map((sk) => (
                      <button
                        key={`bot-${sk.slug}`}
                        type="button"
                        className="dm-drawer-item"
                        data-skill-hit={sk.slug}
                        onClick={() => {
                          onClose();
                          onOpenBotSkills();
                        }}
                      >
                        <span className="dm-drawer-glyph">
                          <DrawerIcon icon="skill" />
                        </span>
                        <span className="dm-work-main">
                          <span className="dm-work-title" dir="auto">
                            {sk.name}
                          </span>
                          <span className="dm-work-sub" dir="auto">
                            {sk.summary}
                          </span>
                        </span>
                        <span className="dm-drawer-chev" aria-hidden="true">
                          ›
                        </span>
                      </button>
                    ))
                  : null}
              </div>
            </section>
          ) : null}

          <AppPermissions
            activeBot={activeBot}
            availablePlugins={availablePlugins}
            disabledPlugins={disabledPlugins}
            shellAppTitles={shellAppTitles}
            shellApps={shellApps}
            filterQuery={needle}
            onSelectApps={onSelectApps}
            busy={busy}
            configure={configure}
            t={t}
          />

          {nothingMatched ? (
            <p role="status" className="dm-palette-empty">
              {t("No results.")}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

interface AgentBrainDrawerProps {
  readonly onRename: (name: string) => Promise<boolean>;
  readonly renameDisabled: boolean;
  readonly activeBot: DemosBot;
  readonly activeTask?: DemosTaskDetail;
  readonly libraryTasks: readonly DemosTaskDetail[];
  readonly starredItems: readonly string[];
  readonly configure: DemosFace["configure"];
  readonly useFile: DemosProps["useFile"];
  readonly deliverables: readonly DemosDeliverable[];
  readonly routines: readonly DemosRoutineItem[];
  readonly routineSuggestion: { prefill: () => void; hide: () => void } | undefined;
  readonly busy: boolean;
  readonly mode: string;
  readonly ui: DemosUiState;
  readonly uiActions: DemosUiActions;
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly toggleDrafts: ToggleDrafts;
  readonly canManageCity: boolean;
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function AgentBrainDrawer({
  onRename,
  renameDisabled,
  activeBot,
  activeTask,
  libraryTasks,
  starredItems,
  configure,
  useFile,
  deliverables,
  routines,
  routineSuggestion,
  busy,
  mode,
  ui,
  uiActions,
  saveRoutine,
  toggleDrafts,
  canManageCity,
  toast,
  t,
}: AgentBrainDrawerProps): ReactNode {
  const botTitle = botTitleOf(activeBot, t);
  const tone = agentToneOf(activeBot);
  const personal = activeBot.scope === "self" && canManageCity;
  const botRoutines = routines.filter(
    (r) => r.bot === activeBot.id && recapDelay(r.schedule) === undefined && (personal || !draftSchedule(r.schedule)),
  );
  const settings = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!ui.shareMenuOpen) settings.current?.focus({ preventScroll: true });
  }, [ui.shareMenuOpen]);
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!ui.botEditor && opener.current) {
      if (!ui.connectorsOpen) opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [ui.botEditor, ui.connectorsOpen]);

  const handleToggleRoutine = async (routine: DemosRoutineItem): Promise<void> => {
    if (draftSchedule(routine.schedule)) {
      await toggleDrafts(!routine.enabled);
      return;
    }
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
          ref={settings}
          type="button"
          className="dm-icon-pill dm-bot-settings"
          aria-label={t("Settings")}
          title={t("Settings")}
          onClick={() => uiActions.setShareMenuOpen(true)}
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
          onClick={(event) => {
            opener.current = event.currentTarget;
            uiActions.openEditBot(activeBot, botTitle, "avatar");
          }}
        >
          <BotAvatar bot={activeBot} state={taskFaceState(activeTask?.state)} className="dm-drawer-bot-svg" />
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
                        <span className="dm-work-sub">
                          {isRecapDeliverable(d, activeTask) ? t("Recap") : deliverableKindLabel(d.kind, t)}
                        </span>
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
                        disabled={busy || (!!draftSchedule(rt.schedule) && mode !== "agent")}
                        onClick={() => void handleToggleRoutine(rt)}
                      >
                        <span className="dm-switch-thumb" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {activeTask && !deliverables.length && activeTask.state !== "done" ? <p className="dm-activity-empty">{taskStatus()}</p> : null}
            {personal && !botRoutines.length && routineSuggestion && (
              <section className="dm-brain-section dm-routine-suggestion">
                <div className="dm-brain-head">
                  <span>{t("Suggestions")}</span>
                  <button type="button" className="dm-mini-link" onClick={routineSuggestion.hide}>
                    {t("Hide")}
                  </button>
                </div>
                <div className="dm-drawer-card">
                  <button type="button" className="dm-drawer-item" disabled={busy} onClick={routineSuggestion.prefill}>
                    <span className="dm-drawer-glyph">
                      <DrawerIcon icon="routine" />
                    </span>
                    <span className="dm-work-title">{t("Create Routine")}</span>
                  </button>
                </div>
              </section>
            )}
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
