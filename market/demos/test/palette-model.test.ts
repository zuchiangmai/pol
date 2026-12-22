// @vitest-environment happy-dom

import { expect, test } from "vitest";
import { bindDemosShortcuts, checkForAppUpdates, formatModShortcut, matchesDemosShortcut } from "../src/client/shortcuts.ts";
import type { GroupChat } from "../src/group-chat.ts";
import type { DemosBot } from "../src/model.ts";
import {
  cyclePaletteIndex,
  deriveOwnerInitials,
  type PaletteLabels,
  projectCommandPalette,
  stripPaletteSnippet,
} from "../src/palette-model.ts";

const LABELS: PaletteLabels = {
  sectionBot: "Bot",
  sectionChats: "Chats",
  sectionActions: "Actions",
  sectionSettings: "Settings",
  sectionDeleted: "Deleted Bots",
  newBot: "New Bot",
  createGroupChat: "Create Group Chat",
  markAsUnread: "Mark as Unread",
  markAsRead: "Mark as Read",
  currentBot: "Current Bot",
  keyboardShortcuts: "Keyboard Shortcuts",
  help: "Help",
  connectApps: "Connect Apps",
  searchAppsAndSkills: "Search apps and skills",
  checkForUpdates: "Check for Updates",
  updates: "Updates",
  settings: "Settings",
  general: "General",
  account: "Account",
  usage: "Usage",
};

function makeBot(id: string, name: string): DemosBot {
  return {
    id,
    name,
    icon: "seal:aegean",
    scope: "self",
    role: "general",
    prompt: "",
    plugins: [],
    updatedAt: 1,
    custom: true,
  };
}

test("projectCommandPalette orders bots, composite group chats, actions, settings, and deleted bots with shared 1..9 shortcuts", () => {
  const bots = Array.from({ length: 8 }, (_, idx) => makeBot(`b${idx + 1}`, `Bot ${idx + 1}`));
  const hidden = makeBot("hidden-zu", "Zu Hidden");
  const deleted = makeBot("old-bot", "Retired Helper");
  const rooms: readonly GroupChat[] = [
    {
      id: "room-apple",
      title: "Apple Support",
      members: [
        { bot: "b1", since: 1 },
        { bot: "b2", since: 1 },
      ],
      messages: [],
      status: "ready",
    },
    {
      id: "room-extra",
      title: "Extra Room",
      members: [{ bot: "b3", since: 1 }],
      messages: [],
      status: "ready",
    },
  ];

  const projected = projectCommandPalette({
    query: "",
    bots: [...bots, hidden],
    deletedBots: [deleted],
    activeBotId: "b1",
    pinnedBots: ["b2"],
    hiddenBots: ["hidden-zu"],
    unreadBots: ["b1"],
    attentionBots: new Set(["b4"]),
    botOrder: [],
    botStatuses: { b3: { bot: "b3", owner: "did:zu:me", unread: 4, memoryCount: 0, routineCount: 0, updatedAt: 1 } },
    tasks: [],
    groups: rooms,
    workRooms: [{ id: "work-1", title: "Compare slides", bot: "b1", needsAttention: true }],
    groupChatEnabled: true,
    ownerDisplay: "Zhi Peng",
    locked: false,
    botTitle: (bot) => bot.name,
    labels: LABELS,
  });

  expect(projected.sections.map((s) => s.id)).toEqual(["bots", "actions", "settings", "deleted"]);
  const botSection = projected.sections[0];
  expect(botSection?.items[0]?.item).toMatchObject({ kind: "bot", title: "Bot 2", shortcutIndex: 1 });
  expect(botSection?.items[1]?.item).toMatchObject({ kind: "bot", title: "Bot 1", shortcutIndex: 2, isCurrent: true, isUnread: true });
  expect(botSection?.items.find((entry) => entry.item.kind === "bot" && entry.item.bot.id === "b4")?.item).toMatchObject({
    kind: "bot",
    needsApproval: true,
  });
  expect(botSection?.items[8]?.item).toMatchObject({
    kind: "group",
    title: "Apple Support",
    shortcutIndex: 9,
    ownerInitials: "ZP",
  });
  expect(botSection?.items[9]?.item).toMatchObject({
    kind: "group",
    title: "Extra Room",
  });
  const tenth = botSection?.items[9]?.item;
  expect(tenth?.kind === "group" ? tenth.shortcutIndex : undefined).toBeUndefined();
  expect(botSection?.items[10]?.item).toMatchObject({
    kind: "work-room",
    roomId: "work-1",
    title: "Compare slides",
    needsAttention: true,
  });
  expect(botSection?.items[11]?.item).toMatchObject({
    kind: "bot",
    title: "Zu Hidden",
    isHidden: true,
  });

  const actionIds = projected.items.filter((item) => item.kind === "action").map((item) => item.id);
  expect(actionIds).not.toContain("inbox");
  expect(actionIds).not.toContain("city-work");

  const toggleAction = projected.items.find((item) => item.kind === "action" && item.id === "toggle-unread");
  expect(toggleAction).toMatchObject({ title: "Mark as Read", subtitle: "Current Bot" });

  expect(projected.sections.flatMap((s) => s.items.map((entry) => entry.flatIndex))).toEqual(projected.items.map((_, idx) => idx));
});

