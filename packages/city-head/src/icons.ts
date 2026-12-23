import { type IconType, pictureSize } from "@pol/contract/logo";
import { logoOf } from "./head.ts";

const ICO_SIDES = [16, 32, 48, 96] as const;
const ICON_LIMIT = 4096;
const PNG_SIDES = [180, 192, 512] as const;
const OG_WIDTH = 1200;
const OG_HEIGHT = 630;
const OG_INSET = 32;
const OG_RADIUS = 24;
const OG_LOGO_BOX = 260;
type Asset = { readonly type: string; readonly bytes: Uint8Array<ArrayBuffer> };

function packFavicon(images: readonly { readonly side: number; readonly bytes: Buffer }[]): Uint8Array<ArrayBuffer> {
  const directory = Buffer.alloc(6 + 16 * images.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  for (let index = 0; index < images.length; index++) {
    const { side, bytes } = images[index] as { readonly side: number; readonly bytes: Buffer };
    const entry = 6 + index * 16;
    directory[entry] = side;
    directory[entry + 1] = side;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(bytes.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += bytes.length;
  }
  return Buffer.concat([directory, ...images.map((item) => item.bytes)]);
}

export async function renderIcons(logo: string, type: IconType): Promise<ReadonlyMap<string, Asset>> {
  const files = new Map<string, Asset>();
  const picture = logoOf(logo);
  const size = picture && pictureSize(type, picture.bytes);
  if (!picture || !size || size.w > ICON_LIMIT || size.h > ICON_LIMIT) return files;
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const source = await loadImage(Buffer.from(picture.bytes)).catch(() => undefined);
  if (!source || source.width !== size.w || source.height !== size.h) return files;
  const png = async (side: number): Promise<Buffer> => {
    const canvas = createCanvas(side, side);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, side, side);
    return canvas.encode("png");
  };
  const icoImages = await Promise.all(ICO_SIDES.map(async (side) => ({ side, bytes: await png(side) })));
  files.set("favicon.ico", { type: "image/x-icon", bytes: packFavicon(icoImages) });
  const pngAssets = await Promise.all(PNG_SIDES.map(async (side) => [side, await png(side)] as const));
  for (const [side, bytes] of pngAssets) files.set(`icon-${side}.png`, { type: "image/png", bytes: Uint8Array.from(bytes) });

  await new Promise<void>((r) => setImmediate(r));

  const ogCanvas = createCanvas(OG_WIDTH, OG_HEIGHT);
  const ogCtx = ogCanvas.getContext("2d");
  ogCtx.fillStyle = "#F7F6F2";
  ogCtx.fillRect(0, 0, OG_WIDTH, OG_HEIGHT);
  const right = OG_WIDTH - OG_INSET;
  const bottom = OG_HEIGHT - OG_INSET;
  ogCtx.beginPath();
  ogCtx.moveTo(OG_INSET + OG_RADIUS, OG_INSET);
  ogCtx.arcTo(right, OG_INSET, right, bottom, OG_RADIUS);
  ogCtx.arcTo(right, bottom, OG_INSET, bottom, OG_RADIUS);
  ogCtx.arcTo(OG_INSET, bottom, OG_INSET, OG_INSET, OG_RADIUS);
  ogCtx.arcTo(OG_INSET, OG_INSET, right, OG_INSET, OG_RADIUS);
  ogCtx.closePath();
  ogCtx.strokeStyle = "rgba(20, 32, 43, 0.08)";
  ogCtx.lineWidth = 2;
  ogCtx.stroke();
  const scale = Math.min(OG_LOGO_BOX / size.w, OG_LOGO_BOX / size.h);
  const drawW = Math.round(size.w * scale);
  const drawH = Math.round(size.h * scale);
  const drawX = Math.round((OG_WIDTH - drawW) / 2);
  const drawY = Math.round((OG_HEIGHT - drawH) / 2);
  ogCtx.imageSmoothingQuality = "high";
  ogCtx.drawImage(source, drawX, drawY, drawW, drawH);
  files.set("og.png", { type: "image/png", bytes: Uint8Array.from(await ogCanvas.encode("png")) });
  return files;
}
