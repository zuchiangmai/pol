// Browser and mobile capability adapter for `@pol-market/podcast` (invoked from
// `src/client/index.ts` so React components stay 100% pure-props functions):
// - File picker byte reader & clipboard writer
// - Mobile-first `navigator.share` (iOS/Android Files & AirDrop) + desktop `<a download>`
// - Offscreen 1080x1440 quote card PNG renderer for Xiaohongshu / social sharing
// - Lightweight Web Audio / HTMLAudio preview transport with 1.0x / 1.5x / 2.0x speed.

import { cell, type Source } from "@pol/app-kit";

export interface PlaybackState {
  readonly playing: boolean;
  readonly positionMs: number;
  readonly durationMs: number;
  readonly speed: number;
}

export async function readFileBytes(file: File): Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly name: string }> {
  const buf = await file.arrayBuffer();
  return {
    bytes: new Uint8Array(buf),
    mime: file.type || "audio/wav",
    name: file.name || "audio.wav",
  };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Saves bytes to the user's device: on mobile browsers supporting `navigator.canShare({ files })`,
 * opens the native system Share sheet (Save to Files / AirDrop / social apps); otherwise downloads via `<a>`.
 */
export async function saveOrShareBytes(name: string, bytes: Uint8Array, mime: string, preferShare = false): Promise<void> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });

  const nav = globalThis.navigator as Navigator & {
    canShare?: (data: { files: File[] }) => boolean;
  };
  if (preferShare && typeof nav?.share === "function" && typeof nav?.canShare === "function") {
    const file = new File([blob], name, { type: mime });
    if (nav.canShare({ files: [file] })) {
      try {
        await nav.share({ title: name, files: [file] });
        return;
      } catch {
        // User cancelled native share sheet; do nothing
        return;
      }
    }
  }

  if (typeof document === "undefined") return;
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Renders a clean 1080x1440 editorial quote card PNG on an offscreen canvas (works on phone & desktop). */
export async function renderQuoteCardPng(options: {
  readonly showTitle: string;
  readonly episodeTitle: string;
  readonly speaker: string;
  readonly quote: string;
  readonly peaks: readonly number[];
}): Promise<Uint8Array> {
  if (typeof document === "undefined") return new Uint8Array([137, 80, 78, 71]);
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1440;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new Uint8Array(0);

  // Warm paper background
  ctx.fillStyle = "#F7F6F2";
  ctx.fillRect(0, 0, 1080, 1440);

  // Subtle hairline frame
  ctx.strokeStyle = "#E3E1DA";
  ctx.lineWidth = 3;
  ctx.strokeRect(56, 56, 968, 1328);

  // Show header
  ctx.fillStyle = "#5F6B75";
  ctx.font = '600 32px -apple-system, "PingFang SC", sans-serif';
  ctx.fillText(options.showTitle || "播客", 112, 148);

  ctx.fillStyle = "#C8643C";
  ctx.fillRect(112, 180, 72, 6);

  // Wrapped quote text
  ctx.fillStyle = "#14202B";
  ctx.font = '600 54px -apple-system, "PingFang SC", sans-serif';
  const chars = [...`「${options.quote.trim() || options.episodeTitle}」`];
  let line = "";
  let y = 340;
  const maxWidth = 856;
  for (const ch of chars) {
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line.length > 0) {
      ctx.fillText(line, 112, y);
      line = ch;
      y += 82;
      if (y > 960) break;
    } else {
      line = test;
    }
  }
  if (line && y <= 960) ctx.fillText(line, 112, y);

  // Waveform strip
  const bars = options.peaks.length > 0 ? options.peaks.slice(0, 48) : Array.from({ length: 40 }, (_, i) => 24 + ((i * 17) % 60));
  const areaW = 856;
  const step = areaW / bars.length;
  const midY = 1140;
  bars.forEach((pk, idx) => {
    const h = Math.max(12, (pk / 100) * 130);
    ctx.fillStyle = idx % 2 === 0 ? "#2E6FA6" : "#C8643C";
    ctx.fillRect(112 + idx * step, midY - h / 2, Math.max(6, step - 8), h);
  });

  // Footer
  ctx.fillStyle = "#5F6B75";
  ctx.font = '500 30px -apple-system, "PingFang SC", sans-serif';
  ctx.fillText(`${options.speaker} · ${options.episodeTitle.slice(0, 26)}`, 112, 1296);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return new Uint8Array(0);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Lightweight audio preview controller driving transport state for both desktop and mobile browsers. */
export function createPreviewPlayer() {
  const state = cell<PlaybackState>({ playing: false, positionMs: 0, durationMs: 0, speed: 1.0 });
  let audioEl: HTMLAudioElement | null = null;
  let objectUrl: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopTimer = (): void => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const revoke = (): void => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };

  return {
    state: state as Source<PlaybackState>,

    loadAndPlay(bytes: Uint8Array, mime: string, startMs = 0): void {
      if (typeof Audio === "undefined") return;
      stopTimer();
      if (audioEl) audioEl.pause();
      revoke();

      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      objectUrl = URL.createObjectURL(new Blob([copy.buffer], { type: mime }));
      audioEl = new Audio(objectUrl);
      const speed = state.getSnapshot().speed;
      audioEl.playbackRate = speed;
      audioEl.currentTime = Math.max(0, startMs / 1000);
      audioEl.onended = () => {
        stopTimer();
        const cur = state.getSnapshot();
        state.set({ ...cur, playing: false, positionMs: 0 });
      };
      void audioEl.play().catch(() => {});
      state.set({
        playing: true,
        positionMs: startMs,
        durationMs: Math.round((audioEl.duration || 0) * 1000),
        speed,
      });
      timer = setInterval(() => {
        if (!audioEl) return;
        state.set({
          playing: !audioEl.paused,
          positionMs: Math.round(audioEl.currentTime * 1000),
          durationMs: Math.round((Number.isFinite(audioEl.duration) ? audioEl.duration : 0) * 1000),
          speed: audioEl.playbackRate,
        });
      }, 100);
    },

    pause(): void {
      stopTimer();
      audioEl?.pause();
      const cur = state.getSnapshot();
      state.set({ ...cur, playing: false });
    },

    seek(ms: number): void {
      if (audioEl) audioEl.currentTime = Math.max(0, ms / 1000);
      const cur = state.getSnapshot();
      state.set({ ...cur, positionMs: Math.max(0, Math.round(ms)) });
    },

    cycleSpeed(): number {
      const cur = state.getSnapshot();
      const next = cur.speed === 1.0 ? 1.5 : cur.speed === 1.5 ? 2.0 : 1.0;
      if (audioEl) audioEl.playbackRate = next;
      state.set({ ...cur, speed: next });
      return next;
    },

    dispose(): void {
      stopTimer();
      audioEl?.pause();
      audioEl = null;
      revoke();
    },
  };
}
