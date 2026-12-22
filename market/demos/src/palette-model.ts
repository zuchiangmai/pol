import { projectDockSidebarBots } from "./bots.ts";
import type { GroupChat } from "./group-chat.ts";
import type { DemosBot, DemosBotStatus, DemosTaskSummary } from "./model.ts";
import type { MessageHit } from "./search.ts";

type PaletteSectionId = "bots" | "chats" | "actions" | "settings" | "deleted";
export type DemosSettingsTab = "general" | "account" | "usage";

export type PaletteActionId = "new-bot" | "create-group" | "toggle-unread" | "shortcuts" | "connect-apps" | "check-updates";

export type PaletteActionIcon = "plus" | "users" | "unread" | "keyboard" | "apps" | "refresh";

type PaletteSettingId = "settings-root" | "settings-general" | "settings-account" | "settings-usage";
export type PaletteSettingIcon = "settings" | "user" | "usage";

export type PaletteItem =
  | {
      readonly key: string;
      readonly kind: "bot";
      readonly section: "bots";
      readonly bot: DemosBot;
      readonly title: string;
      readonly shortcutIndex?: number;
      readonly unreadCount: number;
      readonly isUnread: boolean;
      readonly needsApproval: boolean;
      readonly isHidden: boolean;
      readonly isCurrent: boolean;
    }
  | {
      readonly key: string;
      readonly kind: "group";
      readonly section: "bots";
      readonly room: GroupChat;
      readonly memberBots: readonly DemosBot[];
      readonly ownerInitials: string;
      readonly title: string;
      readonly shortcutIndex?: number;
      readonly isCurrent: boolean;
    }
  | {
      readonly key: string;
      readonly kind: "work-room";
      readonly section: "bots";
      readonly roomId: string;
      readonly memberBots: readonly DemosBot[];
      readonly ownerInitials: string;
      readonly title: string;
      readonly needsAttention: boolean;
      readonly isCurrent: boolean;
    }
  | {
      readonly key: string;
      readonly kind: "chat-hit";
      readonly section: "chats";
      readonly botId: string;
      readonly bot?: DemosBot;
      readonly botTitle: string;
      readonly snippet: string;
      readonly turnKey: string;
      readonly conversationId?: string;
      readonly turnId?: string;
    }
  | {
      readonly key: string;
      readonly kind: "action";
      readonly section: "actions";
      readonly id: PaletteActionId;
      readonly icon: PaletteActionIcon;
      readonly title: string;
      readonly subtitle?: string;
      readonly keywords: readonly string[];
      readonly badge?: string;
      readonly disabled?: boolean;
    }
  | {
      readonly key: string;
      readonly kind: "setting";
      readonly section: "settings";
      readonly id: PaletteSettingId;
      readonly tab: DemosSettingsTab;
      readonly icon: PaletteSettingIcon;
      readonly prefix?: string;
      readonly title: string;
      readonly keywords: readonly string[];
    }
  | {
      readonly key: string;
      readonly kind: "deleted-bot";
      readonly section: "deleted";
      readonly bot: DemosBot;
      readonly title: string;
    };

interface PaletteIndexedItem {
  readonly item: PaletteItem;
  readonly flatIndex: number;
}

interface PaletteSection {
  readonly id: PaletteSectionId;
  readonly title: string;
  readonly items: readonly PaletteIndexedItem[];
}

type RosterShortcutTarget = { readonly kind: "bot"; readonly botId: string } | { readonly kind: "group"; readonly roomId: string };

export interface PaletteLabels {
  readonly sectionBot: string;
  readonly sectionChats: string;
  readonly sectionActions: string;
  readonly sectionSettings: string;
  readonly sectionDeleted: string;
  readonly newBot: string;
  readonly createGroupChat: string;
  readonly markAsUnread: string;
  readonly markAsRead: string;
  readonly currentBot: string;
  readonly keyboardShortcuts: string;
  readonly help: string;
  readonly connectApps: string;
  readonly searchAppsAndSkills: string;
  readonly checkForUpdates: string;
  readonly updates: string;
  readonly settings: string;
  readonly general: string;
  readonly account: string;
  readonly usage: string;
}

