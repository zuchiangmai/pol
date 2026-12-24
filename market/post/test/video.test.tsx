import { drivePost } from "./cmd-driver.ts";
// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { applyLanguages, appWords, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { blobRef, type ValueMap } from "@pol/zu";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PostPage } from "../src/client/page.tsx";
import { readPostVideo } from "../src/client/video.ts";
import * as postApp from "../src/index.ts";
import { postMaterialsUnit } from "../src/materials.ts";
import type { PostDraft, PostModel, PostSnapshot } from "../src/model.ts";
import { validateDraftVideo } from "../src/video.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COORD = "did:zu:coord";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const NOW = Date.UTC(2026, 10, 26, 8, 0, 0);

function mp4Bytes(size = 64): Uint8Array {
  const out = new Uint8Array(Math.max(16, size));
  out[3] = 0x10;
  out[4] = 0x66;
  out[5] = 0x74;
  out[6] = 0x79;
  out[7] = 0x70;
  out[8] = 0x6d;
  out[9] = 0x70;
  out[10] = 0x34;
  out[11] = 0x32;
  return out;
}

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
});

afterEach(() => {
  document.body.replaceChildren();
});

test("postMaterialsUnit folds public and private Archive video items with video CID, poster cover, duration, dimensions, and sharer override", async () => {
  const device = start(postApp, { me: ADA, residents: [HOST, COORD, ADA, BOB], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: NOW - 100_000,
    body: { title: "创作者工坊", start: NOW - 50_000, end: NOW + 50_000, place: "主楼", about: "", tags: ["Video"] },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~ev1`, to: CITY, at: NOW - 90_000, body: { ok: true } });

  const vidCid = blobRef(mp4Bytes(128), "video/mp4").ref.toString();
  const coverCid = blobRef(JPEG_BYTES, "image/jpeg").ref.toString();

  device.seed(BOB, {
    type: "arc/file",
    key: "vid-pub",
    to: CITY,
    at: NOW - 20_000,
    body: {
      kind: "video",
      title: "开场花絮",
      about: "主舞台 30 秒高光镜头",
      event: `${HOST}~ev1`,
      file: { cid: vidCid, type: "video/mp4", size: 4_200_000, name: "opening.mp4" },
      w: 1080,
      h: 1920,
      dur: 32_000,
      cover: { cid: coverCid, type: "image/jpeg", size: JPEG_BYTES.byteLength, w: 540, h: 960 },
      sharer: { who: "摄影师林夏" },
    },
  });

  device.seed(ADA, {
    type: "arc/file",
    key: "vid-priv",
    to: CITY,
    at: NOW - 10_000,
    body: {
      kind: "video",
      title: "私人排练片段",
      file: { cid: vidCid, type: "video/quicktime", size: 2_100_000, name: "rehearsal.mov" },
      w: 1920,
      h: 1080,
      dur: 15_000,
      private: true,
    },
  });

  await device.settle();
  const all = await device.ctx.store.query({ to: CITY });
  const unit = postMaterialsUnit(CITY);
  let state = unit.init();
  for (const r of all) state = unit.apply(state, r);
  const resolved = unit.view(state).resolve(device.ctx.city.now());

  const pubVid = resolved.archiveMaterials.find((m) => m.ref === `${BOB}~vid-pub`);
  expect(pubVid).toMatchObject({
    kind: "video",
    title: "开场花絮",
    cid: vidCid,
    mime: "video/mp4",
    posterCid: coverCid,
    posterMime: "image/jpeg",
    width: 1080,
    height: 1920,
    durationMs: 32_000,
    size: 4_200_000,
    authorNameOverride: "摄影师林夏",
  });

  const privVid = resolved.ownPrivateMaterials.find((m) => m.ref === `${ADA}~vid-priv`);
  expect(privVid).toMatchObject({
    kind: "video",
    title: "私人排练片段",
    cid: vidCid,
    mime: "video/quicktime",
    width: 1920,
    height: 1080,
    durationMs: 15_000,
  });
});

test("validateDraftVideo checks unsupported platforms, duration, size, container format, aspect ratio, and mixed attachments", () => {
  const baseDraft = (
    media: PostDraft["segments"][number]["media"],
    platforms: readonly ("x" | "ins" | "fb" | "bsky" | "farcaster")[],
  ): PostDraft => ({
    id: "d-vid",
    segments: [{ id: "s1", text: "Video check", media }],
    targets: platforms.map((platform) => ({ platform, owner: "me", account: `acc-${platform}` })),
    channel: "zuzalu",
    insDark: false,
    insTheme: "paper",
    insCover: true,
    insFrame: "matte",
    xNumbered: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: NOW,
  });

  expect(
    validateDraftVideo(
      baseDraft([{ cid: "c1", mime: "video/mp4", durationMs: 30_000, width: 1080, height: 1920, size: 8_000_000 }], ["x", "ins", "fb"]),
    ),
  ).toEqual([]);

  const unsupported = validateDraftVideo(
    baseDraft([{ cid: "c1", mime: "video/mp4", durationMs: 20_000, width: 1080, height: 1920 }], ["bsky", "farcaster"]),
  );
  expect(unsupported.map((e) => e.platform)).toEqual(["bsky", "farcaster"]);
  expect(unsupported[0]?.message).toContain("Bluesky");

  const overX = validateDraftVideo(
    baseDraft([{ cid: "c1", mime: "video/mp4", durationMs: 185_000, width: 1080, height: 1920 }], ["x", "ins"]),
  );
  expect(overX.map((e) => e.platform)).toEqual(["x"]);
  expect(overX[0]?.message).toContain("140");

  const shortIns = validateDraftVideo(baseDraft([{ cid: "c1", mime: "video/mp4", durationMs: 1_500, width: 1080, height: 1920 }], ["ins"]));
  expect(shortIns[0]?.platform).toBe("ins");
  expect(shortIns[0]?.message).toContain("3");

  const badWebm = validateDraftVideo(baseDraft([{ cid: "c1", mime: "video/webm", durationMs: 10_000 }], ["fb"]));
  expect(badWebm[0]?.platform).toBe("fb");
  expect(badWebm[0]?.message).toMatch(/MP4|MOV/);

  const badRatio = validateDraftVideo(baseDraft([{ cid: "c1", mime: "video/mp4", durationMs: 15_000, width: 4000, height: 800 }], ["ins"]));
  expect(badRatio[0]?.platform).toBe("ins");

  const mixed = validateDraftVideo(
    baseDraft(
      [
        { cid: "c1", mime: "video/mp4", durationMs: 15_000 },
        { cid: "c2", mime: "image/jpeg" },
      ],
      ["x"],
    ),
  );
  expect(mixed[0]?.platform).toBe("x");
});

test("offline video draft saves locally, reports offline on publish without data loss, blocks invalid targets, and publishes to X/IG/FB with post/note receipts when online", async () => {
  const uploadedBlobs: { platform: string; mime: string; size: number }[] = [];
  const publishedPayloads: { platform: string; input: ValueMap }[] = [];

  const makeFakeSocial =
    (platform: string) =>
    async (call: string, input: ValueMap): Promise<ValueMap> => {
      if (call === "state") {
        return {
          on: true,
          broken: false,
          authKind: "oauth",
          queued: 0,
          account: { id: `id-${platform}`, handle: `ada_${platform}`, name: `Ada ${platform}` },
          accounts: [{ id: `id-${platform}`, handle: `ada_${platform}`, name: `Ada ${platform}`, owner: "me", broken: false }],
        };
      }
      if (call === "upload") {
        const bytes = input.bytes as Uint8Array;
        uploadedBlobs.push({ platform, mime: String(input.mime), size: bytes.byteLength });
        return { cid: blobRef(bytes, String(input.mime)).ref.toString(), size: bytes.byteLength };
      }
      if (call === "publish") {
        publishedPayloads.push({ platform, input });
        return { items: [{ id: `pub-${platform}`, url: `https://${platform}.example/v/1` }] };
      }
      return {};
    };

  const device = start(postApp, {
    me: ADA,
    residents: [ADA, BOB],
    now: NOW,
    services: {
      x: makeFakeSocial("x"),
      ins: makeFakeSocial("ins"),
      fb: makeFakeSocial("fb"),
      bsky: makeFakeSocial("bsky"),
    },
  });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  device.online(false);

  const clip = mp4Bytes(2048);
  const poster = await model.uploadMedia(JPEG_BYTES, "image/jpeg", "cover");
  const vidAtt = await model.uploadMedia(clip, "video/mp4", "opening.mp4", {
    origin: "local",
    posterCid: poster.cid,
    posterMime: poster.mime,
    durationMs: 25_000,
    width: 1080,
    height: 1920,
    size: clip.byteLength,
  });

  const draftId = await model.createDraft("清迈创作者之夜现场短视频 #Zuzalu");
  const cur = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId);
  if (!cur) throw new Error("missing draft");

  await model.saveDraft({
    ...cur,
    segments: [{ id: cur.segments[0]?.id ?? "s1", text: cur.segments[0]?.text ?? "", media: [vidAtt] }],
    targets: [
      { platform: "x", owner: "me", account: "id-x" },
      { platform: "bsky", owner: "me", account: "id-bsky" },
    ],
  });

  await expect(model.publishDraft({ draftId })).rejects.toThrow(/Bluesky/);

  const validDraft: PostDraft = {
    ...cur,
    segments: [{ id: cur.segments[0]?.id ?? "s1", text: "清迈创作者之夜现场短视频 #Zuzalu", media: [vidAtt] }],
    targets: [
      { platform: "x", owner: "me", account: "id-x" },
      { platform: "ins", owner: "me", account: "id-ins" },
      { platform: "fb", owner: "me", account: "id-fb" },
    ],
  };
  await model.saveDraft(validDraft);

  const offlineAttempt = await model.publishDraft({ draftId });
  expect(offlineAttempt.sentCount).toBe(0);
  expect(offlineAttempt.results.every((r) => r.error === "offline")).toBe(true);
  const keptOffline = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId);
  expect(keptOffline?.segments[0]?.media[0]).toMatchObject({
    cid: vidAtt.cid,
    mime: "video/mp4",
    posterCid: poster.cid,
    durationMs: 25_000,
  });

  device.online(true);
  const onlineAttempt = await model.publishDraft({ draftId });
  expect(onlineAttempt.sentCount).toBe(3);
  expect(onlineAttempt.errors).toEqual([]);
  expect(uploadedBlobs.map((u) => u.platform)).toEqual(["x", "ins", "fb"]);
  expect(publishedPayloads.map((p) => p.platform)).toEqual(["x", "ins", "fb"]);

  await device.settle();
  const posted = model.sources.studio.getSnapshot().posted;
  expect(posted).toHaveLength(1);
  expect(posted[0]?.receipts.map((r) => r.platform)).toEqual(["x", "ins", "fb"]);
  expect(posted[0]?.media[0]).toMatchObject({ cid: vidAtt.cid, mime: "video/mp4", durationMs: 25_000, posterCid: poster.cid });
});

