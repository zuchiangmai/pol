import type { SocialPlatform } from "../model.ts";

/** Supported aspect ratio presets in the image cropper. */
export const CROP_PRESETS = ["free", "1:1", "4:5", "16:9", "1.91:1", "9:16"] as const;

/** Aspect ratio preset key. */
export type CropPreset = (typeof CROP_PRESETS)[number];

type CropRotation = 0 | 90 | 180 | 270;

/** Interactive drag handle on the free-form crop rectangle. */
export type CropHandle = "nw" | "ne" | "sw" | "se" | "n" | "s" | "w" | "e";

/** Maximum zoom multiplier allowed by the crop slider. */
export const MAX_CROP_ZOOM = 4;

const MAX_EXPORT_EDGE = 2048;
const MIN_CROP_SIDE = 16;
const MIN_FREE_RATIO = 0.2;
const MAX_FREE_RATIO = 5;

/** Non-destructive image crop and transform state in rotated source coordinates. */
export interface CropState {
  readonly naturalW: number;
  readonly naturalH: number;
  readonly rotation: CropRotation;
  readonly preset: CropPreset;
  readonly freeRatio: number;
  readonly zoom: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

interface CropRect {
  readonly rotW: number;
  readonly rotH: number;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

interface StageLayout {
  readonly frameLeft: number;
  readonly frameTop: number;
  readonly frameW: number;
  readonly frameH: number;
  readonly dispRotW: number;
  readonly dispRotH: number;
  readonly imgLeft: number;
  readonly imgTop: number;
  readonly natDispW: number;
  readonly natDispH: number;
  readonly fitScale: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function finite(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function rotatedSize(naturalW: number, naturalH: number, rotation: CropRotation): { readonly rotW: number; readonly rotH: number } {
  const safeW = Math.max(1, Math.round(finite(naturalW, 1)));
  const safeH = Math.max(1, Math.round(finite(naturalH, 1)));
  return rotation === 90 || rotation === 270 ? { rotW: safeH, rotH: safeW } : { rotW: safeW, rotH: safeH };
}

function presetRatioOf(preset: CropPreset, freeRatio: number): number {
  switch (preset) {
    case "1:1":
      return 1;
    case "4:5":
      return 4 / 5;
    case "16:9":
      return 16 / 9;
    case "1.91:1":
      return 1.91;
    case "9:16":
      return 9 / 16;
    case "free":
      return clamp(finite(freeRatio, 1), MIN_FREE_RATIO, MAX_FREE_RATIO);
  }
}

/** Returns the default crop aspect preset tailored to a social platform preview. */
export function defaultPresetForPlatform(platform: SocialPlatform | undefined): CropPreset {
  switch (platform) {
    case "ins":
      return "4:5";
    case "x":
    case "bsky":
    case "farcaster":
      return "16:9";
    case "fb":
      return "1.91:1";
    default:
      return "free";
  }
}

function clampCropState(state: CropState): CropState {
  const naturalW = Math.max(1, Math.round(finite(state.naturalW, 1)));
  const naturalH = Math.max(1, Math.round(finite(state.naturalH, 1)));
  const { rotW, rotH } = rotatedSize(naturalW, naturalH, state.rotation);
  const freeRatio = clamp(finite(state.freeRatio, rotW / rotH), MIN_FREE_RATIO, MAX_FREE_RATIO);
  const ratio = presetRatioOf(state.preset, freeRatio);
  const baseH = Math.min(rotH, rotW / ratio);
  const baseW = Math.min(rotW, baseH * ratio);
  const zoom = clamp(finite(state.zoom, 1), 1, MAX_CROP_ZOOM);
  const sw = Math.min(rotW, Math.max(1, baseW / zoom));
  const sh = Math.min(rotH, Math.max(1, baseH / zoom));
  const maxOffX = Math.max(0, (rotW - sw) / 2);
  const maxOffY = Math.max(0, (rotH - sh) / 2);
  const offsetX = clamp(finite(state.offsetX, 0), -maxOffX, maxOffX);
  const offsetY = clamp(finite(state.offsetY, 0), -maxOffY, maxOffY);
  return {
    naturalW,
    naturalH,
    rotation: state.rotation,
    preset: state.preset,
    freeRatio,
    zoom,
    offsetX,
    offsetY,
  };
}

/** Creates the initial centered crop state for an image of size `naturalW` × `naturalH`. */
export function createInitialCropState(naturalW: number, naturalH: number, preset: CropPreset = "free"): CropState {
  const safeW = Math.max(1, Math.round(finite(naturalW, 1)));
  const safeH = Math.max(1, Math.round(finite(naturalH, 1)));
  return clampCropState({
    naturalW: safeW,
    naturalH: safeH,
    rotation: 0,
    preset,
    freeRatio: safeW / safeH,
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
  });
}

/** Computes the exact crop rectangle in rotated natural image coordinates. */
export function computeCropRect(state: CropState): CropRect {
  const clean = clampCropState(state);
  const { rotW, rotH } = rotatedSize(clean.naturalW, clean.naturalH, clean.rotation);
  const ratio = presetRatioOf(clean.preset, clean.freeRatio);
  const baseH = Math.min(rotH, rotW / ratio);
  const baseW = Math.min(rotW, baseH * ratio);
  const sw = Math.min(rotW, Math.max(1, baseW / clean.zoom));
  const sh = Math.min(rotH, Math.max(1, baseH / clean.zoom));
  const sx = clamp(rotW / 2 + clean.offsetX - sw / 2, 0, Math.max(0, rotW - sw));
  const sy = clamp(rotH / 2 + clean.offsetY - sh / 2, 0, Math.max(0, rotH - sh));
  return { rotW, rotH, sx, sy, sw, sh };
}

/** Updates the active aspect preset while keeping the current center point clamped inside bounds. */
export function setCropPreset(state: CropState, preset: CropPreset): CropState {
  if (preset === "free" && state.preset !== "free") {
    const { rotW, rotH } = rotatedSize(state.naturalW, state.naturalH, state.rotation);
    const rect = computeCropRect(state);
    return clampCropState({
      ...state,
      preset,
      freeRatio: rect.sw / rect.sh || rotW / rotH,
    });
  }
  return clampCropState({ ...state, preset });
}

/** Updates zoom while keeping the crop box centered as closely as bounds permit. */
export function setCropZoom(state: CropState, zoom: number): CropState {
  return clampCropState({ ...state, zoom });
}

const NEXT_ROTATION: Readonly<Record<CropRotation, CropRotation>> = {
  0: 90,
  90: 180,
  180: 270,
  270: 0,
};

/** Rotates the image clockwise by 90 degrees and resets pan to center. */
export function rotateCropState(state: CropState): CropState {
  const nextRot = NEXT_ROTATION[state.rotation];
  const { rotW, rotH } = rotatedSize(state.naturalW, state.naturalH, nextRot);
  return clampCropState({
    ...state,
    rotation: nextRot,
    ...(state.preset === "free" ? { freeRatio: rotW / rotH } : {}),
    offsetX: 0,
    offsetY: 0,
  });
}

/** Pans the crop window by a screen-space pointer delta `(dxScreen, dyScreen)`. */
export function panCropByScreenDelta(state: CropState, dxScreen: number, dyScreen: number, fitScale: number): CropState {
  if (!Number.isFinite(dxScreen) || !Number.isFinite(dyScreen) || !Number.isFinite(fitScale) || fitScale <= 0) {
    return clampCropState(state);
  }
  return clampCropState({
    ...state,
    offsetX: state.offsetX - dxScreen / fitScale,
    offsetY: state.offsetY - dyScreen / fitScale,
  });
}

/** Resizes the crop frame independently in `"free"` mode when dragging an edge or corner handle. */
export function applyFreeHandleDrag(state: CropState, handle: CropHandle, dxScreen: number, dyScreen: number, fitScale: number): CropState {
  if (state.preset !== "free" || !Number.isFinite(dxScreen) || !Number.isFinite(dyScreen) || !Number.isFinite(fitScale) || fitScale <= 0) {
    return clampCropState(state);
  }
  const rect = computeCropRect(state);
  const dx = dxScreen / fitScale;
  const dy = dyScreen / fitScale;
  const minSide = Math.min(rect.rotW, rect.rotH, Math.max(MIN_CROP_SIDE, Math.min(rect.rotW, rect.rotH) * 0.08));

  let left = rect.sx;
  let top = rect.sy;
  let right = rect.sx + rect.sw;
  let bottom = rect.sy + rect.sh;

  if (handle.includes("w")) left = clamp(left + dx, 0, right - minSide);
  if (handle.includes("e")) right = clamp(right + dx, left + minSide, rect.rotW);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - minSide);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + minSide, rect.rotH);

