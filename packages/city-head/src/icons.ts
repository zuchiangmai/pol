import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type IconType, pictureSize } from "@pol/contract/logo";
import { logoOf } from "./head.ts";

const ICO_SIDES = [16, 32, 48, 96] as const;
const ICON_LIMIT = 4096;
const PNG_SIDES = [180, 192, 512] as const;
type Asset = { readonly type: string; readonly bytes: Uint8Array<ArrayBuffer> };

function favicon(png: (side: number) => Buffer): Uint8Array<ArrayBuffer> {
  const directory = Buffer.alloc(6 + 16 * ICO_SIDES.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(ICO_SIDES.length, 4);
  let offset = directory.length;
  const images = ICO_SIDES.map((side, index) => {
    const bytes = png(side);
    const entry = 6 + index * 16;
    directory[entry] = side;
    directory[entry + 1] = side;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(bytes.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += bytes.length;
    return bytes;
  });
  return Buffer.concat([directory, ...images]);
}

export async function renderIcons(logo: string, type: IconType, page: string, version: string): Promise<ReadonlyMap<string, Asset>> {
  const files = new Map<string, Asset>();
  const picture = logoOf(logo);
  const size = picture && pictureSize(type, picture.bytes);
  if (!picture || !size || size.w > ICON_LIMIT || size.h > ICON_LIMIT) return files;
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const source = await loadImage(Buffer.from(picture.bytes)).catch(() => undefined);
  if (!source || source.width !== size.w || source.height !== size.h) return files;
  const png = (side: number) => {
    const canvas = createCanvas(side, side);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, side, side);
    return canvas.toBuffer("image/png");
  };
  files.set("favicon.ico", { type: "image/x-icon", bytes: favicon(png) });
  for (const side of PNG_SIDES) files.set(`icon-${side}.png`, { type: "image/png", bytes: Uint8Array.from(png(side)) });
  const manifest = await readFile(join(dirname(page), "manifest.webmanifest"), "utf8").catch(() => undefined);
  if (manifest) {
    const body = manifest.replace(/"\/icon-(192|512)\.png"/g, `"/icon-$1.png?v=${version}"`);
    files.set("manifest.webmanifest", { type: "application/manifest+json", bytes: new TextEncoder().encode(body) });
  }
  return files;
}
