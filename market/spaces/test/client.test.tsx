// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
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

test("registers in main, translates thrown refusal to English, and tears down on app unload", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("spaces")).toBe(false);

  const model: SpacesModel = {
    sources: { board: cell(BOARD) },
    tile: cell({ waiting: 1 }),
    saveSpace: async () => "sp-podcast",
    removeSpace: async () => {},
    book: async () => "h2",
    cancelHold: async () => {},
    reviewHold: async () => {
      throw new Error("仅协调者或策展人可审核");
    },
  };

  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("spaces", model) }, "spaces"));
  await app;
  await vi.waitFor(() => expect(root.ui.has("spaces")).toBe(true));

  const { box } = frame;
  frame.open("spaces", "review");
  await vi.waitFor(() => expect(box.querySelector(".sp-item .btn.accent")).not.toBeNull(), { timeout: 5000 });
  (box.querySelector(".sp-item .btn.accent") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("Only coordinators or curators can review."));

  frame.open("spaces");
  await vi.waitFor(() => expect(box.querySelectorAll(".sp-chips .chip").length).toBe(3));
  (box.querySelectorAll(".sp-chips .chip")[2] as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelectorAll(".sp-chips .chip")[2]?.classList.contains("on")).toBe(true));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".sp-frame")).toBeNull());
  frame.open("spaces");
  await vi.waitFor(() => expect(box.querySelectorAll(".sp-chips .chip")[2]?.classList.contains("on")).toBe(true));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".sp-frame")).toBeNull());
  expect(root.ui.has("spaces")).toBe(false);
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
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  const model: SpacesModel = {
    sources: { board: cell(BOARD) },
    tile: cell({}),
    saveSpace: async () => "",
    removeSpace: async () => {},
    book: async () => "",
    cancelHold: async () => {},
    reviewHold: async () => ({ ok: true, data: undefined }),
  };
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("spaces", model) }, "spaces"));
  await app;
  await vi.waitFor(() => expect(root.ui.has("spaces")).toBe(true));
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
