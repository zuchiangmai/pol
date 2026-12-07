import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  applyFreeHandleDrag,
  CROP_PRESETS,
  type CropPreset,
  type CropState,
  computeCropRect,
  computeOutputSize,
  createInitialCropState,
  panCropByScreenDelta,
  rotateCropState,
  setCropPreset,
  setCropZoom,
} from "../src/client/crop-math.ts";
import * as postApp from "../src/index.ts";
import { type MediaAttachment, mediaForPlatform, type PostModel, sourceMediaOf } from "../src/model.ts";
import { cleanDraft, hydrateDraft, storedDraft } from "../src/pod-store.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 10, 25, 4, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";

test("crop-math invariants hold under arbitrary dimensions, rotations, presets, zooms, pans, and free-handle drags", () => {
  const presetArb = fc.constantFrom<CropPreset>(...CROP_PRESETS);
  const handleArb = fc.constantFrom<"nw" | "ne" | "sw" | "se" | "n" | "s" | "w" | "e">("nw", "ne", "sw", "se", "n", "s", "w", "e");

  fc.assert(
    fc.property(
      fc.integer({ min: 40, max: 6000 }),
      fc.integer({ min: 40, max: 6000 }),
      fc.array(
        fc.oneof(
          fc.record({ kind: fc.constant("preset" as const), preset: presetArb }),
          fc.record({ kind: fc.constant("rotate" as const) }),
          fc.record({ kind: fc.constant("zoom" as const), zoom: fc.double({ min: 0.5, max: 6, noNaN: true }) }),
          fc.record({
            kind: fc.constant("pan" as const),
            dx: fc.double({ min: -800, max: 800, noNaN: true }),
            dy: fc.double({ min: -800, max: 800, noNaN: true }),
            scale: fc.double({ min: 0.05, max: 4, noNaN: true }),
          }),
          fc.record({
            kind: fc.constant("handle" as const),
            handle: handleArb,
            dx: fc.double({ min: -600, max: 600, noNaN: true }),
            dy: fc.double({ min: -600, max: 600, noNaN: true }),
            scale: fc.double({ min: 0.05, max: 4, noNaN: true }),
          }),
        ),
        { minLength: 1, maxLength: 18 },
      ),
      (naturalW, naturalH, ops) => {
        let state: CropState = createInitialCropState(naturalW, naturalH, "free");
        for (const op of ops) {
          if (op.kind === "preset") state = setCropPreset(state, op.preset);
          else if (op.kind === "rotate") state = rotateCropState(state);
          else if (op.kind === "zoom") state = setCropZoom(state, op.zoom);
          else if (op.kind === "pan") state = panCropByScreenDelta(state, op.dx, op.dy, op.scale);
          else state = applyFreeHandleDrag(state, op.handle, op.dx, op.dy, op.scale);

          const rect = computeCropRect(state);
          expect(rect.rotW).toBe(state.rotation === 90 || state.rotation === 270 ? naturalH : naturalW);
          expect(rect.rotH).toBe(state.rotation === 90 || state.rotation === 270 ? naturalW : naturalH);
          expect(rect.sx).toBeGreaterThanOrEqual(0);
          expect(rect.sy).toBeGreaterThanOrEqual(0);
          expect(rect.sw).toBeGreaterThanOrEqual(1);
          expect(rect.sh).toBeGreaterThanOrEqual(1);
          expect(rect.sx + rect.sw).toBeLessThanOrEqual(rect.rotW + 1e-6);
          expect(rect.sy + rect.sh).toBeLessThanOrEqual(rect.rotH + 1e-6);

          const out = computeOutputSize(rect.sw, rect.sh);
          expect(out.width).toBeGreaterThanOrEqual(1);
          expect(out.height).toBeGreaterThanOrEqual(1);
          expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(2048);
        }
      },
    ),
    { numRuns: 150 },
  );
});

test("computeCropRect matches target aspect ratios for all fixed presets and rotating 4 times restores orientation", () => {
  const expected: Readonly<Record<Exclude<CropPreset, "free">, number>> = {
    "1:1": 1,
    "4:5": 4 / 5,
    "16:9": 16 / 9,
    "1.91:1": 1.91,
    "9:16": 9 / 16,
  };
  for (const [preset, ratio] of Object.entries(expected) as [Exclude<CropPreset, "free">, number][]) {
    const s = createInitialCropState(2400, 1600, preset);
    const rect = computeCropRect(s);
    expect(Math.abs(rect.sw / rect.sh - ratio)).toBeLessThan(0.002);
  }
  let rotated = createInitialCropState(1920, 1080, "16:9");
  for (let i = 0; i < 4; i++) rotated = rotateCropState(rotated);
  expect(rotated.rotation).toBe(0);
  const rect = computeCropRect(rotated);
  expect(rect.rotW).toBe(1920);
  expect(rect.rotH).toBe(1080);
});

