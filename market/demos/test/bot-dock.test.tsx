// @vitest-environment happy-dom

import { cell } from "@pol/app-kit/source";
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
import { pickNewBotIcon } from "../src/bots.ts";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import { DEMOS_AGENT_TONES, DEMOS_BOT_SHAPES, type DemosModel, parseBotIconSpec, resolveBotConnectedPlugins } from "../src/model.ts";
import { makeWireMessage } from "./test-entries.ts";

async function setupDock() {
  await applyLanguages(["en"]);
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const root = new Context();
  onTestFinished(async () => {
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
  const button = async (selector: string) =>
    vi.waitFor(() => {
      const item = box.querySelector<HTMLButtonElement>(selector);
      if (!item) throw new Error(selector);
      return item;
    });
  return { device, model, box, button, root, frame };
}

test("only supporting hosts offer short texts and the editor saves or discards the local switch", async () => {
  const { model, device, button, box } = await setupDock();
  await button('[data-bot-id="demos"]');
  (await button(".dm-agent-capsule")).click();
  (await button(".dm-bot-settings")).click();
  const edit = await button(".dm-manage-cover button:last-child");
  const selector = '.dm-creator-sheet [role="switch"]';
  edit.click();
  await button(".dm-creator-submit");
  expect(box.querySelector(selector)).toBeNull();
  device.serve("demos", async (call): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok", shortTexts: true };
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  await device.settle();
  const toggle = await button(selector);
  expect(toggle.textContent).toBe("Short texts on this device");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  toggle.click();
  await vi.waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  (await button(".dm-creator-close")).click();
  await vi.waitFor(() => expect(box.querySelector(selector)).toBeNull());
  edit.click();
  const reopened = await button(selector);
  expect(reopened.getAttribute("aria-checked")).toBe("false");
  reopened.click();
  await vi.waitFor(() => expect(reopened.getAttribute("aria-checked")).toBe("true"));
  (await button(".dm-creator-submit")).click();
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.replyMode).toBe("messages"));
  expect(await model.commands.bots.run({})).toMatchObject({ ok: true, data: { bots: [{ id: "demos", replyMode: "messages" }] } });
});

test("single-step New Bot creates general assistants with balanced default emblems while edit mode manages instructions", async () => {
  const { model, box, button, device } = await setupDock();
  const active = () => model.sources.state.getSnapshot().activeBot;
  const snap = () => model.sources.state.getSnapshot();
  await button('[data-bot-id="demos"]');
  expect(box.querySelector(".dm-greeting")?.textContent).toBe("How can I help?");

  const balancedRoster: Array<{ id: string; icon: string }> = [];
  for (let i = 0; i < 12; i++) {
    balancedRoster.push({ id: `bot-${i}`, icon: pickNewBotIcon(balancedRoster) });
  }
  expect(new Set(balancedRoster.map((b) => parseBotIconSpec(b).shape)).size).toBe(DEMOS_BOT_SHAPES.length);
  expect(new Set(balancedRoster.map((b) => parseBotIconSpec(b).tone)).size).toBe(DEMOS_AGENT_TONES.length);
  const thirteenth = parseBotIconSpec({ id: "bot-12", icon: pickNewBotIcon(balancedRoster) });
  expect(thirteenth.shape).toBe(parseBotIconSpec(balancedRoster[0]!).shape);
  expect(thirteenth.tone).not.toBe(parseBotIconSpec(balancedRoster[0]!).tone);

  (await button('.dm-dock [aria-label="New Bot"]')).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="New Bot"][data-create]')).not.toBeNull());
  const dialog = () => box.querySelector<HTMLElement>('[role="dialog"][aria-label="New Bot"]')!;
  expect(dialog().querySelectorAll("[data-create-step]")).toHaveLength(0);
  expect(dialog().querySelectorAll("[data-focus-choice]")).toHaveLength(0);
  expect(dialog().querySelector('textarea[aria-label="Instructions"]')).toBeNull();
  expect(dialog().querySelector('[role="switch"], select, .dm-bot-connectors-box, [data-creator-next], [data-creator-back]')).toBeNull();
  expect(dialog().querySelectorAll("[data-shape-choice]")).toHaveLength(12);
  expect(dialog().querySelectorAll("[data-tone-choice]")).toHaveLength(12);
  expect(dialog().querySelector('.dm-creator-preview-svg[data-shape="stylus"][data-tone="aegean"]')).not.toBeNull();

  const create = await button("[data-creator-create]");
  expect(create.disabled).toBe(true);
  const field = dialog().querySelector<HTMLInputElement>('.dm-creator-input[aria-label="Bot name"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(field));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "   ");
  field?.dispatchEvent(new Event("input", { bubbles: true }));
  expect(create.disabled).toBe(true);
  field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(box.querySelector('[role="dialog"][aria-label="New Bot"]')).not.toBeNull();

  (await button('[data-shape-choice="scrolls"]')).click();
  (await button('[data-tone-choice="teal"]')).click();
  await vi.waitFor(() => expect(box.querySelector('.dm-creator-preview-svg[data-shape="scrolls"][data-tone="teal"]')).not.toBeNull());

  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "Reader");
  field?.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(create.disabled).toBe(false));
  create.click();
  await vi.waitFor(() =>
    expect(active()).toMatchObject({ name: "Reader", role: "general", prompt: "", icon: "scrolls:teal", plugins: [] }),
  );
  await device.settle();
  const id = active().id;
  expect(resolveBotConnectedPlugins(active(), snap().plugins, snap().disabledPlugins)).toEqual(
    expect.arrayContaining(["events", "spaces", "archive", "post"]),
  );
  expect(box.querySelector(".dm-greeting")?.textContent).toBe("How can I help?");

  (await button(".dm-agent-capsule")).click();
  await button(".dm-drawer .dm-hero-avatar");
  expect(box.querySelector(".dm-drawer-top button:first-child")?.getAttribute("aria-label")).toBe("Settings");
  (await button(".dm-bot-settings")).click();
  (await button(".dm-manage-cover button:last-child")).click();
  const saveBtn = await button(".dm-creator-submit");
  expect(box.querySelector('.dm-creator-sheet[data-manage][role="dialog"][aria-label="Edit"]')).not.toBeNull();
  expect(box.querySelector("[data-create-step], [data-creator-create]")).toBeNull();
  expect(box.querySelector(".dm-creator-sheet select, .dm-creator-sheet [aria-label=SOUL]")).toBeNull();
  expect(box.querySelector(".dm-creator-sheet")?.textContent).not.toMatch(/SOUL|Standing Instructions|Choose a Role/i);
  expect(box.querySelectorAll(".dm-creator-sheet input[type=text], .dm-creator-sheet input:not([type])")).toHaveLength(1);
  const promptField = box.querySelector('.dm-creator-sheet textarea[aria-label="Instructions"]') as HTMLTextAreaElement;
  expect(promptField).not.toBeNull();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(promptField, "Summarize in 3 bullets.");
  promptField.dispatchEvent(new Event("input", { bubbles: true }));
  saveBtn.click();
  await vi.waitFor(() => expect(active()).toMatchObject({ id, name: "Reader", prompt: "Summarize in 3 bullets." }));

  (await button('.dm-dock [aria-label="New Bot"]')).click();
  await vi.waitFor(() => expect(box.querySelector('.dm-creator-preview-svg[data-shape="stylus"][data-tone="aegean"]')).not.toBeNull());
  const hostName = box.querySelector<HTMLInputElement>('.dm-creator-input[aria-label="Bot name"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(hostName));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(hostName, "Agora Host");
  hostName?.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect((box.querySelector("[data-creator-create]") as HTMLButtonElement).disabled).toBe(false));
  hostName?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() =>
    expect(active()).toMatchObject({
      name: "Agora Host",
      role: "general",
      icon: "stylus:aegean",
      plugins: [],
      prompt: "",
    }),
  );
  await device.settle();

  (await button('.dm-dock [aria-label="New Bot"]')).click();
  await vi.waitFor(() => expect(box.querySelector('.dm-creator-preview-svg[data-shape="seal"][data-tone="terracotta"]')).not.toBeNull());
  (await button('.dm-creator-sheet [aria-label="Close"]')).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="New Bot"]')).toBeNull());
});

