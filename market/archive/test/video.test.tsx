import { driveArchive } from "./cmd-driver.ts";
// @vitest-environment happy-dom

import { cell, checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { applyLanguages } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { Cid } from "@pol/zu";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ATTACH_MAX, addFiles, groups, refit, tally, verdict } from "../src/client/lib/intake.ts";
import { readVideo } from "../src/client/lib/video.ts";
import { kindOf, shownOf, wallOf } from "../src/client/lib/wall.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, Block } from "../src/model.ts";
import { archiveUnit } from "../src/units.ts";
import { archiveOf as screenArchiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { click, materials, page, unmount } = await import("./screens/draw.tsx");

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const GUEST = "did:zu:guest";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const EVENT = idOf(`${HOST}~e1`);

const MP4_HEAD = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const MOV_HEAD = new Uint8Array([0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20]);
const WEBM_HEAD = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
const WEBP_COVER = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02, 0x03, 0x04]);

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  vi.stubGlobal("IntersectionObserver", undefined);
});

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function openDevice(options: { offline?: boolean; me?: string } = {}) {
  const device = start(archive, { me: options.me ?? ADA, residents: [HOST, ADA, COORD], now: NOW, ...options });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "e1",
    to: CITY,
    at: NOW - 100_000_000,
    body: { title: "开幕夜", start: NOW - 86_400_000, end: NOW + 86_400_000, place: "广场", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: NOW - 99_000_000, body: { ok: true } });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~e1`, to: CITY, at: NOW - 50_000_000, body: { ok: true } });
  const api = driveArchive(device.model<ArchiveModel>("archive"));
  const read = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };
  const world = (): Archive => api.sources.archive.getSnapshot();
  return { device, api, read, world };
}

test("archiveUnit folds arc/file video records order-invariantly", () => {
  const unit = archiveUnit(CITY);
  const cid1 = Cid.parse(`bafyrei${"a".repeat(50)}ba`);
  const cid2 = Cid.parse(`bafyrei${"a".repeat(50)}ca`);
  const res = checkUnit(
    unit,
    [
      {
        cid: cid1,
        header: {
          $type: "record",
          v: 1,
          by: ADA,
          to: CITY,
          type: "arc/file",
          key: "v1",
          at: 1001,
          prev: [],
          body: cid1,
          pub: "",
          sig: new Uint8Array(),
        },
        body: {
          kind: "video",
          title: "开场花絮",
          file: { cid: "bafkreivid", type: "video/mp4", size: 12_500_000, name: "clip.mp4" },
          w: 1080,
          h: 1920,
          dur: 42_000,
          event: `${HOST}~e1`,
        },
      },
    ],
    [
      {
        cid: cid2,
        header: {
          $type: "record",
          v: 1,
          by: ADA,
          to: "did:zu:other",
          type: "arc/file",
          key: "v2",
          at: 1002,
          prev: [],
          body: cid2,
          pub: "",
          sig: new Uint8Array(),
        },
        body: {
          kind: "video",
          title: "别城视频",
          file: { cid: "bafkreiother", type: "video/mp4", size: 1024 },
        },
      },
    ],
  );
  expect(res.files).toHaveLength(1);
  expect(res.files[0]?.body).toMatchObject({ kind: "video", title: "开场花絮", dur: 42_000, w: 1080, h: 1920 });
});

test("an event accepts short videos offline (including signed-up guests), keeps poster + blob locally, and enforces 200 MB limit", async () => {
  vi.useRealTimers();
  const { device, api, read, world } = openDevice({ me: GUEST });
  await read();

  device.online(false);
  const id = await api.addItem(EVENT, {
    kind: "video",
    title: "现场快剪",
    bytes: MP4_HEAD,
    type: "video/mp4",
    name: "opening-clip.mp4",
    w: 1920,
    h: 1080,
    dur: 38_400,
    picture: { bytes: WEBP_COVER, type: "image/webp", w: 640, h: 360 },
  });

  expect(device.files.size).toBe(2);
  const block = world().blocks.get(id);
  expect(block).toMatchObject({
    kind: "video",
    title: "现场快剪",
    w: 1920,
    h: 1080,
    dur: 38_400,
    picType: "image/webp",
    pending: true,
  });
  expect(block?.pic).not.toBe("");
  expect(block?.files?.[0]).toMatchObject({
    type: "video/mp4",
    name: "opening-clip.mp4",
    size: MP4_HEAD.byteLength,
  });

  device.online(true);
  await device.settle();
  expect(world().blocks.get(id)?.pending).toBe(false);

  expect(ATTACH_MAX).toBe(200 * 1024 * 1024);
  const sampleMov = new Uint8Array(2 * 1024 * 1024);
  sampleMov.set(MOV_HEAD, 0);
  const maxId = await api.addItem(EVENT, {
    kind: "video",
    bytes: sampleMov,
    type: "video/quicktime",
    name: "camera-roll.mov",
    dur: 15_000,
  });
  expect(world().blocks.get(maxId)?.files?.[0]?.size).toBe(sampleMov.byteLength);

  const over200Mb = new Uint8Array(ATTACH_MAX + 1);
  over200Mb.set(WEBM_HEAD, 0);
  const over200Res = await api.commands.addItem.run({
    channel: EVENT,
    kind: "video",
    bytes: over200Mb,
    type: "video/webm",
    name: "too-large.webm",
  });
  expect(over200Res).toMatchObject({ ok: false, error: { code: "invalid", field: "bytes" } });
});

test("intake classifies MP4/MOV/WebM as video, enforces 200 MB cap, and rejects unsupported video containers", () => {
  let seq = 0;
  const newId = () => `i${seq++}`;
  const mp4 = new File([MP4_HEAD], "demo.mp4", { type: "video/mp4" });
  const mov = new File([MOV_HEAD], "iphone.MOV", { type: "" });
  const webm = new File([WEBM_HEAD], "clip.webm", { type: "video/webm" });
  const avi = new File([new Uint8Array([1, 2, 3, 4])], "legacy.avi", { type: "video/x-msvideo" });
  const huge = new File([MP4_HEAD], "huge.mp4", { type: "video/mp4" });
  Object.defineProperty(huge, "size", { value: ATTACH_MAX + 1 });

  const raw = addFiles([], [mp4, mov, webm, avi, huge], newId, (f) => `blob:${f.name}`);
  expect(raw.map((x) => [x.kind, x.title])).toEqual([
    ["video", "demo"],
    ["video", "iphone"],
    ["video", "clip"],
    ["video", "legacy"],
    ["video", "huge"],
  ]);
  expect(raw.map((x) => verdict(x, true))).toEqual(["", "", "", "format", "size"]);
  const first = raw[0];
  if (!first) throw new Error("missing first intake item");
  expect(verdict(first, false)).toBe("dest");

  const fitted = refit(raw, { files: true, have: [] });
  expect(tally(fitted)).toMatchObject({ video: 5, add: 3 });
  expect(groups(fitted).map((g) => [g.key, g.items.length])).toEqual([["video", 5]]);
});

test("readVideo validates MP4/MOV/WebM container headers, enforces 200 MB limit, and rejects corrupt files", async () => {
  const mp4 = new File([MP4_HEAD], "talk.mp4", { type: "video/mp4" });
  const mov = new File([MOV_HEAD], "clip.mov", { type: "video/quicktime" });
  const webm = new File([WEBM_HEAD], "rec.webm", { type: "video/webm" });
  expect(await readVideo(mp4)).toMatchObject({ type: "video/mp4", bytes: MP4_HEAD });
  expect(await readVideo(mov)).toMatchObject({ type: "video/quicktime", bytes: MOV_HEAD });
  expect(await readVideo(webm)).toMatchObject({ type: "video/webm", bytes: WEBM_HEAD });

  const bogus = new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], "fake.mp4", { type: "video/mp4" });
  await expect(readVideo(bogus)).rejects.toThrow("Can’t read this file.");

  const empty = new File([], "empty.mp4", { type: "video/mp4" });
  await expect(readVideo(empty)).rejects.toThrow("Can’t read this file.");

  const over = new File([MP4_HEAD], "over.mp4", { type: "video/mp4" });
  Object.defineProperty(over, "size", { value: ATTACH_MAX + 1 });
  await expect(readVideo(over)).rejects.toThrow("This file is over the 200 MB limit.");
});

test("readVideo extracts poster, duration, and dimensions for QuickTime MOV even when canPlayType rejects video/quicktime", async () => {
  vi.useRealTimers();
  const origCreate = document.createElement.bind(document);
  const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-mov");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(document, "createElement").mockImplementation(((tag: string, options?: ElementCreationOptions) => {
    if (tag === "video") {
      let currentTime = 0;
      let readyState = 0;
      const fakeVideo = {
        preload: "",
        muted: false,
        playsInline: false,
        duration: 4.2,
        videoWidth: 1080,
        videoHeight: 1920,
        onloadeddata: null as ((ev: Event) => void) | null,
        onloadedmetadata: null as ((ev: Event) => void) | null,
        onseeked: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        canPlayType: (mime: string) => (mime === "video/mp4" ? "maybe" : ""),
        removeAttribute: () => {},
        load: () => {},
        get readyState() {
          return readyState;
        },
        get currentTime() {
          return currentTime;
        },
        set currentTime(next: number) {
          currentTime = next;
          queueMicrotask(() => {
            readyState = 4;
            fakeVideo.onseeked?.(new Event("seeked"));
          });
        },
        set src(_url: string) {
          queueMicrotask(() => {
            readyState = 1;
            fakeVideo.onloadedmetadata?.(new Event("loadedmetadata"));
          });
        },
      };
      return fakeVideo as unknown as HTMLElement;
    }
    if (tag === "canvas") {
      const fakeCanvas = {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: () => {} }),
        toDataURL: () => "data:image/webp;base64,UklGRgQAAABXRUJQ",
      };
      return fakeCanvas as unknown as HTMLElement;
    }
    return origCreate(tag, options);
  }) as typeof document.createElement);

  const mov = new File([MOV_HEAD], "IMG_1133.MOV", { type: "video/quicktime" });
  const result = await readVideo(mov);
  expect(result).toMatchObject({
    type: "video/quicktime",
    w: 1080,
    h: 1920,
    dur: 4200,
    cover: { type: "image/webp", w: 360, h: 640 },
  });
  expect(result.cover?.bytes.byteLength).toBeGreaterThan(0);
  expect((createUrlSpy.mock.calls[0]?.[0] as Blob | undefined)?.type).toBe("video/mp4");
});

const TINY_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

test("archive.edit key=cover repairs coverless videos offline for authors and coordinators while rejecting strangers and private items", async () => {
  vi.useRealTimers();
  const { device, api, read, world } = openDevice({ me: ADA });
  await read();

  device.online(false);
  const pubId = await api.addItem(EVENT, {
    kind: "video",
    title: "无封面演讲片段",
    bytes: MOV_HEAD,
    type: "video/quicktime",
    name: "talk.mov",
  });
  expect(world().blocks.get(pubId)?.pic).toBe("");

  const first = world().blocks.get(pubId)?.at;
  device.tick(86_400_000);
  const ownCoverRes = await api.commands.edit.run({
    kind: "b",
    id: pubId,
    key: "cover",
    bytes: TINY_PNG,
  });
  expect(ownCoverRes).toMatchObject({ ok: true, data: { kind: "b", id: pubId, key: "cover" } });
  expect(world().blocks.get(pubId)).toMatchObject({
    picType: "image/png",
    w: 2,
    h: 1,
  });
  expect(world().blocks.get(pubId)?.pic).not.toBe("");
  expect(world().blocks.get(pubId)?.at).not.toBe(first);
  expect(world().blocks.get(pubId)?.addedAt).toBe(first);

  const clearRes = await api.commands.edit.run({
    kind: "b",
    id: pubId,
    key: "cover",
    clearCover: true,
  });
  expect(clearRes).toMatchObject({ ok: true });
  expect(world().blocks.get(pubId)?.addedAt).toBe(first);
  expect(world().blocks.get(pubId)?.pic).toBe("");

  const coord = openDevice({ me: COORD });
  const seededPubId = idOf(`${ADA}~seeded-pub`);
  const seededPrivId = idOf(`${ADA}~seeded-priv`);
  coord.device.seed(ADA, {
    type: "arc/file",
    key: "seeded-pub",
    to: CITY,
    at: NOW - 10_000,
    body: {
      kind: "video",
      title: "公开无封面视频",
      event: `${HOST}~e1`,
      file: { cid: "bafkreipubvid", type: "video/quicktime", size: 16_841_478, name: "IMG_1133.MOV" },
    },
  });
  coord.device.seed(ADA, {
    type: "arc/file",
    key: "seeded-priv",
    to: CITY,
    at: NOW - 10_000,
    body: {
      kind: "video",
      title: "私密无封面视频",
      private: true,
      event: `${HOST}~e1`,
      file: { cid: "bafkreiprivvid", type: "video/quicktime", size: 4_000_000, name: "draft.mov" },
    },
  });
  await coord.read();

  const coordPubRes = await coord.api.commands.edit.run({
    kind: "b",
    id: seededPubId,
    key: "cover",
    bytes: TINY_PNG,
  });
  expect(coordPubRes).toMatchObject({ ok: true, data: { kind: "b", id: seededPubId, key: "cover" } });
  expect(coord.world().blocks.get(seededPubId)).toMatchObject({
    picType: "image/png",
    w: 2,
    h: 1,
  });
  expect(coord.world().blocks.get(seededPubId)?.pic).not.toBe("");

  const coordPrivRes = await coord.api.commands.edit.run({
    kind: "b",
    id: seededPrivId,
    key: "cover",
    bytes: TINY_PNG,
  });
  expect(coordPrivRes).toMatchObject({ ok: false, error: { code: "forbidden" } });

  const guest = openDevice({ me: GUEST });
  guest.device.seed(ADA, {
    type: "arc/file",
    key: "seeded-pub",
    to: CITY,
    at: NOW - 10_000,
    body: {
      kind: "video",
      title: "公开无封面视频",
      event: `${HOST}~e1`,
      file: { cid: "bafkreipubvid", type: "video/quicktime", size: 16_841_478, name: "IMG_1133.MOV" },
    },
  });
  await guest.read();
  const guestRes = await guest.api.commands.edit.run({
    kind: "b",
    id: seededPubId,
    key: "cover",
    bytes: TINY_PNG,
  });
  expect(guestRes).toMatchObject({ ok: false, error: { code: "forbidden" } });

  guest.device.dispose();
  coord.device.dispose();
  device.dispose();
});

test("event materials thumb, channel wall, and video block page render poster without fetching video bytes until opened", async () => {
  const VIDEO_ID = "7".repeat(64);
  const base = screenArchiveOf({});
  const evChan = base.chans.get(data.EVENT);
  if (!evChan) throw new Error("missing event channel");
  const videoBlock: Block = {
    id: VIDEO_ID,
    ref: `${data.ADA}~vid1`,
    by: data.ADA,
    at: data.NOW - 10_000,
    kind: "video",
    title: "圆桌短视频",
    body: "精华片段",
    url: "",
    pic: "bafy-vid-cover",
    picType: "image/webp",
    desc: "",
    site: "",
    w: 1280,
    h: 720,
    ups: 0,
    done: false,
    take: "",
    dur: 42_000,
    files: [{ file: "bafy-vid-50mb", size: 48_000_000, type: "video/mp4", name: "clip.mp4" }],
    from: [],
    event: data.EVENT,
    in: [{ chan: data.EVENT, block: VIDEO_ID, by: data.ADA, at: data.NOW - 10_000, own: true }],
    state: "open",
    private: false,
    sharer: { by: data.ADA },
    pending: false,
    may: { see: true, talk: true, share: false, open: false, hide: false, drop: false, mine: false },
    inCity: true,
  };
  const nextEv = {
    ...evChan,
    list: [{ chan: data.EVENT, block: VIDEO_ID, by: data.ADA, at: data.NOW - 10_000, own: true }, ...evChan.list],
  };
  const custom: Archive = {
    ...base,
    chans: new Map([...base.chans, [data.EVENT, nextEv]]),
    blocks: new Map([...base.blocks, [VIDEO_ID, videoBlock]]),
  };

  expect(kindOf(videoBlock)).toBe("video");
  const cells = wallOf(custom, nextEv);
  expect(shownOf(cells, "video").map((c) => c.b.id)).toEqual([VIDEO_ID]);

  const requestedCids: string[] = [];
  const trackFile = (cid: string): string | undefined => {
    if (cid) requestedCids.push(cid);
    return cid ? `blob:${cid}` : undefined;
  };
  const over = { useArchive: hookOf(cell(custom)), useFile: trackFile };

  const matBox = await materials(data.EVENTS[0]?.ref ?? "", {}, undefined, [], over);
  expect(matBox.querySelector(".arc-peek img")).not.toBeNull();
  expect(requestedCids).toContain("bafy-vid-cover");
  expect(requestedCids).not.toContain("bafy-vid-50mb");
  await unmount();

  requestedCids.length = 0;
  const wallBox = await page(`c/${data.EVENT}`, {}, undefined, [], over);
  expect(wallBox.querySelector(`.ar-wc.k-video[data-block="${VIDEO_ID}"]`)).not.toBeNull();
  expect(requestedCids).toContain("bafy-vid-cover");
  expect(requestedCids).not.toContain("bafy-vid-50mb");

  const lookButtons = [...wallBox.querySelectorAll<HTMLButtonElement>(".ar-look button")];
  const videoIdx = lookButtons.findIndex((b) => b.textContent?.includes("视频"));
  expect(videoIdx).toBeGreaterThanOrEqual(0);
  await act(async () => click(wallBox, `.ar-look button:nth-child(${videoIdx + 1})`));
  expect([...wallBox.querySelectorAll(".ar-wall > .ar-wc")].map((x) => x.getAttribute("data-block"))).toEqual([VIDEO_ID]);
  await unmount();

  requestedCids.length = 0;
  const blockBox = await page(`c/${data.EVENT}/b/${VIDEO_ID}`, {}, undefined, [], over);
  const videoEl = blockBox.querySelector("video");
  expect(videoEl).not.toBeNull();
  expect(videoEl?.getAttribute("src")).toBe("blob:bafy-vid-50mb");
  expect(videoEl?.getAttribute("poster")).toBe("blob:bafy-vid-cover");
  expect(blockBox.querySelector(".ar-fmeta")?.textContent).toContain("MP4");
  expect(blockBox.querySelector(".ar-fmeta")?.textContent).toContain("0:42");
  expect(requestedCids).toContain("bafy-vid-50mb");
});
