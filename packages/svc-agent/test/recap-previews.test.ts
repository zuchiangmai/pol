import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it, vi } from "vitest";
import { stageRecapPreviews } from "../src/recap-previews.ts";
import type { SandboxStagedFile } from "../src/sandbox.ts";

const stage = (path: string, bytes: Uint8Array): SandboxStagedFile => ({ path, bytes });
const packet = (pictures: object[]) =>
  stage("inputs/session.json", Buffer.from(JSON.stringify({ eventTitle: "Light", pictures, audio: { cid: "clip" }, repair: true })));
const read = (files: readonly SandboxStagedFile[]) =>
  JSON.parse(Buffer.from(files.find((f) => f.path === "inputs/session.json")?.bytes ?? []).toString());

function photo(color: string) {
  const canvas = createCanvas(640, 360);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 640, 360);
  return canvas.encodeSync("png");
}

describe("the editor's visual inputs", () => {
  it("opens a large talk with all its evidence and a bounded set of previews", async () => {
    const red = photo("red"),
      blue = photo("blue");
    const imgs = Array.from({ length: 64 }, (_, i) =>
      stage(i === 0 ? "inputs/visual-1.png" : `inputs/slide-${i}-1.png`, i % 2 ? blue : red),
    );
    const paths = imgs.map((f) => "/workspace/" + f.path);
    const pictures = [
      { asset: 1, path: paths[0], photo: "Stage" },
      ...paths.slice(1).map((path, i) => ({ asset: i + 2, slide: i + 1, notes: "Reading notes", embeddedImages: [path] })),
      { asset: 65, slide: 64, embeddedImages: [paths[3]] },
      { asset: 66, slide: 65, text: "Discussion" },
    ];
    const note = stage("inputs/recording.txt", Buffer.from("00:47 closing question"));
    const extra = stage("inputs/additional.png", red);
    const files = [packet(pictures), ...imgs, note, extra];
    const originals = files.map((f) => Buffer.from(f.bytes));
    const sent = await stageRecapPreviews(files);
    expect(sent.length).toBeLessThanOrEqual(11);
    expect(sent).toContain(note);
    expect(sent).toContain(extra);
    expect(sent.some((f) => f.path.startsWith("inputs/slide-"))).toBe(false);
    const sheets = sent.filter((f) => f.path.startsWith("inputs/review-"));
    expect(sheets.length).toBe(8);
    expect(sheets.reduce((n, f) => n + f.bytes.length, 0)).toBeLessThanOrEqual(640 * 1024);
    const manifest = read(sent);
    expect(manifest).toMatchObject({ eventTitle: "Light", audio: { cid: "clip" }, repair: true });
    expect(manifest.pictures).toHaveLength(66);
    expect(manifest.pictures[0]).toEqual({
      asset: 1,
      photo: "Stage",
      preview: { path: "/workspace/inputs/review-1.jpg", row: 1, column: 1 },
    });
    expect(manifest.pictures[1]).toEqual({
      asset: 2,
      slide: 1,
      notes: "Reading notes",
      embeddedPreviews: [{ path: "/workspace/inputs/review-1.jpg", row: 1, column: 2 }],
    });
    expect(manifest.pictures[63].embeddedPreviews[0]).toEqual({ path: "/workspace/inputs/review-8.jpg", row: 4, column: 2 });
    expect(manifest.pictures[64].embeddedPreviews).toEqual(manifest.pictures[3].embeddedPreviews);
    expect(manifest.pictures.at(-1)).toEqual(pictures.at(-1));
    const sheet = await loadImage(Buffer.from(sheets[0]?.bytes ?? []));
    const check = createCanvas(8, 16).getContext("2d");
    check.drawImage(sheet, 0, 0, 8, 16);
    expect(check.getImageData(2, 2, 1, 1).data[0]).toBeGreaterThan(220);
    expect(check.getImageData(6, 2, 1, 1).data[2]).toBeGreaterThan(220);
    for (const [i, file] of files.entries()) expect(Buffer.from(file.bytes).equals(originals[i] ?? Buffer.alloc(0))).toBe(true);
  });
  it("lets the editor read every slide in one batch of bounded line ranges", async () => {
    const pictures = Array.from({ length: 79 }, (_, index) => ({
      asset: index + 1,
      notes: "A longer paragraph. ".repeat(40) + "中文资料".repeat(45),
    }));
    const source = packet(pictures);
    const staged = await stageRecapPreviews([source]);
    const manifest = read(staged);
    expect(manifest.pictures).toEqual(pictures);
    expect(manifest.readRanges.length).toBeGreaterThan(1);
    expect(manifest.readRanges.length).toBeLessThan(6);
    const lines = Buffer.from(staged[0]?.bytes ?? [])
      .toString()
      .split("\n");
    expect(lines[0]).toContain("readRanges");
    const pages = manifest.readRanges.map(({ offset, limit }: { offset: number; limit: number }) => {
      const page = lines.slice(offset - 1, offset - 1 + limit);
      expect(limit).toBeLessThanOrEqual(2000);
      expect(Buffer.byteLength(page.join("\n"))).toBeLessThan(50 * 1024);
      return page;
    });
    expect(pages.flat()).toEqual(lines);
  });

  it("leaves a small packet alone and never strips unrelated inputs", async () => {
    const files = [packet([{ asset: 1, path: "/workspace/inputs/visual-1.png" }]), stage("inputs/visual-1.png", photo("black"))];
    expect(await stageRecapPreviews(files)).toBe(files);
    expect(await stageRecapPreviews(files.slice(1))).toEqual(files.slice(1));
  });
  it("keeps source text and asset numbers if the optional image decoder is unavailable", async () => {
    const input = [
      packet([{ asset: 1, path: "/workspace/inputs/visual-1.png", photo: "Outside", description: "Entrance" }]),
      stage("inputs/visual-1.png", Buffer.alloc(300_000)),
    ];
    vi.doMock("@napi-rs/canvas", () => {
      throw new Error("Image decoder unavailable");
    });
    try {
      const output = await stageRecapPreviews(input);
      expect(output).toHaveLength(1);
      expect(read(output).pictures).toEqual([{ asset: 1, photo: "Outside", description: "Entrance", previewUnavailable: true }]);
    } finally {
      vi.doUnmock("@napi-rs/canvas");
    }
  });
  it("bounds a single oversize image and omits unreadable previews without hiding the source", async () => {
    const good = photo("green");
    const image = Buffer.alloc(900000);
    good.copy(image);
    const broken = Buffer.from(good);
    broken.writeUInt32BE(100000, 16);
    const pictures = [
      { asset: 1, path: "/workspace/inputs/visual-1.png" },
      { asset: 2, slide: 1, embeddedImages: ["/workspace/inputs/slide-1-1.png", "/workspace/inputs/slide-1-2.png"] },
    ];
    const sent = await stageRecapPreviews([
      packet(pictures),
      stage("inputs/visual-1.png", image),
      stage("inputs/slide-1-1.png", broken),
      stage("inputs/slide-1-2.png", Buffer.from("<svg/>")),
    ]);
    expect(sent.length).toBe(2);
    expect(read(sent).pictures[0].preview).toBeDefined();
    expect(read(sent).pictures[1]).toEqual({ asset: 2, slide: 1, previewUnavailable: true });
  });
});