test("dock menus keep the current conversation, require confirmation and recover the last Bot", async () => {
  const { device, model, box, button } = await setupDock();
  device.office("coordinator", ["did:zu:writer", "did:zu:other"]);
  await model.commands.saveBot.run({ id: "content", name: "Content" });
  await model.commands.configure.run({ bot: "demos" });
  await device.settle();
  const records = device.records("demos/bot");
  const current = () => model.sources.state.getSnapshot().activeBot.id;
  const content = await button('[data-bot-id="content"]');
  (await button('[data-bot-id="demos"]')).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await button('[data-dock-menu="demos"] [data-menu-action="delete"]');
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  content.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  (await button('[data-dock-menu="content"] [data-menu-action="delete"]')).click();
  expect(current()).toBe("demos");
  await vi.waitFor(() => expect(box.querySelector("[data-dock-menu]")).toBeNull());
  (await button('[role="alertdialog"] button[data-variant="ghost"]')).click();
  await vi.waitFor(() => expect(box.querySelector('[role="alertdialog"]')).toBeNull());
  expect(current()).toBe("demos");
  expect(model.sources.state.getSnapshot().deletedBots).toEqual([]);
  content.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 2 }));
  await button('[data-dock-menu="content"] [data-menu-action="delete"]');
  content.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", pointerId: 2 }));
  content.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
  const closeMenu = await button('[data-dock-menu="content"] [data-menu-action="delete"]');
  expect(current()).toBe("demos");
  closeMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector("[data-dock-menu]")).toBeNull());
  content.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
  (await button('[data-menu-action="delete"]')).click();
  (await button('[role="alertdialog"] button[data-variant="danger"]')).click();
  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="content"]')).toBeNull());
  expect(current()).toBe("demos");

  const pol = await button('[data-bot-id="demos"]');
  pol.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", pointerId: 1, bubbles: true }));
  const remove = await button('[data-menu-action="delete"]');
  pol.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", pointerId: 1, bubbles: true }));
  pol.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
  remove.click();
  (await button('[role="alertdialog"] button[data-variant="danger"]')).click();
  (await button('[data-dock-action="restore-bot"]')).click();
  expect(box.querySelector(".dm-capsule-input")).toBeNull();
  (await button('[data-restore-bot="content"]')).click();
  await vi.waitFor(() => expect(current()).toBe("content"));
  await button('[data-bot-id="content"]');
  expect(model.sources.state.getSnapshot().deletedBots.map((bot) => bot.id)).toEqual(["demos"]);
  expect(device.records("demos/bot")).toEqual(records);
});