test("PostPage renders Archive video filter, video duration & poster in draft and platform previews, and unsupported platform badge", async () => {
  let savedDraft: PostDraft | undefined;
  const snap: PostSnapshot = {
    now: NOW,
    zoneMinutes: 0,
    me: ADA,
    aiAvailable: false,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "ada_x",
        queued: 0,
        accounts: [{ platform: "x", id: "id-x", handle: "ada_x", name: "Ada", owner: "me", broken: false }],
      },
      {
        platform: "ins",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "ada_ig",
        queued: 0,
        accounts: [{ platform: "ins", id: "id-ins", handle: "ada_ig", name: "Ada", owner: "me", broken: false }],
      },
      {
        platform: "bsky",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "password",
        handle: "ada.bsky.social",
        queued: 0,
        accounts: [{ platform: "bsky", id: "id-bsky", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
      },
      { platform: "fb", available: true, known: true, connected: false, broken: false, authKind: "oauth", queued: 0, accounts: [] },
      { platform: "farcaster", available: true, known: true, connected: false, broken: false, authKind: "signer", queued: 0, accounts: [] },
    ],
    slotTimes: ["12:00"],
    drafts: [
      {
        id: "d1",
        segments: [
          {
            id: "s1",
            text: "短视频预览测试",
            media: [
              {
                cid: "bafy-vid",
                mime: "video/mp4",
                posterCid: "bafy-poster",
                posterMime: "image/jpeg",
                durationMs: 42_000,
                width: 1080,
                height: 1920,
                origin: "archive",
              },
            ],
          },
        ],
        targets: [
          { platform: "x", owner: "me", account: "id-x" },
          { platform: "ins", owner: "me", account: "id-ins" },
          { platform: "bsky", owner: "me", account: "id-bsky" },
        ],
        channel: "zuzalu",
        insDark: false,
        insTheme: "paper",
        insCover: true,
        insFrame: "matte",
        xNumbered: false,
        caption: "",
        tag: "",
        pinned: false,
        updatedAt: NOW,
      },
    ],
    posted: [],
    replies: [],
    loadingReplies: false,
    archiveMaterials: [
      {
        id: "arc:bob~v1",
        ref: "bob~v1",
        source: "archive",
        kind: "video",
        workKind: "video",
        title: "篝火晚会短视频",
        excerpt: "30 秒高光",
        cid: "bafy-vid-2",
        mime: "video/mp4",
        posterCid: "bafy-poster-2",
        posterMime: "image/jpeg",
        durationMs: 30_000,
        width: 1080,
        height: 1920,
        authorDid: BOB,
        authorNameOverride: "林夏",
        tags: [],
        at: NOW - 10_000,
      },
    ],
  };

  const studioCell = cell(snap);
  const kit = standardKit({
    useApps: hookOf([{ id: "p", name: "post", title: "发布", publisher: "pol", enabled: true }]),
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
    useName: ((did: string) => (did === BOB ? "Bob" : "Ada")) as ReturnType<typeof standardKit>["useName"],
    renderFactorySlot: (_n, _p, opts) => opts?.fallback ?? null,
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(PostPage, {
        ...kit,
        useStudio: hookOf(studioCell),
        useArticlePreviews: hookOf(new Map()),
        useNames: hookOf(cell({ of: (d: string) => (d === BOB ? "Bob" : "Ada") })),
        useSignIn: hookOf(cell(null)),
        clearSignIn: () => {},
        createDraft: async () => "d2",
        saveDraft: async (d) => {
          savedDraft = d;
        },
        duplicateDraft: async () => "d3",
        deleteDraft: async () => {},
        togglePinDraft: async () => {},
        setSlotTimes: async () => {},
        attachFile: async () => ({ cid: "c", mime: "video/mp4" }),
        saveCroppedMedia: async () => ({ cid: "c", mime: "image/jpeg" }),
        makeWaveCard: async () => ({ cid: "c", mime: "image/jpeg" }),
        publishNow: async () => ({ sentCount: 1, errors: [], results: [] }),
        scheduleAt: async () => ({ sentCount: 1, errors: [] }),
        unscheduleDraft: async () => {},
        takeDownNote: async () => {},
        refreshConnections: async () => {},
        startPlatformAuth: async () => ({ kind: "oauth" }),
        connectPlatform: async () => {},
        disconnectPlatform: async () => {},
        setAccountGrant: async () => {},
        revokeAccountGrant: async () => {},
        openExternal: () => {},
        tSocial: domain("pol-services"),
        refreshReplies: async () => {},
        sendReply: async () => {},
        markRepliesSeen: async () => {},
        polishSegment: async (tx) => tx,
        copyLink: async () => true,
        loadTapeQuotes: async () => [],
        updateMaterialPrefs: async () => {},
        createDraftFromRefs: async () => "d4",
        createEventDraft: async () => "d5",
        backTo: (fb) => fb,
        splitTextToSegments: async (_, tx) => [tx],
        usePanelInfo: hookOf({
          activePanelId: "post",
          app: "post",
          rest: "",
          missing: null,
          path: "/post",
          search: "?draft=d1",
          hash: "",
          from: undefined,
          move: 0,
          moved: false,
          y: 0,
        }),
        sub: "",
        t: appWords("post"),
      }),
    );
  });

  expect(container.textContent).toContain("0:42");
  expect(container.textContent).toContain("Bluesky");
  expect(container.textContent).toContain("暂不支持原生短视频直发");

  await act(async () => container.querySelector<HTMLButtonElement>('.ps-ed-corner-dock button[aria-label="素材库"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>(".ps-inline-tray-nav .ps-tray-more")!.click());
  const videoOpt = [...document.querySelectorAll<HTMLButtonElement>(".ps-insert-options button")].find(
    (b) => b.textContent === "视频" || b.textContent === "Videos",
  );
  expect(videoOpt).toBeDefined();
  await act(async () => videoOpt?.click());
  expect(container.textContent).toContain("篝火晚会短视频");
  expect(savedDraft).toBeUndefined();

  await act(async () => root.unmount());
});

test("readPostVideo extracts poster, duration, and dimensions for QuickTime MOV when canPlayType only reports video/mp4", async () => {
  const origCreate = document.createElement.bind(document);
  try {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-post-mov");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(document, "createElement").mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      if (tag === "video") {
        let currentTime = 0;
        let readyState = 0;
        const fakeVideo = {
          preload: "",
          muted: false,
          playsInline: false,
          duration: 3.5,
          videoWidth: 720,
          videoHeight: 1280,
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
          toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob([JPEG_BYTES], { type: "image/jpeg" })),
        };
        return fakeCanvas as unknown as HTMLElement;
      }
      return origCreate(tag, options);
    }) as typeof document.createElement);

    const mov = new File([new Uint8Array(mp4Bytes(64))], "IMG_1133.MOV", { type: "video/quicktime" });
    const result = await readPostVideo(mov);
    expect(result).toMatchObject({
      mime: "video/quicktime",
      width: 720,
      height: 1280,
      durationMs: 3500,
      poster: { mime: "image/jpeg" },
    });
    expect(result.poster?.bytes.byteLength).toBe(JPEG_BYTES.byteLength);
  } finally {
    vi.restoreAllMocks();
  }
});
