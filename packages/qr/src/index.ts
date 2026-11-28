import { domain } from "@pol/locale/words";
import "./qr.css";
import { toString as qrSvg } from "./vendor/qrcode.js";

interface JsQrOptions {
  readonly inversionAttempts?: "dontInvert" | "onlyInvert" | "attemptBoth";
}

type JsQrFn = (data: Uint8ClampedArray, width: number, height: number, options?: JsQrOptions) => { readonly data?: string } | null;

interface DetectedQr {
  readonly rawValue?: string;
}

interface QrBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<readonly DetectedQr[]>;
}

interface QrBarcodeDetectorCtor {
  new (options?: { readonly formats?: readonly string[] }): QrBarcodeDetector;
  getSupportedFormats?(): Promise<readonly string[]>;
}

interface QrWindow extends Window {
  jsQR?: JsQrFn;
  BarcodeDetector?: QrBarcodeDetectorCtor;
}

interface CameraCapabilities extends MediaTrackCapabilities {
  readonly focusMode?: readonly string[];
  readonly zoom?: {
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
  };
}

interface CameraConstraintSet extends MediaTrackConstraintSet {
  readonly focusMode?: string;
  readonly zoom?: number;
}

type ZoomableVideoTrack = Omit<MediaStreamTrack, "getCapabilities"> & {
  getCapabilities?(): CameraCapabilities;
};

interface CameraControls {
  readonly stop: () => void;
  readonly setZoom: (factor: 1 | 2) => Promise<boolean>;
}

const t = domain("os");

const HD_VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 1920 },
  height: { ideal: 1080 },
};

const SCAN_INTERVAL_MS = 140;
const CENTER_CROP_MAX_PX = 720;
const FULL_FRAME_MAX_PX = 1024;
const IMAGE_MAX_PX = 1600;
const JSQR_OPTIONS: JsQrOptions = { inversionAttempts: "attemptBoth" };

/** An SVG QR code of `text`. */
export const qr = (text: string): Promise<string> =>
  qrSvg(text, { type: "svg", margin: 2, errorCorrectionLevel: "M", color: { dark: "#0A1D15", light: "#FFFFFF" } });

async function jsQR(): Promise<JsQrFn> {
  const win = window as QrWindow;
  if (!win.jsQR) {
    await new Promise<void>((ok, no) => {
      const s = document.createElement("script");
      s.src = new URL("./vendor/jsQR.js", import.meta.url).href;
      s.onload = () => ok();
      s.onerror = (e) => {
        s.remove();
        no(e);
      };
      document.head.appendChild(s);
    });
  }
  if (!win.jsQR) throw new Error("jsQR failed to load");
  return win.jsQR;
}

async function createBarcodeDetector(): Promise<QrBarcodeDetector | null> {
  const Ctor = (window as QrWindow).BarcodeDetector;
  if (typeof Ctor !== "function") return null;
  try {
    if (typeof Ctor.getSupportedFormats === "function") {
      const formats = await Ctor.getSupportedFormats();
      if (!formats.includes("qr_code")) return null;
    }
    return new Ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

function resizeCanvas(canvas: HTMLCanvasElement, width: number, height: number): void {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

function decodeSourceWithJsQr(
  scan: JsQrFn,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  cropCanvas: HTMLCanvasElement,
  cropCtx: CanvasRenderingContext2D,
  fullCanvas: HTMLCanvasElement,
  fullCtx: CanvasRenderingContext2D,
  fullMaxPx: number,
): string | undefined {
  if (sourceWidth <= 0 || sourceHeight <= 0) return undefined;
  if (sourceWidth > CENTER_CROP_MAX_PX || sourceHeight > CENTER_CROP_MAX_PX) {
    const cropSide = Math.min(sourceWidth, sourceHeight, CENTER_CROP_MAX_PX);
    const sx = Math.floor((sourceWidth - cropSide) / 2);
    const sy = Math.floor((sourceHeight - cropSide) / 2);
    resizeCanvas(cropCanvas, cropSide, cropSide);
    cropCtx.drawImage(source, sx, sy, cropSide, cropSide, 0, 0, cropSide, cropSide);
    const cropped = scan(cropCtx.getImageData(0, 0, cropSide, cropSide).data, cropSide, cropSide, JSQR_OPTIONS);
    if (cropped?.data) return cropped.data;
  }
  const scale = Math.min(1, fullMaxPx / Math.max(sourceWidth, sourceHeight));
  const fw = Math.max(1, Math.round(sourceWidth * scale));
  const fh = Math.max(1, Math.round(sourceHeight * scale));
  resizeCanvas(fullCanvas, fw, fh);
  fullCtx.drawImage(source, 0, 0, sourceWidth, sourceHeight, 0, 0, fw, fh);
  const full = scan(fullCtx.getImageData(0, 0, fw, fh).data, fw, fh, JSQR_OPTIONS);
  return full?.data ? full.data : undefined;
}

/** The text of the QR code in a picture, read on this device; undefined when it holds none. */
export async function readImage(file: Blob): Promise<string | undefined> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = (e) => no(e);
      i.src = url;
    });
    const detector = await createBarcodeDetector();
    if (detector) {
      const hits = await detector.detect(img).catch(() => [] as readonly DetectedQr[]);
      const raw = hits.find((h) => Boolean(h.rawValue))?.rawValue;
      if (raw) return raw;
    }
    const scan = await jsQR();
    const cropCanvas = document.createElement("canvas");
    const fullCanvas = document.createElement("canvas");
    const cropCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
    const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });
    if (!cropCtx || !fullCtx) return undefined;
    return decodeSourceWithJsQr(scan, img, img.naturalWidth, img.naturalHeight, cropCanvas, cropCtx, fullCanvas, fullCtx, IMAGE_MAX_PX);
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function openCameraStream(device: string): Promise<MediaStream> {
  const want = (video: MediaTrackConstraints | boolean): Promise<MediaStream> => navigator.mediaDevices.getUserMedia({ video });
  if (device) {
    try {
      return await want({ deviceId: { exact: device }, ...HD_VIDEO_CONSTRAINTS });
    } catch {
      try {
        return await want({ deviceId: { exact: device } });
      } catch {}
    }
  }
  try {
    return await want({ facingMode: { ideal: "environment" }, ...HD_VIDEO_CONSTRAINTS });
  } catch {
    try {
      return await want({ facingMode: "environment" });
    } catch {
      return want(true);
    }
  }
}

