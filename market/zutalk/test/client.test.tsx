// @vitest-environment happy-dom

import { cell, refusal } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { EventSlotOwner } from "@pol-market/events";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { zutalkCommands } from "../src/commands.ts";
import type { ZutalkDesk, ZutalkModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const DAY = Date.UTC(2026, 10, 18);
const DESK: ZutalkDesk = {
  city: { id: "did:zu:city", name: "测试城" },
  me: "did:zu:ada",
  resident: true,
  can: true,
  served: false,
  residents: ["did:zu:ada", "did:zu:bob"],
  activeCents: 1000,
  activeRecipients: 1,
  mine: { cents: 0, count: 0, until: 0 },
  liveQuota: null,
  overview: null,
  grants: [
    {
      id: "did:zu:ada~g1",
      by: "did:zu:ada",
      to: "did:zu:bob",
      toResident: true,
      at: DAY,
      cents: 1000,
      until: DAY + 30 * 86_400_000,
      active: true,
      pending: false,
      mineToRevoke: true,
    },
  ],
  events: new Map([["did:zu:ada~ev1", { hosts: ["did:zu:ada"] }]]),
};

const OWNER: EventSlotOwner = {
  event: { city: "did:zu:city", event: "did:zu:ada~ev1" },
  sub: "did:zu:ada~ev1",
  phase: "day",
  surface: "live",
  role: "host",
  from: "/events/did:zu:ada~ev1/manage",
};

const ToolHost = ({ renderSlot }: { readonly renderSlot: (name: "events.toolbox", owner: EventSlotOwner) => ReactNode }): ReactNode =>
  createElement("div", { className: "ev-more-slot" }, renderSlot("events.toolbox", OWNER));

test("client plugin mounts with model.zutalk, says refusals in the person's words, and unmounts cleanly on dispose", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "zutalk")).toBe(false);

  const commands = zutalkCommands({
    readDesk: async () => DESK,
    issueGrant: async (to, _cents, days) => ({ id: `did:zu:ada~g-new`, key: "g-new", until: DAY + days * 86_400_000 + to.length * 0 }),
    revokeGrant: async (): Promise<{ readonly removed: boolean }> => {
      throw refusal("Only coordinators can allocate caption quota");
    },
    refreshRemote: async () => undefined,
  });
  const model: ZutalkModel = {
    sources: { desk: cell(DESK) },
    commands,
    grant: async () => true,
    revoke: async () => {
      throw new Error("Only coordinators can allocate caption quota");
    },
  };
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.zutalk", model) }, "zutalk"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "zutalk")).toBe(true));

  root.slots.register(
    { name: "main", key: "events", children: { "events.toolbox": { kind: "list", scope: "root" } }, inject: () => ({}) },
    ToolHost,
  );
  await vi.waitFor(() => expect(root.slots.entriesOfSlot("events.toolbox").map((e) => e.options.id)).toEqual(["zutalk"]));

  const { box } = frame;
  frame.open("events");
  const back = `/zutalk/client?${new URLSearchParams({ from: OWNER.from })}`;
  await vi.waitFor(() => expect(box.querySelector(`a.zt-tool[href="${back}"]`)).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector("a.zt-tool .zt-tool-t")?.textContent).toBe("Live captions");

  frame.open("zutalk");
  await vi.waitFor(() => expect(box.querySelector('[data-view="accounts"]')).not.toBeNull(), { timeout: 5000 });
  (box.querySelector('[data-view="accounts"]') as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn')).not.toBeNull(), { timeout: 5000 });
  (box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector(".zt-off")).not.toBeNull(), { timeout: 5000 });
  const chip50 = [...box.querySelectorAll<HTMLButtonElement>(".zt-chip")].find((b) => b.textContent === "50h");
  chip50?.click();
  await vi.waitFor(() => expect(chip50?.classList.contains("is-on")).toBe(true));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".zt")).toBeNull());
  frame.open("zutalk");
  await vi.waitFor(() =>
    expect([...box.querySelectorAll(".zt-chip")].find((b) => b.textContent === "50h")?.classList.contains("is-on")).toBe(true),
  );
  await applyLanguages(["zh-Hans"]);
  (box.querySelector(".zt-off") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("[data-yes]")).not.toBeNull());
  (box.querySelector("[data-yes]") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("仅协调者可分配字幕额度"));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".zt")).toBeNull());
  expect(hasMainEntry(root, "zutalk")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "zutalk")).toBe(false);
  expect(root.slots.entriesOfSlot("events.toolbox")).toEqual([]);
});
