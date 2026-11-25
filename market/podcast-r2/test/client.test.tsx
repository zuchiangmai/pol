// @vitest-environment happy-dom
//
// Cross-plugin slot integration test: mounts `@pol-market/podcast/client` AND
// `@pol-market/podcast-r2/client` together, verifies `R2HostPanel` renders in
// the `podcast.host` slot, executes end-to-end R2 RSS + encrypted vault upload
// via `createR2Face`, and verifies clean slot teardown on plugin unload.

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { utf8 } from "@pol/zu";
import type { EpisodeDraft, PodcastModel, PodcastSnapshot } from "@pol-market/podcast";
import * as podcastClient from "@pol-market/podcast/client";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as r2Client from "../src/client/index.ts";
import { createR2Face } from "../src/client/index.ts";
import { decryptVaultBytes } from "../src/client/s3-crypto.ts";
import type { PodcastR2Model, R2BucketConfig } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const KEY_HEX = "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff";

const DRAFT: EpisodeDraft = {
  id: "ep1",
  title: "端到端加密备份实测",
  about: "{{章节}}",
  season: 1,
  episodeNumber: 1,
  kind: "full",
  guests: [],
  tracks: [
    {
      id: "trk1",
      label: "Host.wav",
      speaker: "Host",
      source: "hardware",
      cid: "bafkreistem1",
      mime: "audio/wav",
      size: 64,
      durationMs: 2000,
      offsetMs: 0,
      gainDb: 0,
      muted: false,
      solo: false,
      muteSpans: [],
      peaks: [30, 60],
    },
  ],
  units: [
    {
      id: "u1",
      trackId: "trk1",
      speaker: "Host",
      startMs: 0,
      endMs: 2000,
      text: "你好世界",
      cut: false,
      filler: false,
      jingleBefore: false,
    },
  ],
  chapters: [{ id: "c1", startMs: 0, title: "开场" }],
  outline: [],
  polish: { denoise: true, bleedGate: true, autoLevel: true, maxPauseMs: 450, targetLufs: -16 },
  updatedAt: 1000,
};

const SNAP: PodcastSnapshot = {
  loaded: true,
  cityDid: "did:zu:city",
  cityName: "清迈",
  me: "did:zu:ada",
  gardenName: "ada",
  sttAvailable: false,
  aiAvailable: false,
  nearAvailable: false,
  now: 1_700_000_000_000,
  show: null,
  soundKit: { duckDb: -14 },
  drafts: [DRAFT],
  episodes: [],
  tapeTakes: [],
};

