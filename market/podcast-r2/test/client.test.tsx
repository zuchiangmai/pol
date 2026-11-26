// R2 push through `createR2Face`: uploads the episode, its chapters and
// captions, the encrypted raw stems and the feed, in that order, and reports
// back to the podcast. The podcast editor (0.2) does not draw `podcast.host`
// while publishing is not part of it, so the panel is not mounted here.

import { cell } from "@pol/app-kit";
import { utf8 } from "@pol/zu";
import type { PodcastHostSlotOwner } from "@pol-market/podcast";
import { expect, test } from "vitest";
import { createR2Face } from "../src/client/face.ts";
import { decryptVaultBytes } from "../src/client/s3-crypto.ts";
import type { PodcastR2Model, R2BucketConfig } from "../src/model.ts";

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