test("duplicate opens a clean conversation immediately and leaves the original Bot and draft intact", async () => {
  const { device, model, box, button } = await setupDock();
  const source = {
    id: "city-reading",
    name: "Reading",
    icon: "scrolls:teal",
    plugins: ["archive"],
    prompt: "Collect articles.",
  } as const;
  await model.commands.saveBot.run({ ...source, plugins: [...source.plugins] });
  await device.settle();
  expect((await model.commands.saveMemory.run({ bot: source.id, text: "Original notes only" })).ok).toBe(true);
  expect(
    (
      await model.commands.saveRoutine.run({
        bot: source.id,
        name: "Read",
        prompt: "Prepare the weekly selection",
        schedule: "daily:08:00",
        enabled: true,
      })
    ).ok,
  ).toBe(true);
  const savedRoutine = model.sources.state.getSnapshot().routines.find((routine) => routine.bot === source.id);
  const granted: string[] = [];
  device.serve("demos", async (call, input): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok" };
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") {
      return {
        routines:
          savedRoutine && input.bot === source.id
            ? [
                {
                  id: savedRoutine.id,
                  ownerDid: savedRoutine.owner,
                  botId: savedRoutine.bot,
                  name: savedRoutine.name,
                  prompt: savedRoutine.prompt,
                  enabled: savedRoutine.enabled,
                  ...(savedRoutine.schedule ? { schedule: savedRoutine.schedule } : {}),
                  createdAt: savedRoutine.createdAt,
                  updatedAt: savedRoutine.updatedAt,
                },
              ]
            : [],
      };
    }
    if (call === "memory-list") return { memories: [] };
    if (call === "bots-save" && Array.isArray(input.grantedScopes)) {
      granted.push(String(input.bot));
      return {
        bot: {
          botId: String(input.bot ?? "demos"),
          ownerDid: "did:zu:writer",
          agentDid: "did:zu:reader",
          memoryCount: 0,
          routineCount: 0,
          skillCount: 0,
          updatedAt: 1,
        },
      };
    }
    return {};
  });
  await device.settle();
  expect(model.commands).not.toHaveProperty("grantPass");
  const active = () => model.sources.state.getSnapshot().activeBot;
  const input = () => box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  const original = await button('[data-bot-id="city-reading"][aria-current="true"]');
  original.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector('[data-dock-preview="city-reading"]')).not.toBeNull());
  expect(box.textContent).not.toContain(source.prompt);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input(), "Keep my draft");
  input()?.dispatchEvent(new Event("input", { bubbles: true }));
  (await button(".dm-agent-capsule")).click();
  await button(".dm-drawer .dm-hero-avatar");
  expect(box.querySelector(".dm-drawer-top button:first-child")?.getAttribute("aria-label")).toBe("Settings");
  const duplicate = async () => {
    original.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    (await button('[data-menu-action="duplicate"]')).click();
  };
  await duplicate();
  await vi.waitFor(() => expect(active().name).toBe("Copy of Reading"));
  const first = active().id;
  expect(first).not.toBe(source.id);
  expect(active()).toMatchObject({ role: "general", icon: source.icon, plugins: source.plugins, prompt: source.prompt });
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"], .dm-drawer, [data-dock-menu]')).toBeNull());
  expect(input()?.value).toBe("");
  expect(box.textContent).not.toContain(source.prompt);
  expect(device.records("demos/bot")).toHaveLength(0);
  expect(granted).toEqual([]);
  const copied = model.sources.state.getSnapshot();
  expect(model.commands).not.toHaveProperty("grantPass");
  expect(copied.routines.map((routine) => [routine.bot, routine.enabled])).toEqual([[source.id, true]]);
  expect(copied.memories.map((memory) => memory.bot)).toEqual([source.id]);
  await duplicate();
  await vi.waitFor(() => expect(active().name).toBe("Copy of Reading 2"));
  expect(active().id).not.toBe(first);
  expect(active().prompt).toBe(source.prompt);
  expect(device.records("demos/bot")).toHaveLength(0);
  original.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector('[data-dock-preview="city-reading"]')?.textContent).toBe("Reading"));
  original.click();
  await vi.waitFor(() => expect(input()?.value).toBe("Keep my draft"));
  expect(box.querySelector("[data-dock-preview]")).toBeNull();
  expect(active()).toMatchObject(source);
});

test("a Bot can be renamed in details without opening a form or overwriting instructions and app limits", async () => {
  const { model, box, button, device } = await setupDock();
  const source = { id: "city-reader", name: "Reader", prompt: "Review drafts.", plugins: ["archive"] };
  await model.commands.saveBot.run(source);
  await device.settle();
  await button('[data-bot-id="city-reader"][aria-current="true"]');
  (await button(".dm-agent-capsule")).click();
  const name = await vi.waitFor(() => {
    const field = box.querySelector<HTMLInputElement>('.dm-drawer input[aria-label="Bot name"]');
    if (!field) throw new Error("rename");
    return field;
  });
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("No task selected");
  expect(box.querySelector('[role="dialog"]')).toBeNull();
  const enter = (value: string, key: string) => {
    name.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(name, value);
    name.dispatchEvent(new Event("input", { bubbles: true }));
    name.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
  };
  enter("Cancel", "Escape");
  await vi.waitFor(() => expect(name.value).toBe(source.name));
  expect(device.records("demos/bot")).toHaveLength(0);
  enter("Morning reader", "Enter");
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot).toMatchObject({ ...source, name: "Morning reader" }));
  await device.settle();
  expect(device.records("demos/bot")).toHaveLength(0);
  expect(model.sources.state.getSnapshot().bots.filter((bot) => bot.id === source.id)).toHaveLength(1);
});

test("duplicate keeps the suffix within the Bot name limit even across emoji and rapid clicks", async () => {
  const { model, button, device } = await setupDock();
  const name = `${"A".repeat(111)}🌱🌱`;
  await model.commands.saveBot.run({ id: "city-long", name });
  await device.settle();
  const original = await button('[data-bot-id="city-long"]');
  for (const suffix of ["", " 2"]) {
    original.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const copy = await button('[data-menu-action="duplicate"]');
    copy.click();
    copy.click();
    const expected = `Copy of ${"A".repeat(111 - (suffix ? 1 : 0))}${suffix}`;
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.name).toBe(expected));
    await device.settle();
  }
  expect(device.records("demos/bot")).toHaveLength(0);
});

