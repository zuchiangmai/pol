// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { utf8 } from "@pol/zu";
import type { PodcastHostSlotOwner } from "@pol-market/podcast";
import { Context } from "cordis";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { createR2Face } from "../src/client/face.ts";
import * as client from "../src/client/index.ts";
import { R2Page } from "../src/client/panel.tsx";
import { decryptVaultBytes } from "../src/client/s3-crypto.ts";
import type { PodcastR2Model, R2BucketConfig } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const KEY_HEX = "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff";

const COMPILED = {
  feedXml: "<rss><channel><title>测试订阅</title></channel></rss>",
  chaptersJson: '{"version":"1.2.0","chapters":[]}',
  transcriptVtt: "WEBVTT\n",
  xiaoyuzhouNotes: "",
  cleanPlainNotes: "",
  wechatArticle: "",
};

test("pushes the episode, chapters, captions, encrypted stems and feed to R2", async () => {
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
  const uploaded = new Map<string, Uint8Array>();
  const fakeFetch: typeof fetch = async (input, init) => {
    if (init?.method === "PUT" && init.body instanceof ArrayBuffer) uploaded.set(String(input), new Uint8Array(init.body));
    return new Response("", { status: 200 });
  };
  let externalCallbackUrl = "";
  const owner: PodcastHostSlotOwner = {
    show: null,
    activeDraft: { id: "ep1", episodeNumber: 1, tracks: [{ id: "trk1", cid: "bafkreistem1" }] },
    episodes: [],
    compiled: COMPILED,
    compileForBaseUrl: () => COMPILED,
    renderMasterAudio: async () => ({ bytes: utf8("RIFF_MASTER_WAV"), mime: "audio/wav", durationSec: 2 }),
    readStemBytes: async () => utf8("RAW_MULTITRACK_STEM_PCM"),
    onExternalPublished: async (info) => {
      externalCallbackUrl = info.audioUrl;
    },
  };

  const face = createR2Face(r2Model, { fetcher: fakeFetch });
  const pushResult = await face.pushToR2(owner);

  expect(pushResult).toEqual({ feedUrl: "https://pod.zuchiangmai.org/feed.xml", encryptedTracks: 1 });
  expect(synced).toBe(true);
  expect(externalCallbackUrl).toBe("https://pod.zuchiangmai.org/episodes/ep-1-ep1.wav");
  expect([...uploaded.keys()]).toEqual([
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1.wav",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1-chapters.json",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1.vtt",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/vault/ep1/trk1.podv",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/feed.xml",
  ]);
  const vaultBytes = uploaded.get("https://acct.r2.cloudflarestorage.com/pod-bucket/vault/ep1/trk1.podv");
  if (!vaultBytes) throw new Error("missing vault bytes");
  expect(new TextDecoder().decode(vaultBytes)).not.toContain("RAW_MULTITRACK_STEM_PCM");
  expect(new TextDecoder().decode(await decryptVaultBytes(vaultBytes, KEY_HEX))).toBe("RAW_MULTITRACK_STEM_PCM");
});

test("registers main and podcast.host slots with defineStore, renders city.bar and city.line, and falls back to PageBar", async () => {
  const cfgCell = cell<R2BucketConfig>({
    endpoint: "",
    region: "auto",
    bucket: "podcast",
    accessKeyId: "",
    secretAccessKey: "",
    publicBaseUrl: "",
    encryptVault: true,
    vaultKeyHex: KEY_HEX,
  });
  const r2Model: PodcastR2Model = {
    sources: { config: cfgCell },
    saveConfig: async (input) => {
      const next = { ...cfgCell.getSnapshot(), ...input };
      cfgCell.set(next);
      return next;
    },
    markSynced: async () => {},
    rotateVaultKey: async () => KEY_HEX,
  };

  const standaloneBox = document.createElement("div");
  document.body.append(standaloneBox);
  const reactRoot = createRoot(standaloneBox);
  const face = createR2Face(r2Model);
  act(() =>
    reactRoot.render(
      <R2Page
        {...standardKit({
          useApps: hookOf([{ id: "r2", name: "podcast-r2", title: "播客 R2 托管", publisher: "pol", enabled: true }]),
        })}
        sub=""
        useConfig={hookOf(face.hooks.config)}
        useStatus={hookOf(face.hooks.status)}
        saveConfig={face.saveConfig}
        rotateVaultKey={face.rotateVaultKey}
        pushToR2={face.pushToR2}
        copy={face.copy}
        t={domain("podcast-r2")}
      />,
    ),
  );
  expect(standaloneBox.querySelector(".v2bar h1")?.textContent).toBe("播客 R2 托管");
  act(() => reactRoot.unmount());

  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("podcast-r2", r2Model) }, "podcast-r2"));
  await app;
  await root.plugin(client);
  await vi.waitFor(() => expect(root?.ui.has("podcast-r2")).toBe(true));

  frame.open("podcast-r2");
  await vi.waitFor(() => expect(frame.box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector(".city-line")).not.toBeNull();
  (frame.box.querySelector(".v2bar .pod-r2-btn") as HTMLElement | null)?.click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet-title")?.textContent).toBe("S3 / Cloudflare R2 设置"));

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".pod-r2-page")).toBeNull());
});
