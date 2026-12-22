import { type AppCommandSummary, draftSchedule, recapDelay } from "@pol/app-kit";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  agentToneOf,
  CORE_CITY_MCP_PLUGINS,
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
import type { BotCreateStep, BotEditorDraft, BotEditorPatch, BotFocusPresetId, DemosUiActions, DemosUiState } from "./store.ts";
import { type StartTelegram, TelegramChannelSection } from "./telegram-connector.tsx";
import "./bot-lifecycle.css";

const SHAPE_ROWS: readonly (readonly DemosBotShape[])[] = [
  DEMOS_BOT_SHAPES.slice(0, 4),
  DEMOS_BOT_SHAPES.slice(4, 8),
  DEMOS_BOT_SHAPES.slice(8, 12),
];
const TONE_ROWS: readonly (readonly DemosAgentTone[])[] = [DEMOS_AGENT_TONES.slice(0, 6), DEMOS_AGENT_TONES.slice(6, 12)];

const CREATE_STEPS: readonly BotCreateStep[] = ["focus", "apps", "emblem", "brief"];

export function BotEditorSheet({
  editor,
  replyMode,
  availablePlugins = [],
  disabledPlugins = [],
  shellAppTitles,
  shellApps,
  busy,
  onPatch,
  onSave,
  onClose,
  t,
}: {
  readonly editor: BotEditorDraft;
  readonly replyMode: DemosBot["replyMode"];
  readonly availablePlugins?: readonly AppCommandSummary[];
  readonly disabledPlugins?: readonly string[];
  readonly shellAppTitles?: ReadonlyMap<string, string>;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly busy: boolean;
  readonly onPatch: (patch: BotEditorPatch) => void;
  readonly onSave: (remove?: boolean) => void;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const creating = editor.mode === "create";
  const activeStep: BotCreateStep = editor.step ?? "focus";
  const activeFocus: BotFocusPresetId = editor.focus ?? "custom";
  const nameRef = useRef<HTMLInputElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (creating) {
      if (activeStep === "emblem") nameRef.current?.focus();
      return;
    }
    if (avatarRef.current?.ariaExpanded === "true") avatarRef.current.focus();
    else {
      nameRef.current?.focus();
      nameRef.current?.select();
    }
  }, [creating, activeStep]);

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

  const disabledSet = new Set(disabledPlugins);
  const candidateAppIds: string[] = [];
  const seenApps = new Set<string>();
  for (const raw of [...CORE_CITY_MCP_PLUGINS, ...availablePlugins.map((p) => p.app)]) {
    const clean = raw.trim();
    if (!clean || SYSTEM_PLUGIN_APPS.has(clean) || disabledSet.has(clean) || seenApps.has(clean)) continue;
    seenApps.add(clean);
    candidateAppIds.push(clean);
  }
  const summaryByApp = new Map(availablePlugins.map((p) => [p.app, p]));
  const appEntries = candidateAppIds.map((app) => ({
    app,
    label: pluginTitleOf(app, summaryByApp.get(app)?.title, shellAppTitles?.get(app), t),
  }));
  const activeApps = editor.plugins.length > 0 ? editor.plugins.filter((app) => seenApps.has(app)) : candidateAppIds;
  const activeAppSet = new Set(activeApps);

  const toggleCreateApp = (appName: string): void => {
    onPatch((cur) => {
      const curFocus: BotFocusPresetId = cur.focus ?? "custom";
      const curActive = cur.plugins.length > 0 ? cur.plugins.filter((app) => seenApps.has(app)) : candidateAppIds;
      const isChecked = curActive.includes(appName);
      if (isChecked && curActive.length <= 1) return {};
      const next = isChecked ? curActive.filter((id) => id !== appName) : [...curActive, appName];
      return { plugins: next.length === candidateAppIds.length && curFocus === "custom" ? [] : next };
    });
  };

  const focusPresets: readonly {
    readonly id: BotFocusPresetId;
    readonly label: string;
    readonly shape: DemosBotShape;
    readonly tone: DemosAgentTone;
    readonly apps: readonly string[];
    readonly badgeApps: readonly string[];
    readonly brief: string;
  }[] = [
    {
      id: "events",
      label: t("Events & Venues"),
      shape: "tholos",
      tone: "teal",
      apps: ["events", "spaces", "live", "bulletin"],
      badgeApps: ["events", "spaces", "live", "bulletin"],
      brief: t("Coordinate schedules, check venue availability, and prepare event notices."),
    },
    {
      id: "press",
      label: t("Press & Recap"),
      shape: "stylus",
      tone: "terracotta",
      apps: ["post", "archive", "events", "bulletin"],
      badgeApps: ["post", "archive", "events", "bulletin"],
      brief: t("Draft event recaps and articles grounded in recordings, slides, and sources."),
    },
    {
      id: "archive",
      label: t("Archive & Research"),
      shape: "scrolls",
      tone: "aegean",
      apps: ["archive", "who", "garden", "post"],
      badgeApps: ["archive", "who", "garden", "post"],
      brief: t("Search city archives, cross-check primary materials, and cite sources."),
    },
    {
      id: "custom",
      label: t("Custom"),
      shape: "seal",
      tone: "aegean",
      apps: [],
      badgeApps: ["events", "archive", "post", "spaces"],
      brief: "",
    },
  ];

  const stepLabelOf = (stepId: BotCreateStep): string => {
    if (stepId === "focus") return t("Focus");
    if (stepId === "apps") return t("Apps");
    if (stepId === "emblem") return t("Emblem");
    return t("Brief");
  };

  const stepIndex = CREATE_STEPS.indexOf(activeStep);
  const hasName = editor.name.trim() !== "";
  const goStep = (nextStep: BotCreateStep): void => {
    if (nextStep === "brief" && !hasName) return;
    onPatch({ step: nextStep });
  };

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

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        className="dm-sheet dm-creator-sheet"
        data-manage={!creating || undefined}
        data-create={creating || undefined}
        data-step={creating ? activeStep : undefined}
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

        {creating ? (
          <nav className="dm-creator-steps" aria-label={t("Steps")}>
            {CREATE_STEPS.map((stepId, idx) => (
              <button
                key={stepId}
                type="button"
                className="dm-creator-step"
                data-create-step={stepId}
                aria-current={activeStep === stepId ? "step" : undefined}
                disabled={busy || (stepId === "brief" && !hasName)}
                onClick={() => goStep(stepId)}
              >
                <span className="dm-creator-step-num" aria-hidden="true">
                  {idx + 1}
                </span>
                <span>{stepLabelOf(stepId)}</span>
              </button>
            ))}
          </nav>
        ) : null}

        <div className="dm-creator-body">
          {creating ? (
            activeStep === "focus" ? (
              <div className="dm-focus-grid">
                {focusPresets.map((preset) => {
                  const presetApps = preset.apps.filter((app) => seenApps.has(app));
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className="dm-focus-card"
                      data-focus-choice={preset.id}
                      aria-pressed={activeFocus === preset.id}
                      disabled={busy}
                      onClick={() =>
                        onPatch({
                          focus: preset.id,
                          icon: encodeBotIconSpec(preset.shape, preset.tone),
                          plugins: preset.id === "custom" ? [] : presetApps,
                          prompt: preset.brief,
                        })
                      }
                    >
                      <div className="dm-focus-top">
                        <BotAvatar shape={preset.shape} tone={preset.tone} className="dm-focus-seal" />
                        <span className="dm-focus-badges" aria-hidden="true">
                          {preset.badgeApps
                            .filter((app) => seenApps.has(app))
                            .slice(0, 4)
                            .map((app) => (
                              <AppBadge key={app} app={app} plugins={availablePlugins} shellApps={shellApps} size="xs" />
                            ))}
                        </span>
                      </div>
                      <span className="dm-focus-title">{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : activeStep === "apps" ? (
              <div className="dm-creator-apps">
                {appEntries.map((entry) => {
                  const isConnected = activeAppSet.has(entry.app);
                  return (
                    <div key={entry.app} className="dm-drawer-routine-row dm-plugin-toggle" data-plugin-app={entry.app}>
                      <span className="dm-drawer-glyph">
                        <AppBadge app={entry.app} plugins={availablePlugins} shellApps={shellApps} size="md" />
                      </span>
                      <span className="dm-work-title">{entry.label}</span>
                      <button
                        type="button"
                        role="switch"
                        className="dm-switch"
                        aria-checked={isConnected}
                        aria-label={entry.label}
                        disabled={busy || (isConnected && activeApps.length <= 1)}
                        onClick={() => toggleCreateApp(entry.app)}
                      >
                        <span className="dm-switch-thumb" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : activeStep === "emblem" ? (
              <>
                <BotAvatar shape={selectedShape} tone={selectedTone} state="idle" className="dm-creator-preview-svg" />
                <label className="dm-creator-name">
                  <span className="dm-creator-label">{t("Name")}</span>
                  <input
                    ref={nameRef}
                    maxLength={120}
                    dir="auto"
                    className="dm-creator-input"
                    type="text"
                    aria-label={t("Bot name")}
                    value={editor.name}
                    placeholder={t("Assistant name")}
                    onChange={(e) => onPatch({ name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && hasName && !busy) {
                        e.preventDefault();
                        goStep("brief");
                      }
                    }}
                  />
                </label>
                {emblemPalette}
              </>
            ) : (
              <>
                <button type="button" className="dm-brief-summary" disabled={busy} onClick={() => goStep("emblem")}>
                  <BotAvatar shape={selectedShape} tone={selectedTone} state="idle" className="dm-brief-seal" />
                  <span className="dm-brief-name" dir="auto">
                    {editor.name.trim() || t("Assistant name")}
                  </span>
                  <span className="dm-brief-edit" aria-hidden="true">
                    <DrawerIcon icon="edit" />
                  </span>
                </button>
                <label className="dm-creator-field">
                  <span className="dm-creator-label">{t("Instructions")}</span>
                  <textarea
                    className="dm-creator-prompt"
                    rows={4}
                    maxLength={4000}
                    dir="auto"
                    aria-label={t("Instructions")}
                    placeholder={t("Add an instruction…")}
                    value={editor.prompt}
                    onChange={(e) => onPatch({ prompt: e.target.value })}
                    onKeyDown={(e) => {
                      if (
                        (e.metaKey || e.ctrlKey) &&
                        e.key === "Enter" &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229 &&
                        editor.name.trim() !== "" &&
                        !busy
                      ) {
                        e.preventDefault();
                        onSave(false);
                      }
                    }}
                  />
                </label>
              </>
            )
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
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && editor.name.trim() !== "" && !busy) {
                      e.preventDefault();
                      onSave(false);
                    }
                  }}
                />
              </label>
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
            {creating ? (
              <>
                <button
                  type="button"
                  className="dm-creator-btn dm-creator-cancel"
                  data-creator-back={stepIndex > 0 ? "true" : undefined}
                  disabled={busy}
                  onClick={() => {
                    const prevStep = stepIndex > 0 ? CREATE_STEPS[stepIndex - 1] : undefined;
                    if (prevStep) goStep(prevStep);
                    else onClose();
                  }}
                >
                  {stepIndex > 0 ? t("Back") : t("Cancel")}
                </button>
                {activeStep === "brief" ? (
                  <button
                    type="button"
                    className="dm-creator-btn dm-creator-submit"
                    data-creator-create="true"
                    disabled={busy || !hasName}
                    onClick={() => onSave(false)}
                  >
                    {t("Create")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="dm-creator-btn dm-creator-submit"
                    data-creator-next="true"
                    disabled={busy || (activeStep === "emblem" && !hasName)}
                    onClick={() => {
                      const nextStep = CREATE_STEPS[stepIndex + 1];
                      if (nextStep) goStep(nextStep);
                    }}
                  >
                    {t("Next", { $ctx: "stepper" })}
                  </button>
                )}
              </>
            ) : (
              <>
                <button type="button" className="dm-creator-btn dm-creator-cancel" onClick={onClose}>
                  {t("Cancel")}
                </button>
                <button
                  type="button"
                  className="dm-creator-btn dm-creator-submit"
                  disabled={busy || editor.name.trim() === ""}
                  onClick={() => onSave(false)}
                >
                  {t("Save")}
                </button>
              </>
            )}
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