async function eventChat(muted = false) {
  const dock = await setupDock();
  const { device, root, model } = dock;
  const city = "did:zu:city";
  const me = "did:zu:writer";
  const ref = `${me}~talk`;
  if (muted) expect((await model.commands.configure.run({ eventReminders: { city, me, focus: "off", topic: "" } })).ok).toBe(true);
  const now = Date.now();
  const apps = ["events", "archive"].map((name) => ({ id: name, name, title: name, publisher: "pol", enabled: true }));
  root.provide("apps");
  root.set("apps", { list: () => apps });
  root.emit("apps/changed");
  root.slots.register(
    { name: "main", key: "home-chat", children: { "desk.agent": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }) => renderSlot("desk.agent", { sub: "", home: true }, { entryKey: "demos" }),
  );
  root.slots.inject("demos.materials", () =>
    root.slots.register({ name: "demos.materials", key: "archive", inject: () => ({}) }, ({ sub, view }) =>
      view ? (
        <span>{sub}</span>
      ) : (
        <button data-upload="" type="button">
          Upload
        </button>
      ),
    ),
  );
  device.serve("demos", async (call): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok" };
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  device.seed(me, {
    type: "ev/event",
    key: "talk",
    to: city,
    body: { title: "Community Garden", start: now - 3600000, end: now - 600000, place: "Garden", about: "" },
    at: now - 7200000,
  });
  device.seed(me, { type: "ev/review", key: ref, body: { ok: true }, to: city, at: now - 3600000 });
  await device.settle();
  return { ...dock, ref };
}

test("a muted coordinator sees no activity card on either surface until reminders are enabled again", async () => {
  const { frame, box, button, model } = await eventChat(true);
  const sheetButton = async (selector: string) =>
    vi.waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>(`.dm-event-sheet ${selector}`);
      if (!el) throw new Error(selector);
      return el;
    });
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().mode).toBe("agent"));
  const openReminders = async () => {
    if (!box.querySelector(".dm-drawer")) (await button(".dm-agent-capsule")).click();
    (await button(".dm-bot-settings")).click();
    await button(".dm-manage-view button");
    box.querySelector<HTMLElement>(".dm-manage-more summary")?.click();
    const prefs = [...box.querySelectorAll<HTMLButtonElement>(".dm-manage-view button")].find(
      (item) => item.textContent === "Event Reminders",
    );
    expect(prefs).toBeDefined();
    prefs?.click();
  };
  await openReminders();
  await sheetButton("[data-focus=off][aria-pressed=true]");
  expect(box.querySelector(".dm-event-card")).toBeNull();
  (await sheetButton(".ui-sheet-close")).click();
  frame.open("home-chat");
  await button(".dm-home-apps");
  expect(box.querySelector(".dm-event-card")).toBeNull();
  await openReminders();
  (await sheetButton("[data-focus=personal]")).click();
  (await sheetButton(".dm-event-save")).click();
  await button(".dm-notice-view");
  expect(box.querySelectorAll(".dm-event-card")).toHaveLength(1);
  expect(model.sources.state.getSnapshot().eventReminders?.focus).toBe("personal");
});

test("Demos receives a late Archive summary and keeps a single event, reply and dismissal across both chat entrances", async () => {
  const { root, frame, box, button, ref } = await eventChat();
  await button(".dm-notice-view");
  expect(box.querySelector(".dm-event-generate")).toBeNull();
  const flags = (sources: string) => new Map([[ref, { sources, canUpload: true }]]);
  const eventMaterials = cell(flags("empty"));
  root.provide("domain.archive");
  root.set("domain.archive", { eventMaterials });
  const uploader = await button(".dm-event-card [data-upload]");
  expect(box.querySelector(".dm-invitation")?.textContent).toContain("photos");
  expect(box.querySelector(".dm-event-generate")).toBeNull();
  eventMaterials.set(flags("recording"));
  (await button(".dm-event-organize")).click();
  expect(await button(".dm-event-card [data-upload]")).toBe(uploader);
  await button(".dm-event-check");
  expect(box.querySelector(".dm-invitation")?.textContent).toContain("slides");
  (await button(".dm-event-generate")).click();
  await button(".dm-event-custom");
  await button(".dm-event-brief");
  expect(box.querySelector(".dm-event-create")).toBeNull();
  eventMaterials.set(flags("pair"));
  await button(".dm-event-create");
  expect(box.querySelector(".dm-invitation")?.textContent).toContain(
    "upload more materials or generate content from the recording and slides",
  );
  expect(box.querySelector(".dm-notice-receipt")).toBeNull();
  eventMaterials.set(flags("article"));
  await vi.waitFor(() => expect(box.querySelector(".dm-event-create")).toBeNull());
  expect((await button(".dm-event-brief")).textContent).toContain("Generate Introduction");
  expect(box.querySelector(".dm-invitation")?.textContent).toContain("already an article");
  eventMaterials.set(flags("pair"));
  await button(".dm-event-create");
  (await button(".dm-event-generate")).click();
  (await button(".dm-notice-tools button")).click();
  await button(".dm-linked-name");
  frame.open("home-chat");
  await button(".dm-home-apps");
  expect(box.querySelectorAll(".dm-event-card")).toHaveLength(1);
  expect(box.querySelector(".dm-linked-name")?.textContent).toContain("Community Garden");
  expect(box.querySelector(".dm-composer-quote")?.textContent).toContain("recording and slides");
  (await button(".dm-notice-tools button:last-child")).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-event-card")).toBeNull());
  frame.open("demos");
  await vi.waitFor(() => expect(box.querySelector(".dm-home-apps")).toBeNull());
  await button(".dm-linked-name");
  expect(box.querySelector(".dm-event-card")).toBeNull();
});

