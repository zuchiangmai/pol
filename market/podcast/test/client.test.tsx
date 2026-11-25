// @vitest-environment happy-dom
//
// Interface plugin composition test for `@pol-market/podcast/client`: registers
// in `main`, translates thrown refusal sentences via `withSaid`, and tears down
// cleanly when the app unloads.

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
import type { PodcastModel, PodcastSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const SNAPSHOT: PodcastSnapshot = {
  loaded: true,
  cityDid: "did:zu:city",
  cityName: "Zuzalu ChiangMai",
  me: "did:zu:ada",
  gardenName: "ada",
  sttAvailable: true,
  aiAvailable: true,
  nearAvailable: false,
  now: Date.UTC(2026, 10, 25, 8, 0, 0),
  show: null,
  soundKit: { duckDb: -14 },
  drafts: [
    {
      id: "ep-1",
      title: "Episode 1",
      about: "{{章节}}",
      season: 1,
      episodeNumber: 1,
      kind: "full",
      guests: [],
      tracks: [],
      units: [],
      chapters: [{ id: "c1", startMs: 0, title: "Intro" }],
      outline: [{ id: "o1", text: "Warmup" }],
      polish: { denoise: true, bleedGate: true, autoLevel: true, maxPauseMs: 450, targetLufs: -16 },
      updatedAt: 1000,
    },
  ],
  episodes: [],
  tapeTakes: [],
};

test("registers in main, translates refusal to English via withSaid, and unmounts cleanly", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("podcast")).toBe(false);

  const model: PodcastModel = {
    sources: {
      studio: cell(SNAPSHOT),
      tile: cell({ waiting: 0, label: "", unread: false }),
    },
    saveShow: async () => {
      throw new Error("请填写节目名称");
    },
    saveSoundKit: async () => {},
    createDraft: async () => "ep-2",
    saveDraft: async () => {},
    deleteDraft: async () => {},
    importTapeTake: async () => "ep-1",
    storeAsset: async () => ({ cid: "bafkrei", hash: "00", mime: "audio/wav", size: 10, path: "a.wav" }),
    readAsset: async () => undefined,
    transcribeAsset: async () => [],
    extractNotesWithAi: async () => ({ about: "", chapters: [] }),
    compilePreview: () => ({
      feedXml: "<rss/>",
      chaptersJson: "{}",
      transcriptVtt: "WEBVTT\n",
      xiaoyuzhouNotes: "",
      cleanPlainNotes: "",
      wechatArticle: "",
    }),
    publishEpisode: async () => {
      throw new Error("请先录制或导入音频后再发布");
    },
    takeDownEpisode: async () => {},
  };

  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("podcast", model) }, "podcast"));
  await app;
  await vi.waitFor(() => expect(root.ui.has("podcast")).toBe(true));

  const { box } = frame;
  frame.open("podcast", "");
  await vi.waitFor(() => expect(box.querySelector(".pcast-shell")).not.toBeNull(), { timeout: 5000 });

  // Click show settings button (.pcast-show-btn) in rail footer -> opens Show Settings sheet -> click Save -> triggers translated refusal toast
  const claimBtn = box.querySelector(".pcast-show-btn") as HTMLButtonElement | null;
  expect(claimBtn).not.toBeNull();
  claimBtn?.click();

  await vi.waitFor(() => expect([...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Save")).toBe(true));
  const saveBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save");
  saveBtn?.click();

  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("Enter a show title"));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".pcast-shell")).toBeNull());
  expect(root.ui.has("podcast")).toBe(false);
});