test("mediaForPlatform and DraftStore preserve platform crop variants and originalCid non-destructively", () => {
  const base: MediaAttachment = {
    cid: "bafkreioriginal001",
    mime: "image/jpeg",
    alt: "Opening night",
    origin: "archive",
    fromRef: `${BOB}~p1`,
    variants: {
      ins: { cid: "bafkreicroppedins", mime: "image/jpeg" },
      fb: { cid: "bafkreicroppedfb", mime: "image/jpeg" },
    },
  };
  expect(mediaForPlatform(base, "ins")).toEqual({ cid: "bafkreicroppedins", mime: "image/jpeg" });
  expect(mediaForPlatform(base, "fb")).toEqual({ cid: "bafkreicroppedfb", mime: "image/jpeg" });
  expect(mediaForPlatform(base, "x")).toEqual({ cid: "bafkreioriginal001", mime: "image/jpeg" });
  expect(sourceMediaOf(base)).toEqual({ cid: "bafkreioriginal001", mime: "image/jpeg" });

  const globalCrop: MediaAttachment = {
    cid: "bafkreiglobalcrop",
    mime: "image/jpeg",
    origin: "archive",
    fromRef: `${BOB}~p1`,
    originalCid: "bafkreioriginal001",
    originalMime: "image/png",
  };
  expect(sourceMediaOf(globalCrop)).toEqual({ cid: "bafkreioriginal001", mime: "image/png" });

  const draft = cleanDraft(
    {
      id: "d-crop",
      segments: [{ id: "s1", text: "Cropped draft", media: [base, globalCrop] }],
      targets: [
        { platform: "x", owner: "me", account: "x1" },
        { platform: "ins", owner: "me", account: "ins1" },
        { platform: "fb", owner: "me", account: "fb1" },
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
    NOW,
  );
  const roundTripped = hydrateDraft(storedDraft(draft));
  expect(roundTripped.segments[0]?.media[0]).toEqual(base);
  expect(roundTripped.segments[0]?.media[1]).toEqual(globalCrop);
});

test("offline crop saves new CID to draft variants without altering Archive records and publishes per-platform CIDs when online", async () => {
  const stagedByPlatform: Record<string, string[]> = { x: [], ins: [], fb: [] };
  const publishedMedia: Record<string, string[]> = {};

  const makeSocial =
    (platform: string) =>
    async (call: string, input: ValueMap): Promise<ValueMap> => {
      if (call === "state") {
        return {
          on: true,
          broken: false,
          authKind: "oauth",
          queued: 0,
          account: { id: `id-${platform}`, handle: `ada_${platform}`, name: "Ada" },
          accounts: [{ id: `id-${platform}`, handle: `ada_${platform}`, name: "Ada", owner: "me", broken: false }],
        };
      }
      if (call === "upload") {
        const bytes = input.bytes as Uint8Array;
        const kept = await device.ctx.files.put(bytes, String(input.mime));
        stagedByPlatform[platform]?.push(kept.cid);
        return { cid: kept.cid };
      }
      if (call === "publish") {
        const posts = input.posts as { media?: { cid: string }[] }[];
        publishedMedia[platform] = posts.flatMap((p) => (p.media ?? []).map((m) => m.cid));
        return { items: [{ id: `remote-${platform}`, url: `https://${platform}.example/1` }] };
      }
      if (call === "queue") return { jobs: [] };
      return {};
    };

  const device = start(postApp, {
    me: ADA,
    now: NOW,
    residents: [ADA, BOB],
    services: {
      x: makeSocial("x"),
      ins: makeSocial("ins"),
      fb: makeSocial("fb"),
    },
  });

  const archiveBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0xff, 0xd9]);
  const { cid: archiveCid } = await device.ctx.files.put(archiveBytes, "image/jpeg");
  device.seed(BOB, {
    type: "arc/file",
    key: "p1",
    to: CITY,
    at: NOW - 30_000,
    body: {
      kind: "image",
      title: "Archive photo",
      file: { cid: archiveCid, type: "image/jpeg", size: archiveBytes.byteLength },
    },
  });

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  device.online(false);
  const draftId = await model.createDraftFromRefs([`${BOB}~p1`]);
  const igCropped = await model.uploadMedia(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x09, 0xff, 0xd9]), "image/jpeg", "Archive photo", {
    origin: "archive",
    fromRef: `${BOB}~p1`,
  });
  const fbCropped = await model.uploadMedia(new Uint8Array([0xff, 0xd8, 0xff, 0xe2, 0x0a, 0xff, 0xd9]), "image/jpeg", "Archive photo", {
    origin: "archive",
    fromRef: `${BOB}~p1`,
  });

  expect(igCropped.cid).not.toBe(archiveCid);
  expect(fbCropped.cid).not.toBe(archiveCid);
  expect(await device.ctx.files.read(archiveCid)).toEqual(archiveBytes);

  const draft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId);
  if (!draft) throw new Error("missing draft");
  const seg = draft.segments[0];
  const att = seg?.media[0];
  if (!seg || !att) throw new Error("missing segment attachment");

  await model.saveDraft({
    ...draft,
    segments: [
      {
        ...seg,
        media: [
          {
            ...att,
            variants: {
              ins: { cid: igCropped.cid, mime: igCropped.mime },
              fb: { cid: fbCropped.cid, mime: fbCropped.mime },
            },
          },
        ],
      },
    ],
  });

  const arcSnap = model.sources.studio.getSnapshot().archiveMaterials?.find((m) => m.ref === `${BOB}~p1`);
  expect(arcSnap?.cid).toBe(archiveCid);

  device.online(true);
  await device.settle();

  const res = await model.publishDraft({ draftId });
  expect(res).toMatchObject({ sentCount: 3, errors: [] });
  expect(publishedMedia.x).toEqual([archiveCid]);
  expect(publishedMedia.ins).toEqual([igCropped.cid]);
  expect(publishedMedia.fb).toEqual([fbCropped.cid]);
});