test("the main star stays unique, moving a Bot creates a collapsible group, search finds it without switching Bots", async () => {
  const { model, box, button, device } = await setupDock();
  await model.commands.saveBot.run({ id: "reader", name: "Reader" });
  await model.commands.saveBot.run({ id: "writer", name: "Writer" });
  await model.commands.configure.run({ bot: "demos", mainBot: "demos", pinnedBots: ["demos", "reader"] });
  await device.settle();
  await button('[data-bot-id="reader"][data-pinned="true"]');
  expect(box.querySelectorAll("[data-pinned-badge]")).toHaveLength(1);
  expect(box.querySelector('[data-bot-id="demos"] [data-pinned-badge]')).not.toBeNull();
  const openMenu = async () => {
    (await button('[data-bot-id="writer"]')).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return button('[data-dock-menu="writer"] [data-menu-action="move"]');
  };
  const move = await openMenu();
  expect(move.previousElementSibling?.getAttribute("data-menu-action")).toBe("pin");
  expect(move.textContent).toBe("Move to New Group");
  move.click();
  const type = (selector: string, text: string) => {
    const field = box.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const save = await button('.dm-move-form [type="submit"]');
  type(".dm-move-form input", "Articles");
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  save.click();
  const group = await button('[data-dock-group="Articles"]');
  expect(model.sources.state.getSnapshot().botGroups?.writer).toBe("Articles");
  group.click();
  await vi.waitFor(() => expect(group.getAttribute("aria-expanded")).toBe("false"));
  group.click();
  const moveAgain = await openMenu();
  moveAgain.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  (await button('[data-move-group=""]')).click();
  await vi.waitFor(() => expect(box.querySelector('[data-dock-group="Articles"]')).toBeNull());
  expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");
  expect(box.querySelector(".dm-mast .dm-share-pill, .dm-mast .dm-bot-settings")).toBeNull();
  (await button('.dm-dock [aria-label="Search"]')).click();
  await button(".dm-roster-card");
  type(".dm-sheet input[type=search]", "Wri");
  await vi.waitFor(() => expect(box.querySelectorAll("[data-roster-bot-id]")).toHaveLength(1));
  expect(box.querySelector('[data-roster-bot-id="writer"]')).not.toBeNull();
});

test("dragging reorders pins and moves a Bot into a group without opening its conversation", async () => {
  const { model, box, button, device } = await setupDock();
  for (const id of ["read", "write", "edit"]) await model.commands.saveBot.run({ id, name: id });
  await model.commands.configure.run({
    bot: "demos",
    pinnedBots: ["demos", "read"],
    botOrder: ["demos", "read", "write", "edit"],
    botGroup: { bot: "edit", name: "Articles" },
  });
  await device.settle();
  const drag = async (source: string, selector: string) => {
    const tile = await button(`[data-bot-id="${source}"]`);
    const target = await button(selector);
    const hit = vi.spyOn(tile.ownerDocument, "elementFromPoint").mockReturnValue(target);
    for (const [type, x] of [
      ["pointerdown", 0],
      ["pointermove", 20],
      ["pointerup", 20],
    ] as const) {
      tile.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", pointerId: 1, button: 0, clientX: x, clientY: x }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    hit.mockRestore();
    tile.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  };
  await drag("demos", '[data-bot-id="read"]');
  await vi.waitFor(() => expect(box.querySelector(".dm-dock-pins [data-bot-id]")?.getAttribute("data-bot-id")).toBe("read"));
  await drag("write", '[data-dock-group="Articles"]');
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().botGroups?.write).toBe("Articles"));
  expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");
  const resize = await button(".dm-dock-resize");
  resize.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
  await vi.waitFor(() => expect(box.querySelector<HTMLElement>(".dm-root")?.style.getPropertyValue("--dm-dock-width")).toBe("240px"));
  expect(Array.from(box.querySelectorAll(".dm-dock-foot button"), (el) => el.getAttribute("aria-label"))).toEqual(["Connect Apps"]);
  (await button('.dm-dock-foot [aria-label="Connect Apps"]')).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).not.toBeNull());
});

test("home keeps the app launcher beside the tools and restores my sidebar across entries", async () => {
  const { frame, box, button } = await eventChat(true);
  const width = () => box.querySelector<HTMLElement>(".dm-root")?.style.getPropertyValue("--dm-dock-width");
  const key = async (key: string) => (await button(".dm-dock-resize")).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
  await key("ArrowRight");
  await vi.waitFor(() => expect(width()).toBe("240px"));
  await key("ArrowLeft");
  await vi.waitFor(() => expect(width()).toBe("88px"));
  frame.open("home-chat");
  await button(".dm-home-apps");
  expect(width()).toBe("88px");
  Object.defineProperty(box.querySelector(".dm-dock"), "clientWidth", { value: 88 });
  await key("Enter");
  await vi.waitFor(() => expect(width()).toBe("240px"));
  expect(Array.from(box.querySelectorAll(".dm-home-bar .dm-dock-tools button"), (el) => el.getAttribute("aria-label"))).toEqual([
    "Apps",
    "Search",
    "New Bot",
  ]);
  frame.open("demos");
  await vi.waitFor(() => expect(box.querySelector(".dm-home-apps")).toBeNull());
  expect(width()).toBe("240px");
  (await button(".dm-dock-resize")).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await vi.waitFor(() => expect(width()).toBe(""));
  frame.open("home-chat");
  await button(".dm-home-apps");
  expect(width()).toBe("");
});

test("the roster keeps the main face, drafts and selected Bot when collapsing and restoring a resized sidebar", async () => {
  const { model, box, button, device } = await setupDock();
  await model.commands.saveBot.run({ id: "writer", name: "Writer", icon: "stylus:teal" });
  await model.commands.configure.run({ bot: "writer", mainBot: "demos", pinnedBots: ["demos"] });
  await device.settle();
  const main = await button('.dm-dock-pins [data-bot-id="demos"]');
  expect(main.querySelector('[data-shape="tholos"] .dm-seal-ground')).not.toBeNull();
  expect(main.querySelector('[data-shape="tholos"] .dm-seal-mark')).not.toBeNull();
  expect(main.querySelector(".dm-face-eye, .dm-face-shape")).toBeNull();
  expect(main.querySelector("[data-pinned-badge]")).not.toBeNull();
  const writer = await button('.dm-dock [data-bot-id="writer"][aria-current="true"]');
  expect(writer.querySelector('[data-shape="stylus"][data-tone="teal"] .dm-seal-ground')).not.toBeNull();
  const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Review my article");
  input?.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(input?.value).toBe("Review my article"));
  expect(writer.querySelector(".dm-dock-snippet")).toBeNull();
  const width = () => box.querySelector<HTMLElement>(".dm-root")?.style.getPropertyValue("--dm-dock-width");
  const resize = await button(".dm-dock-resize");
  resize.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
  await vi.waitFor(() => expect(width()).toBe("240px"));
  expect(Array.from(box.querySelectorAll(".dm-dock-tools button"), (el) => el.getAttribute("aria-label"))).toEqual(["Search", "New Bot"]);
  resize.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" }));
  await vi.waitFor(() => expect(width()).toBe("88px"));
  resize.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
  await vi.waitFor(() => expect(width()).toBe("240px"));
  expect(model.sources.state.getSnapshot().activeBot.id).toBe("writer");
  expect(input?.value).toBe("Review my article");
});