export interface PaletteWorkRoomInput {
  readonly id: string;
  readonly title: string;
  readonly bot?: string;
  readonly needsAttention: boolean;
}

interface ProjectPaletteInput {
  readonly query: string;
  readonly bots: readonly DemosBot[];
  readonly deletedBots: readonly DemosBot[];
  readonly activeBotId: string;
  readonly activeRoomId?: string;
  readonly activeWorkRoomId?: string;
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly unreadBots: readonly string[];
  readonly attentionBots?: ReadonlySet<string>;
  readonly botOrder: readonly string[];
  readonly botGroups?: Readonly<Record<string, string>>;
  readonly botStatuses: Readonly<Record<string, DemosBotStatus>>;
  readonly tasks: readonly DemosTaskSummary[];
  readonly groups?: readonly GroupChat[];
  readonly workRooms?: readonly PaletteWorkRoomInput[];
  readonly groupChatEnabled: boolean;
  readonly ownerDisplay?: string;
  readonly chatHits?: readonly MessageHit[];
  readonly locked: boolean;
  readonly botTitle: (bot: DemosBot) => string;
  readonly labels: PaletteLabels;
}

interface PaletteProjection {
  readonly items: readonly PaletteItem[];
  readonly sections: readonly PaletteSection[];
  readonly rosterTargets: readonly RosterShortcutTarget[];
}

