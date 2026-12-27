// @vitest-environment happy-dom

import { cell, refusal, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { spacesCommands } from "../src/commands.ts";
import * as spaces from "../src/index.ts";
import type { SpacesBoard, SpacesModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const DAY = Date.UTC(2026, 10, 25);
const BOARD: SpacesBoard = {
  loaded: true,
  city: { id: "did:zu:city", name: "测试城" },
  me: "did:zu:ada",
  canManage: true,
  now: DAY + 14 * 3_600_000,
  zone: 0,
  todayFrom: DAY,
  todayTo: DAY + 86_400_000,
  spaces: [
    {
      id: "sp-podcast",
      name: "播客室",
      place: "二楼",
      kind: "room",
      cap: 4,
      hours: "09:00–22:00",
      rule: "review",
      about: "四支话筒",
      order: 0,
      by: "did:zu:ada",
      at: DAY,
      pending: false,
    },
  ],
  holds: [
    {
      id: "did:zu:bob~h1",
      key: "h1",
      space: "sp-podcast",
      start: DAY + 16 * 3_600_000,
      end: DAY + 17 * 3_600_000,
      tz: "UTC",
      title: "对谈录制",
      by: "did:zu:bob",
      at: DAY,
      standing: "wait",
      why: "",
      reviewBy: "",
      reviewAt: 0,
      from: "podcast",
      ref: "",
      eventHold: false,
      pending: false,
    },
  ],
};

test("edit a space offline, choose distinct permissions and reopen without losing either setting", async ({ onTestFinished }) => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const city = "did:zu:city";
  const me = BOARD.me;
  const device = start(spaces, { city, me, roles: ["coordinator"], residents: [me], offline: true, hangHost: true, now: DAY });
  onTestFinished(() => device.dispose());
  for (const key of ["artists", "crew"]) {
    device.seed(me, {
      type: "id/badge",
      key,
      to: city,
      at: DAY - 1000,
      body: { title: key, permissions: ["Book Studio", "Manage Studio"] },
    });
  }
  await device.settle();
  const model = device.model<SpacesModel>("spaces");
  const { id } = await unwrapOutcome(model.commands.saveSpace.run({ name: "Studio", kind: "room", rule: "direct" }));
  device.tick(1000);
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.spaces", model) }, "spaces"));
  await vi.waitFor(() => expect(hasMainEntry(root, "spaces")).toBe(true));
  frame.open("spaces");
  const booking = () => [...document.querySelectorAll("button")].filter((btn) => btn.textContent === "Permission · Book Studio");
  const openEditor = async () => {
    await vi.waitFor(() => expect(frame.box.querySelector(".sp-card-edit")).not.toBeNull());
    frame.box.querySelector<HTMLButtonElement>(".sp-card-edit")?.click();
    await vi.waitFor(() => expect(document.querySelector(".sp-seg-switch")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".sp-seg-switch button:last-child")?.click();
    await vi.waitFor(() => expect(booking()).toHaveLength(1));
    const select = document.querySelector<HTMLSelectElement>('select[id$="-steward"]');
    if (!select) throw new Error("Missing steward choices");
    return select;
  };
  const select = await openEditor();
  expect([...select.options].map((opt) => opt.value)).toContain("badge:crew");
  booking()[0]?.click();
  select.value = "permission:Manage Studio";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(booking()[0]?.getAttribute("aria-pressed")).toBe("true"));
  document.querySelector<HTMLFormElement>(".sp-form")?.requestSubmit();
  await vi.waitFor(() => expect(document.querySelector(".sp-form")).toBeNull());
  expect(model.sources.board.getSnapshot().policies?.get(id)?.stewards).toEqual({ op: "atom", id: "permission:Manage Studio" });
  expect((await openEditor()).value).toBe("permission:Manage Studio");
  expect(booking()[0]?.getAttribute("aria-pressed")).toBe("true");
});

test("registers in main, says a thrown refusal in the person's words, and tears down on app unload", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "spaces")).toBe(false);

  const reviewHold = async () => {
    throw refusal("Only coordinators or curators can review.");
  };
  const commands = spacesCommands({
    readBoard: async () => BOARD,
    saveSpace: async () => "sp-podcast",
    removeSpace: async () => {},
    book: async () => "h2",
    cancelHold: async () => {},
    reviewHold,
    uploadPhoto: async () => {
      throw new Error("Photo storage isn’t available on this device.");
    },
    venueQrToken: async () => {
      throw new Error("Turn on check-in for this space first.");
    },
    checkInHold: async () => {},
    saveBadge: async () => "role",
    grantBadge: async () => {},
    revokeBadge: async () => {},
  });
  const model: SpacesModel = {
    sources: { board: cell(BOARD) },
    commands,
    tile: cell({ waiting: 1 }),
  };

  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.spaces", model) }, "spaces"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "spaces")).toBe(true));

  const { box } = frame;
  frame.open("spaces", "review");
  await vi.waitFor(() => expect(box.querySelector(".sp-item .btn.accent")).not.toBeNull(), { timeout: 5000 });
  (box.querySelector(".sp-item .btn.accent") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("仅协调者或策展人可审核"));

  frame.open("spaces");
  await vi.waitFor(() => expect(box.querySelectorAll(".sp-chips .chip").length).toBe(2));
  (box.querySelectorAll(".sp-chips .chip")[1] as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelectorAll(".sp-chips .chip")[1]?.classList.contains("on")).toBe(true));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".sp-frame")).toBeNull());
  frame.open("spaces");
  await vi.waitFor(() => expect(box.querySelectorAll(".sp-chips .chip")[1]?.classList.contains("on")).toBe(true));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".sp-frame")).toBeNull());
  expect(hasMainEntry(root, "spaces")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "spaces")).toBe(false);
});

interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const EmptyPage = (): null => null;

test("空间's approval line and duty go into 活动's banner and duties once its page declares them, and leave with 空间", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  await framed(root);
  await root.use(client);
  const commands = spacesCommands({
    readBoard: async () => BOARD,
    saveSpace: async () => "",
    removeSpace: async () => {},
    book: async () => "",
    cancelHold: async () => {},
    reviewHold: async () => ({ ok: true, data: undefined }),
    uploadPhoto: async () => {
      throw new Error("Photo storage isn’t available on this device.");
    },
    venueQrToken: async () => "",
    checkInHold: async () => {},
    saveBadge: async () => "",
    grantBadge: async () => {},
    revokeBadge: async () => {},
  });
  const model: SpacesModel = {
    sources: { board: cell(BOARD) },
    commands,
    tile: cell({}),
  };
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.spaces", model) }, "spaces"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "spaces")).toBe(true));
  const slots: AnyPlace = root.slots;
  expect(slots.entriesOfSlot("events.banner")).toEqual([]);
  slots.register(
    {
      name: "main",
      key: "events",
      children: { "events.banner": { kind: "list", scope: "root" }, "events.duties": { kind: "list", scope: "root" } },
      inject: () => ({}),
    },
    EmptyPage,
  );
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.banner").map((e) => e.options.id)).toEqual(["spaces"]));
  expect(slots.entriesOfSlot("events.duties").map((e) => e.options.id)).toEqual(["spaces"]);
  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.banner")).toEqual([]));
  expect(slots.entriesOfSlot("events.duties")).toEqual([]);
});
