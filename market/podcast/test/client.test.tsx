// @vitest-environment happy-dom

import { cell, refusal } from "@pol/app-kit";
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
import { podcastCommands } from "../src/commands.ts";
import type { PodcastModel } from "../src/model.ts";
import { SNAPSHOT } from "./fixture.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

test("registers in main, opens an episode in the editor, translates a refusal, and unmounts cleanly", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "podcast")).toBe(false);

  const edits: unknown[] = [];
  const studioCell = cell(SNAPSHOT);
  const ops = {
    readStudio: async () => studioCell.getSnapshot(),
    saveShow: async () => {
      throw refusal("Enter a show title.");
    },
    saveSoundKit: async () => {},
    createDraft: async () => "ep-43",
    setFields: async () => {},
    edit: async (_id: string, e: unknown) => {
      edits.push(e);
    },
    undo: async () => {},
    redo: async () => {},
    addSounds: async () => {},
    importTapeTake: async () => {},
    createEventDraft: async () => "ev-1",
    bin: async () => {},
    unbin: async () => {},
    deleteDraft: async () => {},
    recordExport: async () => {},
    storeAsset: async () => ({ cid: "bafkrei", hash: "00", mime: "image/png", size: 10, path: "a.png" }),
    readAsset: async () => undefined,
  };
  const model: PodcastModel = {
    sources: {
      studio: studioCell,
      tile: cell({ waiting: 0, label: "", unread: false }),
      events: cell({ loaded: true, rows: new Map() }),
    },
    commands: podcastCommands(ops),
    ...ops,
  };
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.podcast", model) }, "podcast"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "podcast")).toBe(true));

  const { box } = frame;
  frame.open("podcast", "");
  await vi.waitFor(() => expect(box.querySelector(".pc-home")).not.toBeNull(), { timeout: 5000 });
  expect(box.textContent).toContain("山谷来信");

  frame.open("podcast", "e/ep-42");
  await vi.waitFor(() => expect(box.querySelector(".pc-editor")).not.toBeNull(), { timeout: 5000 });
  const restore = box.querySelector(".pc-mark-cut .pc-link") as HTMLButtonElement | null;
  restore?.click();
  await vi.waitFor(() => expect(edits).toEqual([{ op: "restore", atMs: 70_000 }]));
  const transcriptTab = [...box.querySelectorAll('.pc-center-tabs button[role="tab"]')].find((b) =>
    b.textContent?.includes("Transcript"),
  ) as HTMLButtonElement | undefined;
  expect(transcriptTab).not.toBeUndefined();
  transcriptTab?.click();
  await vi.waitFor(() => expect(box.querySelector(".pc-transcript")?.textContent).toContain("Transcribe"));
  (box.querySelectorAll(".pc-side-tabs button")[1] as HTMLElement | undefined)?.click();
  await vi.waitFor(() => expect(box.querySelectorAll(".pc-side-tabs button")[1]?.getAttribute("aria-selected")).toBe("true"));

  frame.open("podcast", "");
  await vi.waitFor(() => expect(box.querySelector(".pc-home")).not.toBeNull());
  frame.open("podcast", "e/ep-42");
  await vi.waitFor(() => expect(box.querySelectorAll(".pc-side-tabs button")[1]?.getAttribute("aria-selected")).toBe("true"));
  frame.open("podcast", "");
  await vi.waitFor(() => expect(box.querySelector(".pc-home")).not.toBeNull());
  const showButton = [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Show Details");
  showButton?.click();
  await vi.waitFor(() => expect([...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Save")).toBe(true));
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save")?.click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("Enter a show title."));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".pc-home")).toBeNull());
  expect(hasMainEntry(root, "podcast")).toBe(false);
});

test("renders real podcast shell and SectionSkeleton while studio is unhydrated", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);

  const coldStudioCell = cell({ ...SNAPSHOT, loaded: false, drafts: [], binned: [] });
  const coldOps = {
    readStudio: async () => coldStudioCell.getSnapshot(),
    saveShow: async () => {},
    saveSoundKit: async () => {},
    createDraft: async () => "ep-43",
    setFields: async () => {},
    edit: async () => {},
    undo: async () => {},
    redo: async () => {},
    addSounds: async () => {},
    importTapeTake: async () => {},
    createEventDraft: async () => "ev-1",
    bin: async () => {},
    unbin: async () => {},
    deleteDraft: async () => {},
    recordExport: async () => {},
    storeAsset: async () => ({ cid: "bafkrei", hash: "00", mime: "image/png", size: 10, path: "a.png" }),
    readAsset: async () => undefined,
  };
  const model: PodcastModel = {
    sources: {
      studio: coldStudioCell,
      tile: cell({ waiting: 0, label: "", unread: false }),
      events: cell({ loaded: true, rows: new Map() }),
    },
    commands: podcastCommands(coldOps),
    ...coldOps,
  };
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.podcast", model) }, "podcast"));
  await vi.waitFor(() => expect(hasMainEntry(root, "podcast")).toBe(true));

  frame.open("podcast", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".pc-home .pc-show")).not.toBeNull());
  expect(frame.box.querySelector(".pc-list-wrap .ui-sec-skel")).not.toBeNull();
  expect(frame.box.querySelector(".ui-skel-page")).toBeNull();
});
