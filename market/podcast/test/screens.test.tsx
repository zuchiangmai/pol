// @vitest-environment happy-dom
//
// HTML snapshot checks for `@pol-market/podcast` four studio stages
// (`capture`, `edit`, `pack`, `publish`).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { CompiledFeedArtifacts, EpisodeDraft, PodcastSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PodcastPage } = await import("../src/client/page.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

const NOW = Date.UTC(2026, 10, 25, 8, 0, 0);

const DRAFT: EpisodeDraft = {
  id: "ep-42",
  title: "把录音室装进手机与浏览器",
  about: "本期聊纯设备端多轨剪辑与 R2 加密自托管。\n\n{{章节}}",
  season: 1,
  episodeNumber: 12,
  kind: "full",
  guests: ["林溪"],
  coldOpenUnitId: "u2",
  tracks: [
    {
      id: "tr-host",
      label: "TP7-Track1.wav",
      speaker: "阿泽",
      source: "hardware",
      cid: "bafkreihost",
      mime: "audio/wav",
      size: 24_000_000,
      durationMs: 1_860_000,
      offsetMs: 0,
      gainDb: 0,
      muted: false,
      solo: false,
      muteSpans: [],
      peaks: [28, 52, 64, 41, 73, 58, 35, 62, 48, 30, 55, 68],
    },
    {
      id: "tr-guest",
      label: "TP7-Track2.wav",
      speaker: "林溪",
      source: "hardware",
      cid: "bafkreiguest",
      mime: "audio/wav",
      size: 24_000_000,
      durationMs: 1_860_000,
      offsetMs: -12,
      gainDb: 0,
      muted: false,
      solo: false,
      muteSpans: [{ id: "m1", startMs: 14_000, endMs: 16_500 }],
      peaks: [18, 24, 60, 74, 44, 32, 66, 51, 39, 58, 42, 29],
    },
  ],
  units: [
    {
      id: "u1",
      trackId: "tr-host",
      speaker: "阿泽",
      startMs: 0,
      endMs: 8_000,
      text: "欢迎回到山谷来信，今天我们用便携录音机录一场双人对谈。",
      cut: false,
      filler: false,
      jingleBefore: false,
    },
    {
      id: "u-filler",
      trackId: "tr-guest",
      speaker: "林溪",
      startMs: 8_000,
      endMs: 9_000,
      text: "那个",
      cut: false,
      filler: true,
      jingleBefore: false,
    },
    {
      id: "u2",
      trackId: "tr-guest",
      speaker: "林溪",
      startMs: 9_000,
      endMs: 22_000,
      text: "只要音频在手机和电脑本机完成对轨与响度标准化，创作者随时随地都能出片。",
      cut: false,
      filler: false,
      jingleBefore: true,
    },
  ],
  chapters: [
    { id: "ch1", startMs: 0, title: "开场与硬件直录" },
    { id: "ch2", startMs: 9_000, title: "纯设备端出片体验" },
  ],
  outline: [
    { id: "o1", text: "硬件内录与实体打点", stampedMs: 0 },
    { id: "o2", text: "S3/R2 静态托管与加密母带" },
  ],
  polish: {
    denoise: true,
    bleedGate: true,
    autoLevel: true,
    maxPauseMs: 450,
    targetLufs: -16,
  },
  updatedAt: NOW,
};

