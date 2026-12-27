// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { makeWireMessage } from "./test-entries.ts";

async function setupDemos(includeWorkRoom = false) {
  await applyLanguages(["en"]);
  const device = start(demos, {
    me: "did:zu:writer",
    city: "did:zu:city",
    roles: ["coordinator"],
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "skills-list") {
          return {
            skills: [
              {
                slug: "proofread",
                name: "Proofread Notes",
                summary: "Check dates and quotes",
                steps: ["Verify quotes"],
                revision: "v1",
                learned: true,
                canRestore: false,
              },
            ],
          };
        }
        return {};
      },
      workflow: async () => ({
        board: {
          city: "did:zu:city",
          me: "did:zu:writer",
          primary: "demos",
          consent: false,
          coordinators: ["did:zu:writer"],
          tasks: includeWorkRoom
            ? [
                {
                  id: "task-apple",
                  owner: "did:zu:writer",
                  title: "Apple Account Team",
                  roomId: "room-apple",
                  summary: "Review appeal",
                  status: "waiting_review",
                  stage: "Check",
                  agentId: "slides",
                  href: "",
                  charges: [],
                  revision: 1,
                  updatedAt: 1,
                },
              ]
            : [],
          rooms: includeWorkRoom
            ? [
                {
                  id: "room-apple",
                  owner: "did:zu:writer",
                  taskId: "task-apple",
                  bot: "apple-care",
                  state: "waiting_review",
                  messages: [{ author: "slides", role: "agent", text: "Apple Appeal ready?", at: 1 }],
                },
              ]
            : [],
          agents: includeWorkRoom ? [{ id: "slides", name: "Slides", status: "active" }] : [],
          editorial: [],
        },
      }),
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const root = new Context();
  onTestFinished(async () => {
    await applyLanguages(["en"]);
    await root.fiber.dispose();
    device.dispose();
  });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  frame.open("demos");
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="demos"]')).not.toBeNull());
  return { device, model, root, frame, box };
}

function setSearchValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("Cmd+K opens the frameless Command Palette, renders GroupAvatar and 1..9 shortcuts, guards IME composition, and switches via Cmd+1..9", async () => {
  const { model, device, box } = await setupDemos(true);
  await model.commands.saveBot.run({ id: "ops", name: "Global Ops", icon: "stylus:amber" });
  await model.commands.saveBot.run({ id: "apple-care", name: "Apple Appeal", icon: "lampas:crimson" });
  await model.commands.configure.run({ bot: "demos", pinnedBots: ["demos"], botOrder: ["demos", "ops", "apple-care"] });
  await device.settle();
  await vi.waitFor(() => expect(box.querySelector('[data-work-room-id="room-apple"]')).not.toBeNull());

  const cmdK = new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true });
  window.dispatchEvent(cmdK);
  expect(cmdK.defaultPrevented).toBe(true);

  const palette = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>('.dm-palette[role="dialog"]');
    if (!el) throw new Error("Missing palette");
    return el;
  });

  expect(palette.querySelector(".dm-sheet-head, .dm-sheet-foot")).toBeNull();
  expect(palette.querySelector('[data-palette-action="inbox"], [data-palette-action="city-work"]')).toBeNull();
  expect(box.querySelector('.dm-dock-foot [aria-label="Assistant Inbox"], .dm-dock-foot [aria-label="City Work"]')).toBeNull();
  const searchInput = palette.querySelector<HTMLInputElement>('input[type="search"]');
  expect(searchInput?.placeholder).toBe("Search bots, chats, settings…");
  expect(document.activeElement).toBe(searchInput);

  const groupRow = palette.querySelector<HTMLButtonElement>('[data-palette-work-room-id="room-apple"]');
  expect(groupRow).not.toBeNull();
  expect(groupRow?.querySelector(".dm-group-avatar .dm-group-owner")?.textContent).toBe("WR");
  expect(groupRow?.querySelectorAll(".dm-group-avatar .dm-group-member")).toHaveLength(1);
  expect(groupRow?.querySelector(".dm-palette-kbd")?.textContent).toMatch(/4$/);

  searchInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(palette.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain("Global Ops"));

  searchInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
  expect(box.querySelector('.dm-palette[role="dialog"]')).not.toBeNull();
  expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");

  searchInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(box.querySelector('.dm-palette[role="dialog"]')).toBeNull());
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("ops"));

  const cmd4 = new KeyboardEvent("keydown", { key: "4", metaKey: true, bubbles: true, cancelable: true });
  window.dispatchEvent(cmd4);
  expect(cmd4.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(box.querySelector(".dm-work-stage")?.textContent).toContain("Apple Appeal ready?"));

  const cmd1 = new KeyboardEvent("keydown", { key: "1", metaKey: true, bubbles: true, cancelable: true });
  window.dispatchEvent(cmd1);
  expect(cmd1.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(box.querySelector(".dm-work-stage")).toBeNull());
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos"));
});

