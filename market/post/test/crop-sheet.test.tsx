// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { exportCroppedImage } from "../src/client/crop-canvas.ts";
import { createInitialCropState } from "../src/client/crop-math.ts";
import { CropSheet } from "../src/client/crop-sheet.tsx";
import type { PostDraft, PostSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PostPage } = await import("../src/client/page.tsx");

const NOW = Date.UTC(2026, 10, 25, 8, 0, 0);
const ORIG_CID = "bafkreioriginalarchivephoto01";
const CROP_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22, 0xff, 0xd9]);

function makeSnapshot(): PostSnapshot {
  return {
    now: NOW,
    zoneMinutes: 0,
    me: "did:zu:kant",
    aiAvailable: false,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "kant_zu",
        queued: 0,
        accounts: [{ platform: "x", id: "x-1", handle: "kant_zu", name: "Kant", owner: "me", broken: false }],
      },
      {
        platform: "ins",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "kant.studio",
        queued: 0,
        accounts: [{ platform: "ins", id: "ins-1", handle: "kant.studio", name: "Kant", owner: "me", broken: false }],
      },
      {
        platform: "fb",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "zuchiangmai",
        name: "Zu Chiang Mai",
        queued: 0,
        accounts: [{ platform: "fb", id: "fb-1", handle: "zuchiangmai", name: "Zu Chiang Mai", owner: "me", broken: false }],
      },
      { platform: "bsky", available: true, known: true, connected: false, broken: false, authKind: "password", queued: 0, accounts: [] },
      { platform: "farcaster", available: true, known: true, connected: false, broken: false, authKind: "signer", queued: 0, accounts: [] },
    ],
    slotTimes: ["12:00", "17:00"],
    drafts: [
      {
        id: "draft-crop",
        segments: [
          {
            id: "s1",
            text: "Opening night gallery",
            media: [
              {
                cid: ORIG_CID,
                mime: "image/jpeg",
                alt: "Night stage",
                origin: "archive",
                fromRef: "did:zu:bob~p1",
              },
            ],
          },
        ],
        targets: [
          { platform: "x", owner: "me", account: "x-1" },
          { platform: "ins", owner: "me", account: "ins-1" },
          { platform: "fb", owner: "me", account: "fb-1" },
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
        id: "did:zu:bob~p2",
        ref: "did:zu:bob~p2",
        source: "archive",
        kind: "image",
        workKind: "photo",
        title: "Garden Lantern",
        excerpt: "Warm evening photo",
        cid: "bafkreilantern02",
        mime: "image/jpeg",
        tags: [],
        eventRef: "did:zu:host~ev1",
        at: NOW - 5_000,
      },
    ],
    privateMaterials: [],
  };
}

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function fireImageLoad(img: HTMLImageElement, width = 1600, height = 900): void {
  Object.defineProperty(img, "complete", { value: true, configurable: true });
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  img.dispatchEvent(new Event("load"));
}

test("exportCroppedImage supports OffscreenCanvas, HTMLCanvasElement fallback, WebP output, and enforces 5 MB upload cap", async () => {
  const ops: string[] = [];
  const fakeCtx = {
    fillStyle: "",
    fillRect: () => ops.push("fillRect"),
    clearRect: () => ops.push("clearRect"),
    save: () => ops.push("save"),
    scale: () => ops.push("scale"),
    translate: () => ops.push("translate"),
    rotate: () => ops.push("rotate"),
    drawImage: () => ops.push("drawImage"),
    restore: () => ops.push("restore"),
  };

  class MockOffscreenCanvas {
    width: number;
    height: number;
    constructor(w: number, h: number) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return fakeCtx;
    }
    async convertToBlob(opts: { type: string; quality: number }) {
      ops.push(`blob:${opts.type}:${opts.quality}`);
      return new Blob([CROP_BYTES], { type: opts.type });
    }
  }

  const origOffscreen = globalThis.OffscreenCanvas;
  Object.defineProperty(globalThis, "OffscreenCanvas", { value: MockOffscreenCanvas, configurable: true, writable: true });

  const img = document.createElement("img");
  Object.defineProperty(img, "complete", { value: true, configurable: true });
  Object.defineProperty(img, "naturalWidth", { value: 2400, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: 1600, configurable: true });

  const state = createInitialCropState(2400, 1600, "4:5");
  const webpResult = await exportCroppedImage(img, state, { format: "image/webp" });
  expect(webpResult.mime).toBe("image/webp");
  expect(webpResult.width).toBe(1280);
  expect(webpResult.height).toBe(1600);
  expect(webpResult.bytes).toEqual(CROP_BYTES);
  expect(ops).toContain("clearRect");
  expect(ops).toContain("blob:image/webp:0.92");

  Object.defineProperty(globalThis, "OffscreenCanvas", { value: undefined, configurable: true, writable: true });
  const createElSpy = vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    const el = Document.prototype.createElement.call(document, tag);
    if (tag === "canvas") {
      Object.defineProperty(el, "getContext", { value: () => fakeCtx, configurable: true });
      Object.defineProperty(el, "toBlob", {
        value: (cb: (b: Blob | null) => void, type?: string) => cb(new Blob([CROP_BYTES], { type: type ?? "image/jpeg" })),
        configurable: true,
      });
    }
    return el;
  }) as typeof document.createElement);

  const jpegResult = await exportCroppedImage(img, state);
  expect(jpegResult.mime).toBe("image/jpeg");
  expect(jpegResult.bytes).toEqual(CROP_BYTES);
  expect(ops).toContain("fillRect");
  createElSpy.mockRestore();

  const huge = new Uint8Array(5 * 1024 * 1024 + 10);
  class HugeOffscreenCanvas extends MockOffscreenCanvas {
    override async convertToBlob(opts: { type: string; quality: number }) {
      return new Blob([huge], { type: opts.type });
    }
  }
  Object.defineProperty(globalThis, "OffscreenCanvas", { value: HugeOffscreenCanvas, configurable: true, writable: true });
  await expect(exportCroppedImage(img, state)).rejects.toThrow("Each image must be 5 MB or smaller.");

  Object.defineProperty(globalThis, "OffscreenCanvas", { value: origOffscreen, configurable: true, writable: true });
});