async function enableContinuousFocus(track: ZoomableVideoTrack | undefined): Promise<void> {
  const caps = track?.getCapabilities?.();
  if (!track?.applyConstraints || !caps?.focusMode?.includes("continuous")) return;
  const focus: CameraConstraintSet = { focusMode: "continuous" };
  await track.applyConstraints({ advanced: [focus] }).catch(() => undefined);
}

function camera(
  video: HTMLVideoElement,
  onHit: (code: string) => void,
  say: (msg: string) => void,
  fail: () => void,
  device = "",
  up: (id: string) => void = () => {},
): CameraControls {
  let stream: MediaStream | null = null;
  let activeTrack: ZoomableVideoTrack | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  say(t("正在打开相机…"));

  void (async () => {
    try {
      if (!navigator.mediaDevices) throw new Error("no camera");
      stream = await openCameraStream(device);
      if (stopped) {
        for (const tr of stream.getTracks()) tr.stop();
        return;
      }
      activeTrack = stream.getVideoTracks()[0] as ZoomableVideoTrack | undefined;
      await enableContinuousFocus(activeTrack);
      if (stopped) {
        for (const tr of stream.getTracks()) tr.stop();
        return;
      }
      video.srcObject = stream;
      await video.play();
      if (stopped) {
        for (const tr of stream.getTracks()) tr.stop();
        return;
      }
      say("");
      up(activeTrack?.getSettings?.().deviceId || "");

      const detector = await createBarcodeDetector();
      let scanFn: JsQrFn | null = detector ? null : await jsQR();
      let loadingJsQr = false;
      let detectorMisses = 0;

      const cropCanvas = document.createElement("canvas");
      const fullCanvas = document.createElement("canvas");
      const cropCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
      const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });

      const tick = async (): Promise<void> => {
        if (stopped) return;
        try {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            if (detector) {
              const hits = await detector.detect(video).catch(() => [] as readonly DetectedQr[]);
              const raw = hits.find((h) => Boolean(h.rawValue))?.rawValue;
              if (raw && !stopped) {
                onHit(raw);
                return;
              }
              detectorMisses += 1;
              if (!scanFn && !loadingJsQr && detectorMisses >= 3) {
                loadingJsQr = true;
                void jsQR()
                  .then((fn) => {
                    scanFn = fn;
                  })
                  .catch(() => undefined);
              }
            }
            if (scanFn && cropCtx && fullCtx) {
              const decoded = decodeSourceWithJsQr(
                scanFn,
                video,
                video.videoWidth,
                video.videoHeight,
                cropCanvas,
                cropCtx,
                fullCanvas,
                fullCtx,
                FULL_FRAME_MAX_PX,
              );
              if (decoded && !stopped) onHit(decoded);
            }
          }
        } finally {
          if (!stopped) timer = setTimeout(() => void tick(), SCAN_INTERVAL_MS);
        }
      };

      timer = setTimeout(() => void tick(), 40);
    } catch {
      if (!stopped) fail();
    }
  })();

  return {
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      if (stream) for (const tr of stream.getTracks()) tr.stop();
      activeTrack = undefined;
      video.srcObject = null;
    },
    async setZoom(factor: 1 | 2): Promise<boolean> {
      const caps = activeTrack?.getCapabilities?.();
      const maxZoom = caps?.zoom?.max ?? 1;
      const minZoom = caps?.zoom?.min ?? 1;
      if (!activeTrack?.applyConstraints || maxZoom < 1.5) return false;
      const clamped = Math.min(maxZoom, Math.max(minZoom, factor));
      const constraint: CameraConstraintSet = { zoom: clamped };
      try {
        await activeTrack.applyConstraints({ advanced: [constraint] });
        return true;
      } catch {
        return false;
      }
    },
  };
}

