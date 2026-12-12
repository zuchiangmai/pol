// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

test("dock menus keep the current conversation, require confirmation and recover the last Bot", async () => {
  await applyLanguages(["en"]);
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const root = new Context();
  try {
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
    expect(device.records("demos/bot")).toHaveLength(0);
  } finally {
    await root.fiber.dispose();
    device.dispose();
  }
});