test("CropSheet renders presets, supports zoom/rotate/pan/free-handles, and exports in Chinese and English", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const t = domain("post");
  const applied: { scope: string; platform: string; mime: string }[] = [];
  const restored: { scope: string; platform: string }[] = [];

  await act(async () =>
    root.render(
      <CropSheet
        request={{
          id: "test-1",
          sourceCid: ORIG_CID,
          sourceMime: "image/jpeg",
          currentCid: ORIG_CID,
          currentMime: "image/jpeg",
          alt: "Night stage",
          initialPlatform: "ins",
          fallbackPlatform: "x",
          hasGlobalCrop: false,
          hasPlatformCrop: (p) => p === "ins",
        }}
        useFile={(cid) => (cid ? `blob:${cid}` : undefined)}
        onClose={() => {}}
        onApply={async (res) => {
          applied.push({ scope: res.scope, platform: res.platform, mime: res.mime });
        }}
        onRestore={async (scope, platform) => {
          restored.push({ scope, platform });
        }}
        exportImage={async (_, st) => ({
          bytes: CROP_BYTES,
          mime: "image/jpeg",
          width: Math.round(st.naturalW / st.zoom),
          height: Math.round(st.naturalH / st.zoom),
        })}
        t={(s, v) => t(s, v)}
      />,
    ),
  );

  const img = document.body.querySelector(".ps-crop-img") as HTMLImageElement;
  expect(img).not.toBeNull();
  await act(async () => fireImageLoad(img, 1600, 900));

  const presets = [...document.body.querySelectorAll(".ps-crop-preset")].map((b) => b.textContent);
  expect(presets).toEqual(["自由比例", "1:1 通用", "4:5 IG", "16:9 X", "1.91:1 FB", "9:16 竖屏"]);
  expect(document.body.querySelector('.ps-crop-preset[aria-selected="true"]')?.textContent).toBe("4:5 IG");
  expect(document.body.querySelector('.ps-crop-scope-btn[aria-selected="true"]')?.textContent).toBe("仅替换 Instagram 预览");

  const zoomInput = document.body.querySelector('.ps-crop-zoom input[type="range"]') as HTMLInputElement;
  await act(async () => {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    desc?.set?.call(zoomInput, "2");
    zoomInput.dispatchEvent(new Event("input", { bubbles: true }));
    zoomInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.body.querySelector(".ps-crop-zoom-val")?.textContent).toBe("200%");

  const rotateBtn = [...document.body.querySelectorAll(".ps-crop-tool-btn")].find((b) =>
    b.textContent?.includes("旋转 90°"),
  ) as HTMLButtonElement;
  await act(async () => rotateBtn.click());
  expect(img.style.transform).toBe("rotate(90deg)");

  const freeBtn = [...document.body.querySelectorAll(".ps-crop-preset")].find((b) => b.textContent === "自由比例") as HTMLButtonElement;
  await act(async () => freeBtn.click());
  expect(document.body.querySelectorAll(".ps-crop-handle")).toHaveLength(8);

  const stage = document.body.querySelector(".ps-crop-stage") as HTMLElement;
  await act(async () => {
    stage.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, clientX: 120, clientY: 120 }));
    stage.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 140, clientY: 130 }));
    stage.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 140, clientY: 130 }));
  });

  const handleSe = document.body.querySelector(".ps-crop-handle.h-se") as HTMLButtonElement;
  await act(async () => {
    handleSe.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 2, clientX: 220, clientY: 220 }));
    handleSe.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 2, clientX: 190, clientY: 200 }));
    handleSe.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 2, clientX: 190, clientY: 200 }));
  });

  const confirmBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "确认裁切") as HTMLButtonElement;
  await act(async () => confirmBtn.click());
  expect(applied).toEqual([{ scope: "platform", platform: "ins", mime: "image/jpeg" }]);

  const restoreBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "还原原图") as HTMLButtonElement;
  await act(async () => restoreBtn.click());
  expect(restored).toEqual([{ scope: "platform", platform: "ins" }]);

  await applyLanguages(["en"]);
  await act(async () =>
    root.render(
      <CropSheet
        request={{
          id: "test-en",
          sourceCid: ORIG_CID,
          sourceMime: "image/jpeg",
          currentCid: ORIG_CID,
          currentMime: "image/jpeg",
          fallbackPlatform: "x",
          hasGlobalCrop: false,
          hasPlatformCrop: () => false,
        }}
        useFile={(cid) => (cid ? `blob:${cid}` : undefined)}
        onClose={() => {}}
        onApply={async () => {}}
        onRestore={async () => {}}
        t={(s, v) => t(s, v)}
      />,
    ),
  );
  expect(document.body.textContent).toContain("Crop image");
  expect(document.body.textContent).toContain("Apply to all platforms");
  expect(document.body.textContent).toContain("1:1 Square");
  act(() => root.unmount());
});

