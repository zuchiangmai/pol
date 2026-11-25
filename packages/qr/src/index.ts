/* The QR code (qr) and the viewfinder that reads one with the camera (lens), which the pages that show or
   scan a code use: 大使馆, 活动, 健康服务台, 花园, 护照, 身份 and 健康. The camera opens only when the person presses
   「打开相机」, and the picture is read on this device: jsQR is this page's own copy (vendor/), never another site's. */

import { domain } from "@pol/locale/words";
import "./qr.css";
import { toString as qrSvg } from "./vendor/qrcode.js";

type JsQrFn = (data: Uint8ClampedArray, width: number, height: number) => { data?: string } | null;

interface JsQrWindow extends Window {
  jsQR?: JsQrFn;
}

const t = domain("os");

/** An SVG QR code of `text`. */
export const qr = (text: string): Promise<string> =>
  qrSvg(text, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0A1D15", light: "#FFFFFF" } });

async function jsQR(): Promise<JsQrFn> {
  const win = window as JsQrWindow;
  if (!win.jsQR) {
    await new Promise<void>((ok, no) => {
      const s = document.createElement("script");
      s.src = new URL("./vendor/jsQR.js", import.meta.url).href;
      s.onload = () => ok();
      s.onerror = (e) => no(e);
      document.head.appendChild(s);
    });
  }
  if (!win.jsQR) throw new Error("jsQR failed to load");
  return win.jsQR;
}

/** The text of the QR code in a picture, read on this device; undefined when it holds none. */
export async function readImage(file: Blob): Promise<string | undefined> {
  const scan = await jsQR();
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = (e) => no(e);
      i.src = url;
    });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    const canvas = document.createElement("canvas");
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) return undefined;
    canvas.width = w;
    canvas.height = h;
    g.drawImage(img, 0, 0, w, h);
    const hit = scan(g.getImageData(0, 0, w, h).data, w, h);
    return hit?.data ? hit.data : undefined;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function camera(
  video: HTMLVideoElement,
  onHit: (code: string) => void,
  say: (msg: string) => void,
  fail: () => void,
  device = "",
  up: (id: string) => void = () => {},
): () => void {
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  say(t("正在打开相机…"));
  void (async () => {
    try {
      if (!navigator.mediaDevices) throw new Error("no camera");
      const want = (v: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ video: v });
      stream = device
        ? await want({ deviceId: { exact: device } }).catch(() => want({ facingMode: "environment" }))
        : await want({ facingMode: "environment" });
      if (stopped) {
        for (const tr of stream.getTracks()) tr.stop();
        return;
      }
      video.srcObject = stream;
      await video.play();
      say("");
      up(stream.getVideoTracks()[0]?.getSettings?.().deviceId || "");
      const scan = await jsQR();
      const canvas = document.createElement("canvas");
      const g = canvas.getContext("2d", { willReadFrequently: true });
      if (!g) throw new Error("no 2d context");
      timer = setInterval(() => {
        if (!video.videoWidth) return;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        g.drawImage(video, 0, 0);
        const hit = scan(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
        if (hit?.data) onHit(hit.data);
      }, 300);
    } catch {
      if (!stopped) fail();
    }
  })();
  return () => {
    stopped = true;
    if (timer !== null) clearInterval(timer);
    if (stream) for (const tr of stream.getTracks()) tr.stop();
    video.srcObject = null;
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

  let stop: (() => void) | null = null;
  let gone = false;
  let using = "";
  const set = (s: string): void => {
    box.dataset.state = s;
  };
  const close = (): void => {
    if (stop) {
      stop();
      stop = null;
    }
    say.hidden = true;
    set("idle");
  };
  const NOTE = note.textContent ?? "";
  let device = "";
  try {
    device = localStorage.getItem(LENS) || localStorage.getItem(LEGACY_LENS) || "";
  } catch {
    /* ignore */
  }
  const opened = async (id: string): Promise<void> => {
    using = id;
    try {
      flip.hidden = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput").length < 2;
    } catch {
      flip.hidden = true;
    }
  };
  const open = (): void => {
    if (stop || gone) return;
    set("on");
    note.textContent = NOTE;
    stop = camera(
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
    } catch {
      /* ignore */
    }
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
