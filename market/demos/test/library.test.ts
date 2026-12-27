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
import { expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demosApp from "../src/index.ts";
import { libraryItems } from "../src/library.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteThreadSnapshot } from "../src/remote.ts";
import { makeWireMessage } from "./test-entries.ts";

const NOW = Date.UTC(2026, 11, 10, 12, 0);
const CITY = "did:zu:city";
const ME = "did:zu:alex";

function cachedThread(job: string, bot = "demos", owner = ME, media = false): RemoteThreadSnapshot {
  const blocks = [
    { kind: "text" as const, text: job },
    { kind: "file" as const, name: "archive/report.csv", mime: "text/csv", sizeBytes: 12 },
    ...(media ? [{ kind: "file" as const, name: "clip.MP4", mime: "video/mp4", sizeBytes: 1024 }] : []),
    { kind: "file" as const, name: "local-test.json", mime: "application/json", sizeBytes: 16 },
  ];
  return {
    thread: {
      threadId: job,
      botId: bot,
      ownerDid: owner,
      title: job,
      state: "idle",
      tokens: 10,
      artifactCount: 1,
      createdAt: NOW,
      updatedAt: NOW,
    },
    messages: [
      makeWireMessage({ threadId: job, seq: 1, role: "user", at: NOW - 2, blocks }),
      makeWireMessage({ threadId: job, seq: 2, role: "user", at: NOW - 1, blocks }),
    ],
    cursor: 2,
    hasMoreBefore: false,
    queued: [],
    deliverables: [
      {
        id: "draft",
        kind: "report",
        title: job,
        summary: "Outline",
        body: job === "today" ? JSON.stringify({ markdown: `${"x".repeat(20_000)}🙂 Last line.` }) : "{}",
        createdAt: NOW,
      },
    ],
  };
}

async function offlineLibrary(kept: readonly { key: string; value: ValueMap }[] = [], me = ME, media = false) {
  const seeded = [
    cachedThread("older"),
    cachedThread("today", "demos", ME, media),
    cachedThread("post", "content"),
    cachedThread("private", "demos", "did:zu:other"),
  ];
  const app: typeof demosApp = {
    ...demosApp,
    apply(ctx) {
      demosApp.apply({
        ...ctx,
        data: {
          ...ctx.data,
          async read(type) {
            if (type === "demos/connectors") return [...kept];
            return ctx.data.read(type);
          },
        },
      });
    },
  };
  const device = start(app, {
    me,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, args): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: seeded.map((item) => item.thread) } as unknown as ValueMap;
        if (call === "threads-get") {
          return (seeded.find((item) => item.thread.threadId === args.threadId) ?? {}) as unknown as ValueMap;
        }
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
    },
  });
  device.seed(CITY, {
    type: "city/role",
    key: "coord",
    to: CITY,
    at: NOW - 100,
    body: { who: me, kind: "coordinator", ok: true },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "content", name: "Content" });
  await model.commands.configure.run({ refresh: true });
  await device.settle();
  await model.commands.configure.run({ bot: "demos" });
  await device.settle();
  device.serve("demos", undefined);
  device.online(false);
  return { device, model, state: () => model.sources.state.getSnapshot() };
}

test("offline library follows the active Bot across cached tasks without sharing other city files", async () => {
  const { state, model, device } = await offlineLibrary();
  expect(state().libraryTasks.map((task) => task.job)).toEqual(["older", "today"]);
  await model.commands.configure.run({ bot: "content" });
  expect(state().libraryTasks.map((task) => task.job)).toEqual(["post"]);
  device.dispose();
});

test("Library distinguishes same-name attachments across turns, hides local context, and restores stars only to their owner", async () => {
  const { state, device, model } = await offlineLibrary();
  const items = libraryItems(state().libraryTasks, "demos");
  const files = items.filter((item) => item.kind === "attachment");
  expect(files.map((item) => item.title)).toEqual(Array(4).fill("report.csv"));
  expect(new Set(files.map((item) => item.id)).size).toBe(4);
  const id = files[0]?.id ?? "";
  const libraryStar = { bot: "demos", id, starred: true };
  expect((await model.commands.configure.run({ libraryStar })).ok).toBe(true);
  expect(state().starredItems).toEqual([id]);
  await model.commands.configure.run({ bot: "content" });
  expect(state().starredItems).toEqual([]);
  expect((await model.commands.configure.run({ libraryStar })).ok).toBe(false);
  const kept = await device.ctx.data.read("demos/connectors");
  const reopened = await offlineLibrary(kept);
  expect(reopened.state().starredItems).toEqual([id]);
  const other = await offlineLibrary(kept, "did:zu:terry");
  expect(other.state().starredItems).toEqual([]);
  other.device.dispose();
  expect((await reopened.model.commands.configure.run({ libraryStar: { ...libraryStar, starred: false } })).ok).toBe(true);
  expect(reopened.state().starredItems).toEqual([]);
  reopened.device.dispose();
  device.as("");
  await device.settle();
  expect(state().libraryTasks).toEqual([]);
  expect(state().starredItems).toEqual([]);
  device.dispose();
});