test("PostPage exposes crop entries on media thumbs, Material Studio cards, and X/Instagram/Facebook previews with non-destructive draft updates", async () => {
  const studioCell = cell(makeSnapshot());
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const t = domain("post");
  const tSocial = domain("pol-services");
  const toasts: string[] = [];
  let seq = 0;

  const origCanvasCtx = HTMLCanvasElement.prototype.getContext;
  const origCanvasToBlob = HTMLCanvasElement.prototype.toBlob;
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      fillStyle: "",
      fillRect: () => {},
      clearRect: () => {},
      save: () => {},
      scale: () => {},
      translate: () => {},
      rotate: () => {},
      drawImage: () => {},
      restore: () => {},
    }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value: (cb: (b: Blob | null) => void, mime?: string) => cb(new Blob([CROP_BYTES], { type: mime ?? "image/jpeg" })),
  });
  const origOffscreen = globalThis.OffscreenCanvas;
  Object.defineProperty(globalThis, "OffscreenCanvas", { value: undefined, configurable: true, writable: true });

  try {
    await act(async () =>
      root.render(
        <PostPage
          {...standardKit({
            toast: (msg) => toasts.push(msg),
            useApps: hookOf([{ id: "p", name: "post", title: "发布", publisher: "pol", enabled: true }]),
            useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
            useFile: (cid) => (cid ? `blob:${cid}` : undefined),
          })}
          usePanelInfo={hookOf({
            activePanelId: "post",
            app: "post",
            rest: "",
            missing: null,
            path: "/post",
            search: "?draft=draft-crop",
            hash: "",
            from: undefined,
            move: 0,
            moved: false,
            y: 0,
          })}
          sub=""
          useStudio={hookOf(studioCell)}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (d: string) => d.slice(-4) }))}
          useSignIn={hookOf(cell(null))}
          clearSignIn={() => {}}
          createDraft={async () => "draft-new"}
          saveDraft={async (next: PostDraft) => {
            const cur = studioCell.getSnapshot();
            studioCell.set({
              ...cur,
              drafts: cur.drafts.map((d) => (d.id === next.id ? next : d)),
            });
          }}
          duplicateDraft={async () => "draft-copy"}
          deleteDraft={async () => {}}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "bafy-local", mime: "image/jpeg", origin: "local" })}
          saveCroppedMedia={async (_bytes, mime, alt, opts) => {
            seq += 1;
            return {
              cid: `bafkreicrop00${seq}`,
              mime,
              ...(alt ? { alt } : {}),
              ...(opts?.origin ? { origin: opts.origin } : {}),
              ...(opts?.fromRef ? { fromRef: opts.fromRef } : {}),
            };
          }}
          makeWaveCard={async () => ({ cid: "bafy-wave", mime: "image/jpeg" })}
          publishNow={async () => ({ sentCount: 1, errors: [], results: [] })}
          scheduleAt={async () => ({ sentCount: 1, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          tSocial={(s, v) => tSocial(s, v)}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (text) => text}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createDraftFromRefs={async () => "draft-crop"}
          createEventDraft={async () => "draft-event"}
          backTo={(fallback) => fallback}
          splitTextToSegments={async (_, text) => [text]}
          t={(s, v) => t(s, v)}
        />,
      ),
    );

    expect(box.querySelector(".ps-media-crop")?.getAttribute("aria-label")).toBe("裁切");

    await act(async () => box.querySelector<HTMLButtonElement>('.ps-ed-corner-dock button[aria-label="预览"]')!.click());

    const igTab = [...box.querySelectorAll(".ps-comp-tab")].find((b) => b.textContent === "Instagram") as HTMLButtonElement;
    await act(async () => igTab.click());

    const insCropBtn = box.querySelector(".ps-ig-photo .ps-preview-crop-btn") as HTMLButtonElement;
    expect(insCropBtn.textContent).toBe("裁切");
    await act(async () => insCropBtn.click());

    const cropImg = document.body.querySelector(".ps-crop-img") as HTMLImageElement;
    await act(async () => fireImageLoad(cropImg, 1600, 900));
    expect(document.body.querySelector('.ps-crop-preset[aria-selected="true"]')?.textContent).toBe("4:5 IG");

    const confirmBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "确认裁切") as HTMLButtonElement;
    await act(async () => confirmBtn.click());

    const afterInsCrop = studioCell.getSnapshot().drafts[0]?.segments[0]?.media[0];
    expect(afterInsCrop?.cid).toBe(ORIG_CID);
    expect(afterInsCrop?.variants?.ins?.cid).toBe("bafkreicrop001");
    expect((box.querySelector(".ps-ig-photo img") as HTMLImageElement).getAttribute("src")).toBe("blob:bafkreicrop001");
    expect(box.querySelector(".ps-media-variants")?.textContent).toBe("已分平台");
    expect(toasts).toContain("已裁切并替换 Instagram 预览");

    const xTab = [...box.querySelectorAll(".ps-comp-tab")].find((b) => b.textContent === "X") as HTMLButtonElement;
    await act(async () => xTab.click());
    expect((box.querySelector(".ps-x-grid-cell img") as HTMLImageElement).getAttribute("src")).toBe(`blob:${ORIG_CID}`);
    await act(async () => (box.querySelector(".ps-x-grid-cell .ps-preview-crop-btn") as HTMLButtonElement).click());
    expect(document.body.querySelector('.ps-crop-preset[aria-selected="true"]')?.textContent).toBe("16:9 X");
    await act(async () => (document.body.querySelector(".ui-sheet-close") as HTMLButtonElement).click());

    const fbTab = [...box.querySelectorAll(".ps-comp-tab")].find((b) => b.textContent === "Facebook") as HTMLButtonElement;
    await act(async () => fbTab.click());
    expect((box.querySelector(".ps-fb-preview .ps-x-grid-cell img") as HTMLImageElement).getAttribute("src")).toBe(`blob:${ORIG_CID}`);
    await act(async () => (box.querySelector(".ps-fb-preview .ps-preview-crop-btn") as HTMLButtonElement).click());
    expect(document.body.querySelector('.ps-crop-preset[aria-selected="true"]')?.textContent).toBe("1.91:1 FB");
    await act(async () => (document.body.querySelector(".ui-sheet-close") as HTMLButtonElement).click());

    await act(async () => box.querySelector<HTMLButtonElement>('.ps-ed-corner-dock button[aria-label="素材库"]')!.click());
    const photoBtn = box.querySelector<HTMLButtonElement>(".ps-inline-photo")!;
    await act(async () => photoBtn.click());

    const cropThumbs = [...box.querySelectorAll<HTMLButtonElement>(".ps-media-crop")];
    expect(cropThumbs).toHaveLength(2);
    await act(async () => cropThumbs[1]!.click());
    await act(async () => fireImageLoad(document.body.querySelector(".ps-crop-img") as HTMLImageElement, 1200, 1200));
    await act(async () =>
      ([...document.body.querySelectorAll("button")].find((b) => b.textContent === "确认裁切") as HTMLButtonElement).click(),
    );

    const updatedDraft = studioCell.getSnapshot().drafts[0];
    expect(updatedDraft?.segments[0]?.media).toHaveLength(2);
    expect(updatedDraft?.segments[0]?.media[1]?.cid).toBe("bafkreicrop002");
    expect(updatedDraft?.segments[0]?.media[1]?.originalCid).toBe("bafkreilantern02");
    expect(updatedDraft?.segments[0]?.media[1]?.fromRef).toBe("did:zu:bob~p2");
    expect(updatedDraft?.from).toContain("did:zu:bob~p2");
    expect(studioCell.getSnapshot().archiveMaterials?.[0]?.cid).toBe("bafkreilantern02");
    expect(toasts).toContain("已裁切并应用到全部平台");
  } finally {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: origCanvasCtx });
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", { configurable: true, value: origCanvasToBlob });
    Object.defineProperty(globalThis, "OffscreenCanvas", { value: origOffscreen, configurable: true, writable: true });
    act(() => root.unmount());
  }
});
