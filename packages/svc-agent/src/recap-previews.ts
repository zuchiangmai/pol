import { asArray, asObject } from "@pol/svc-kit";
import { sessionBytes } from "./recap-reading.ts";
import type { SandboxStagedFile } from "./sandbox.ts";

const PREVIEW_LIMIT_BYTES = 80 * 1024;
const INPUT_LIMIT_PIXELS = 16_000_000;
const COLUMNS = 2;
const CELLS = 8;
const photoPath = /^inputs\/(?:visual-\d+|slide-\d+-\d+)\.(?:jpg|jpeg|png|gif|webp)$/;

type Cell = { path: string; row: number; column: number };

async function previewSheet(group: readonly SandboxStagedFile[], index: number, cells: Map<string, Cell>) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const { imageSize } = await import("image-size");
  const width = 448;
  const height = 288;
  const canvas = createCanvas(width * COLUMNS, height * Math.ceil(group.length / COLUMNS));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const path = `inputs/review-${index}.jpg`;
  const entries = new Map<string, Cell>();
  for (const [i, file] of group.entries()) {
    const row = Math.floor(i / COLUMNS);
    const column = i % COLUMNS;
    try {
      const meta = imageSize(file.bytes);
      if (
        !["jpg", "png", "gif", "webp"].includes(meta.type ?? "") ||
        !meta.width ||
        !meta.height ||
        meta.width * meta.height > INPUT_LIMIT_PIXELS
      )
        continue;
      const image = await loadImage(Buffer.from(file.bytes));
      if (!image.width || !image.height) continue;
      const scale = Math.min((width - 6) / image.width, (height - 6) / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      ctx.drawImage(image, column * width + (width - w) / 2, row * height + (height - h) / 2, w, h);
      entries.set(`/workspace/${file.path}`, { path: `/workspace/${path}`, row: row + 1, column: column + 1 });
    } catch {}
  }
  if (!entries.size) return;
  for (const quality of [78, 52, 30, 16]) {
    const bytes = await canvas.encode("jpeg", quality);
    if (bytes.byteLength > PREVIEW_LIMIT_BYTES) continue;
    for (const [name, cell] of entries) cells.set(name, cell);
    return { path, bytes };
  }
}

export async function stageRecapPreviews(files: readonly SandboxStagedFile[]): Promise<readonly SandboxStagedFile[]> {
  const manifest = files.find((f) => f.path === "inputs/session.json");
  if (!manifest) return files;
  const packet = asObject(JSON.parse(Buffer.from(manifest.bytes).toString("utf8")));
  const pictures = asArray(packet?.pictures)?.map(asObject);
  if (!packet || !pictures) return files;
  const refs = new Set(pictures.flatMap((pic) => [pic?.path, ...(asArray(pic?.embeddedImages) ?? [])]));
  const visuals = files.filter((f) => photoPath.test(f.path) && refs.has(`/workspace/${f.path}`));
  if (visuals.length <= CELLS && visuals.reduce((sum, file) => sum + file.bytes.byteLength, 0) <= 256 * 1024) {
    if (manifest.bytes.length < 40 * 1024) return files;
    return files.map((file) => (file === manifest ? { path: manifest.path, bytes: sessionBytes(packet) } : file));
  }
  const cells = new Map<string, Cell>();
  const remaining = files.filter((f) => !visuals.includes(f) && f !== manifest);
  for (let i = 0; i < visuals.length; i += CELLS) {
    const sheet = await previewSheet(visuals.slice(i, i + CELLS), 1 + i / CELLS, cells).catch(() => undefined);
    if (sheet) remaining.push(sheet);
  }
  for (const pic of pictures) {
    if (!pic) continue;
    if (typeof pic.path === "string") {
      const preview = cells.get(pic.path);
      if (preview) pic.preview = preview;
      else pic.previewUnavailable = true;
      delete pic.path;
    }
    const paths = asArray(pic.embeddedImages);
    if (paths) {
      const previews = paths.flatMap((path) => (typeof path === "string" ? (cells.get(path) ?? []) : []));
      if (previews.length) pic.embeddedPreviews = previews;
      if (previews.length < paths.length) pic.previewUnavailable = true;
      delete pic.embeddedImages;
    }
  }
  return [{ path: manifest.path, bytes: sessionBytes(packet) }, ...remaining];
}
