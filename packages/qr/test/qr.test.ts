// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { lens, readImage } from "../src/index.ts";
import { create as createQr } from "../src/vendor/qrcode.js";

const LOGIN_URL =
  "https://zuchiangmai.com/.well-known/zu-relay/0123456789abcdef0123456789abcdef#BBKar9xLmN2pQvW8zYtR4jHs6fGd3kPc1vBn7mXq5wZa9eUi2oPl8yTr4vCx6nMq1sKd7fGh3jKl9pQw2eRt5yU";

interface TestQrWindow extends Window {
  BarcodeDetector?: unknown;
}

function rasterizeQrInFrame(frameWidth: number, frameHeight: number, value: string, modulePx: number, blurPasses = 0): Uint8ClampedArray {
  const { modules } = createQr(value, { errorCorrectionLevel: "L" });
  const pad = 4;
  const totalModules = modules.size + pad * 2;
  const qrPixels = totalModules * modulePx;
  const ox = Math.floor((frameWidth - qrPixels) / 2);
  const oy = Math.floor((frameHeight - qrPixels) / 2);
  let out = new Uint8ClampedArray(frameWidth * frameHeight * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 20;
    out[i + 1] = 24;
    out[i + 2] = 30;
    out[i + 3] = 255;
  }
  for (let my = 0; my < totalModules; my++) {
    for (let mx = 0; mx < totalModules; mx++) {
      const qx = mx - pad;
      const qy = my - pad;
      const dark = qx >= 0 && qx < modules.size && qy >= 0 && qy < modules.size && Boolean(modules.data[qy * modules.size + qx]);
      const c = dark ? 10 : 255;
      for (let py = 0; py < modulePx; py++) {
        const y = oy + my * modulePx + py;
        if (y < 0 || y >= frameHeight) continue;
        for (let px = 0; px < modulePx; px++) {
          const x = ox + mx * modulePx + px;
          if (x < 0 || x >= frameWidth) continue;
          const idx = (y * frameWidth + x) * 4;
          out[idx] = c;
          out[idx + 1] = c;
          out[idx + 2] = c;
          out[idx + 3] = 255;
        }
      }
    }
  }
  for (let pass = 0; pass < blurPasses; pass++) {
    const blurred = new Uint8ClampedArray(out.length);
    for (let y = 1; y < frameHeight - 1; y++) {
      for (let x = 1; x < frameWidth - 1; x++) {
        let sum = 0;
        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            sum += out[((y + ky) * frameWidth + (x + kx)) * 4] ?? 0;
          }
        }
        const v = Math.round(sum / 9);
        const idx = (y * frameWidth + x) * 4;
        blurred[idx] = v;
        blurred[idx + 1] = v;
        blurred[idx + 2] = v;
        blurred[idx + 3] = 255;
      }
    }
    out = blurred;
  }
  return out;
}

function cropAndScaleRgba(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const syi = Math.min(srcH - 1, Math.max(0, sy + Math.floor(((y + 0.5) * sh) / dh)));
    for (let x = 0; x < dw; x++) {
      const sxi = Math.min(srcW - 1, Math.max(0, sx + Math.floor(((x + 0.5) * sw) / dw)));
      const si = (syi * srcW + sxi) * 4;
      const di = (y * dw + x) * 4;
      dst[di] = src[si] ?? 0;
      dst[di + 1] = src[si + 1] ?? 0;
      dst[di + 2] = src[si + 2] ?? 0;
      dst[di + 3] = 255;
    }
  }
  return dst;
}

beforeEach(() => {
  localStorage.clear();
  delete (window as TestQrWindow).BarcodeDetector;
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
    configurable: true,
    writable: true,
    value: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as TestQrWindow).BarcodeDetector;
});

test("camera requests FullHD resolution, enables continuous autofocus, and exposes 1x/2x zoom", async () => {
  const requestedConstraints: MediaStreamConstraints[] = [];
  const appliedConstraints: MediaTrackConstraints[] = [];
  let stopped = false;

  const track = {
    stop: () => {
      stopped = true;
    },
    getSettings: () => ({ deviceId: "rear-main", width: 1920, height: 1080 }),
    getCapabilities: () => ({
      focusMode: ["manual", "continuous"],
      zoom: { min: 1, max: 4, step: 0.1 },
    }),
    applyConstraints: async (c: MediaTrackConstraints) => {
      appliedConstraints.push(c);
    },
  };

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async (c: MediaStreamConstraints) => {
        requestedConstraints.push(c);
        return { getTracks: () => [track], getVideoTracks: () => [track] };
      },
      enumerateDevices: async () => [{ kind: "videoinput", deviceId: "rear-main", label: "Back Camera" }],
    },
  });

  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);

  const box = document.createElement("div");
  document.body.append(box);
  const close = lens(box, () => {}, { auto: false });
  try {
    box.querySelector<HTMLButtonElement>(".cam-go")?.click();
    await vi.waitFor(() => expect(requestedConstraints.length).toBeGreaterThan(0));
    const firstVideo = requestedConstraints[0]?.video as MediaTrackConstraints;
    expect(firstVideo).toMatchObject({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    });
    await vi.waitFor(() => expect(appliedConstraints.length).toBeGreaterThan(0));
    expect(JSON.stringify(appliedConstraints[0])).toContain("continuous");

    const zoomBtn = box.querySelector<HTMLButtonElement>(".cam-zoom");
    expect(zoomBtn).toBeTruthy();
    await vi.waitFor(() => expect(zoomBtn?.hidden).toBe(false));
    expect(zoomBtn?.textContent).toBe("1×");
    zoomBtn?.click();
    await vi.waitFor(() => expect(zoomBtn?.textContent).toBe("2×"));
    expect(JSON.stringify(appliedConstraints.at(-1))).toContain('"zoom":2');
  } finally {
    close();
    box.remove();
  }
  expect(stopped).toBe(true);
});

