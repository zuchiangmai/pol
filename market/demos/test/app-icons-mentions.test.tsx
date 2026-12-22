// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages, appWords } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { AccessCard } from "../src/client/access-card.tsx";
import { ActionDrafts } from "../src/client/action-drafts.tsx";
import { ConnectorsSheet } from "../src/client/agent-brain.tsx";
import { AppBadge, resolveAppBadgeMeta } from "../src/client/app-badge.tsx";
import { HomeComposer } from "../src/client/composer.tsx";
import { defaults, inboxFor } from "../src/client/event-rules.ts";
import { GroupStage } from "../src/client/group-chat.tsx";
import * as client from "../src/client/index.ts";
import { Markdown } from "../src/client/markdown.tsx";
import { BotAvatarStack, buildMentionEntityMap } from "../src/client/mention-capsule.tsx";
import { applicationMentions } from "../src/client/mention-connections.tsx";
import { chatMentions } from "../src/client/mentions.tsx";
import { UserText } from "../src/client/message-actions.tsx";
import { InlinePluginActionsCard } from "../src/client/plugin-actions.tsx";
import { ServiceReply } from "../src/client/service-reply.tsx";
import { formatGroupBotCount, pluginTitleOf } from "../src/client/shared.ts";
import { demosUiStore, draftFor, draftOwner } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
import { type DemosBot, type DemosModel, type DemosSnapshot, previewDeliverable } from "../src/model.ts";

function mountDom(node: ReactNode): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  onTestFinished(() => {
    root.unmount();
    box.remove();
  });
  flushSync(() => root.render(node));
  return box;
}

const SAMPLE_BOTS: readonly DemosBot[] = [
  {
    id: "pol",
    name: "Pol",
    icon: "tholos:emerald",
    scope: "self",
    role: "general",
    prompt: "",
    plugins: [],
    updatedAt: 1,
  },
  {
    id: "editor",
    name: "Editor",
    icon: "stylus:aegean",
    scope: "self",
    role: "general",
    prompt: "",
    plugins: [],
    updatedAt: 2,
  },
];