async function cameraGranted(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: "camera" as PermissionName })).state === "granted";
  } catch {
    return false;
  }
}

const LENS = "pol.camera";
const LEGACY_LENS = "sibian-os:camera";
const FLIP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><path d="M9 12.5a3 3 0 0 1 5.2-2M15 13.5a3 3 0 0 1-5.2 2"/><path d="M14.5 8.8v1.9h-1.9M9.5 17.2v-1.9h1.9"/></svg>';
const CAM =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.4"/></svg>';
const X =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

/** The viewfinder in `box`: the camera opens on the person's press; returns the function that closes it. */
export function lens(box: HTMLElement, onHit: (code: string) => void, { auto = true }: { auto?: boolean } = {}): () => void {
  box.classList.add("cam");
  box.innerHTML = `<video playsinline muted></video>
    <div class="cam-idle"><button type="button" class="cam-go">${CAM}${t("打开相机")}</button><p class="cam-note">${t("画面仅在本机识别，不会上传")}</p></div>
    <p class="cam-say" hidden></p>
    <button type="button" class="cam-flip" aria-label="${t("切换摄像头")}" hidden>${FLIP}</button>
    <button type="button" class="cam-off" aria-label="${t("关闭相机")}">${X}</button>`;
  const video = box.querySelector<HTMLVideoElement>("video");
  const say = box.querySelector<HTMLParagraphElement>(".cam-say");
  const note = box.querySelector<HTMLParagraphElement>(".cam-note");
  const flip = box.querySelector<HTMLButtonElement>(".cam-flip");
  const goBtn = box.querySelector<HTMLButtonElement>(".cam-go");
  const offBtn = box.querySelector<HTMLButtonElement>(".cam-off");
  if (!video || !say || !note || !flip || !goBtn || !offBtn) return () => {};

  const zoomBtn = document.createElement("button");
  zoomBtn.type = "button";
  zoomBtn.className = "cam-zoom";
  zoomBtn.setAttribute("aria-pressed", "false");
  zoomBtn.textContent = "1×";

  let active: CameraControls | null = null;
  let gone = false;
  let using = "";
  let zoomed = false;
  const set = (s: string): void => {
    box.dataset.state = s;
  };
  const resetZoomUi = (): void => {
    zoomed = false;
    delete box.dataset.zoom;
    zoomBtn.textContent = "1×";
    zoomBtn.setAttribute("aria-pressed", "false");
  };
  const close = (): void => {
    if (active) {
      active.stop();
      active = null;
    }
    resetZoomUi();
    zoomBtn.remove();
    say.hidden = true;
    set("idle");
  };
  const NOTE = note.textContent ?? "";
  let device = "";
  try {
    device = localStorage.getItem(LENS) || localStorage.getItem(LEGACY_LENS) || "";
  } catch {}
  const opened = async (id: string): Promise<void> => {
    using = id;
    if (!zoomBtn.isConnected) box.insertBefore(zoomBtn, flip);
    try {
      flip.hidden = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput").length < 2;
    } catch {
      flip.hidden = true;
    }
  };
  const open = (): void => {
    if (active || gone) return;
    resetZoomUi();
    set("on");
    note.textContent = NOTE;
    active = camera(
      video,
      onHit,
      (msg) => {
        say.textContent = msg;
        say.hidden = !msg;
      },
      () => {
        close();
        note.textContent = t("无法打开相机：浏览器未授权，或相机正被其他应用占用");
      },
      device,
      opened,
    );
  };
  zoomBtn.onclick = async () => {
    if (!active) return;
    const nextFactor: 1 | 2 = zoomed ? 1 : 2;
    zoomed = !zoomed;
    zoomBtn.textContent = zoomed ? "2×" : "1×";
    zoomBtn.setAttribute("aria-pressed", zoomed ? "true" : "false");
    const hardwareZoomed = await active.setZoom(nextFactor);
    if (hardwareZoomed || !zoomed) delete box.dataset.zoom;
    else box.dataset.zoom = "2";
  };
  flip.onclick = async () => {
    let cams: MediaDeviceInfo[] = [];
    try {
      cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId);
    } catch {
      return;
    }
    if (cams.length < 2) return;
    device = cams[(cams.findIndex((d) => d.deviceId === using) + 1) % cams.length]?.deviceId ?? "";
    try {
      localStorage.setItem(LENS, device);
      localStorage.removeItem(LEGACY_LENS);
    } catch {}
    close();
    open();
  };
  goBtn.onclick = open;
  offBtn.onclick = close;
  const onVis = (): void => {
    if (document.hidden) close();
  };
  document.addEventListener("visibilitychange", onVis);
  set("idle");
  if (auto) {
    void cameraGranted().then((ok) => {
      if (ok && !document.hidden) open();
    });
  }
  return () => {
    gone = true;
    close();
    document.removeEventListener("visibilitychange", onVis);
  };
}
