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
import { AppBadge, type ShellAppLike, TELEGRAM_APP_ID } from "./app-badge.tsx";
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
  pluginDescriptionOf,
  pluginTitleOf,
} from "./shared.ts";
import type { BotEditorDraft, BotEditorPatch, DemosUiActions, DemosUiState } from "./store.ts";
import { personalTelegramRows, type StartTelegram, TelegramChannelSection, telegramBotLabelOf } from "./telegram-connector.tsx";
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

interface ConnectorsSheetProps {
  readonly activeBot: DemosBot;
  readonly onSelectApps: (plugins: string[]) => void;
  readonly availablePlugins: readonly AppCommandSummary[];
  readonly disabledPlugins: readonly string[];
  readonly shellAppTitles: ReadonlyMap<string, string>;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly busy: boolean;
  readonly configure: DemosFace["configure"];
  readonly t: DemosTranslator;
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
  readonly onOpenMySkills?: ((skillId?: string) => void) | undefined;
  readonly onOpenBotSkills?: ((slug?: string) => void) | undefined;
  readonly go?: DemosProps["go"] | undefined;
  readonly onClose: () => void;
}

type ConnectorView = "browse" | "manage";
type ConnectorCategoryId = "all" | "communication" | "events" | "publishing" | "community" | "skills";
type PluginCategoryId = "events" | "publishing" | "community";

const EVENTS_PLUGIN_APPS: ReadonlySet<string> = new Set(["events", "spaces", "live", "zutalk", "poap", "clock"]);
const PUBLISHING_PLUGIN_APPS: ReadonlySet<string> = new Set([
  "post",
  "archive",
  "bulletin",
  "garden",
  "curate",
  "podcast",
  "podcast-r2",
  "echo",
  "plaza",
  "notes",
]);
const PLUGIN_CATEGORY_ORDER: readonly PluginCategoryId[] = ["events", "publishing", "community"];

function pluginCategoryOf(app: string): PluginCategoryId {
  if (EVENTS_PLUGIN_APPS.has(app)) return "events";
  if (PUBLISHING_PLUGIN_APPS.has(app)) return "publishing";
  return "community";
}

function connectorCategoryLabel(category: ConnectorCategoryId, t: DemosTranslator): string {
  switch (category) {
    case "all":
      return t("All");
    case "communication":
      return t("Communication");
    case "events":
      return t("Events & Spaces");
    case "publishing":
      return t("Publishing & Archive");
    case "community":
      return t("Community");
    case "skills":
      return t("Skills");
  }
}

