// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readAudio } from "../src/client/lib/audio.ts";
import { ATTACH_MAX, addFiles, groups, refit, tally, verdict } from "../src/client/lib/intake.ts";
import { kindOf, shownOf, wallOf } from "../src/client/lib/wall.ts";
import type { Archive, Block } from "../src/model.ts";
import { archiveOf as screenArchiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
});

const asked: string[] = [];
const trackFile = (cid: string): string | undefined => {
  if (cid) asked.push(cid);
  return cid ? `blob:${cid}` : undefined;
};

const { click, owner, page, place, unmount } = await import("./screens/draw.tsx");
const { ArchiveRecap } = await import("../src/client/materials.tsx");

const MP3_HEAD = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
const M4A_HEAD = new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
const WAV_HEAD = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
const OGG_HEAD = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0]);
const WEBM_HEAD = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  document.body.replaceChildren();
});

test("intake takes MP3, M4A, WAV, Ogg and WebM audio as recordings, keeps a WebM video a video, and checks format, place and size", () => {
  let seq = 0;
  const newId = () => `i${seq++}`;
  const mp3 = new File([MP3_HEAD], "开场.mp3", { type: "audio/mpeg" });
  const m4a = new File([M4A_HEAD], "voice memo.m4a", { type: "" });
  const wav = new File([WAV_HEAD], "room.wav", { type: "audio/x-wav" });
  const ogg = new File([OGG_HEAD], "note.opus", { type: "" });
  const weba = new File([WEBM_HEAD], "rec.webm", { type: "audio/webm" });
  const clip = new File([WEBM_HEAD], "clip.webm", { type: "video/webm" });
  const midi = new File([new Uint8Array([1, 2, 3, 4])], "tune.mid", { type: "audio/midi" });
  const huge = new File([MP3_HEAD], "huge.mp3", { type: "audio/mpeg" });
  Object.defineProperty(huge, "size", { value: ATTACH_MAX + 1 });

  const raw = addFiles([], [mp3, m4a, wav, ogg, weba, clip, midi, huge], newId, (f) => `blob:${f.name}`);
  expect(raw.map((x) => [x.kind, x.title, x.src ?? ""])).toEqual([
    ["audio", "开场", ""],
    ["audio", "voice memo", ""],
    ["audio", "room", ""],
    ["audio", "note", ""],
    ["audio", "rec", ""],
    ["video", "clip", "blob:clip.webm"],
    ["audio", "tune", ""],
    ["audio", "huge", ""],
  ]);
  expect(raw.map((x) => verdict(x, true))).toEqual(["", "", "", "", "", "", "format", "size"]);
  const first = raw[0];
  if (!first) throw new Error("missing first intake item");
  expect(verdict(first, false)).toBe("dest");

  const fitted = refit(raw, { files: true, have: [] });
  expect(tally(fitted)).toMatchObject({ audio: 7, video: 1, add: 6 });
  expect(groups(fitted).map((g) => [g.key, g.items.length])).toEqual([
    ["video", 1],
    ["audio", 7],
  ]);
});

test("readAudio checks each container's header, keeps the normalised type, and refuses empty, oversized or corrupt files", async () => {
  expect(await readAudio(new File([MP3_HEAD], "a.mp3", { type: "audio/mpeg" }))).toMatchObject({ type: "audio/mpeg", bytes: MP3_HEAD });
  expect(await readAudio(new File([M4A_HEAD], "a.m4a", { type: "audio/x-m4a" }))).toMatchObject({ type: "audio/mp4" });
  expect(await readAudio(new File([WAV_HEAD], "a.wav", { type: "" }))).toMatchObject({ type: "audio/wav" });
  expect(await readAudio(new File([OGG_HEAD], "a.ogg", { type: "audio/ogg" }))).toMatchObject({ type: "audio/ogg" });
  expect(await readAudio(new File([WEBM_HEAD], "a.webm", { type: "audio/webm" }))).toMatchObject({ type: "audio/webm" });

  await expect(readAudio(new File([WAV_HEAD], "fake.mp3", { type: "audio/mpeg" }))).rejects.toThrow("无法读取此文件");
  await expect(readAudio(new File([], "empty.mp3", { type: "audio/mpeg" }))).rejects.toThrow("无法读取此文件");
  await expect(readAudio(new File([MP3_HEAD], "tune.mid", { type: "audio/midi" }))).rejects.toThrow("仅支持图片、视频、录音、PDF 和 PPTX");
  const over = new File([MP3_HEAD], "over.mp3", { type: "audio/mpeg" });
  Object.defineProperty(over, "size", { value: ATTACH_MAX + 1 });
  await expect(readAudio(over)).rejects.toThrow("文件过大，上限为 50 MB");
});

