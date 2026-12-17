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
import { bulletinCommands } from "../src/commands.ts";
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
  me: "did:zu:ada",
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
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "bulletin")).toBe(false);

  const model: BulletinModel = {
    sources: { board: cell(BOARD) },
    commands: bulletinCommands({
      readBoard: async () => BOARD,
      canPost: () => false,
      cityDid: () => "did:zu:city",
      postNotice: async () => ({ id: "did:zu:ada~2", key: "2", text: "", at: DAY }),
      removeNotice: async () => {},
    }),
  };
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.bulletin", model) }, "bulletin"));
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
  entriesOfSlot(name: string): readonly {
    readonly options: { readonly id?: string; readonly label?: string | (() => string) };
    readonly inject?: () => unknown;
  }[];
}

type DrawsWidget = (
  name: "desk.widget",
  owner: { readonly size: string; readonly mark: { readonly icon: string; readonly ground: string }; readonly name: string },
  opts: { readonly only: string },
) => ReactNode;

function deskOf(slots: DeskPlace, id: string, size: string): () => string[] {
  slots.register(
    {
      name: "main",
      key: "Desk",
      children: {
        "desk.widget": { kind: "list", scope: "root" },
        "desk.quick": { kind: "list", scope: "root" },
      },
      inject: () => ({}),
    },
    ({ renderSlot }: { readonly renderSlot: DrawsWidget }) =>
      createElement(
        "div",
        { className: "desk-test" },
        renderSlot("desk.widget", { size, mark: { icon: "p-board", ground: "p-board" }, name: "最新公告" }, { only: id }),
      ),
  );
  return () =>
    slots.entriesOfSlot("desk.widget").map((e) => {
      const { label } = e.options;
      const face = e.inject?.() as { readonly widget?: { readonly shape: string; readonly page?: string; readonly what: () => string } };
      const said = typeof label === "function" ? label() : label;
      return `${e.options.id}:${said}:${face.widget?.shape}:${face.widget?.page}:${face.widget?.what()}`;
    });
}

test("its widget 最新公告 goes into the desktop's desk.widget place, says the newest notice there, and leaves with the app", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const model: BulletinModel = {
    sources: { board: cell(BOARD) },
    commands: bulletinCommands({
      readBoard: async () => BOARD,
      canPost: () => true,
      cityDid: () => "did:zu:city",
      postNotice: async () => ({ id: "did:zu:ada~2", key: "2", text: "", at: DAY }),
      removeNotice: async () => {},
    }),
  };
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.bulletin", model) }, "bulletin"));
  await app;
  const keys = deskOf(root.slots as unknown as DeskPlace, "bulletin/latest", "small");
  await vi.waitFor(() => expect(keys()).toEqual(["bulletin/latest:最新公告:medium:city:最新一条和还有几条"]));
  expect(root.slots.entriesOfSlot("desk.quick").map((e) => e.options.id)).toEqual(["bulletin/latest"]);
  frame.open("Desk");
  await vi.waitFor(() => expect(frame.box.querySelector(".desk-test .bb-w-text")?.textContent).toBe("周五停水"), { timeout: 5000 });
  await app.dispose();
  await vi.waitFor(() => expect(keys()).toEqual([]));
  expect(root.slots.entriesOfSlot("desk.quick")).toEqual([]);
  expect(frame.box.querySelector(".desk-test .dc")).toBeNull();
});