test("private @ preserves the selected name inline, sends to this Bot only and does not create a group", async () => {
  const { model, device, button, box } = await eventChat(true);
  const starts: Record<string, unknown>[] = [];
  device.serve("demos", async (method, input): Promise<ValueMap> => {
    if (method === "settings-get") return { key: "ok" };
    if (method === "threads-send") {
      starts.push(input);
      return { threadId: "review", state: "idle" };
    }
    if (method === "threads-get") {
      return {
        thread: {
          threadId: "review",
          botId: "demos",
          ownerDid: "did:zu:writer",
          title: "Reviewed",
          state: "idle",
          tokens: 1,
          artifactCount: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        messages: [
          makeWireMessage({
            threadId: "review",
            seq: 1,
            role: "bot",
            at: Date.now(),
            blocks: [{ kind: "text", text: "Reviewed" }],
          }),
        ],
        cursor: 1,
        hasMoreBefore: false,
        queued: [],
      } as unknown as ValueMap;
    }
    if (method === "threads-list") return { threads: [] };
    if (method === "bots-list") return { bots: [] };
    if (method === "routines-list") return { routines: [] };
    if (method === "memory-list") return { memories: [] };
    return {};
  });
  await model.commands.saveBot.run({ id: "reviewer", name: "Review Bot" });
  await model.commands.configure.run({ bot: "demos", refresh: true });
  await device.settle();
  const field = () => box.querySelector<HTMLTextAreaElement>('.dm-capsule-input[aria-label="Message Demos…"]');
  await vi.waitFor(() => expect(field()).toBeTruthy());
  const type = (text: string) => {
    const input = field();
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  };
  type("@Rev");
  (await button('[data-mention="bot:reviewer"]')).click();
  await vi.waitFor(() => expect(field()?.value).toBe("@Review Bot "));
  expect(starts).toHaveLength(0);
  type("请@Review Bot ");
  type("请@Review Bot Check the title");
  await vi.waitFor(() => expect(box.querySelector("[data-mention-chip]")?.textContent).toBe("@Review Bot"));
  (await button(".dm-send-btn")).click();
  await vi.waitFor(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toMatchObject({ bot: "demos", owner: "did:zu:writer", text: "请@Review Bot Check the title" });
  expect(starts[0]).not.toHaveProperty("inlineAttachments");
  expect(starts[0]).not.toHaveProperty("artifactIds");
  await vi.waitFor(() => expect(field()?.value).toBe(""));
  expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");
});

test("dock Connect Apps icon button opens the 2-column catalog and Manage Plugins and Skills view with 6-item cap and Private Skills", async () => {
  await applyLanguages(["en"]);
  const catalogApps = [
    { app: "events", title: "Events", summary: "Events", commands: {} },
    { app: "spaces", title: "Spaces", summary: "Rooms", commands: {} },
    { app: "post", title: "Post", summary: "Posts", commands: {} },
    { app: "archive", title: "Archive", summary: "Archive", commands: {} },
    { app: "bulletin", title: "Bulletin", summary: "Notices", commands: {} },
    { app: "garden", title: "Garden", summary: "Garden", commands: {} },
    { app: "who", title: "Directory", summary: "Directory", commands: {} },
    { app: "services", title: "Services", summary: "Services", commands: {} },
  ];
  const device = start(demos, {
    me: "did:zu:writer",
    city: "did:zu:city",
    roles: ["coordinator"],
    commandBus: {
      async listApps() {
        return catalogApps;
      },
      async describeApp(appName: string) {
        return catalogApps.find((item) => item.app === appName);
      },
      async invoke() {
        return { ok: true, data: {} };
      },
    },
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
                slug: "onboarding-bot",
                name: "onboarding-bot",
                summary: "Use on the first conversation after signup.",
                steps: ["Greet resident"],
                revision: "v1",
                learned: true,
                canRestore: false,
              },
            ],
          };
        }
        return {};
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.configure.run({ disabledPlugins: ["garden"] });
  const savedSkill = await model.commands.saveSkill.run({
    bot: "demos",
    name: "getting-started",
    steps: "Configure repositories and workflow preferences\nVerify setup",
    checks: "Confirm access",
    exception: "Ask owner",
    example: "",
  });
  expect(savedSkill.ok).toBe(true);
  await device.settle();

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

  const dockTrigger = await vi.waitFor(() => {
    const btn = box.querySelector<HTMLButtonElement>('.dm-dock-foot [aria-label="Connect Apps"]');
    if (!btn) throw new Error("Missing dock Connect Apps trigger");
    return btn;
  });
  expect(dockTrigger.textContent?.trim()).toBe("");
  expect(dockTrigger.querySelector("span")).toBeNull();
  expect(dockTrigger.querySelector("svg")).not.toBeNull();

  dockTrigger.click();
  const sheet = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>('.dm-connectors-sheet[role="dialog"][aria-label="Connect Apps"]');
    if (!el) throw new Error("Missing ConnectorsSheet");
    return el;
  });

  expect(sheet.querySelector(".dm-switch")).toBeNull();
  expect(sheet.querySelector('input:not([type="search"]), textarea, select')).toBeNull();

  const manageBtn = sheet.querySelector<HTMLButtonElement>("[data-connectors-manage]");
  expect(manageBtn).not.toBeNull();
  expect(manageBtn?.textContent).toContain("7 connected");
  expect(manageBtn?.querySelectorAll(".dm-connected-stack-item")).toHaveLength(4);

  const catIds = [...sheet.querySelectorAll<HTMLButtonElement>("[data-connector-cat]")].map((b) => b.getAttribute("data-connector-cat"));
  expect(catIds).toEqual(["all", "communication", "events", "publishing", "community", "skills"]);

  const spacesPill = sheet.querySelector<HTMLButtonElement>('[data-plugin-app="spaces"] .dm-connect-pill[role="switch"]');
  const gardenPill = sheet.querySelector<HTMLButtonElement>('[data-plugin-app="garden"] .dm-connect-pill[role="switch"]');
  expect(spacesPill?.textContent).toBe("Connected");
  expect(spacesPill?.getAttribute("aria-checked")).toBe("true");
  expect(gardenPill?.textContent).toBe("Connect");
  expect(gardenPill?.getAttribute("aria-checked")).toBe("false");

  sheet.querySelector<HTMLButtonElement>('[data-connector-cat="events"]')?.click();
  await vi.waitFor(() => {
    expect(sheet.querySelector('[data-plugin-app="events"]')).not.toBeNull();
    expect(sheet.querySelector('[data-plugin-app="garden"]')).toBeNull();
  });
  sheet.querySelector<HTMLButtonElement>('[data-connector-cat="all"]')?.click();
  await vi.waitFor(() => expect(sheet.querySelector('[data-plugin-app="garden"]')).not.toBeNull());

  manageBtn?.click();
  await vi.waitFor(() => expect(sheet.querySelector(".dm-manage-plugins-title")?.textContent).toBe("Manage Plugins and Skills"));

  const installedSection = () => sheet.querySelector<HTMLElement>("[data-connectors-installed]")!;
  expect(installedSection().querySelectorAll(".dm-connector-card")).toHaveLength(6);

  const showAllBtn = sheet.querySelector<HTMLButtonElement>("[data-connectors-show-all]");
  expect(showAllBtn?.textContent).toBe("Show all 8 plugins");
  showAllBtn?.click();
  await vi.waitFor(() => expect(installedSection().querySelectorAll(".dm-connector-card")).toHaveLength(8));
  expect(sheet.querySelector("[data-connectors-show-all]")).toBeNull();

  const privateSkills = sheet.querySelector<HTMLElement>("[data-connectors-private-skills]");
  expect(privateSkills?.textContent).toContain("Private Skills");
  expect(privateSkills?.textContent).toContain("getting-started");
  expect(privateSkills?.textContent).toContain("Created locally · Configure repositories and workflow preferences");
  expect(privateSkills?.textContent).toContain("onboarding-bot");
  expect(privateSkills?.textContent).toContain("Use on the first conversation after signup.");

  await applyLanguages(["zh-Hans"]);
  await vi.waitFor(() => expect(sheet.querySelector(".dm-manage-plugins-title")?.textContent).toBe("管理插件和技能"));
  expect(installedSection().querySelector("h3")?.textContent).toBe("已安装");
  expect(privateSkills?.querySelector("h3")?.textContent).toBe("私有技能");
  expect(privateSkills?.textContent).toContain("本地创建 · Configure repositories and workflow preferences");

  await applyLanguages(["en"]);
  const backBtn = await vi.waitFor(() => {
    const el = sheet.querySelector<HTMLButtonElement>("[data-connectors-back]");
    if (!el) throw new Error("Missing back button");
    return el;
  });
  expect(backBtn.textContent).toContain("Connect Apps");
  backBtn.click();
  await vi.waitFor(() => expect(sheet.querySelector("input.dm-connectors-search")).not.toBeNull());
});