function firstSkillLine(steps: string): string {
  return (
    steps
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

interface CatalogPluginEntry {
  readonly app: string;
  readonly label: string;
  readonly description: string;
  readonly category: PluginCategoryId;
  readonly isConnected: boolean;
}

interface InstalledConnectorItem {
  readonly key: string;
  readonly app?: string | undefined;
  readonly icon: ReactNode;
  readonly title: string;
  readonly subtitle: string;
  readonly connected: boolean;
  readonly ariaLabel: string;
  readonly disabled: boolean;
  readonly onToggle: () => void;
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
  onClose,
  t,
}: ConnectorsSheetProps): ReactNode {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [view, setView] = useState<ConnectorView>("browse");
  const [category, setCategory] = useState<ConnectorCategoryId>("all");
  const [showAllInstalled, setShowAllInstalled] = useState(false);
  const [managePriority, setManagePriority] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [tgWorking, setTgWorking] = useState(false);
  const [tgError, setTgError] = useState(false);
  const [privateSkills, setPrivateSkills] = useState<readonly PrivateSkill[]>([]);
  const [assistantSkills, setAssistantSkills] = useState<readonly BotMethod[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(Boolean(workApi));

  useEffect(() => {
    sheetRef.current?.focus();
  }, []);

  useEffect(() => {
    if (mode === "agent" && refreshChannels && toggleChannel) {
      void refreshChannels({ scope: "self" });
    }
  }, [mode, refreshChannels, toggleChannel]);

  useEffect(() => {
    if (!workApi) {
      setSkillsLoading(false);
      return;
    }
    let live = true;
    setSkillsLoading(true);
    const tasks: Promise<unknown>[] = [
      workApi
        .skills({})
        .then((res) => {
          if (live && res.ok) setPrivateSkills(res.data.items);
        })
        .catch(() => undefined),
    ];
    if (cityId && me) {
      tasks.push(
        workApi
          .botSkills({ owner: me, cityId, cityBot: false, bot: activeBot.id })
          .then((res) => {
            if (live && res.ok) setAssistantSkills(res.data.skills);
          })
          .catch(() => undefined),
      );
    }
    void Promise.all(tasks).finally(() => {
      if (live) setSkillsLoading(false);
    });
    return () => {
      live = false;
    };
  }, [workApi, cityId, me, activeBot.id]);

  const disabledSet = new Set(disabledPlugins);
  const perBot = activeBot.scope === "self" && (activeBot.restored || activeBot.plugins.length > 0 || activeBot.custom);
  const connectedApps = resolveBotConnectedPlugins(activeBot, availablePlugins, disabledPlugins);
  const preferred = new Set(activeBot.preferredApps);
  const shellByApp = new Map((shellApps ?? []).map((item) => [item.name, item]));
  const byApp = new Map<string, CatalogPluginEntry>();

  for (const p of availablePlugins) {
    if (SYSTEM_PLUGIN_APPS.has(p.app)) continue;
    const shellApp = shellByApp.get(p.app);
    const isConnected = perBot ? connectedApps.includes(p.app) : !disabledSet.has(p.app);
    byApp.set(p.app, {
      app: p.app,
      label: pluginTitleOf(p.app, p.title, shellAppTitles.get(p.app), t),
      description: pluginDescriptionOf(p.app, p.summary, shellApp?.summary, t),
      category: pluginCategoryOf(p.app),
      isConnected,
    });
  }

  const allPluginEntries = [...byApp.values()].sort(
    (a, b) => Number(preferred.has(b.app)) - Number(preferred.has(a.app)) || a.label.localeCompare(b.label),
  );

  const togglePlugin = (appName: string): void => {
    setConnectionError("");
    if (perBot) {
      const local = activeBot.plugins.length ? activeBot.plugins : connectedApps;
      onSelectApps(local.includes(appName) ? local.filter((id) => id !== appName) : [...local, appName]);
      return;
    }
    const nextDisabled = disabledSet.has(appName) ? disabledPlugins.filter((p) => p !== appName) : [...disabledPlugins, appName];
    void configure({ disabledPlugins: nextDisabled }).then((r) =>
      setConnectionError(r.ok ? "" : t(outcomeErrorMessage(r, "Couldn’t save Agent settings. Try again."))),
    );
  };

  const toggleWeb = (): void => {
    setConnectionError("");
    void configure({ webEnabled: !webEnabled }).then((r) =>
      setConnectionError(r.ok ? "" : t(outcomeErrorMessage(r, "Couldn’t save Agent settings. Try again."))),
    );
  };

  const hasTelegram = Boolean(refreshChannels && toggleChannel);
  const { rows: tgRows, next: tgNext } = hasTelegram
    ? personalTelegramRows(activeBot, bots, me, imChannels)
    : { rows: [] as readonly DemosImChannel[], next: undefined };
  const tgDisabled = busy || tgWorking || mode !== "agent";

  const toggleTelegramRow = async (channel: DemosImChannel): Promise<void> => {
    if (!toggleChannel) return;
    setTgWorking(true);
    setTgError(false);
    try {
      const res = await toggleChannel({ platform: "telegram", scope: "self", bot: channel.bot, enabled: !channel.enabled });
      if (!res.ok) setTgError(true);
    } catch {
      setTgError(true);
    } finally {
      setTgWorking(false);
    }
  };

  const connectedStackIcons: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  for (const c of tgRows) {
    if (c.enabled) {
      connectedStackIcons.push({ key: `tg:${c.bot}`, node: <AppBadge app={TELEGRAM_APP_ID} size="sm" /> });
    }
  }
  for (const entry of allPluginEntries) {
    if (entry.isConnected) {
      connectedStackIcons.push({
        key: `app:${entry.app}`,
        node: <AppBadge app={entry.app} plugins={availablePlugins} shellApps={shellApps} size="sm" />,
      });
    }
  }
  if (webEnabled) {
    connectedStackIcons.push({ key: "web-search", node: <DrawerIcon icon="search" /> });
  }
  const connectedCount = connectedStackIcons.length;

  const rawInstalledItems: InstalledConnectorItem[] = [];
  if (hasTelegram) {
    for (const c of tgRows) {
      const botName = telegramBotLabelOf(c.bot, bots, t);
      rawInstalledItems.push({
        key: `tg:${c.owner}:${c.bot}`,
        icon: <AppBadge app={TELEGRAM_APP_ID} size="lg" />,
        title: tgRows.length > 1 ? `Telegram · ${botName}` : "Telegram",
        subtitle: c.botUsername ? `@${c.botUsername}` : t("1 connector"),
        connected: c.enabled,
        ariaLabel: t("Telegram for {name}", { name: botName }),
        disabled: tgDisabled,
        onToggle: () => void toggleTelegramRow(c),
      });
    }
    if (tgRows.length === 0 && tgNext) {
      rawInstalledItems.push({
        key: `tg-next:${tgNext.id}`,
        icon: <AppBadge app={TELEGRAM_APP_ID} size="lg" />,
        title: "Telegram",
        subtitle: mode !== "agent" ? t("Unavailable") : t("1 connector"),
        connected: false,
        ariaLabel: "Telegram",
        disabled: tgDisabled,
        onToggle: () => onStartTelegram(tgNext.id, "start"),
      });
    }
  }
  rawInstalledItems.push({
    key: "web-search",
    icon: <DrawerIcon icon="search" />,
    title: t("Web Search"),
    subtitle: t("1 connector"),
    connected: webEnabled,
    ariaLabel: t("Web Search"),
    disabled: Boolean(busy),
    onToggle: toggleWeb,
  });
  for (const entry of allPluginEntries) {
    rawInstalledItems.push({
      key: `app:${entry.app}`,
      app: entry.app,
      icon: <AppBadge app={entry.app} plugins={availablePlugins} shellApps={shellApps} size="lg" />,
      title: entry.label,
      subtitle: t("1 connector"),
      connected: entry.isConnected,
      ariaLabel: entry.label,
      disabled: Boolean(busy || (perBot && disabledSet.has(entry.app))),
      onToggle: () => togglePlugin(entry.app),
    });
  }
  const installedItems = [...rawInstalledItems].sort((a, b) => Number(managePriority.has(b.key)) - Number(managePriority.has(a.key)));
  const visibleInstalled = !showAllInstalled && installedItems.length > 6 ? installedItems.slice(0, 6) : installedItems;

  const hasSkillsCategory = Boolean(onOpenMySkills || onOpenBotSkills || privateSkills.length > 0 || assistantSkills.length > 0);
  const availableCategories: ConnectorCategoryId[] = ["all", "communication"];
  for (const catId of PLUGIN_CATEGORY_ORDER) {
    if (allPluginEntries.some((entry) => entry.category === catId)) {
      availableCategories.push(catId);
    }
  }
  if (hasSkillsCategory) availableCategories.push("skills");
  const activeCategory: ConnectorCategoryId = availableCategories.includes(category) ? category : "all";

  const needle = query.trim().toLowerCase();
  const tgKeywordMatch =
    !needle || `telegram ${t("Communication")} ${t("Messaging")} ${t("Message your Bot in Telegram")}`.toLowerCase().includes(needle);
  const hasMatchingTelegram =
    hasTelegram &&
    (tgRows.some(
      (c) =>
        tgKeywordMatch ||
        `${c.botUsername ?? ""} ${c.chatTitle ?? ""} ${c.linkedAccountLabel ?? ""} ${c.bot} ${telegramBotLabelOf(c.bot, bots, t)}`
          .toLowerCase()
          .includes(needle),
    ) ||
      (Boolean(tgNext) && (tgKeywordMatch || (tgNext ? botTitleOf(tgNext, t).toLowerCase().includes(needle) : false))));
  const showWebSearch =
    !needle ||
    `${t("Web Search")} ${t("Search public web pages with citations")} ${t("Communication")} web search`.toLowerCase().includes(needle);

  const matchingPluginEntries = allPluginEntries.filter(
    (entry) => !needle || `${entry.label} ${entry.description} ${entry.app}`.toLowerCase().includes(needle),
  );

  const matchingPrivateSkills = privateSkills.filter(
    (sk) => !needle || `${sk.name} ${sk.steps} ${t("Private Skills")} ${t("My Skills")} ${t("Skills")}`.toLowerCase().includes(needle),
  );
  const matchingAssistantSkills = assistantSkills.filter(
    (sk) =>
      !needle || `${sk.name} ${sk.summary} ${t("Private Skills")} ${t("Assistant Skills")} ${t("Skills")}`.toLowerCase().includes(needle),
  );
  const showMySkillsOpener =
    Boolean(onOpenMySkills) &&
    (activeCategory === "skills" || (Boolean(needle) && `${t("My Skills")} ${t("Skills")} skills`.toLowerCase().includes(needle)));
  const showBotSkillsOpener =
    Boolean(onOpenBotSkills) &&
    (activeCategory === "skills" || (Boolean(needle) && `${t("Assistant Skills")} ${t("Skills")} skills`.toLowerCase().includes(needle)));

  const showCommunicationSection =
    (activeCategory === "all" || activeCategory === "communication") && (hasMatchingTelegram || showWebSearch);
  const visiblePluginSections = PLUGIN_CATEGORY_ORDER.filter((catId) => activeCategory === "all" || activeCategory === catId)
    .map((catId) => ({
      catId,
      items: matchingPluginEntries.filter((entry) => entry.category === catId),
    }))
    .filter((section) => section.items.length > 0);
  const showSkillsSection =
    activeCategory === "skills" ||
    (activeCategory === "all" &&
      Boolean(needle) &&
      (matchingPrivateSkills.length > 0 || matchingAssistantSkills.length > 0 || showMySkillsOpener || showBotSkillsOpener));

  const nothingMatched = !showCommunicationSection && visiblePluginSections.length === 0 && !showSkillsSection;

  const openManageView = (): void => {
    setManagePriority(new Set(rawInstalledItems.filter((item) => item.connected).map((item) => item.key)));
    setShowAllInstalled(false);
    setView("manage");
  };

  const renderSkillRows = (privList: readonly PrivateSkill[], botList: readonly BotMethod[]): ReactNode => (
    <div className="dm-private-skills-list">
      {privList.map((sk) => {
        const subtitle = [t("Created locally"), firstSkillLine(sk.steps) || sk.example.trim()].filter(Boolean).join(" · ");
        return (
          <button
            key={`priv-${sk.id}`}
            type="button"
            className="dm-private-skill-row"
            data-skill-hit={sk.id}
            disabled={!onOpenMySkills}
            onClick={() => {
              if (!onOpenMySkills) return;
              onClose();
              onOpenMySkills(sk.id);
            }}
          >
            <span className="dm-private-skill-icon" aria-hidden="true">
              <DrawerIcon icon="book" />
            </span>
            <span className="dm-connector-copy">
              <span className="dm-work-title" dir="auto">
                {sk.name}
              </span>
              {subtitle ? (
                <span className="dm-connector-desc" dir="auto">
                  {subtitle}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
      {botList.map((sk) => {
        const subtitle = sk.summary.trim() || sk.steps.map((line) => line.trim()).find(Boolean) || "";
        return (
          <button
            key={`bot-${sk.slug}`}
            type="button"
            className="dm-private-skill-row"
            data-skill-hit={sk.slug}
            disabled={!onOpenBotSkills}
            onClick={() => {
              if (!onOpenBotSkills) return;
              onClose();
              onOpenBotSkills(sk.slug);
            }}
          >
            <span className="dm-private-skill-icon" aria-hidden="true">
              <DrawerIcon icon="book" />
            </span>
            <span className="dm-connector-copy">
              <span className="dm-work-title" dir="auto">
                {sk.name}
              </span>
              {subtitle ? (
                <span className="dm-connector-desc" dir="auto">
                  {subtitle}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={sheetRef}
        className="dm-sheet dm-connectors-sheet"
        data-connectors-view={view}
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
        {view === "browse" ? (
          <>
            <div className="dm-connectors-top">
              <div className="dm-connectors-head">
                <h2 className="dm-action-title">{t("Connect Apps")}</h2>
                <div className="dm-connectors-head-actions">
                  <button type="button" className="dm-connectors-manage-btn" data-connectors-manage="true" onClick={openManageView}>
                    {connectedStackIcons.length > 0 ? (
                      <span className="dm-connected-stack" aria-hidden="true">
                        {connectedStackIcons.slice(0, 4).map((icon) => (
                          <span key={icon.key} className="dm-connected-stack-item">
                            {icon.node}
                          </span>
                        ))}
                      </span>
                    ) : null}
                    <span>{t("{count} connected", { count: connectedCount })}</span>
                    <DrawerIcon icon="chevron" />
                  </button>
                  <button type="button" className="dm-connectors-close" aria-label={t("Close")} onClick={onClose}>
                    <DrawerIcon icon="close" />
                  </button>
                </div>
              </div>

              <div className="dm-connectors-search-wrap">
                <span className="dm-connectors-search-icon" aria-hidden="true">
                  <DrawerIcon icon="search" />
                </span>
                <input
                  ref={searchRef}
                  type="search"
                  className="dm-connectors-search"
                  aria-label={t("Search apps and skills")}
                  placeholder={t("Search apps and skills")}
                  maxLength={120}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>

              <div className="dm-connectors-cats">
                {availableCategories.map((catId) => (
                  <button
                    key={catId}
                    type="button"
                    className="dm-connector-cat"
                    data-connector-cat={catId}
                    aria-pressed={activeCategory === catId}
                    onClick={() => setCategory(catId)}
                  >
                    {connectorCategoryLabel(catId, t)}
                  </button>
                ))}
              </div>
            </div>

            <div className="dm-connectors-scroll">
              {connectionError ? (
                <p role="alert" className="dm-alert">
                  {connectionError}
                </p>
              ) : null}

              {showCommunicationSection ? (
                <section className="dm-connectors-section" data-connector-section="communication">
                  <div className="dm-connectors-section-head">
                    <h3>{t("Communication")}</h3>
                  </div>
                  <div className="dm-connectors-grid">
                    {hasMatchingTelegram && refreshChannels && toggleChannel ? (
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
                        filterQuery={needle}
                        refreshOnMount={false}
                        t={t}
                      />
                    ) : null}
                    {showWebSearch ? (
                      <div className="dm-connector-card dm-directory-web" data-connector-item="web-search">
                        <span className="dm-drawer-glyph" aria-hidden="true">
                          <DrawerIcon icon="search" />
                        </span>
                        <div className="dm-connector-copy">
                          <span className="dm-work-title">{t("Web Search")}</span>
                          <span className="dm-connector-desc">{t("Search public web pages with citations")}</span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          className="dm-connect-pill"
                          data-connected={webEnabled || undefined}
                          aria-checked={webEnabled}
                          aria-label={t("Web Search")}
                          disabled={busy}
                          onClick={toggleWeb}
                        >
                          {webEnabled ? t("Connected") : t("Connect")}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : null}

              {visiblePluginSections.map(({ catId, items }) => (
                <section key={catId} className="dm-connectors-section" data-connector-section={catId}>
                  <div className="dm-connectors-section-head">
                    <h3>{connectorCategoryLabel(catId, t)}</h3>
                  </div>
                  <div className="dm-connectors-grid">
                    {items.map((entry) => {
                      const rowDisabled = busy || (perBot && disabledSet.has(entry.app));
                      return (
                        <div key={entry.app} className="dm-connector-card dm-plugin-toggle" data-plugin-app={entry.app}>
                          <span className="dm-drawer-glyph">
                            <AppBadge app={entry.app} plugins={availablePlugins} shellApps={shellApps} size="lg" />
                          </span>
                          <div className="dm-connector-copy">
                            <span className="dm-work-title" dir="auto">
                              {entry.label}
                            </span>
                            <span className="dm-connector-desc" dir="auto">
                              {entry.description}
                            </span>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            className="dm-connect-pill"
                            data-connected={entry.isConnected || undefined}
                            aria-checked={entry.isConnected}
                            aria-label={entry.label}
                            disabled={rowDisabled}
                            onClick={() => togglePlugin(entry.app)}
                          >
                            {entry.isConnected ? t("Connected") : t("Connect")}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}

              {showSkillsSection ? (
                <section className="dm-connectors-section" data-connectors-skills="true" data-connector-section="skills">
                  <div className="dm-connectors-section-head">
                    <h3>{t("Skills")}</h3>
                    {showMySkillsOpener || showBotSkillsOpener ? (
                      <div className="dm-connectors-skill-links">
                        {showMySkillsOpener && onOpenMySkills ? (
                          <button
                            type="button"
                            data-open-skills="personal"
                            onClick={() => {
                              onClose();
                              onOpenMySkills();
                            }}
                          >
                            {t("My Skills")}
                          </button>
                        ) : null}
                        {showBotSkillsOpener && onOpenBotSkills ? (
                          <button
                            type="button"
                            data-open-skills="assistant"
                            onClick={() => {
                              onClose();
                              onOpenBotSkills();
                            }}
                          >
                            {t("Assistant Skills")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {matchingPrivateSkills.length > 0 || matchingAssistantSkills.length > 0 ? (
                    renderSkillRows(matchingPrivateSkills, matchingAssistantSkills)
                  ) : !skillsLoading ? (
                    <p className="dm-private-skills-empty">{t("No private skills yet.")}</p>
                  ) : null}
                </section>
              ) : null}

              {nothingMatched ? (
                <p role="status" className="dm-palette-empty">
                  {t("No results.")}
                </p>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <div className="dm-connectors-manage-bar">
              <button type="button" className="dm-connectors-back" data-connectors-back="true" onClick={() => setView("browse")}>
                <DrawerIcon icon="chevron" />
                <span>{t("Connect Apps")}</span>
              </button>
              <button type="button" className="dm-connectors-close" aria-label={t("Close")} onClick={onClose}>
                <DrawerIcon icon="close" />
              </button>
            </div>

            <div className="dm-connectors-scroll">
              <h2 className="dm-manage-plugins-title">{t("Manage Plugins and Skills")}</h2>

              {connectionError || tgError ? (
                <p role="alert" className="dm-alert">
                  {connectionError || t("Couldn’t update channel. Try again.")}
                </p>
              ) : null}

              <section className="dm-connectors-section" data-connectors-installed="true">
                <div className="dm-connectors-section-head dm-connectors-muted-head">
                  <h3>{t("Installed")}</h3>
                </div>
                <div className="dm-connectors-grid">
                  {visibleInstalled.map((item) => (
                    <div
                      key={item.key}
                      className="dm-connector-card"
                      {...(item.app ? { "data-installed-app": item.app } : { "data-installed-item": item.key })}
                    >
                      <span className="dm-drawer-glyph" aria-hidden="true">
                        {item.icon}
                      </span>
                      <div className="dm-connector-copy">
                        <span className="dm-work-title" dir="auto">
                          {item.title}
                        </span>
                        <span className="dm-connector-desc" dir="auto">
                          {item.subtitle}
                        </span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.connected}
                        aria-label={item.ariaLabel}
                        className={item.connected ? "dm-installed-status" : "dm-connect-pill"}
                        disabled={item.disabled}
                        onClick={item.onToggle}
                      >
                        {item.connected ? t("Connected") : t("Connect")}
                      </button>
                    </div>
                  ))}
                </div>
                {!showAllInstalled && installedItems.length > 6 ? (
                  <button
                    type="button"
                    className="dm-show-all-plugins"
                    data-connectors-show-all="true"
                    onClick={() => setShowAllInstalled(true)}
                  >
                    {t("Show all {count} plugins", { count: installedItems.length })}
                  </button>
                ) : null}
              </section>

              <section className="dm-connectors-section" data-connectors-private-skills="true">
                <div className="dm-connectors-section-head dm-connectors-muted-head">
                  <h3>{t("Private Skills")}</h3>
                  {onOpenMySkills || onOpenBotSkills ? (
                    <div className="dm-connectors-skill-links">
                      {onOpenMySkills ? (
                        <button
                          type="button"
                          data-open-skills="personal"
                          onClick={() => {
                            onClose();
                            onOpenMySkills();
                          }}
                        >
                          {t("My Skills")}
                        </button>
                      ) : null}
                      {onOpenBotSkills ? (
                        <button
                          type="button"
                          data-open-skills="assistant"
                          onClick={() => {
                            onClose();
                            onOpenBotSkills();
                          }}
                        >
                          {t("Assistant Skills")}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {privateSkills.length > 0 || assistantSkills.length > 0 ? (
                  renderSkillRows(privateSkills, assistantSkills)
                ) : !skillsLoading ? (
                  <p className="dm-private-skills-empty">{t("No private skills yet.")}</p>
                ) : null}
              </section>
            </div>
          </>
        )}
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