test("omni-search queries chat messages via demos.search while filtering bots, actions, and settings", async () => {
  const { model, device, box } = await setupDemos();
  await model.commands.saveBot.run({ id: "billing", name: "Billing Keeper" });
  await model.commands.configure.run({ bot: "demos" });
  const invThread = {
    threadId: "inv-job",
    botId: "billing",
    ownerDid: "did:zu:writer",
    title: "Check Stripe invoice",
    state: "idle" as const,
    tokens: 24,
    artifactCount: 0,
    createdAt: 500,
    updatedAt: 502,
  };
  device.serve("demos", async (call): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok" };
    if (call === "threads-list") return { threads: [invThread] };
    if (call === "threads-get") {
      return {
        thread: invThread,
        messages: [
          makeWireMessage({
            threadId: "inv-job",
            seq: 1,
            role: "user",
            at: 501,
            blocks: [{ kind: "text", text: "Where is the Mercury tax receipt?" }],
          }),
          makeWireMessage({
            threadId: "inv-job",
            seq: 2,
            role: "bot",
            at: 502,
            blocks: [{ kind: "text", text: "Filed the **Mercury tax** summary." }],
          }),
        ],
        cursor: 2,
        hasMoreBefore: false,
        queued: [],
      } as unknown as ValueMap;
    }
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  await model.commands.configure.run({ refresh: true });
  await device.settle();

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  const input = await vi.waitFor(() => {
    const el = box.querySelector<HTMLInputElement>(".dm-palette-input");
    if (!el) throw new Error("Missing search input");
    return el;
  });

  setSearchValue(input, "Mercury");
  const hitRow = await vi.waitFor(() => {
    const el = box.querySelector<HTMLButtonElement>("[data-palette-chat-hit]");
    if (!el) throw new Error("Waiting for debounced chat hit");
    return el;
  });
  expect(hitRow.textContent).toContain("Billing Keeper");
  expect(hitRow.textContent).toContain("Mercury tax");

  hitRow.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-palette")).toBeNull());
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("billing"));

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  const reopened = await vi.waitFor(() => {
    const el = box.querySelector<HTMLInputElement>(".dm-palette-input");
    if (!el) throw new Error("Missing search input");
    return el;
  });
  setSearchValue(reopened, "unread");
  await vi.waitFor(() => {
    expect(box.querySelector('[data-palette-action="toggle-unread"]')).not.toBeNull();
    expect(box.querySelectorAll("[data-roster-bot-id]")).toHaveLength(0);
  });
});