test("Library lists each generated blob once, keeping the most recent producing page", async () => {
  const { state, device } = await offlineLibrary();
  const blob = { cid: "picture", path: "public/preview.png", mime: "image/png", size: 999 };
  const tasks = state().libraryTasks.map((task) => ({
    ...task,
    deliverables: task.deliverables.map((page) => ({ ...page, blobs: [blob, blob] })),
  }));
  const files = libraryItems(tasks, "demos").filter((item) => item.kind === "file");
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({ job: tasks[0]?.job, title: "preview.png", blob });
  expect(libraryItems(tasks, "events")).toEqual([]);
  device.dispose();
});

test("simultaneous star changes retain distinct files", async () => {
  const { state, device, model } = await offlineLibrary();
  const files = libraryItems(state().libraryTasks, "demos").filter((item) => item.kind === "page");
  const answers = await Promise.all(
    files.map((item) =>
      model.commands.configure.run({
        libraryStar: { bot: "demos", id: item.id, starred: true },
      }),
    ),
  );
  expect(answers.every((answer) => answer.ok)).toBe(true);
  expect(new Set(state().starredItems)).toEqual(new Set(files.map((item) => item.id)));
  device.dispose();
});

test("Library filters files, shows source messages and opens a previous page without switching the active chat", async () => {
  const { state, device, model } = await offlineLibrary([], ME, true);
  await model.commands.configure.run({ bot: "demos" });
  const active = state().active?.job;
  const root = new Context();
  await applyLanguages(["en"]);
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    const frame = await framed(root);
    await root.use(client);
    await root.use(guarded({ apply: (context: Context) => void context.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;
    const click = async (selector: string) => {
      const button = await vi.waitFor(() => {
        const element = box.querySelector<HTMLButtonElement>(selector);
        if (!element) throw new Error(selector);
        return element;
      });
      button.click();
    };
    await click(".dm-agent-capsule");
    const library = await vi.waitFor(() => {
      const tab = [...box.querySelectorAll<HTMLButtonElement>(".dm-drawer .dm-seg-btn")].find((item) => item.textContent === "Library");
      if (!tab) throw new Error("Library");
      return tab;
    });
    library.click();
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-library-entry")).toHaveLength(8));
    const filters = [...box.querySelectorAll<HTMLButtonElement>(".dm-lib-pane > .dm-lib-filters button")];
    expect(filters.map((button) => button.textContent)).toEqual(["All", "Pages", "Media", "Files"]);
    filters[2]?.click();
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-library-entry")).toHaveLength(2));
    expect(box.querySelector(".dm-file-open")?.textContent).toContain("clip.MP4");
    filters[0]?.click();
    await click('.dm-file-star[aria-label="Star today"]');
    await vi.waitFor(() => expect(state().starredItems).toHaveLength(1));
    await click('.dm-file-bar [aria-expanded="false"]');
    await click('.dm-file-options input[type="checkbox"]');
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-library-entry")).toHaveLength(1));
    expect(box.querySelector(".dm-file-open")?.textContent).toContain("today");
    await click(".dm-file-open");
    await vi.waitFor(() => expect(box.querySelector(".dm-article-title")?.textContent).toBe("today"));
    expect(box.querySelector(".dm-article .dm-md")?.textContent?.endsWith("🙂 Last line.")).toBe(true);
    expect(state().active?.job).toBe(active);
    await click(".dm-canvas-pane .dm-drawer-top button");
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-library-entry")).toHaveLength(8));
    await click(".dm-file-bar button");
    const files = [...box.querySelectorAll<HTMLButtonElement>(".dm-lib-filters button")].find((item) => item.textContent === "Files");
    expect(files).toBeDefined();
    files?.click();
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-library-entry")).toHaveLength(4));
    const source = [...box.querySelectorAll<HTMLButtonElement>(".dm-library-source button")].at(-1);
    source?.click();
    await vi.waitFor(() => expect(box.querySelector(".dm-library-source blockquote")?.textContent).toBe("today"));
  } finally {
    await root.fiber.dispose();
    device.dispose();
    document.body.replaceChildren();
  }
});
