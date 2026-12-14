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
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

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

test("a name starts a general conversation and settings exposes editable Instructions without role jargon", async () => {
  const { model, box, button, device } = await setupDock();
  const active = () => model.sources.state.getSnapshot().activeBot;
  await button('[data-bot-id="pol"]');
  expect(box.querySelector(".dm-greeting")?.textContent).toBe("How can I help?");
  (await button('.dm-dock [aria-label="New Bot"]')).click();
  const create = await button(".dm-creator-submit");
  expect(box.querySelectorAll(".dm-creator-sheet input")).toHaveLength(1);
  expect(box.querySelector(".dm-creator-sheet select, .dm-bot-connectors-box")).toBeNull();
  expect(box.querySelector('.dm-creator-sheet textarea[aria-label="Instructions"]')).not.toBeNull();
  expect(create.disabled).toBe(true);
  const field = box.querySelector(".dm-creator-input");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "Reader");
  field?.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(create.disabled).toBe(false));
  create.click();
  await vi.waitFor(() => expect(active()).toMatchObject({ name: "Reader", role: "general", prompt: "" }));
  await device.settle();
  const id = active().id;
  expect(box.querySelector(".dm-greeting")?.textContent).toBe("How can I help?");
  (await button(".dm-agent-capsule")).click();
  (await button('.dm-drawer [aria-label="Settings"]')).click();
  const saveBtn = await button(".dm-creator-submit");
  expect(box.querySelector(".dm-creator-sheet select, .dm-creator-sheet [aria-label=SOUL]")).toBeNull();
  expect(box.querySelector(".dm-creator-sheet")?.textContent).not.toMatch(/SOUL|Standing Instructions|Choose a Role/i);
  expect(box.querySelectorAll(".dm-creator-sheet input[type=text], .dm-creator-sheet input:not([type])")).toHaveLength(1);
  const promptField = box.querySelector('.dm-creator-sheet textarea[aria-label="Instructions"]') as HTMLTextAreaElement;
  expect(promptField).not.toBeNull();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(promptField, "Summarize in 3 bullets.");
  promptField.dispatchEvent(new Event("input", { bubbles: true }));
  saveBtn.click();
  await vi.waitFor(() => expect(active()).toMatchObject({ id, name: "Reader", prompt: "Summarize in 3 bullets." }));
});

test("dock menus keep the current conversation, require confirmation and recover the last Bot", async () => {
  const { device, model, box, button } = await setupDock();
  device.office("coordinator", ["did:zu:writer", "did:zu:other"]);
  device.seed("did:zu:other", {
    type: "demos/bot",
    key: "content",
    to: "did:zu:city",
    body: { id: "content", name: "Content", icon: "stylus:terracotta", role: "general", prompt: "", plugins: [] },
  });
  await device.settle();
  const records = device.records("demos/bot");
  const current = () => model.sources.state.getSnapshot().activeBot.id;
  const content = await button('[data-bot-id="content"]');
  (await button('[data-bot-id="pol"]')).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await button('[data-dock-menu="pol"] [data-menu-action="delete"]');
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  content.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  (await button('[data-dock-menu="content"] [data-menu-action="delete"]')).click();
  expect(current()).toBe("pol");
  await vi.waitFor(() => expect(box.querySelector("[data-dock-menu]")).toBeNull());
  (await button('[role="alertdialog"] button[data-variant="ghost"]')).click();
  await vi.waitFor(() => expect(box.querySelector('[role="alertdialog"]')).toBeNull());
  expect(current()).toBe("pol");
  expect(model.sources.state.getSnapshot().deletedBots).toEqual([]);
  content.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 2 }));
  await button('[data-dock-menu="content"] [data-menu-action="delete"]');
  content.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", pointerId: 2 }));
  content.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
  const closeMenu = await button('[data-dock-menu="content"] [data-menu-action="delete"]');
  expect(current()).toBe("pol");
  closeMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector("[data-dock-menu]")).toBeNull());
  content.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
  (await button('[data-menu-action="delete"]')).click();
  (await button('[role="alertdialog"] button[data-variant="danger"]')).click();
  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="content"]')).toBeNull());
  expect(current()).toBe("pol");

  const pol = await button('[data-bot-id="pol"]');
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
  expect(model.sources.state.getSnapshot().deletedBots.map((bot) => bot.id)).toEqual(["pol"]);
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
  const granted: string[] = [];
  device.serve("agent", async (call, input) => {
    if (call === "state") return { key: "ok" };
    if (call === "list") return { jobs: [] };
    if (call === "bots-status") return { bots: [] };
    if (call === "pass-grant") {
      granted.push(String(input.bot));
      return { pass: { ...input, who: "did:zu:reader", key: "reader", cap: "fixture", active: true, createdAt: 1, updatedAt: 1 } };
    }
    return {};
  });
  await device.settle();
  expect((await model.commands.grantPass.run({ bot: source.id, can: ["link/*"] })).ok).toBe(true);
  const active = () => model.sources.state.getSnapshot().activeBot;
  const input = () => box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  const original = await button('[data-bot-id="city-reading"][aria-current="true"]');
  original.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector('[data-dock-preview="city-reading"]')).not.toBeNull());
  expect(box.textContent).not.toContain(source.prompt);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input(), "Keep my draft");
  input()?.dispatchEvent(new Event("input", { bubbles: true }));
  (await button(".dm-agent-capsule")).click();
  await button('.dm-drawer [aria-label="Settings"]');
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
  expect(device.records("demos/bot")).toHaveLength(2);
  expect(granted).toEqual([source.id]);
  const copied = model.sources.state.getSnapshot();
  expect(copied.cityPasses.map((pass) => pass.bot)).toEqual([source.id]);
  expect(copied.routines.map((routine) => [routine.bot, routine.enabled])).toEqual([[source.id, true]]);
  expect(copied.memories.map((memory) => memory.bot)).toEqual([source.id]);
  await duplicate();
  await vi.waitFor(() => expect(active().name).toBe("Copy of Reading 2"));
  expect(active().id).not.toBe(first);
  expect(active().prompt).toBe(source.prompt);
  expect(device.records("demos/bot")).toHaveLength(3);
  original.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector('[data-dock-preview="city-reading"]')?.textContent).toContain("Keep my draft"));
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
  expect(device.records("demos/bot")).toHaveLength(1);
  enter("Morning reader", "Enter");
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot).toMatchObject({ ...source, name: "Morning reader" }));
  await device.settle();
  expect(device.records("demos/bot")).toHaveLength(1);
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
  expect(device.records("demos/bot")).toHaveLength(3);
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
  device.serve("agent", async (call) => {
    if (call === "state") return { key: "ok" };
    if (call === "list") return { jobs: [] };
    if (call === "bots-status") return { bots: [] };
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
  (await button(".dm-share-pill")).click();
  (await button(".dm-share-menu button")).click();
  await sheetButton("[data-focus=off][aria-pressed=true]");
  expect(box.querySelector(".dm-event-card")).toBeNull();
  (await sheetButton(".ui-sheet-close")).click();
  frame.open("home-chat");
  await button(".dm-home-apps");
  expect(box.querySelector(".dm-event-card")).toBeNull();
  (await button(".dm-share-pill")).click();
  await button(".dm-share-menu button");
  const prefs = [...box.querySelectorAll<HTMLButtonElement>(".dm-share-menu button")].find(
    (item) => item.textContent === "Event Reminders",
  );
  expect(prefs).toBeDefined();
  prefs?.click();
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