test("an uploaded recording shows on the event's materials and wall without fetching its bytes, and plays from its block", async () => {
  const AUDIO_ID = "8".repeat(64);
  const base = screenArchiveOf({});
  const evChan = base.chans.get(data.EVENT);
  if (!evChan) throw new Error("missing event channel");
  const at = data.NOW - 10_000;
  const audioBlock: Block = {
    id: AUDIO_ID,
    ref: `${data.ADA}~aud1`,
    by: data.ADA,
    at,
    kind: "audio",
    title: "开场致辞",
    body: "",
    url: "",
    pic: "",
    picType: "",
    desc: "",
    site: "",
    w: 0,
    h: 0,
    ups: 0,
    done: false,
    take: "",
    dur: 65_000,
    files: [{ file: "bafy-aud", size: 1_200_000, type: "audio/mpeg", name: "开场致辞.mp3" }],
    from: [],
    event: data.EVENT,
    in: [{ chan: data.EVENT, block: AUDIO_ID, by: data.ADA, at, own: true }],
    state: "open",
    private: false,
    sharer: { by: data.ADA },
    pending: false,
    may: { see: true, talk: true, share: false, open: false, hide: false, drop: false, mine: false },
    inCity: true,
  };
  const nextEv = { ...evChan, list: [{ chan: data.EVENT, block: AUDIO_ID, by: data.ADA, at, own: true }, ...evChan.list] };
  const custom: Archive = {
    ...base,
    chans: new Map([...base.chans, [data.EVENT, nextEv]]),
    blocks: new Map([...base.blocks, [AUDIO_ID, audioBlock]]),
  };
  expect(kindOf(audioBlock)).toBe("audio");
  expect(shownOf(wallOf(custom, nextEv), "audio").map((c) => c.b.id)).toContain(AUDIO_ID);

  asked.length = 0;
  const over = { useArchive: hookOf(cell(custom)), useFile: trackFile };

  const mats = await place(ArchiveRecap, owner({ phase: "after", surface: "recap" }), {}, [], over);
  expect(mats.querySelector(".arc-mat-k")?.textContent).toContain("录音 2");
  await unmount();

  const wall = await page(`c/${data.EVENT}`, {}, undefined, [], over);
  expect(wall.querySelector(`.k-audio[data-block="${AUDIO_ID}"]`)?.textContent).toContain("1:05");
  expect(asked).not.toContain("bafy-aud");
  await act(async () => click(wall, `.k-audio[data-block="${AUDIO_ID}"]`));
  await unmount();

  const box = await page(`c/${data.EVENT}/b/${AUDIO_ID}`, {}, undefined, [], over);
  const el = box.querySelector("audio");
  expect(el?.getAttribute("src")).toBe("blob:bafy-aud");
  expect(el?.hasAttribute("controls")).toBe(true);
  const spec = [...box.querySelectorAll(".ar-kv > div")]
    .find((r) => r.querySelector("dt")?.textContent === "规格")
    ?.querySelector("dd")?.textContent;
  expect(spec).toContain("MP3");
  expect(spec).toContain("1:05");
  expect(box.textContent).not.toContain("录音尚未同步");
  expect(asked).toContain("bafy-aud");
});