test("actions, settings tabs, searchable Connect Apps with skills, and zh-Hans localization work end-to-end", async () => {
  const { model, device, root, box } = await setupDemos();
  const goSpy = vi.spyOn(root.layout, "go");
  await model.commands.saveBot.run({ id: "garden-helper", name: "Garden Helper" });
  const customCreated = await model.commands.saveBot.run({ name: "日常助手" });
  expect(customCreated.ok).toBe(true);
  const customBotId = customCreated.ok ? customCreated.data.bot.id : "";
  expect(customBotId.startsWith("self-bot-")).toBe(true);
  await model.commands.configure.run({ bot: "demos" });
  await device.settle();
  const savedSkill = await model.commands.saveSkill.run({
    bot: "demos",
    name: "Weekly Digest",
    steps: "Collect top talks",
    checks: "Verify speaker names",
    exception: "Ask on missing slides",
    example: "",
  });
  expect(savedSkill.ok).toBe(true);
  await device.settle();

  await applyLanguages(["zh-Hans"]);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  const zhPalette = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>(".dm-palette");
    if (!el) throw new Error("Missing zh palette");
    return el;
  });
  expect(zhPalette.querySelector<HTMLInputElement>(".dm-palette-input")?.placeholder).toBe("搜索 Bot、聊天、设置…");
  expect(zhPalette.textContent).toContain("操作");
  expect(zhPalette.textContent).toContain("新建 Bot");
  expect(zhPalette.textContent).toContain("标为未读");
  expect(zhPalette.textContent).toContain("在应用和技能中搜索");
  expect(zhPalette.textContent).toContain("检查更新");
  expect(zhPalette.querySelector('[data-palette-setting="settings-account"]')?.textContent).toBe("设置 > 账户");
  expect(zhPalette.querySelector('[data-palette-setting="settings-usage"]')?.textContent).toBe("设置 > 用量");

  zhPalette.querySelector<HTMLButtonElement>('[data-palette-action="toggle-unread"]')?.click();
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().unreadBots).toContain("demos"));

  await applyLanguages(["en"]);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", metaKey: true, bubbles: true, cancelable: true }));
  const shortcutsDialog = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>('.dm-shortcuts-sheet[role="dialog"]');
    if (!el) throw new Error("Missing shortcuts dialog");
    return el;
  });
  expect(shortcutsDialog.textContent).toContain("Open Command Palette");
  expect(shortcutsDialog.textContent).toContain("Switch Bot or Group Chat");
  shortcutsDialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(box.querySelector(".dm-shortcuts-sheet")).toBeNull());

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  const connectRow = await vi.waitFor(() => {
    const el = box.querySelector<HTMLButtonElement>('[data-palette-action="connect-apps"]');
    if (!el) throw new Error("Missing connect-apps action");
    return el;
  });
  connectRow.click();

  const connectors = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>(".dm-connectors-sheet");
    if (!el) throw new Error("Missing connectors sheet");
    return el;
  });
  const appSearch = connectors.querySelector<HTMLInputElement>(".dm-connectors-search");
  expect(appSearch).not.toBeNull();
  if (!appSearch) throw new Error("Missing connectors search input");
  setSearchValue(appSearch, "Digest");
  const skillHit = await vi.waitFor(() => {
    const el = connectors.querySelector<HTMLButtonElement>("[data-skill-hit]");
    if (!el) throw new Error("Missing matched personal skill");
    return el;
  });
  expect(skillHit.textContent).toContain("Weekly Digest");
  skillHit.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-connectors-sheet")).toBeNull());
  await vi.waitFor(() => expect(document.body.textContent).toContain("My Skills"));
  document.querySelector<HTMLButtonElement>(".ui-sheet-close")?.click();

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  const settingsGeneral = await vi.waitFor(() => {
    const el = box.querySelector<HTMLButtonElement>('[data-palette-setting="settings-general"]');
    if (!el) throw new Error("Missing settings-general");
    return el;
  });
  settingsGeneral.click();

  const settingsDialog = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>('.dm-settings-sheet[role="dialog"]');
    if (!el) throw new Error("Missing settings dialog");
    return el;
  });
  const mainSelect = settingsDialog.querySelector<HTMLSelectElement>('select[aria-label="Main Bot"]');
  expect(mainSelect).not.toBeNull();
  const consentSwitch = settingsDialog.querySelector<HTMLButtonElement>('[data-settings-work-consent="true"]');
  expect(consentSwitch).not.toBeNull();
  expect(consentSwitch?.getAttribute("aria-checked")).toBe("false");
  consentSwitch?.click();
  await vi.waitFor(() =>
    expect(device.calls.some((c) => c.service === "workflow" && c.call === "act" && c.input.action === "consent")).toBe(true),
  );
  if (mainSelect) {
    mainSelect.value = "garden-helper";
    mainSelect.dispatchEvent(new Event("change", { bubbles: true }));
  }
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().mainBot).toBe("garden-helper"));

  const groupField = settingsDialog.querySelector<HTMLInputElement>('[data-settings-bot="garden-helper"] .dm-settings-group-input');
  expect(settingsDialog.querySelector('[data-settings-bot="garden-helper"] .dm-code-chip')?.textContent).toBe("@garden-helper");
  expect(settingsDialog.querySelector(`[data-settings-bot="${customBotId}"] .dm-code-chip`)).toBeNull();
  expect(groupField).not.toBeNull();
  if (groupField) {
    groupField.focus();
    setSearchValue(groupField, "Editorial");
    groupField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().botGroups?.["garden-helper"]).toBe("Editorial"));

  settingsDialog.querySelector<HTMLButtonElement>('[data-settings-tab="usage"]')?.click();
  await vi.waitFor(() => expect(settingsDialog.textContent).toContain("AI Quota"));
  const quotaBtn = [...settingsDialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("AI Quota"));
  quotaBtn?.click();
  expect(goSpy).toHaveBeenCalledWith("/embassy/quota");
});