function makeSnapshot(overrides: Partial<DemosSnapshot> = {}): DemosSnapshot {
  return {
    ready: true,
    mode: "agent",
    connection: "ready",
    busy: false,
    webEnabled: true,
    me: "did:zu:coord",
    city: "did:zu:city",
    cityClosed: false,
    canManageCity: true,
    scope: "self",
    activeBot: SAMPLE_BOTS[0] as DemosBot,
    bots: SAMPLE_BOTS,
    deletedBots: [],
    managedBotIds: [],
    botStatuses: {},
    memories: [],
    routines: [
      {
        id: "rtn-morning",
        owner: "did:zu:coord",
        bot: "pol",
        role: "general",
        name: "Morning Brief",
        prompt: "Check today",
        enabled: true,
        triggerKind: "schedule",
        schedule: "daily:09:00",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    groups: [
      {
        id: "grp-ops",
        title: "Ops Desk",
        members: [
          { bot: "pol", since: 1 },
          { bot: "editor", since: 1 },
        ],
        messages: [],
        status: "ready",
      },
    ],
    imChannels: [],
    plugins: [
      { app: "clock", title: "Water Clock", summary: "Timers", commands: {} },
      { app: "notes", title: "Notes", summary: "Personal notes", icon: "p-stele", color: "ink", commands: {} },
      { app: "spaces", title: "Spaces", summary: "Rooms", commands: {} },
      { app: "events", title: "Events", summary: "Calendar", commands: {} },
    ],
    disabledPlugins: ["clock", "notes"],
    pinnedBots: ["pol"],
    hiddenBots: [],
    unreadBots: [],
    botOrder: [],
    tasks: [],
    libraryTasks: [],
    starredItems: [],
    receipts: [],
    ...overrides,
  };
}

test("AppBadge resolves metadata from plugins -> useApps -> built-in Pol marks -> fallback and localizes Water Clock and Notes", async () => {
  await applyLanguages(["zh-Hans"]);
  const tZh = appWords("demos");
  expect(pluginTitleOf("clock", "Clock", undefined, tZh)).toBe("水钟");
  expect(pluginTitleOf("notes", "Notes", undefined, tZh)).toBe("笔记");

  await applyLanguages(["en"]);
  const tEn = appWords("demos");
  expect(pluginTitleOf("clock", "Clock", undefined, tEn)).toBe("Water Clock");
  expect(pluginTitleOf("notes", "Notes", undefined, tEn)).toBe("Notes");

  expect(
    resolveAppBadgeMeta({
      app: "events",
      plugins: [{ app: "events", icon: "a-cal", color: "teal" }],
      shellApps: [{ name: "events", title: "Events", icon: "p-bema", color: "ink" }],
    }),
  ).toMatchObject({ kind: "mark", mark: { icon: "a-cal", color: "teal" } });

  expect(
    resolveAppBadgeMeta({
      app: "custom",
      plugins: [{ app: "custom", title: "Custom" }],
      shellApps: [{ name: "custom", title: "Custom Shell", icon: "a-wave", color: "violet" }],
    }),
  ).toMatchObject({ kind: "mark", title: "Custom", mark: { icon: "a-wave", color: "violet" } });

  expect(resolveAppBadgeMeta({ app: "notes" })).toMatchObject({
    kind: "mark",
    mark: { icon: "p-stele", color: "ink" },
  });
  expect(resolveAppBadgeMeta({ app: "im:telegram" })).toMatchObject({ kind: "telegram", title: "Telegram" });
  expect(resolveAppBadgeMeta({ app: "totally-unknown-app" })).toMatchObject({ kind: "fallback" });

  const box = mountDom(
    <div>
      <AppBadge app="events" size="lg" />
      <AppBadge app="notes" size="md" />
      <AppBadge app="custom" icon="a-sheet" color="teal" size="sm" />
      <AppBadge app="im:telegram" size="lg" />
      <AppBadge app="unknown-xyz" size="lg" />
    </div>,
  );
  expect(box.querySelector('[data-app-badge="events"] use')?.getAttribute("href")).toBe("#p-theatre");
  expect(box.querySelector('[data-app-badge="notes"] use')?.getAttribute("href")).toBe("#p-stele");
  expect(box.querySelector('[data-app-badge="custom"]')?.classList.contains("app")).toBe(true);
  expect(box.querySelector('[data-app-badge="im:telegram"]')?.classList.contains("dm-app-mark-telegram")).toBe(true);
  expect(box.querySelector('[data-app-badge="unknown-xyz"]')?.classList.contains("dm-app-mark-fallback")).toBe(true);
});

test("applicationMentions sorts connected apps first and then by localized display name", async () => {
  await applyLanguages(["en"]);
  const tEn = appWords("demos");
  const snap = makeSnapshot({
    plugins: [
      { app: "spaces", title: "Spaces", summary: "", commands: {} },
      { app: "archive", title: "Archive", summary: "", commands: {} },
      { app: "clock", title: "Clock", summary: "", commands: {} },
      { app: "bulletin", title: "Notices", summary: "", commands: {} },
    ],
    disabledPlugins: ["clock", "archive"],
  });
  const enRows = applicationMentions(snap, tEn, false);
  expect(enRows.map((r) => ({ id: r.id, name: r.name, connected: r.connected }))).toEqual([
    { id: "bulletin", name: "Notices", connected: true },
    { id: "spaces", name: "Spaces", connected: true },
    { id: "archive", name: "Archive", connected: false },
    { id: "clock", name: "Water Clock", connected: false },
  ]);
});

test("chatMentions and @ menu rows render distinct Bot, Group, Routine, and App hierarchy in English and Chinese", async () => {
  await applyLanguages(["zh-Hans"]);
  const tZh = appWords("demos");
  const snap = makeSnapshot();
  const mentionsZh = chatMentions(snap, tZh, true, true);
  expect(mentionsZh.find((m) => m.kind === "group")).toMatchObject({ kind: "group", name: "Ops Desk", count: 2 });
  expect(mentionsZh.find((m) => m.kind === "routine")).toMatchObject({
    kind: "routine",
    name: "Morning Brief",
    subtitle: "每天 09:00",
  });

  const store = demosUiStore().create();
  const owner = draftOwner(snap);
  store.actions.setDraft(owner, "@Pol @Ops Desk @Morning Brief @水钟 ", [
    { kind: "bot", id: "editor", name: "Pol", start: 0, end: 4 },
    { kind: "group", id: "grp-ops", name: "Ops Desk", start: 5, end: 14 },
    { kind: "routine", id: "rtn-morning", name: "Morning Brief", start: 15, end: 29 },
    { kind: "app", id: "clock", name: "水钟", start: 30, end: 33 },
  ]);
  const uiState = { ...store.getSnapshot(), ...draftFor(store.getSnapshot(), owner) };
  const box = mountDom(
    <HomeComposer
      groupChat={vi.fn()}
      openGroup={vi.fn()}
      onTelegram={vi.fn()}
      attachmentInput={{ takeFiles: vi.fn(), onPaste: vi.fn() }}
      rows={[]}
      snap={snap}
      ui={uiState}
      skipQuestion={false}
      uiActions={store.actions}
      configure={vi.fn()}
      dispatch={vi.fn()}
      answer={vi.fn()}
      steer={vi.fn()}
      resume={vi.fn()}
      stop={vi.fn()}
      toast={vi.fn()}
      t={tZh}
    />,
  );

  const mirror = box.querySelector(".dm-mention-mirror");
  expect(mirror?.textContent).toBe("@Pol @Ops Desk @Morning Brief @水钟 ");
  expect(mirror?.querySelectorAll("svg")).toHaveLength(0);
  expect([...(mirror?.querySelectorAll("mark") ?? [])].map((m) => m.getAttribute("data-mention-chip"))).toEqual([
    "bot",
    "group",
    "routine",
    "app",
  ]);

  const textarea = box.querySelector<HTMLTextAreaElement>("textarea.dm-capsule-input");
  if (!textarea) throw new Error("missing textarea");
  store.actions.setDraft(owner, "@", []);
  const openUi = { ...store.getSnapshot(), ...draftFor(store.getSnapshot(), owner) };
  const popupBox = mountDom(
    <HomeComposer
      groupChat={vi.fn()}
      openGroup={vi.fn()}
      onTelegram={vi.fn()}
      attachmentInput={{ takeFiles: vi.fn(), onPaste: vi.fn() }}
      rows={[]}
      snap={snap}
      ui={openUi}
      skipQuestion={false}
      uiActions={store.actions}
      configure={vi.fn()}
      dispatch={vi.fn()}
      answer={vi.fn()}
      steer={vi.fn()}
      resume={vi.fn()}
      stop={vi.fn()}
      toast={vi.fn()}
      t={tZh}
    />,
  );
  const popupInput = popupBox.querySelector<HTMLTextAreaElement>("textarea.dm-capsule-input");
  if (!popupInput) throw new Error("missing popupInput");
  popupInput.focus();
  popupInput.setSelectionRange(1, 1);
  flushSync(() => popupInput.dispatchEvent(new MouseEvent("click", { bubbles: true })));

  const botRow = popupBox.querySelector('[data-mention="bot:editor"]');
  expect(botRow?.querySelector(".dm-bot-glyph")).not.toBeNull();
  expect(botRow?.querySelector(".dm-mention-meta")?.textContent).toBe("Bot");

  const groupRow = popupBox.querySelector('[data-mention="group:grp-ops"]');
  expect(groupRow?.querySelector('.dm-mention-icon[data-kind="group"] svg path')?.getAttribute("d")).not.toBe("M4 6h16M4 12h16M4 18h10");
  expect(groupRow?.querySelector(".dm-mention-sub")?.textContent).toBe("2 个 Bot");
  expect(groupRow?.querySelector(".dm-mention-meta")?.textContent).toBe("群组");

  const routineRow = popupBox.querySelector('[data-mention="routine:rtn-morning"]');
  expect(routineRow?.querySelector('.dm-mention-icon[data-kind="routine"] svg')).not.toBeNull();
  expect(routineRow?.querySelector(".dm-mention-sub")?.textContent).toBe("每天 09:00");
  expect(routineRow?.querySelector(".dm-mention-meta")?.textContent).toBe("例行任务");

  const clockRow = popupBox.querySelector('[data-mention="app:clock"]');
  expect(clockRow?.querySelector('[data-app-badge="clock"] use')?.getAttribute("href")).toBe("#p-clepsydra");
  expect(clockRow?.querySelector(".dm-mention-title")?.textContent).toBe("水钟");

  const notesRow = popupBox.querySelector('[data-mention="app:notes"]');
  expect(notesRow?.querySelector('[data-app-badge="notes"] use')?.getAttribute("href")).toBe("#p-stele");
  expect(notesRow?.querySelector(".dm-mention-title")?.textContent).toBe("笔记");
});

test("inline MentionCapsule renders longest-name-first in UserText, Markdown, and GroupStage while ignoring code, links, URLs, and emails", async () => {
  await applyLanguages(["en"]);
  const tEn = appWords("demos");
  const snap = makeSnapshot({
    plugins: [
      { app: "podcast", title: "Podcast", summary: "", commands: {} },
      { app: "podcast-r2", title: "Podcast Hosting", summary: "", commands: {} },
      { app: "events", title: "Events", summary: "", commands: {} },
    ],
  });
  const entities = buildMentionEntityMap({
    bots: snap.bots,
    groups: snap.groups,
    routines: snap.routines,
    plugins: snap.plugins,
    includeTelegram: true,
    t: tEn,
  });

  const userBox = mountDom(
    <UserText
      text={"Ask @Pol and @Podcast Hosting with @Ops Desk & @Morning Brief, not `@Events`, user@Pol.org, or https://zuzalu.city/@Pol"}
      entities={entities}
    />,
  );
  const userPills = [...userBox.querySelectorAll(".dm-mention-pill")];
  expect(
    userPills.map((el) => ({ kind: el.getAttribute("data-mention-kind"), id: el.getAttribute("data-mention-id"), text: el.textContent })),
  ).toEqual([
    { kind: "bot", id: "pol", text: "@Pol" },
    { kind: "app", id: "podcast-r2", text: "@Podcast Hosting" },
    { kind: "group", id: "grp-ops", text: "@Ops Desk" },
    { kind: "routine", id: "rtn-morning", text: "@Morning Brief" },
  ]);

  const mdBox = mountDom(
    <Markdown
      entities={entities}
      t={tEn}
      text={[
        "Checked **@Events** and @Telegram for @Editor.",
        "Inline `@Pol` and [link @Events](https://example.org/@Events) and contact@Events.org stay plain.",
        "```ts",
        "const handle = '@Pol';",
        "```",
      ].join("\n\n")}
    />,
  );
  const mdPills = [...mdBox.querySelectorAll(".dm-mention-pill")];
  expect(mdPills.map((el) => el.getAttribute("data-mention-id"))).toEqual(["events", "im:telegram", "editor"]);
  expect(mdBox.querySelector("code .dm-mention-pill")).toBeNull();
  expect(mdBox.querySelector("pre .dm-mention-pill")).toBeNull();
  expect(mdBox.querySelector("a .dm-mention-pill")).toBeNull();

  const groupBox = mountDom(
    <div>
      <BotAvatarStack bots={snap.bots.slice(0, 2)} />
      <small className="dm-group-list-meta">{formatGroupBotCount(2, tEn)}</small>
      <GroupStage
        bots={snap.bots}
        room={{
          id: "grp-ops",
          title: "Ops Desk",
          members: [
            { bot: "pol", since: 1 },
            { bot: "editor", since: 1 },
          ],
          messages: [{ id: "m1", author: "", name: "Coordinator", text: "Handing off to @Editor — ignore `@Pol`", seq: 1 }],
          status: "ready",
        }}
        t={tEn}
        change={vi.fn()}
        open={vi.fn()}
        locked={false}
      />
    </div>,
  );
  expect(groupBox.querySelectorAll(".dm-avatar-stack .dm-avatar-stack-item")).toHaveLength(2);
  expect(groupBox.querySelector(".dm-group-list-meta")?.textContent).toBe("2 Bots");
  const roomPills = [...groupBox.querySelectorAll(".dm-room-thread article .dm-mention-pill")];
  expect(roomPills.map((el) => el.getAttribute("data-mention-id"))).toEqual(["editor"]);
});

test("ConnectorsSheet, AccessCard, InlinePluginActionsCard, ServiceReply, and Composer + menu align real AppBadges and icons", async () => {
  await applyLanguages(["en"]);
  const tEn = appWords("demos");
  const snap = makeSnapshot();
  const store = demosUiStore().create();
  store.actions.setPlusOpen(true);
  const owner = draftOwner(snap);
  const uiState = { ...store.getSnapshot(), ...draftFor(store.getSnapshot(), owner) };

  const surfaces = mountDom(
    <ActionDrafts owner={owner}>
      <div>
        <ConnectorsSheet
          activeBot={snap.activeBot}
          availablePlugins={snap.plugins}
          disabledPlugins={snap.disabledPlugins}
          shellAppTitles={new Map()}
          busy={false}
          configure={vi.fn()}
          onSelectApps={vi.fn()}
          me={snap.me}
          imChannels={[]}
          bots={snap.bots}
          onStartTelegram={vi.fn()}
          webEnabled
          mode="agent"
          go={vi.fn()}
          onClose={vi.fn()}
          t={tEn}
        />
        <AccessCard ready items={{ apps: ["clock", "notes"], files: [] }} snap={snap} t={tEn} />
        <InlinePluginActionsCard
          job="job-1"
          deliverable={{
            id: "deliv-act",
            kind: "plugin_actions",
            title: "Book room",
            summary: "",
            createdAt: 1,
            blobs: [],
            body: JSON.stringify({
              title: "Book room",
              actions: [{ id: "a1", app: "spaces", command: "book", label: "Book", args: { room: "Hall" } }],
            }),
          }}
          preview={
            previewDeliverable({
              id: "deliv-act",
              kind: "plugin_actions",
              title: "Book room",
              summary: "",
              createdAt: 1,
              blobs: [],
              body: JSON.stringify({
                title: "Book room",
                actions: [{ id: "a1", app: "spaces", command: "book", label: "Book", args: { room: "Hall" } }],
              }),
            }) as Extract<ReturnType<typeof previewDeliverable>, { kind: "plugin_actions" }>
          }
          plugins={snap.plugins}
          receipts={[]}
          cityClosed={false}
          busy={false}
          runAction={vi.fn()}
          t={tEn}
        />
        <ServiceReply
          api={{
            serviceProgress: vi.fn(async () => ({
              ok: true as const,
              data: { status: "running", language: "en", href: "" },
            })),
            unfollowService: vi.fn(),
          }}
          job="job-1"
          id="s1"
          bot="pol"
          cityId="did:zu:city"
          t={tEn}
          go={vi.fn()}
        />
        <HomeComposer
          attachmentInput={{ takeFiles: vi.fn(), onPaste: vi.fn() }}
          gardenDraft={vi.fn()}
          gardenSeats={vi.fn()}
          context={{
            archive: true,
            calendar: { at: 1, events: [], ready: true },
            materials: new Map(),
            renderSlot: () => null,
            reminders: {
              inbox: inboxFor("o", defaults),
              prefs: defaults,
              opened: false,
              open: vi.fn(),
              close: vi.fn(),
              saving: false,
              save: vi.fn(async () => {}),
              respond: vi.fn(),
            },
          }}
          rows={[]}
          snap={snap}
          ui={uiState}
          skipQuestion={false}
          uiActions={store.actions}
          configure={vi.fn()}
          dispatch={vi.fn()}
          answer={vi.fn()}
          steer={vi.fn()}
          resume={vi.fn()}
          stop={vi.fn()}
          toast={vi.fn()}
          t={tEn}
        />
      </div>
    </ActionDrafts>,
  );

  await vi.waitFor(() => expect(surfaces.querySelector(".dm-participants use")?.getAttribute("href")).toBe("#a-caption"));

  expect(surfaces.querySelector('.dm-connectors-sheet [data-plugin-app="clock"] [data-app-badge="clock"] use')?.getAttribute("href")).toBe(
    "#p-clepsydra",
  );
  expect(surfaces.querySelector('.dm-connectors-sheet [data-plugin-app="notes"] [data-app-badge="notes"] use')?.getAttribute("href")).toBe(
    "#p-stele",
  );
  expect(surfaces.querySelector('[data-control="access"] [data-app-badge="clock"] use')?.getAttribute("href")).toBe("#p-clepsydra");
  expect(surfaces.querySelector('[data-control="access"] [data-app-badge="notes"] use')?.getAttribute("href")).toBe("#p-stele");
  expect(surfaces.querySelector('.dm-action-target [data-app-badge="spaces"] use')?.getAttribute("href")).toBe("#p-tholos");

  const plusButtons = [...surfaces.querySelectorAll(".dm-plus-popover .dm-popover-item")];
  expect(plusButtons).toHaveLength(7);
  for (const btn of plusButtons) {
    expect(btn.querySelector(":scope > .dm-popover-icon, :scope > .dm-app-mark")).not.toBeNull();
    expect(btn.querySelector(":scope > .dm-popover-label")).not.toBeNull();
  }
  expect(surfaces.querySelector('.dm-plus-popover [data-app-badge="garden"] use')?.getAttribute("href")).toBe("#p-garden");
  expect(surfaces.querySelector('.dm-plus-popover [data-app-badge="passport"] use')?.getAttribute("href")).toBe("#p-passport");
  expect(surfaces.querySelector('.dm-plus-popover [data-app-badge="events"] use')?.getAttribute("href")).toBe("#p-theatre");
  const uploadSvgPath = surfaces.querySelector(".dm-plus-popover .dm-upload svg path")?.getAttribute("d");
  expect(uploadSvgPath).toBe("M6 3h8l5 5v12q0 1-1 1H6q-1 0-1-1V4q0-1 1-1Zm7 0v6h6");
});

test("in-chat DeliverableAttachmentCard, connector permission_card, routine_card, and live activity render real AppBadges and SVG icons without raw emoji", async () => {
  await applyLanguages(["en"]);
  const device = start(demos, {
    me: "did:zu:reader",
    city: "did:zu:city",
    roles: ["coordinator"],
    commandBus: {
      async listApps() {
        return [
          { app: "archive", title: "Archive", summary: "Archive", icon: "p-shelves", color: "clay", commands: {} },
          { app: "bulletin", title: "Notices", summary: "Notices", icon: "p-heroes", color: "green", commands: {} },
          { app: "events", title: "Events", summary: "Events", icon: "p-theatre", color: "rose", commands: {} },
          { app: "spaces", title: "Spaces", summary: "Spaces", icon: "p-tholos", color: "teal", commands: {} },
        ];
      },
      async describeApp(app: string) {
        return (await this.listApps()).find((entry) => entry.app === app);
      },
      invoke: async () => ({ ok: true as const, data: {} }),
    },
    services: {
      agent: async (call) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") {
          return {
            jobs: [
              { job: "job-live", bot: "pol", owner: "did:zu:reader", role: "general", state: "running", ask: "Check all", updatedAt: 10 },
            ],
          };
        }
        if (call === "get") {
          return {
            job: "job-live",
            bot: "pol",
            owner: "did:zu:reader",
            role: "general",
            state: "running",
            ask: "Check all",
            steps: 2,
            tokens: 40,
            plan: [],
            checkpoints: [],
            deliverables: [
              { id: "d-arc", kind: "archive_batch", title: "Talk Materials", summary: "2 items", body: "{}", blobs: [], createdAt: 3 },
              {
                id: "d-bul",
                kind: "bulletin_notice",
                title: "Town Hall Notice",
                summary: "Friday",
                body: '{"text":"Friday"}',
                blobs: [],
                createdAt: 4,
              },
              { id: "d-rep", kind: "report", title: "Ops Report", summary: "All clear", body: "All clear", blobs: [], createdAt: 5 },
            ],
            events: [
              { seq: 1, kind: "user", at: 1, data: JSON.stringify({ text: "@Events Check rooms and @Pol" }) },
              {
                seq: 2,
                kind: "tool_call",
                at: 2,
                data: JSON.stringify({ callId: "c1", tool: "query_plugin", input: { plugin: "spaces" } }),
              },
              {
                seq: 3,
                kind: "tool_result",
                at: 3,
                data: JSON.stringify({
                  callId: "c1",
                  tool: "query_plugin",
                  result: { blocked: true, error: "plugin spaces is not granted to this Demos bot" },
                }),
              },
              {
                seq: 4,
                kind: "tool_call",
                at: 4,
                data: JSON.stringify({
                  callId: "r1",
                  tool: "routine_save",
                  input: { name: "Daily Check", prompt: "Check", schedule: "daily:08:30" },
                }),
              },
              {
                seq: 5,
                kind: "tool_result",
                at: 5,
                data: JSON.stringify({
                  callId: "r1",
                  tool: "routine_save",
                  result: {
                    ok: true,
                    widget: "routine",
                    routine: {
                      id: "rt-1",
                      bot: "pol",
                      name: "Daily Check",
                      prompt: "Check",
                      enabled: true,
                      triggerKind: "schedule",
                      schedule: "daily:08:30",
                    },
                  },
                }),
              },
              {
                seq: 6,
                kind: "tool_call",
                at: 6,
                data: JSON.stringify({ callId: "live1", tool: "pol_call", input: { tool: "events.list" } }),
              },
            ],
          };
        }
        if (call === "bots-status") return { bots: [] };
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "im-list") return { channels: [] };
        return {};
      },
    },
  });
  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
    document.body.replaceChildren();
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.configure.run({ disabledPlugins: ["spaces"] });
  await model.commands.open.run({ job: "job-live" });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  frame.open("demos");

  await vi.waitFor(() => expect(frame.box.querySelector('[data-activity-app="events"]')).not.toBeNull());
  expect(frame.box.querySelector('[data-activity-app="events"] [data-app-badge="events"] use')?.getAttribute("href")).toBe("#p-theatre");
  expect(frame.box.querySelector('[data-activity-app="events"] .dm-shimmer-text')?.textContent).toBe("Checking Events");

  expect(frame.box.querySelector('[data-control="connector"] [data-app-badge="spaces"] use')?.getAttribute("href")).toBe("#p-tholos");
  expect(frame.box.querySelector('[data-control="routine"] .dm-drawer-glyph svg')).not.toBeNull();

  expect(frame.box.querySelector('[data-deliverable-id="d-arc"] [data-app-badge="archive"] use')?.getAttribute("href")).toBe("#p-shelves");
  expect(frame.box.querySelector('[data-deliverable-id="d-bul"] [data-app-badge="bulletin"] use')?.getAttribute("href")).toBe("#p-heroes");
  expect(frame.box.querySelector('[data-deliverable-id="d-rep"] .dm-att-icon svg')).not.toBeNull();

  expect(frame.box.textContent).not.toContain("📄");
  expect(frame.box.textContent).not.toContain("⚯");
  expect(frame.box.textContent).not.toContain("◷");

  const userCapsules = [...frame.box.querySelectorAll(".dm-user-pill .dm-mention-pill")];
  expect(userCapsules.map((c) => c.getAttribute("data-mention-id"))).toEqual(["events", "pol"]);
});
