import type { MainProps } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, type PointerEvent as ReactPointerEvent, type SyntheticEvent, useLayoutEffect, useRef, useState } from "react";
import { type MediaOrigin, type SocialPlatform, TARGETS } from "../model.ts";
import { exportCroppedImage } from "./crop-canvas.ts";
import {
  applyFreeHandleDrag,
  CROP_PRESETS,
  type CropHandle,
  type CropPreset,
  type CropState,
  computeCropRect,
  computeOutputSize,
  computeStageLayout,
  createInitialCropState,
  defaultPresetForPlatform,
  MAX_CROP_ZOOM,
  panCropByScreenDelta,
  rotateCropState,
  setCropPreset,
  setCropZoom,
} from "./crop-math.ts";
import "./crop-sheet.css";
import type { PostFace } from "./page.tsx";
import type { PostTranslate } from "./rail.tsx";

/** Scope applied when saving a cropped image: replace the shared attachment or one platform preview variant. */
export type CropApplyScope = "all" | "platform";

/** Input describing the image opened in `CropSheet` and whether per-platform or global crops already exist. */
export interface CropRequest {
  readonly id: string;
  readonly sourceCid: string;
  readonly sourceMime: string;
  readonly currentCid: string;
  readonly currentMime: string;
  readonly alt?: string;
  readonly origin?: MediaOrigin;
  readonly fromRef?: string;
  readonly initialPlatform?: SocialPlatform;
  readonly fallbackPlatform: SocialPlatform;
  readonly hasGlobalCrop: boolean;
  readonly hasPlatformCrop: (platform: SocialPlatform) => boolean;
}

/** Encoded image bytes and target scope emitted when the operator confirms a crop. */
export interface CropResult {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly scope: CropApplyScope;
  readonly platform: SocialPlatform;
}

interface CropSheetProps {
  readonly request: CropRequest | undefined;
  readonly useFile: MainProps<PostFace, "post">["useFile"];
  readonly onClose: () => void;
  readonly onApply: (result: CropResult) => Promise<void>;
  readonly onRestore: (scope: CropApplyScope, platform: SocialPlatform) => Promise<void>;
  readonly exportImage?: typeof exportCroppedImage;
  readonly t: PostTranslate;
}

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

const HANDLES: readonly CropHandle[] = ["nw", "ne", "sw", "se", "n", "s", "w", "e"];
const GRID_CELLS = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9"] as const;

interface DragSession {
  readonly pointerId: number;
  readonly mode: "pan" | CropHandle;
  readonly startX: number;
  readonly startY: number;
  readonly startState: CropState;
  readonly fitScale: number;
}

function presetLabel(preset: CropPreset, t: PostTranslate): string {
  switch (preset) {
    case "free":
      return t("Free");
    case "1:1":
      return t("1:1 Square");
    case "4:5":
      return t("4:5 IG");
    case "16:9":
      return t("16:9 X");
    case "1.91:1":
      return t("1.91:1 FB");
    case "9:16":
      return t("9:16 Story");
  }
}

/** Non-destructive image crop and rotation sheet supporting platform presets, pan/zoom, and per-platform variants. */
export function CropSheet(props: CropSheetProps): ReactNode {
  const { request, useFile, onClose, onApply, onRestore, exportImage = exportCroppedImage, t } = props;
  const sourceSrc = useFile(request?.sourceCid ?? "", request?.sourceMime ?? "image/jpeg");
  const fallbackSrc = useFile(request?.currentCid ?? "", request?.currentMime ?? "image/jpeg");
  const resolvedSrc = sourceSrc ?? fallbackSrc;

  return (
    <CropSheetInner
      key={request?.id ?? "closed"}
      request={request}
      src={resolvedSrc}
      onClose={onClose}
      onApply={onApply}
      onRestore={onRestore}
      exportImage={exportImage}
      t={t}
    />
  );
}