test("sidebar tiles and hover previews show already-outputted replies and never display unsent drafts or user prompts", async () => {
  const { model, box, button, device } = await setupDock();
  let hiPhase: "done" | "followup_thinking" = "done";
  let freshLiveText = "";

  device.serve("demos", async (call, raw): Promise<ValueMap> => {
    const args = (raw ?? {}) as Record<string, unknown>;
    if (call === "settings-get") return { key: "ok" };
    if (call === "bots-list") {
      return {
        bots: [
          {
            botId: "hi",
            ownerDid: "did:zu:writer",
            agentDid: "did:zu:agent-hi",
            homeThreadId: "job-hi",
            homeState: hiPhase === "done" ? "idle" : "running",
            unread: 0,
            memoryCount: 0,
            routineCount: 0,
            skillCount: 0,
            updatedAt: 1000,
          },
          {
            botId: "fresh",
            ownerDid: "did:zu:writer",
            agentDid: "did:zu:agent-fresh",
            homeThreadId: "job-fresh",
            homeState: "running",
            unread: 0,
            memoryCount: 0,
            routineCount: 0,
            skillCount: 0,
            updatedAt: 1200,
          },
        ],
      };
    }
    if (call === "bots-get") {
      const bot = String(args.bot ?? "");
      if (bot === "hi") {
        return {
          bot: {
            botId: "hi",
            ownerDid: "did:zu:writer",
            agentDid: "did:zu:agent-hi",
            homeThreadId: "job-hi",
            homeState: hiPhase === "done" ? "idle" : "running",
            unread: 0,
            memoryCount: 0,
            routineCount: 0,
            skillCount: 0,
            updatedAt: 1000,
          },
          soul: "",
          memoriesJson: "[]",
          skillsJson: "[]",
        };
      }
      if (bot === "fresh") {
        return {
          bot: {
            botId: "fresh",
            ownerDid: "did:zu:writer",
            agentDid: "did:zu:agent-fresh",
            homeThreadId: "job-fresh",
            homeState: "running",
            unread: 0,
            memoryCount: 0,
            routineCount: 0,
            skillCount: 0,
            updatedAt: 1200,
          },
          soul: "",
          memoriesJson: "[]",
          skillsJson: "[]",
        };
      }
      return {
        bot: {
          botId: bot || "demos",
          ownerDid: "did:zu:writer",
          agentDid: "did:zu:agent",
          unread: 0,
          memoryCount: 0,
          routineCount: 0,
          skillCount: 0,
          updatedAt: 0,
        },
        soul: "",
        memoriesJson: "[]",
        skillsJson: "[]",
      };
    }
    if (call === "threads-list") {
      return {
        threads: [
          {
            threadId: "job-hi",
            botId: "hi",
            ownerDid: "did:zu:writer",
            title: "Initial user question",
            state: hiPhase === "done" ? "idle" : "running",
            tokens: 80,
            artifactCount: 0,
            createdAt: 900,
            updatedAt: hiPhase === "done" ? 1000 : 1500,
          },
          {
            threadId: "job-fresh",
            botId: "fresh",
            ownerDid: "did:zu:writer",
            title: "First user prompt without reply",
            state: "running",
            tokens: 10,
            artifactCount: 0,
            createdAt: 1100,
            updatedAt: freshLiveText ? 1600 : 1200,
          },
        ],
      };
    }
    if (call === "threads-get") {
      const threadId = String(args.threadId ?? "");
      const afterSeq = Number(args.afterSeq ?? 0);
      if (threadId === "job-hi") {
        const messages = [
          makeWireMessage({
            threadId: "job-hi",
            seq: 1,
            role: "user",
            at: 910,
            blocks: [{ kind: "text", text: "Initial user question" }],
          }),
          makeWireMessage({
            threadId: "job-hi",
            seq: 2,
            role: "bot",
            at: 990,
            blocks: [{ kind: "text", text: "Ready to monitor schedules." }],
          }),
          ...(hiPhase === "followup_thinking"
            ? [
                makeWireMessage({
                  threadId: "job-hi",
                  seq: 3,
                  role: "user",
                  at: 1500,
                  blocks: [{ kind: "text", text: "Follow-up user input" }],
                }),
              ]
            : []),
        ];
        return {
          thread: {
            threadId: "job-hi",
            botId: "hi",
            ownerDid: "did:zu:writer",
            title: hiPhase === "done" ? "Initial user question" : "Follow-up user input",
            state: hiPhase === "done" ? "idle" : "running",
            tokens: 80,
            artifactCount: 0,
            createdAt: 900,
            updatedAt: hiPhase === "done" ? 1000 : 1500,
          },
          messages: messages.filter((m) => Number(m.seq) > afterSeq),
          cursor: hiPhase === "done" ? 2 : 3,
          hasMoreBefore: false,
          queued: [],
        } as unknown as ValueMap;
      }
      if (threadId === "job-fresh") {
        const messages = [
          makeWireMessage({
            threadId: "job-fresh",
            seq: 1,
            role: "user",
            at: 1110,
            blocks: [{ kind: "text", text: "First user prompt without reply" }],
          }),
        ];
        return {
          thread: {
            threadId: "job-fresh",
            botId: "fresh",
            ownerDid: "did:zu:writer",
            title: "First user prompt without reply",
            state: "running",
            tokens: 10,
            artifactCount: 0,
            createdAt: 1100,
            updatedAt: freshLiveText ? 1600 : 1200,
          },
          ...(freshLiveText ? { live: { phase: "streaming", text: freshLiveText } } : {}),
          messages: messages.filter((m) => Number(m.seq) > afterSeq),
          cursor: freshLiveText ? 2 : 1,
          hasMoreBefore: false,
          queued: [],
        } as unknown as ValueMap;
      }
    }
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });

  await model.commands.saveBot.run({ id: "hi", name: "hi", icon: "clepsydra:aegean" });
  await model.commands.saveBot.run({ id: "fresh", name: "fresh", icon: "stylus:teal" });
  await model.commands.configure.run({ bot: "hi", mainBot: "demos", pinnedBots: ["demos"], refresh: true });
  await device.settle();

  const hiTile = await button('.dm-dock [data-bot-id="hi"]');
  const freshTile = await button('.dm-dock [data-bot-id="fresh"]');
  await vi.waitFor(() => expect(hiTile.querySelector(".dm-dock-snippet")?.textContent).toBe("Ready to monitor schedules."));
  expect(freshTile.querySelector(".dm-dock-snippet")).toBeNull();

  const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "能");
  input?.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(input?.value).toBe("能"));
  expect(hiTile.querySelector(".dm-dock-snippet")?.textContent).toBe("Ready to monitor schedules.");
  expect(hiTile.textContent).not.toContain("Draft:");

  freshTile.click();
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("fresh"));
  expect(hiTile.querySelector(".dm-dock-snippet")?.textContent).toBe("Ready to monitor schedules.");
  expect(freshTile.querySelector(".dm-dock-snippet")).toBeNull();

  hiTile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector('[data-dock-preview="hi"]')).not.toBeNull());
  expect(box.querySelector('[data-dock-preview="hi"]')?.textContent).toContain("Ready to monitor schedules.");
  expect(box.querySelector('[data-dock-preview="hi"]')?.textContent).not.toContain("Draft:");
  expect(box.querySelector('[data-dock-preview="hi"]')?.textContent).not.toContain("能");

  hiTile.click();
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("hi"));
  await vi.waitFor(() => expect((box.querySelector(".dm-capsule-input") as HTMLTextAreaElement).value).toBe("能"));

  hiPhase = "followup_thinking";
  freshLiveText = "Streamed first paragraph.\n\nSecond unfinished line";
  await model.commands.configure.run({ bot: "hi", refresh: true });
  await model.commands.open.run({ job: "job-fresh" });
  await device.settle();

  await vi.waitFor(() => {
    expect(hiTile.querySelector(".dm-dock-snippet")?.textContent).toBe("Ready to monitor schedules.");
    expect(freshTile.querySelector(".dm-dock-snippet")?.textContent).toBe("Streamed first paragraph.");
  });
});
