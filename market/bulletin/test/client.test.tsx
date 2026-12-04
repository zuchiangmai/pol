// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { Board, BulletinModel } from "../src/model.ts";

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
const BOARD: Board = {
  city: { id: "did:zu:city", name: "测试城" },
  can: true,
  residents: 3,
  notices: [{ id: "did:zu:ada~1", by: "did:zu:ada", at: DAY, body: { text: "周五停水" }, pending: false }],
  programs: [],
  today: { from: DAY, to: DAY + 86_400_000, events: [], joined: 0, posted: 1 },
};

test("the plugin comes up with the app's model, draws its page in main, says a refusal in the person's words, and goes with the app", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(client);
  expect(hasMainEntry(root, "bulletin")).toBe(false);

  const model: BulletinModel = {
    sources: { board: cell(BOARD) },
    post: async () => true,
    takeDown: async () => {
      throw new Error("Only coordinators can post notices.");
    },
  };
  const app = root.plugin(guarded({ apply: (c: Context) => void c.provide("model.bulletin", model) }, "bulletin"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "bulletin")).toBe(true));
  const { box } = frame;
  frame.open("bulletin");
  await vi.waitFor(() => expect(box.querySelector(".bb-off")).not.toBeNull(), { timeout: 5000 });
  const area = box.querySelector(".bb-compose textarea") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "Draft notice");
  area.dispatchEvent(new Event("input", { bubbles: true }));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".bb")).toBeNull());
  frame.open("bulletin");
  await vi.waitFor(() => expect((box.querySelector(".bb-compose textarea") as HTMLTextAreaElement | null)?.value).toBe("Draft notice"));
  (box.querySelector(".bb-off") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("[data-yes]")).not.toBeNull());
  (box.querySelector("[data-yes]") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("仅协调者可张贴告示"));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".bb")).toBeNull());
  expect(hasMainEntry(root, "bulletin")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "bulletin")).toBe(false);
});

interface DeskPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly key?: string } }[];
}

type DrawsCard = (name: "desk.card", owner: { readonly size: string }, opts: { readonly entryKey: string }) => ReactNode;

function deskOf(slots: DeskPlace, app: string, size: string): () => (string | undefined)[] {
  slots.register(
    { name: "main", key: "Desk", children: { "desk.card": { kind: "keyed", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }: { readonly renderSlot: DrawsCard }) =>
      createElement("div", { className: "desk-test" }, renderSlot("desk.card", { size }, { entryKey: app })),
  );
  return () => slots.entriesOfSlot("desk.card").map((e) => e.options.key);
}

test("its card goes into the desktop's desk.card place under its name, says the newest notice there, and leaves with the app", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(client);
  const model: BulletinModel = { sources: { board: cell(BOARD) }, post: async () => true, takeDown: async () => true };
  const app = root.plugin(guarded({ apply: (c: Context) => void c.provide("model.bulletin", model) }, "bulletin"));
  await app;
  const keys = deskOf(root.slots as unknown as DeskPlace, "bulletin", "small");
  await vi.waitFor(() => expect(keys()).toEqual(["bulletin"]));
  frame.open("Desk");
  await vi.waitFor(() => expect(frame.box.querySelector(".desk-test .dc-body")?.textContent).toBe("周五停水"), { timeout: 5000 });
  await app.dispose();
  await vi.waitFor(() => expect(keys()).toEqual([]));
  expect(frame.box.querySelector(".desk-test .dc")).toBeNull();
});