function CropSheetInner({
  request,
  src,
  onClose,
  onApply,
  onRestore,
  exportImage,
  t,
}: {
  readonly request: CropRequest | undefined;
  readonly src: string | undefined;
  readonly onClose: () => void;
  readonly onApply: (result: CropResult) => Promise<void>;
  readonly onRestore: (scope: CropApplyScope, platform: SocialPlatform) => Promise<void>;
  readonly exportImage: typeof exportCroppedImage;
  readonly t: PostTranslate;
}): ReactNode {
  const initialPlatform = request?.initialPlatform;
  const initialPreset = defaultPresetForPlatform(initialPlatform);
  const [scope, setScope] = useState<CropApplyScope>(initialPlatform ? "platform" : "all");
  const [platform, setPlatform] = useState<SocialPlatform>(initialPlatform ?? request?.fallbackPlatform ?? "x");
  const [cropState, setCropState] = useState<CropState>(() => createInitialCropState(1000, 1000, initialPreset));
  const [loadedSrc, setLoadedSrc] = useState<string | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [stageSize, setStageSize] = useState<{ readonly width: number; readonly height: number }>({ width: 340, height: 280 });
  const [drag, setDrag] = useState<DragSession | undefined>(undefined);

  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = (): void => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (!request) {
    return (
      <Sheet open={false} onOpenChange={() => {}} title={t("Crop image")} closeLabel={t("Close")} className="ps-sheet ps-crop-sheet">
        {null}
      </Sheet>
    );
  }

  const imageReady = Boolean(src && loadedSrc === src && !loadFailed);
  const layout = computeStageLayout(cropState, stageSize.width, stageSize.height);
  const cropRect = computeCropRect(cropState);
  const outSize = computeOutputSize(cropRect.sw, cropRect.sh);
  const canRestore = scope === "all" ? request.hasGlobalCrop : request.hasPlatformCrop(platform);

  const handleImgLoad = (e: SyntheticEvent<HTMLImageElement>): void => {
    const el = e.currentTarget;
    const nw = el.naturalWidth || 1000;
    const nh = el.naturalHeight || 1000;
    setLoadedSrc(src);
    setLoadFailed(false);
    setErr("");
    setCropState((prev) => createInitialCropState(nw, nh, prev.preset));
  };

  const handleImgError = (): void => {
    setLoadFailed(true);
    setLoadedSrc(undefined);
    setErr(t("Could not load image. Please try again."));
  };

  const startDrag = (mode: "pan" | CropHandle, e: ReactPointerEvent<HTMLElement>): void => {
    if (!imageReady || busy) return;
    if (mode !== "pan") e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({
      pointerId: e.pointerId,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startState: cropState,
      fitScale: layout.fitScale,
    });
  };

  const moveDrag = (e: ReactPointerEvent<HTMLElement>): void => {
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (drag.mode === "pan") {
      setCropState(panCropByScreenDelta(drag.startState, dx, dy, drag.fitScale));
    } else {
      setCropState(applyFreeHandleDrag(drag.startState, drag.mode, dx, dy, drag.fitScale));
    }
  };

  const endDrag = (e: ReactPointerEvent<HTMLElement>): void => {
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
    setDrag(undefined);
  };

  const handleConfirm = async (): Promise<void> => {
    if (busy || !src || !imageReady) return;
    setBusy(true);
    setErr("");
    try {
      const source = imgRef.current?.complete && imgRef.current.naturalWidth > 0 ? imgRef.current : src;
      const exported = await exportImage(source, cropState);
      await onApply({
        bytes: exported.bytes,
        mime: exported.mime,
        scope,
        platform,
      });
      onClose();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await onRestore(scope, platform);
      onClose();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const selectPreset = (preset: CropPreset): void => {
    setCropState((prev) => setCropPreset(prev, preset));
  };

  const selectPlatformScope = (target: SocialPlatform): void => {
    setPlatform(target);
    if (scope === "platform") {
      setCropState((prev) => setCropPreset(prev, defaultPresetForPlatform(target)));
    }
  };

  const imgInnerLeft = (layout.dispRotW - layout.natDispW) / 2;
  const imgInnerTop = (layout.dispRotH - layout.natDispH) / 2;

  return (
    <Sheet
      className="ps-sheet ps-crop-sheet"
      open
      dismissOutside={false}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title={t("Crop image")}
      description={t("Adjust framing, aspect ratio, or rotation. Saves a new copy to this draft without altering the Archive original.")}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="ps-crop-foot">
          {canRestore ? (
            <Button variant="ghost" disabled={busy} onClick={() => void handleRestore()}>
              {t("Restore original")}
            </Button>
          ) : null}
          <div className="ps-crop-foot-main">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button variant="primary" disabled={busy || !imageReady} onClick={() => void handleConfirm()}>
              {busy ? t("Exporting…") : t("Apply crop")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="ps-crop-body">
        <div className="ps-crop-presets" role="tablist" aria-label={t("Aspect ratio")}>
          {CROP_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              role="tab"
              aria-selected={cropState.preset === preset}
              className={`ps-crop-preset${cropState.preset === preset ? " on" : ""}`}
              onClick={() => selectPreset(preset)}
            >
              {presetLabel(preset, t)}
            </button>
          ))}
        </div>

        <div
          ref={stageRef}
          className={`ps-crop-stage${drag ? " dragging" : ""}`}
          role="application"
          aria-label={t("Drag to pan image")}
          onPointerDown={(e) => startDrag("pan", e)}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {src ? (
            <div
              className="ps-crop-img-wrap"
              style={{
                left: `${layout.imgLeft}px`,
                top: `${layout.imgTop}px`,
                width: `${layout.dispRotW}px`,
                height: `${layout.dispRotH}px`,
              }}
            >
              <img
                ref={imgRef}
                className="ps-crop-img"
                src={src}
                alt={request.alt ?? ""}
                draggable={false}
                onLoad={handleImgLoad}
                onError={handleImgError}
                style={{
                  left: `${imgInnerLeft}px`,
                  top: `${imgInnerTop}px`,
                  width: `${layout.natDispW}px`,
                  height: `${layout.natDispH}px`,
                  transform: `rotate(${cropState.rotation}deg)`,
                }}
              />
            </div>
          ) : null}

          {!imageReady && !loadFailed ? <div className="ps-crop-loading">{t("Loading image…")}</div> : null}

          <section
            className="ps-crop-frame"
            aria-label={t("Crop frame")}
            style={{
              left: `${layout.frameLeft}px`,
              top: `${layout.frameTop}px`,
              width: `${layout.frameW}px`,
              height: `${layout.frameH}px`,
            }}
          >
            <div className="ps-crop-grid" aria-hidden="true">
              {GRID_CELLS.map((cellKey) => (
                <span key={cellKey} />
              ))}
            </div>
            {cropState.preset === "free"
              ? HANDLES.map((h) => (
                  <button
                    key={h}
                    type="button"
                    className={`ps-crop-handle h-${h}`}
                    aria-label={t("Resize crop boundary")}
                    onPointerDown={(e) => startDrag(h, e)}
                    onPointerMove={moveDrag}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                  />
                ))
              : null}
          </section>
        </div>

        <div className="ps-crop-controls">
          <label className="ps-crop-zoom">
            <span>{t("Zoom")}</span>
            <input
              type="range"
              min={1}
              max={MAX_CROP_ZOOM}
              step={0.05}
              value={cropState.zoom}
              aria-label={t("Zoom")}
              onChange={(e) => setCropState((prev) => setCropZoom(prev, Number(e.target.value)))}
            />
            <span className="ps-crop-zoom-val">{Math.round(cropState.zoom * 100)}%</span>
          </label>
          <div className="ps-crop-btns">
            <button type="button" className="ps-crop-tool-btn" onClick={() => setCropState((prev) => rotateCropState(prev))}>
              <span>↻</span>
              <span>{t("Rotate 90°")}</span>
            </button>
            <button
              type="button"
              className="ps-crop-tool-btn"
              onClick={() => setCropState((prev) => createInitialCropState(prev.naturalW, prev.naturalH, prev.preset))}
            >
              {t("Reset")}
            </button>
          </div>
        </div>

        <div className="ps-crop-meta">
          <span>{t("Output {w} × {h}", { w: outSize.width, h: outSize.height })}</span>
          <span>
            {presetLabel(cropState.preset, t)}
            {cropState.rotation > 0 ? ` · ${cropState.rotation}°` : ""}
          </span>
        </div>

        <div className="ps-crop-scope">
          <span className="ps-crop-scope-label">{t("Apply to")}</span>
          <div className="ps-crop-scope-seg" role="tablist" aria-label={t("Apply to")}>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "all"}
              className={`ps-crop-scope-btn${scope === "all" ? " on" : ""}`}
              onClick={() => setScope("all")}
            >
              {t("Apply to all platforms")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "platform"}
              className={`ps-crop-scope-btn${scope === "platform" ? " on" : ""}`}
              onClick={() => {
                setScope("platform");
                if (cropState.preset === "free") {
                  setCropState((prev) => setCropPreset(prev, defaultPresetForPlatform(platform)));
                }
              }}
            >
              {t("Only {name} preview", { name: PLATFORM_NAMES[platform] })}
            </button>
          </div>

          {scope === "platform" ? (
            <div className="ps-crop-platforms" role="tablist" aria-label={t("Target platform")}>
              {TARGETS.map((pl) => (
                <button
                  key={pl}
                  type="button"
                  role="tab"
                  aria-selected={platform === pl}
                  className={`ps-crop-plat-btn${platform === pl ? " on" : ""}`}
                  onClick={() => selectPlatformScope(pl)}
                >
                  {PLATFORM_NAMES[pl]}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}