test("projectCommandPalette filters all sections by query and projects chat hits when query has >= 2 chars", () => {
  const pol = makeBot("pol", "Pol");
  const writer = makeBot("writer", "Editorial Writer");
  const projected = projectCommandPalette({
    query: "usage",
    bots: [pol, writer],
    deletedBots: [],
    activeBotId: "pol",
    pinnedBots: [],
    hiddenBots: [],
    unreadBots: [],
    botOrder: [],
    botStatuses: {},
    tasks: [],
    groupChatEnabled: true,
    chatHits: [
      {
        key: "job1:assistant-2-0",
        bot: "writer",
        botName: "Editorial Writer",
        sender: "assistant",
        at: 200,
        text: "Check **monthly usage** in [Embassy](https://example.org).",
      },
    ],
    locked: false,
    botTitle: (bot) => bot.name,
    labels: LABELS,
  });

  expect(projected.sections.map((s) => s.id)).toEqual(["chats", "settings"]);
  expect(projected.items[0]).toMatchObject({
    kind: "chat-hit",
    botId: "writer",
    botTitle: "Editorial Writer",
    snippet: "Check monthly usage in Embassy.",
    conversationId: "job1",
    turnId: "assistant-2-0",
  });
  expect(projected.items[1]).toMatchObject({
    kind: "setting",
    id: "settings-usage",
    tab: "usage",
    prefix: "Settings",
    title: "Usage",
  });
});

test("deriveOwnerInitials, stripPaletteSnippet, and cyclePaletteIndex handle CJK, Latin handles, and bounds", () => {
  expect(deriveOwnerInitials("Zhi Peng")).toBe("ZP");
  expect(deriveOwnerInitials("@logan")).toBe("LO");
  expect(deriveOwnerInitials("did:zu:ada")).toBe("AD");
  expect(deriveOwnerInitials("清迈居民")).toBe("清");
  expect(deriveOwnerInitials("", "Apple Group")).toBe("AG");

  expect(stripPaletteSnippet("Hello `code` and **bold** [link](https://zuzalu.city)")).toBe("Hello code and bold link");

  expect(cyclePaletteIndex(0, 4, -1)).toBe(3);
  expect(cyclePaletteIndex(3, 4, 1)).toBe(0);
  expect(cyclePaletteIndex(-1, 4, 1)).toBe(0);
  expect(cyclePaletteIndex(0, 0, 1)).toBe(-1);
});

test("bindDemosShortcuts handles Cmd/Ctrl+K, 1..9, and /, while yielding to city sheets and IME composition", async () => {
  expect(formatModShortcut(true, "1")).toBe("⌘1");
  expect(formatModShortcut(false, "K")).toBe("Ctrl+K");
  expect(
    matchesDemosShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: true }, true),
  ).toBeUndefined();

  const root = document.createElement("div");
  document.body.append(root);
  const calls: string[] = [];
  const dispose = bindDemosShortcuts(
    root,
    {
      onTogglePalette: () => calls.push("palette"),
      onSelectIndex: (slot) => {
        if (slot > 2) return false;
        calls.push(`slot:${slot}`);
        return true;
      },
      onToggleShortcuts: () => calls.push("shortcuts"),
    },
    true,
  );

  try {
    const kEv = new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(kEv);
    expect(kEv.defaultPrevented).toBe(true);
    expect(calls).toEqual(["palette"]);

    const slot1 = new KeyboardEvent("keydown", { key: "1", metaKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(slot1);
    expect(slot1.defaultPrevented).toBe(true);

    const slot9 = new KeyboardEvent("keydown", { key: "9", metaKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(slot9);
    expect(slot9.defaultPrevented).toBe(false);

    const slash = new KeyboardEvent("keydown", { key: "/", metaKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(slash);
    expect(slash.defaultPrevented).toBe(true);

    expect(calls).toEqual(["palette", "slot:1", "shortcuts"]);

    const cityCmd = document.createElement("div");
    cityCmd.className = "city-cmd-sheet";
    document.body.append(cityCmd);
    const ignored = new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(ignored);
    expect(ignored.defaultPrevented).toBe(false);
    cityCmd.remove();
  } finally {
    dispose();
    root.remove();
  }

  expect(await checkForAppUpdates()).toBe("up-to-date");
});
