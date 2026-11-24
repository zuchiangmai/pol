// 恢复单: the recovery key as a picture (owner 2026-11-22: 保存为图片, one of
// the two ways to keep it, beside the password manager): the city, the date,
// a QR code of the identity and its key (recovery.ts sheetText), the account,
// the key in groups of four, and a warning. Drawn on an OffscreenCanvas on
// this device and handed to the person's own photos or files: shared where the
// system has a sheet for it (a phone's 存储图像), else downloaded by the link
// the page draws (keeping.tsx SheetSave). Nothing leaves the device on the way. The QR code is read back from the picture by @pol/ui/qr
// readImage, to confirm it was kept and to come back with it.

import { qrFigure } from "@pol/contract/view";
import { sheetText } from "../recovery.ts";

export interface SheetInput {
  readonly city: string;
  readonly site: string;
  /** What the person is called here: their handle, else their name. */
  readonly name: string | null;
  readonly did: string;
  readonly key: string;
  readonly date: Date;
  /** The sheet's words, in the person's language. */
  readonly words: {
    readonly title: string;
    readonly account: string;
    readonly key: string;
    readonly warning: string;
  };
}

/** The recovery key in groups of four, after its curve: p256:uSfZ qi2Y …. */
export function grouped(key: string): string {
  const at = key.indexOf(":");
  const body = key.slice(at + 1).replace(/\s+/g, "");
  return `${key.slice(0, at + 1)}${body.replace(/(.{4})(?=.)/g, "$1 ")}`;
}

const W = 1080;
const PAD = 84;
const INK = "#1B2128";
const MUTED = "#7A7F87";
const LINE = "#E7E0D3";
const GOLD = "#A8844A";
const WARN = "#B4412E";

/** Breaks `text` into lines that fit `width` on the context's font, at any character (keys and DIDs have no spaces to break at). */
function lines(g: OffscreenCanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const ch of text) {
    if (g.measureText(line + ch).width > width && line !== "") {
      out.push(line.trimEnd());
      line = ch === " " ? "" : ch;
    } else line += ch;
  }
  if (line) out.push(line);
  return out;
}

/** The 恢复单 as a PNG. */
export async function sheetImage(input: SheetInput): Promise<Blob> {
  const qr = qrFigure(sheetText(input.did, input.key));
  // Measured on a canvas of its own first: the height follows from the lines the account, the key and the warning take.
  const m = new OffscreenCanvas(1, 1).getContext("2d");
  if (!m) throw new Error("no canvas");
  const font = (size: number, weight = 400, mono = false): string =>
    `${weight} ${size}px ${mono ? 'ui-monospace, "SF Mono", Menlo, monospace' : '-apple-system, "PingFang SC", "Helvetica Neue", sans-serif'}`;
  const inner = W - PAD * 2;
  const account = input.name ? `${input.name} · ${input.did}` : input.did;
  m.font = font(30, 600);
  const accountLines = lines(m, account, inner);
  m.font = font(38, 600, true);
  const keyLines = lines(m, grouped(input.key), inner - 64);
  m.font = font(27);
  const warnLines = lines(m, input.words.warning, inner - 44);
  const qrSide = 520;
  const H =
    PAD + 96 + 40 + qrSide + 60 + 40 + accountLines.length * 42 + 40 + 40 + keyLines.length * 58 + 56 + 50 + warnLines.length * 38 + PAD;
  const canvas = new OffscreenCanvas(W, H);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("no canvas");

  g.fillStyle = "#FFFFFF";
  g.fillRect(0, 0, W, H);
  let y = PAD;
  // The city and the date; the mark at the right.
  g.fillStyle = INK;
  g.font = font(44, 700);
  g.textBaseline = "top";
  g.fillText(input.city, PAD, y);
  g.fillStyle = MUTED;
  g.font = font(28);
  g.fillText(`${input.words.title} · ${input.date.toISOString().slice(0, 10)} · ${input.site}`, PAD, y + 60);
  g.fillStyle = "#2F7D32";
  g.beginPath();
  g.roundRect(W - PAD - 72, y, 72, 72, 18);
  g.fill();
  g.fillStyle = "#FFFFFF";
  g.font = font(36, 700);
  g.textAlign = "center";
  g.fillText(input.city.slice(0, 1).toUpperCase(), W - PAD - 36, y + 17);
  g.textAlign = "left";
  y += 96 + 40;
  // The QR code: the identity and its key.
  const cell = Math.floor(qrSide / qr.size);
  const side = cell * qr.size;
  const qx = (W - side) / 2;
  g.save();
  g.translate(qx, y + (qrSide - side) / 2);
  g.scale(cell, cell);
  g.fillStyle = INK;
  g.fill(new Path2D(qr.path));
  g.restore();
  y += qrSide + 60;
  // The account.
  g.fillStyle = MUTED;
  g.font = font(24, 600);
  g.fillText(input.words.account, PAD, y);
  y += 40;
  g.fillStyle = INK;
  g.font = font(30, 600);
  for (const line of accountLines) {
    g.fillText(line, PAD, y);
    y += 42;
  }
  y += 40;
  // The key, on a warm ground, its curve in gold.
  g.fillStyle = MUTED;
  g.font = font(24, 600);
  g.fillText(input.words.key, PAD, y);
  y += 40;
  g.fillStyle = "#F7F3EA";
  g.beginPath();
  g.roundRect(PAD, y, inner, keyLines.length * 58 + 40, 20);
  g.fill();
  g.font = font(38, 600, true);
  g.textAlign = "center";
  keyLines.forEach((line, i) => {
    const top = y + 20 + i * 58;
    if (i === 0 && line.includes(":")) {
      const [curve, rest] = [line.slice(0, line.indexOf(":") + 1), line.slice(line.indexOf(":") + 1)];
      const full = g.measureText(line).width;
      const left = W / 2 - full / 2;
      g.textAlign = "left";
      g.fillStyle = GOLD;
      g.fillText(curve, left, top);
      g.fillStyle = INK;
      g.fillText(rest, left + g.measureText(curve).width, top);
      g.textAlign = "center";
    } else {
      g.fillStyle = INK;
      g.fillText(line, W / 2, top);
    }
  });
  g.textAlign = "left";
  y += keyLines.length * 58 + 40 + 56;
  // The warning, under a dashed line.
  g.strokeStyle = LINE;
  g.lineWidth = 2;
  g.setLineDash([10, 8]);
  g.beginPath();
  g.moveTo(PAD, y - 26);
  g.lineTo(W - PAD, y - 26);
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = WARN;
  g.font = font(27);
  g.fillText("⚠", PAD, y);
  for (const line of warnLines) {
    g.fillText(line, PAD + 44, y);
    y += 38;
  }
  return canvas.convertToBlob({ type: "image/png" });
}

/** Whether the system can take the picture through its share sheet (a phone): there it is saved to the photos. */
export function canShareSheet(blob: Blob, name: string): boolean {
  const nav = globalThis.navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (!/iPhone|iPad|Android/i.test(nav.userAgent ?? "")) return false;
  return nav.canShare?.({ files: [new File([blob], name, { type: "image/png" })] }) ?? false;
}

/** Hands the picture to the system's share sheet; rejects when the person closed it. */
export async function shareSheet(blob: Blob, name: string): Promise<void> {
  await navigator.share({ files: [new File([blob], name, { type: "image/png" })] });
}