const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function deriveOwnerInitials(ownerDisplay: string | undefined, fallbackTitle = ""): string {
  const cleaned = (ownerDisplay ?? "")
    .trim()
    .replace(/^did:zu:/i, "")
    .replace(/^@+/, "")
    .trim();
  const source = cleaned || fallbackTitle.trim();
  if (!source) return "•";
  const firstCode = String.fromCodePoint(source.codePointAt(0) ?? 0x2022);
  if (HAN_OR_KANA.test(firstCode)) return firstCode;
  const words = source
    .split(/[\s._-]+/)
    .map((part) => part.replace(/[^a-zA-Z0-9]/g, ""))
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`.toUpperCase();
  }
  const single = words[0] ?? "";
  if (single.length >= 2) return single.slice(0, 2).toUpperCase();
  if (single.length === 1) return single.toUpperCase();
  return firstCode.toUpperCase();
}

export function stripPaletteSnippet(raw: string): string {
  return raw
    .replace(/\[([^[\]\n]+)\]\([^)\s]+\)/g, "$1")
    .replace(/[*_`~>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function cyclePaletteIndex(current: number, count: number, step: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return step === 1 ? 0 : count - 1;
  return (current + step + count) % count;
}

function matchesQueryTokens(tokens: readonly string[], parts: readonly (string | undefined)[]): boolean {
  if (tokens.length === 0) return true;
  const haystack = parts
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .toLowerCase();
  return tokens.every((tok) => haystack.includes(tok));
}

function botNeedsApproval(
  botId: string,
  status: DemosBotStatus | undefined,
  tasks: readonly DemosTaskSummary[],
  attentionBots?: ReadonlySet<string>,
): boolean {
  return (
    Boolean(attentionBots?.has(botId)) ||
    status?.state === "waiting_approval" ||
    tasks.some((tk) => tk.bot === botId && tk.state === "waiting_approval")
  );
}

export function projectRosterShortcutTargets(input: {
  readonly bots: readonly DemosBot[];
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly botOrder: readonly string[];
  readonly activeBotId: string;
  readonly groups?: readonly GroupChat[];
  readonly groupChatEnabled: boolean;
}): readonly RosterShortcutTarget[] {
  const projected = projectDockSidebarBots({
    bots: input.bots,
    pinnedBots: input.pinnedBots,
    hiddenBots: input.hiddenBots,
    botOrder: input.botOrder,
    activeBotId: input.activeBotId,
  });
  const targets: RosterShortcutTarget[] = [];
  for (const bot of [...projected.pinned, ...projected.unpinned]) {
    targets.push({ kind: "bot", botId: bot.id });
    if (targets.length >= 9) return targets;
  }
  if (input.groupChatEnabled) {
    for (const room of input.groups ?? []) {
      targets.push({ kind: "group", roomId: room.id });
      if (targets.length >= 9) return targets;
    }
  }
  for (const bot of projected.hidden) {
    targets.push({ kind: "bot", botId: bot.id });
    if (targets.length >= 9) return targets;
  }
  return targets;
}

export function projectCommandPalette(input: ProjectPaletteInput): PaletteProjection {
  const needle = input.query.trim().toLowerCase().replace(/\s+/g, " ");
  const tokens = needle ? needle.split(" ") : [];

  const projected = projectDockSidebarBots({
    bots: input.bots,
    pinnedBots: input.pinnedBots,
    hiddenBots: input.hiddenBots,
    botOrder: input.botOrder,
    activeBotId: input.activeBotId,
  });
  const hiddenSet = new Set(projected.hidden.map((bot) => bot.id));
  const unreadSet = new Set(input.unreadBots);
  const botById = new Map(input.bots.map((bot) => [bot.id, bot]));
  const groupOf = (id: string): string => (input.botGroups && Object.hasOwn(input.botGroups, id) ? (input.botGroups[id] ?? "") : "");

  const rosterTargets = projectRosterShortcutTargets({
    bots: input.bots,
    pinnedBots: input.pinnedBots,
    hiddenBots: input.hiddenBots,
    botOrder: input.botOrder,
    activeBotId: input.activeBotId,
    ...(input.groups !== undefined ? { groups: input.groups } : {}),
    groupChatEnabled: input.groupChatEnabled,
  });

  const shortcutForBot = new Map<string, number>();
  const shortcutForGroup = new Map<string, number>();
  rosterTargets.forEach((target, idx) => {
    const slot = idx + 1;
    if (target.kind === "bot") shortcutForBot.set(target.botId, slot);
    else shortcutForGroup.set(target.roomId, slot);
  });

  const botSectionCandidates: PaletteItem[] = [];

  const pushBotCandidate = (bot: DemosBot): void => {
    const title = input.botTitle(bot);
    const status = input.botStatuses[bot.id];
    const unreadCount = status?.unread ?? 0;
    const isUnread = unreadCount > 0 || unreadSet.has(bot.id);
    const needsApproval = botNeedsApproval(bot.id, status, input.tasks, input.attentionBots);
    const isHidden = hiddenSet.has(bot.id);
    const isCurrent = !input.activeRoomId && !input.activeWorkRoomId && input.activeBotId === bot.id;
    const shortcutIndex = shortcutForBot.get(bot.id);
    if (!matchesQueryTokens(tokens, [title, bot.name, bot.id, groupOf(bot.id), "bot"])) return;
    botSectionCandidates.push({
      key: `bot:${bot.id}`,
      kind: "bot",
      section: "bots",
      bot,
      title,
      ...(shortcutIndex !== undefined ? { shortcutIndex } : {}),
      unreadCount,
      isUnread,
      needsApproval,
      isHidden,
      isCurrent,
    });
  };

  for (const bot of [...projected.pinned, ...projected.unpinned]) pushBotCandidate(bot);

  if (input.groupChatEnabled) {
    for (const room of input.groups ?? []) {
      const memberBots = room.members.map((m) => botById.get(m.bot)).filter((b): b is DemosBot => b !== undefined && b.scope === "self");
      const memberNames = memberBots.map((b) => input.botTitle(b)).join(" ");
      const title = room.title.trim() || memberNames;
      const shortcutIndex = shortcutForGroup.get(room.id);
      if (!matchesQueryTokens(tokens, [title, memberNames, "group chat"])) continue;
      botSectionCandidates.push({
        key: `group:${room.id}`,
        kind: "group",
        section: "bots",
        room,
        memberBots,
        ownerInitials: deriveOwnerInitials(input.ownerDisplay, title),
        title,
        ...(shortcutIndex !== undefined ? { shortcutIndex } : {}),
        isCurrent: input.activeRoomId === room.id,
      });
    }
  }

  for (const workRoom of input.workRooms ?? []) {
    const memberBot = workRoom.bot ? botById.get(workRoom.bot) : undefined;
    const memberBots = memberBot && memberBot.scope === "self" ? [memberBot] : [];
    const memberName = memberBot ? input.botTitle(memberBot) : "";
    const title = workRoom.title.trim();
    if (!matchesQueryTokens(tokens, [title, memberName, "group"])) continue;
    botSectionCandidates.push({
      key: `work-room:${workRoom.id}`,
      kind: "work-room",
      section: "bots",
      roomId: workRoom.id,
      memberBots,
      ownerInitials: deriveOwnerInitials(input.ownerDisplay, title),
      title,
      needsAttention: workRoom.needsAttention,
      isCurrent: input.activeWorkRoomId === workRoom.id,
    });
  }

  for (const bot of projected.hidden) pushBotCandidate(bot);

  const chatItems: PaletteItem[] = [];
  if (needle.length >= 2 && input.chatHits?.length) {
    for (const hit of input.chatHits) {
      const bot = botById.get(hit.bot);
      const botTitle = bot ? input.botTitle(bot) : hit.botName;
      const colon = hit.key.indexOf(":");
      const conversationId = colon > 0 ? hit.key.slice(0, colon) : undefined;
      const turnId = colon > 0 ? hit.key.slice(colon + 1) : hit.key;
      chatItems.push({
        key: `chat:${hit.key}`,
        kind: "chat-hit",
        section: "chats",
        botId: hit.bot,
        ...(bot ? { bot } : {}),
        botTitle,
        snippet: stripPaletteSnippet(hit.text),
        turnKey: hit.key,
        ...(conversationId ? { conversationId } : {}),
        ...(turnId ? { turnId } : {}),
      });
    }
  }

  const activeBotUnread =
    !input.activeRoomId &&
    !input.activeWorkRoomId &&
    Boolean(input.activeBotId) &&
    ((input.botStatuses[input.activeBotId]?.unread ?? 0) > 0 || unreadSet.has(input.activeBotId));

  const rawActions: readonly Extract<PaletteItem, { readonly kind: "action" }>[] = [
    {
      key: "action:new-bot",
      kind: "action",
      section: "actions",
      id: "new-bot",
      icon: "plus",
      title: input.labels.newBot,
      keywords: ["new bot", "create bot", "add assistant"],
      disabled: input.locked,
    },
    ...(input.groupChatEnabled
      ? ([
          {
            key: "action:create-group",
            kind: "action",
            section: "actions",
            id: "create-group",
            icon: "users",
            title: input.labels.createGroupChat,
            keywords: ["create group chat", "new group", "room", "team"],
            disabled: input.locked,
          },
        ] as const)
      : []),
    ...(input.bots.length > 0 && !input.activeRoomId && !input.activeWorkRoomId
      ? ([
          {
            key: "action:toggle-unread",
            kind: "action",
            section: "actions",
            id: "toggle-unread",
            icon: "unread",
            title: activeBotUnread ? input.labels.markAsRead : input.labels.markAsUnread,
            subtitle: input.labels.currentBot,
            keywords: ["unread", "read", "mark", "badge", "notification", input.labels.markAsUnread, input.labels.markAsRead],
          },
        ] as const)
      : []),
    {
      key: "action:shortcuts",
      kind: "action",
      section: "actions",
      id: "shortcuts",
      icon: "keyboard",
      title: input.labels.keyboardShortcuts,
      subtitle: input.labels.help,
      keywords: ["keyboard shortcuts", "hotkeys", "keys", "help", "cmd"],
    },
    {
      key: "action:connect-apps",
      kind: "action",
      section: "actions",
      id: "connect-apps",
      icon: "apps",
      title: input.labels.connectApps,
      subtitle: input.labels.searchAppsAndSkills,
      keywords: ["connect apps", "connectors", "skills", "telegram", "plugins", "integrations", "web search"],
    },
    {
      key: "action:check-updates",
      kind: "action",
      section: "actions",
      id: "check-updates",
      icon: "refresh",
      title: input.labels.checkForUpdates,
      subtitle: input.labels.updates,
      keywords: ["check for updates", "update", "version", "refresh", "upgrade"],
    },
  ];

  const actionItems = rawActions.filter((action) => matchesQueryTokens(tokens, [action.title, action.subtitle, ...action.keywords]));

  const rawSettings: readonly Extract<PaletteItem, { readonly kind: "setting" }>[] = [
    {
      key: "setting:root",
      kind: "setting",
      section: "settings",
      id: "settings-root",
      tab: "general",
      icon: "settings",
      title: input.labels.settings,
      keywords: ["settings", "preferences", "options"],
    },
    {
      key: "setting:general",
      kind: "setting",
      section: "settings",
      id: "settings-general",
      tab: "general",
      icon: "settings",
      prefix: input.labels.settings,
      title: input.labels.general,
      keywords: ["settings", "general", "main bot", "sidebar", "hidden", "groups", "language"],
    },
    {
      key: "setting:account",
      kind: "setting",
      section: "settings",
      id: "settings-account",
      tab: "account",
      icon: "user",
      prefix: input.labels.settings,
      title: input.labels.account,
      keywords: ["settings", "account", "profile", "identity", "telegram"],
    },
    {
      key: "setting:usage",
      kind: "setting",
      section: "settings",
      id: "settings-usage",
      tab: "usage",
      icon: "usage",
      prefix: input.labels.settings,
      title: input.labels.usage,
      keywords: ["settings", "usage", "quota", "allowance", "activity", "tasks"],
    },
  ];

  const settingItems = rawSettings.filter((setting) => matchesQueryTokens(tokens, [setting.prefix, setting.title, ...setting.keywords]));

  const deletedItems: PaletteItem[] = [];
  for (const bot of input.deletedBots) {
    const title = input.botTitle(bot);
    if (!matchesQueryTokens(tokens, [title, bot.name, bot.id, input.labels.sectionDeleted, "restore"])) continue;
    deletedItems.push({
      key: `deleted:${bot.id}`,
      kind: "deleted-bot",
      section: "deleted",
      bot,
      title,
    });
  }

  const orderedGroups: readonly { readonly id: PaletteSectionId; readonly title: string; readonly list: readonly PaletteItem[] }[] = [
    { id: "bots", title: input.labels.sectionBot, list: botSectionCandidates },
    { id: "chats", title: input.labels.sectionChats, list: chatItems },
    { id: "actions", title: input.labels.sectionActions, list: actionItems },
    { id: "settings", title: input.labels.sectionSettings, list: settingItems },
    { id: "deleted", title: input.labels.sectionDeleted, list: deletedItems },
  ];

  const items: PaletteItem[] = [];
  const sections: PaletteSection[] = [];
  for (const group of orderedGroups) {
    if (group.list.length === 0) continue;
    const indexed: PaletteIndexedItem[] = [];
    for (const entry of group.list) {
      indexed.push({ item: entry, flatIndex: items.length });
      items.push(entry);
    }
    sections.push({ id: group.id, title: group.title, items: indexed });
  }

  return { items, sections, rosterTargets };
}