  const newW = Math.max(minSide, right - left);
  const newH = Math.max(minSide, bottom - top);
  const freeRatio = clamp(newW / newH, MIN_FREE_RATIO, MAX_FREE_RATIO);
  const baseH = Math.min(rect.rotH, rect.rotW / freeRatio);
  const baseW = Math.min(rect.rotW, baseH * freeRatio);
  const zoom = clamp(baseW / newW, 1, MAX_CROP_ZOOM);
  const offsetX = left + newW / 2 - rect.rotW / 2;
  const offsetY = top + newH / 2 - rect.rotH / 2;

  return clampCropState({
    ...state,
    freeRatio,
    zoom,
    offsetX,
    offsetY,
  });
}

/** Computes pixel output dimensions capped at `maxEdge` on the longest side without upscaling. */
export function computeOutputSize(sw: number, sh: number, maxEdge = MAX_EXPORT_EDGE): { readonly width: number; readonly height: number } {
  const safeW = Math.max(1, finite(sw, 1));
  const safeH = Math.max(1, finite(sh, 1));
  const longest = Math.max(safeW, safeH);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/** Computes responsive viewport coordinates so the CSS preview matches the exported crop pixels exactly. */
export function computeStageLayout(state: CropState, stageW: number, stageH: number, pad = 16): StageLayout {
  const rect = computeCropRect(state);
  const safeStageW = Math.max(80, finite(stageW, 340));
  const safeStageH = Math.max(80, finite(stageH, 280));
  const availW = Math.max(40, safeStageW - pad * 2);
  const availH = Math.max(40, safeStageH - pad * 2);
  const fitScale = Math.min(availW / rect.sw, availH / rect.sh);
  const frameW = rect.sw * fitScale;
  const frameH = rect.sh * fitScale;
  const frameLeft = (safeStageW - frameW) / 2;
  const frameTop = (safeStageH - frameH) / 2;
  const dispRotW = rect.rotW * fitScale;
  const dispRotH = rect.rotH * fitScale;
  const imgLeft = frameLeft - rect.sx * fitScale;
  const imgTop = frameTop - rect.sy * fitScale;
  return {
    frameLeft,
    frameTop,
    frameW,
    frameH,
    dispRotW,
    dispRotH,
    imgLeft,
    imgTop,
    natDispW: state.naturalW * fitScale,
    natDispH: state.naturalH * fitScale,
    fitScale,
  };
}