test("camera decodes dense login QR via native BarcodeDetector first", async () => {
  const hits: string[] = [];
  const track = {
    stop: () => {},
    getSettings: () => ({ deviceId: "rear-main", width: 1920, height: 1080 }),
  };

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }),
      enumerateDevices: async () => [{ kind: "videoinput", deviceId: "rear-main" }],
    },
  });

  class MockBarcodeDetector {
    static async getSupportedFormats(): Promise<string[]> {
      return ["qr_code"];
    }
    async detect(): Promise<{ rawValue: string }[]> {
      return [{ rawValue: LOGIN_URL }];
    }
  }
  (window as TestQrWindow).BarcodeDetector = MockBarcodeDetector;

  const box = document.createElement("div");
  document.body.append(box);
  const close = lens(box, (code) => hits.push(code), { auto: false });
  try {
    const video = box.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { configurable: true, get: () => 1920 });
    Object.defineProperty(video, "videoHeight", { configurable: true, get: () => 1080 });
    vi.spyOn(video, "play").mockResolvedValue(undefined);

    box.querySelector<HTMLButtonElement>(".cam-go")?.click();
    await vi.waitFor(() => expect(hits).toContain(LOGIN_URL));
  } finally {
    close();
    box.remove();
  }
});

test("ZXing WASM decodes blurred dense 165-char login QR on 1080p stream without BarcodeDetector", async () => {
  const frame1080p = rasterizeQrInFrame(1920, 1080, LOGIN_URL, 3, 2);
  const hits: string[] = [];
  const track = {
    stop: () => {},
    getSettings: () => ({ deviceId: "rear-main", width: 1920, height: 1080 }),
  };

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }),
      enumerateDevices: async () => [{ kind: "videoinput", deviceId: "rear-main" }],
    },
  });

  const canvasBuffers = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  const origGetContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext");
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(this: HTMLCanvasElement) {
      return {
        drawImage: (
          _img: CanvasImageSource,
          sxOrDx: number,
          syOrDy: number,
          sw?: number,
          sh?: number,
          dx?: number,
          dy?: number,
          dw?: number,
          dh?: number,
        ) => {
          if (sw !== undefined && sh !== undefined && dw !== undefined && dh !== undefined && dx !== undefined && dy !== undefined) {
            canvasBuffers.set(this, cropAndScaleRgba(frame1080p, 1920, 1080, sxOrDx, syOrDy, sw, sh, dw, dh));
          } else if (sw !== undefined && sh !== undefined) {
            canvasBuffers.set(this, cropAndScaleRgba(frame1080p, 1920, 1080, 0, 0, 1920, 1080, sw, sh));
          } else {
            canvasBuffers.set(this, cropAndScaleRgba(frame1080p, 1920, 1080, 0, 0, 1920, 1080, this.width, this.height));
          }
        },
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: canvasBuffers.get(this) ?? new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
          colorSpace: "srgb" as PredefinedColorSpace,
        }),
      };
    },
  });

  const box = document.createElement("div");
  document.body.append(box);
  const close = lens(box, (code) => hits.push(code), { auto: false });
  try {
    const video = box.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { configurable: true, get: () => 1920 });
    Object.defineProperty(video, "videoHeight", { configurable: true, get: () => 1080 });
    vi.spyOn(video, "play").mockResolvedValue(undefined);

    box.querySelector<HTMLButtonElement>(".cam-go")?.click();
    await vi.waitFor(() => expect(hits).toContain(LOGIN_URL), { timeout: 5_000 });
  } finally {
    close();
    box.remove();
    if (origGetContext) Object.defineProperty(HTMLCanvasElement.prototype, "getContext", origGetContext);
  }
});

test("readImage decodes QR codes via ZXing WASM canvas fallback when blob is non-raster", async () => {
  const frame = rasterizeQrInFrame(400, 400, LOGIN_URL, 4, 1);
  const origImage = globalThis.Image;
  const origGetContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext");

  class FakeImage {
    naturalWidth = 400;
    naturalHeight = 400;
    onload: (() => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    set src(_v: string) {
      queueMicrotask(() => this.onload?.());
    }
  }
  globalThis.Image = FakeImage as unknown as typeof Image;

  const canvasBuffers = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(this: HTMLCanvasElement) {
      return {
        drawImage: (
          _img: CanvasImageSource,
          _sx: number,
          _sy: number,
          _sw: number,
          _sh: number,
          _dx: number,
          _dy: number,
          dw: number,
          dh: number,
        ) => {
          canvasBuffers.set(this, cropAndScaleRgba(frame, 400, 400, 0, 0, 400, 400, dw, dh));
        },
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: canvasBuffers.get(this) ?? new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
          colorSpace: "srgb" as PredefinedColorSpace,
        }),
      };
    },
  });

  try {
    const decoded = await readImage(new Blob(["not-a-png"], { type: "image/svg+xml" }));
    expect(decoded).toBe(LOGIN_URL);
  } finally {
    globalThis.Image = origImage;
    if (origGetContext) Object.defineProperty(HTMLCanvasElement.prototype, "getContext", origGetContext);
  }
});