test("mounts inside podcast.host slot alongside @pol-market/podcast and uploads RSS + encrypted stem vault", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(podcastClient);
  await root.plugin(r2Client);

  const cfgCell = cell<R2BucketConfig>({
    endpoint: "https://acct.r2.cloudflarestorage.com",
    region: "auto",
    bucket: "pod-bucket",
    accessKeyId: "AKIA123",
    secretAccessKey: "SECRET456",
    publicBaseUrl: "https://pod.zuchiangmai.org",
    encryptVault: true,
    vaultKeyHex: KEY_HEX,
  });

  const podModel: PodcastModel = {
    sources: {
      studio: cell(SNAP),
      tile: cell({ waiting: 0, label: "", unread: false }),
    },
    saveShow: async () => {},
    saveSoundKit: async () => {},
    createDraft: async () => "ep2",
    saveDraft: async () => {},
    deleteDraft: async () => {},
    importTapeTake: async () => "ep1",
    storeAsset: async () => ({ cid: "c", hash: "h", mime: "audio/wav", size: 1, path: "a" }),
    readAsset: async () => utf8("RAW_MULTITRACK_STEM_PCM"),
    transcribeAsset: async () => [],
    extractNotesWithAi: async () => ({ about: "", chapters: [] }),
    compilePreview: () => ({
      feedXml: "<rss><channel><title>测试订阅</title></channel></rss>",
      chaptersJson: '{"version":"1.2.0","chapters":[]}',
      transcriptVtt: "WEBVTT\n",
      xiaoyuzhouNotes: "",
      cleanPlainNotes: "",
      wechatArticle: "",
    }),
    publishEpisode: async () => ({
      key: "ep1",
      cid: "bafkrei",
      by: "did:zu:ada",
      at: 1000,
      pending: true,
      show: "s",
      title: DRAFT.title,
      about: "",
      durationSec: 2,
      kind: "full",
      guests: [],
      chapters: [],
    }),
    takeDownEpisode: async () => {},
  };

  let synced = false;
  const r2Model: PodcastR2Model = {
    sources: { config: cfgCell },
    saveConfig: async (input) => {
      const next = { ...cfgCell.getSnapshot(), ...input };
      cfgCell.set(next);
      return next;
    },
    markSynced: async () => {
      synced = true;
    },
    rotateVaultKey: async () => KEY_HEX,
  };

  const podApp = await root.plugin(
    guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("podcast", podModel) }, "podcast"),
  );
  const r2App = await root.plugin(
    guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("podcast-r2", r2Model) }, "podcast-r2"),
  );

  frame.open("podcast", "publish");
  await vi.waitFor(() => expect(frame.box.querySelector(".pod-r2-box")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.textContent).toContain("https://pod.zuchiangmai.org/feed.xml");
  expect(frame.box.textContent).toContain("推送至 R2");

  // Verify end-to-end push logic via createR2Face with mocked fetch
  const uploaded = new Map<string, Uint8Array>();
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.method === "PUT" && init.body instanceof ArrayBuffer) {
      uploaded.set(url, new Uint8Array(init.body));
    }
    return new Response("", { status: 200 });
  };

  let externalCallbackUrl = "";
  const face = createR2Face(r2Model, { fetcher: fakeFetch });
  const pushResult = await face.pushToR2({
    show: null,
    activeDraft: DRAFT,
    episodes: [],
    compiled: podModel.compilePreview(DRAFT, "https://pod.zuchiangmai.org"),
    compileForBaseUrl: (base) => podModel.compilePreview(DRAFT, base),
    renderMasterAudio: async () => ({ bytes: utf8("RIFF_MASTER_WAV"), mime: "audio/wav", durationSec: 2 }),
    readStemBytes: async () => utf8("RAW_MULTITRACK_STEM_PCM"),
    onExternalPublished: async (info) => {
      externalCallbackUrl = info.audioUrl;
    },
  });

  expect(pushResult).toEqual({
    feedUrl: "https://pod.zuchiangmai.org/feed.xml",
    encryptedTracks: 1,
  });
  expect(synced).toBe(true);
  expect(externalCallbackUrl).toBe("https://pod.zuchiangmai.org/episodes/ep-1-ep1.wav");
  expect([...uploaded.keys()]).toEqual([
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1.wav",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1-chapters.json",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1.vtt",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/vault/ep1/trk1.podv",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/feed.xml",
  ]);

  // Verify the uploaded `.podv` object in R2 is encrypted (not plaintext) and decrypts back losslessly
  const vaultBytes = uploaded.get("https://acct.r2.cloudflarestorage.com/pod-bucket/vault/ep1/trk1.podv");
  expect(vaultBytes).toBeDefined();
  if (!vaultBytes) throw new Error("missing vault bytes");
  expect(new TextDecoder().decode(vaultBytes)).not.toContain("RAW_MULTITRACK_STEM_PCM");
  const decrypted = await decryptVaultBytes(vaultBytes, KEY_HEX);
  expect(new TextDecoder().decode(decrypted)).toBe("RAW_MULTITRACK_STEM_PCM");

  // Unloading podcast-r2 removes the slot panel while podcast remains mounted
  await r2App.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".pod-r2-box")).toBeNull());
  expect(frame.box.querySelector(".pcast-shell")).not.toBeNull();
  await podApp.dispose();
});