const SNAPSHOT: PodcastSnapshot = {
  loaded: true,
  cityDid: "did:zu:city",
  cityName: "清迈城",
  me: "did:zu:ada",
  gardenName: "aze",
  sttAvailable: true,
  aiAvailable: true,
  nearAvailable: true,
  now: NOW,
  show: {
    ref: "did:zu:ada~main",
    key: "main",
    cid: "bafkreishow",
    by: "did:zu:ada",
    at: NOW - 86_400_000,
    pending: false,
    title: "山谷来信",
    about: "清迈创作者深度对谈",
    author: "阿泽",
    email: "aze@zuchiangmai.org",
    lang: "zh-CN",
    category: "Technology",
    explicit: false,
    guid: "2f4a89bc-1234-5abc-8def-0123456789ab",
    appleVerify: "apple-verify-token",
    feedUrl: "https://pod.zuchiangmai.org/feed.xml",
  },
  soundKit: {
    duckDb: -14,
    intro: { label: "清晨木吉他", cid: "bafkreiintro", mime: "audio/wav", size: 64_000, durationMs: 5_000 },
  },
  drafts: [DRAFT],
  episodes: [
    {
      key: "ep-11",
      cid: "bafkreiep11",
      by: "did:zu:ada",
      at: NOW - 172_800_000,
      pending: false,
      show: "did:zu:ada~main",
      title: "E11 数字花园与独立出版",
      about: "上一期节目",
      durationSec: 2140,
      episodeNumber: 11,
      season: 1,
      kind: "full",
      guests: [],
      chapters: [],
    },
  ],
  tapeTakes: [
    {
      key: "tk-1",
      by: "did:zu:ada",
      title: "二楼播客室试音",
      start: NOW - 3_600_000,
      durationMs: 420_000,
      partCids: [],
      marks: [{ atMs: 30_000, text: "开场" }],
    },
  ],
};

const COMPILED: CompiledFeedArtifacts = {
  feedXml: '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>山谷来信</title></channel></rss>',
  chaptersJson: '{"version":"1.2.0","chapters":[]}',
  transcriptVtt: "WEBVTT\n",
  xiaoyuzhouNotes: "本期聊纯设备端多轨剪辑与 R2 加密自托管。\n\n00:00 开场与硬件直录\n00:09 纯设备端出片体验\n\n嘉宾：林溪",
  cleanPlainNotes: "本期聊纯设备端多轨剪辑与 R2 加密自托管。\n\n00:00 开场与硬件直录\n00:09 纯设备端出片体验",
  wechatArticle: "# 把录音室装进手机与浏览器\n\n**阿泽**：欢迎回到山谷来信。",
};

async function renderStage(sub: string): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf({ did: "did:zu:city", name: "清迈城", loaded: true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]),
  });

  await act(async () =>
    root.render(
      <PodcastPage
        {...kit}
        sub={sub}
        renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
        useStudio={hookOf(SNAPSHOT)}
        useRecorder={hookOf({ active: false, elapsedMs: 0, levelDb: -48, marks: [] })}
        usePlayback={hookOf({ playing: false, positionMs: 9_000, durationMs: 1_860_000, speed: 1 })}
        useDevices={hookOf([{ deviceId: "tp7", label: "teenage engineering TP-7", isExternalHardware: true }])}
        refreshDevices={async () => {}}
        startRecording={async () => {}}
        markRecording={() => 0}
        stopRecordingToDraft={async () => {}}
        importAudioFiles={async () => {}}
        importTapeTake={async () => "ep-42"}
        uploadCover={async () => undefined}
        uploadShowCover={async () => undefined}
        uploadSoundSlot={async () => {}}
        createDraft={async () => "ep-43"}
        saveDraft={async () => {}}
        deleteDraft={async () => {}}
        saveShow={async () => {}}
        extractNotes={async () => ({ about: "", chapters: [] })}
        compilePreview={() => COMPILED}
        togglePreviewPlay={async () => {}}
        cycleSpeed={() => 1.25}
        renderMasterAudio={async () => ({ bytes: new Uint8Array(44), mime: "audio/wav", durationSec: 22 })}
        readStemBytes={async () => undefined}
        exportEpisodeAudio={async () => {}}
        exportQuoteCard={async () => {}}
        publishToCity={async () => {}}
        takeDownEpisode={async () => {}}
        copy={async () => true}
        t={domain("podcast")}
      />,
    ),
  );
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

for (const stage of ["capture", "edit", "pack", "publish"] as const) {
  test(`podcast screen ${stage} matches snapshot`, async () => {
    const dir = join(import.meta.dirname, "screens");
    const p = join(dir, `${stage}.html`);
    const got = await renderStage(stage);
    if (process.env.KEEP_SCREENS) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(p, got);
    }
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
