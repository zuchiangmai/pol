import type { LiveFields } from "@pol/boot/config";
import { utf8 } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { type FileDb, FileService, type FilesConfig, MemoryFileDb } from "../src/index.ts";
import { type Rig, rig } from "./rig.ts";

const PIC = "test/pic";
const FILES = {
  maxBytes: 4096,
  maxReadBytes: 8192,
  keep: "memory",
  name: "test-file-mime-sniff",
  tickMs: 20,
  recheckMs: 60_000,
  uploadMs: 400,
} satisfies LiveFields<FilesConfig>;

const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgSHkIAAGtAUZdJ/4+AAAAAElFTkSuQmCC", "base64"),
);
const JPEG_MIN = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const GIF_MIN = utf8("GIF89a\u0001\u0000\u0001\u0000\u0000\u0000\u0000;");
const WEBP_MIN = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const SVG_MIN = utf8('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
const PDF_MIN = utf8("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const PPTX_ZIP_MIN = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

let r: Rig;
afterEach(async () => {
  await r.stop();
});

async function withFiles(device: Context, db: FileDb): Promise<Context> {
  device.on("files/db", () => db);
  await device.use(FileService, FILES);
  return device;
}

async function asApp<T>(device: Context, fn: (ctx: Context) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  await device
    .intercept("files", { write: ["*/*"] })
    .intercept("keys", { types: [PIC] })
    .use({
      name: "mime-sniff-app",
      inject: ["files", "store"],
      apply(ctx: Context) {
        out = fn(ctx);
      },
    });
  return out;
}

async function blobTypeOf(url: string): Promise<string> {
  const res = await fetch(url);
  const blob = await res.blob();
  return blob.type;
}

test("FileService.show overrides poisoned image/svg+xml and generic octet-stream using magic bytes", async () => {
  r = await rig({ offline: true });
  await withFiles(r.device, new MemoryFileDb());

  const [png, jpeg, gif, webp, svg, pdf, zip] = await asApp(r.device, async (ctx) =>
    Promise.all([
      ctx.files.put(PNG_1X1, "application/octet-stream"),
      ctx.files.put(JPEG_MIN, "application/octet-stream"),
      ctx.files.put(GIF_MIN, "application/octet-stream"),
      ctx.files.put(WEBP_MIN, "application/octet-stream"),
      ctx.files.put(SVG_MIN, "application/octet-stream"),
      ctx.files.put(PDF_MIN, "application/octet-stream"),
      ctx.files.put(PPTX_ZIP_MIN, "application/octet-stream"),
    ]),
  );

  const shownPng = await r.device.files.show(png.cid, "image/svg+xml");
  const shownJpeg = await r.device.files.show(jpeg.cid, "image/svg+xml");
  const shownGif = await r.device.files.show(gif.cid, "image/svg+xml");
  const shownWebp = await r.device.files.show(webp.cid, "application/octet-stream");
  const shownSvg = await r.device.files.show(svg.cid, "application/octet-stream");
  const shownPdf = await r.device.files.show(pdf.cid, "image/svg+xml");
  const shownZip = await r.device.files.show(zip.cid, "image/svg+xml");

  try {
    expect(await blobTypeOf(shownPng?.url ?? "")).toBe("image/png");
    expect(await blobTypeOf(shownJpeg?.url ?? "")).toBe("image/jpeg");
    expect(await blobTypeOf(shownGif?.url ?? "")).toBe("image/gif");
    expect(await blobTypeOf(shownWebp?.url ?? "")).toBe("image/webp");
    expect(await blobTypeOf(shownSvg?.url ?? "")).toBe("image/svg+xml");
    expect(await blobTypeOf(shownPdf?.url ?? "")).toBe("application/pdf");
    expect(await blobTypeOf(shownZip?.url ?? "")).toBe("application/octet-stream");
  } finally {
    shownPng?.release();
    shownJpeg?.release();
    shownGif?.release();
    shownWebp?.release();
    shownSvg?.release();
    shownPdf?.release();
    shownZip?.release();
  }
});
