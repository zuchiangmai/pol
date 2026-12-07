// @vitest-environment happy-dom

import { cell, derive } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry, hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { utf8 } from "@pol/zu";
import type { PodcastDomainSnapshot } from "@pol-market/podcast";
import { Context } from "cordis";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { R2Page } from "../src/client/panel.tsx";
import { podcastR2Commands } from "../src/commands.ts";
import * as r2App from "../src/index.ts";
import type { PodcastR2Model, R2BucketConfig, R2PushStatus, R2Transport } from "../src/model.ts";
import { decryptVaultBytes } from "../src/s3-crypto.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const KEY_HEX = "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff";

test("pushes the episode, chapters, captions, encrypted stems and feed to R2 headlessly via domain.podcast", async () => {
  const dev = start(r2App, {
    me: "did:zu:ada",
    residents: ["did:zu:ada"],
    now: Date.UTC(2026, 10, 25, 12, 0, 0),
  });
  const model = dev.model<PodcastR2Model>("podcast-r2");
  await dev.settle();

  const masterBytes = utf8("RIFF_MASTER_WAV");
  const stemBytes = utf8("RAW_MULTITRACK_STEM_PCM");
  const masterCid = "bafkreimasterwav0001";
  const stemCid = "bafkreistemraw0001";
  dev.files.set(masterCid, { bytes: masterBytes, type: "audio/wav", state: "sent" });
  dev.files.set(stemCid, { bytes: stemBytes, type: "audio/wav", state: "sent" });

  const podSnapCell = cell<PodcastDomainSnapshot>({
    loaded: true,
    show: null,
    episodes: [],
    drafts: [
      {
        v: 2,
        id: "ep1",
        title: "测试单集",
        about: "简介",
        episodeNumber: 1,
        assets: [
          {
            id: "trk1",
            name: "host.wav",
            kind: "voice",
            speaker: "Host",
            session: "s1",
            offsetMs: 0,
            source: "file",
            cid: stemCid,
            mime: "audio/wav",
            size: stemBytes.byteLength,
            durationMs: 2000,
            peaks: [],
            muted: false,
          },
        ],
        sessions: [{ id: "s1", at: 0, durationMs: 2000 }],
        clips: [{ id: "c1", session: "s1", fromMs: 0, toMs: 2000 }],
        music: [],
        mutes: [],
        chapters: [],
        export: { format: "wav", stereo: false, lufs: -16, chapters: true, tags: true },
        lastExport: {
          at: Date.UTC(2026, 10, 25, 11, 0, 0),
          format: "wav",
          size: masterBytes.byteLength,
          durationMs: 2000,
          lufsTenths: -160,
          peakTenths: -10,
          chapters: 0,
          from: 0,
          cid: masterCid,
        },
        editedAt: 0,
        updatedAt: Date.UTC(2026, 10, 25, 11, 0, 0),
      },
    ],
  });
  dev.ctx.provide("domain.podcast", { studio: derive([podSnapCell], (s) => s) });

  await model.saveConfig({
    endpoint: "https://acct.r2.cloudflarestorage.com",
    region: "auto",
    bucket: "pod-bucket",
    accessKeyId: "AKIA123",
    secretAccessKey: "SECRET456",
    publicBaseUrl: "https://pod.zuchiangmai.org",
    encryptVault: true,
  });

  const uploaded = new Map<string, Uint8Array>();
  const fakeFetch: R2Transport = async (input, init) => {
    if (init?.method === "PUT" && init.body instanceof ArrayBuffer) uploaded.set(input, new Uint8Array(init.body));
    return { ok: true, status: 200 };
  };
  const detach = model.attachTransport(fakeFetch);

  const outcome = await model.commands.push.run({ draftId: "ep1" });
  detach();

  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error("push failed");
  expect(outcome.data.feedUrl).toBe("https://pod.zuchiangmai.org/feed.xml");
  expect(outcome.data.encryptedTracks).toBe(1);
  expect(outcome.data.uploaded).toBe(true);
  expect(model.sources.config.getSnapshot().lastSyncedAt).toBe(Date.UTC(2026, 10, 25, 12, 0, 0));
  expect([...uploaded.keys()]).toEqual([
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1.wav",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1-chapters.json",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/episodes/ep-1-ep1.vtt",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/vault/ep1/trk1.podv",
    "https://acct.r2.cloudflarestorage.com/pod-bucket/feed.xml",
  ]);
  const vaultBytes = uploaded.get("https://acct.r2.cloudflarestorage.com/pod-bucket/vault/ep1/trk1.podv");
  if (!vaultBytes) throw new Error("missing vault bytes");
  const activeKey = model.sources.config.getSnapshot().vaultKeyHex;
  expect(new TextDecoder().decode(vaultBytes)).not.toContain("RAW_MULTITRACK_STEM_PCM");
  expect(new TextDecoder().decode(await decryptVaultBytes(vaultBytes, activeKey))).toBe("RAW_MULTITRACK_STEM_PCM");

  dev.dispose();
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
  const statusCell = cell<R2PushStatus>({ busy: false, step: "" });
  const saveConfig = async (input: Omit<R2BucketConfig, "vaultKeyHex" | "lastSyncedAt">) => {
    const next = { ...cfgCell.getSnapshot(), ...input };
    cfgCell.set(next);
    return next;
  };
  const r2Model: PodcastR2Model = {
    sources: { config: cfgCell, status: statusCell },
    commands: podcastR2Commands({
      readConfig: async () => cfgCell.getSnapshot(),
      podcastSummary: async () => ({ connected: false, draftCount: 0 }),
      saveConfig,
      markSynced: async () => Date.now(),
      rotateVaultKey: async () => KEY_HEX,
      push: async () => ({
        feedUrl: "https://pod.zuchiangmai.org/feed.xml",
        audioUrl: "https://pod.zuchiangmai.org/episodes/ep-1.wav",
        encryptedTracks: 0,
        uploaded: true,
        objectKeys: [],
      }),
    }),
    saveConfig,
    markSynced: async () => {},
    rotateVaultKey: async () => KEY_HEX,
    push: async () => ({
      feedUrl: "https://pod.zuchiangmai.org/feed.xml",
      audioUrl: "https://pod.zuchiangmai.org/episodes/ep-1.wav",
      encryptedTracks: 0,
      uploaded: true,
      objectKeys: [],
    }),
    attachTransport: () => () => {},
  };

  const standaloneBox = document.createElement("div");
  document.body.append(standaloneBox);
  const reactRoot = createRoot(standaloneBox);
  act(() =>
    reactRoot.render(
      <R2Page
        {...standardKit({
          useApps: hookOf([{ id: "r2", name: "podcast-r2", title: "播客 R2 托管", publisher: "pol", enabled: true }]),
        })}
        sub=""
        useConfig={hookOf(r2Model.sources.config)}
        useStatus={hookOf(r2Model.sources.status)}
        saveConfig={r2Model.saveConfig}
        rotateVaultKey={r2Model.rotateVaultKey}
        pushToR2={async () => ({ feedUrl: "", encryptedTracks: 0 })}
        copy={async () => true}
        t={domain("podcast-r2")}
      />,
    ),
  );
  expect(standaloneBox.querySelector(".v2bar h1")?.textContent).toBe("播客 R2 托管");
  act(() => reactRoot.unmount());

  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.podcast-r2", r2Model) }, "podcast-r2"));
  await app;
  await root.use(client);
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "podcast-r2")).toBe(true));

  frame.open("podcast-r2");
  await vi.waitFor(() => expect(frame.box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector(".city-line")).not.toBeNull();
  (frame.box.querySelector(".v2bar .pod-r2-btn") as HTMLElement | null)?.click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet-title")?.textContent).toBe("S3 / Cloudflare R2 设置"));

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".pod-r2-page")).toBeNull());
});
