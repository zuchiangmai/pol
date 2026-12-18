import fc from "fast-check";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readInfo } from "../src/client/lib/health/dicom/image.ts";
import { DicomError, SYNTAX } from "../src/client/lib/health/dicom/parse.ts";
import { readFrame } from "../src/client/lib/health/dicom/pixels.ts";
import { groupSeries } from "../src/client/lib/health/dicom/series.ts";
import { edgesOf, paint, windowOf } from "../src/client/lib/health/dicom/show.ts";
import { createLoader, openScans } from "../src/client/scans/scan-files.ts";
import { makeDicom, makeLossless, type Tags, words, wrap } from "./dicom-make.ts";

const noJpeg = async () => {
  throw new Error("jpeg");
};
const AXIAL = "1\\0\\0\\0\\1\\0";
const at = (z: number, n: number, more: Tags = {}): Tags => ({
  524312: `1.2.3.4.${n}`,
  2097171: String(n),
  2097202: `0\\0\\${z}`,
  2097207: AXIAL,
  ...more,
});
const file = (b: Uint8Array<ArrayBuffer>, name = "IM1") => new File([b], name);

async function pixels(b: Uint8Array): Promise<number[]> {
  return Array.from((await readFrame(b, readInfo(b), 0, noJpeg)).data);
}

describe("reading a DICOM file", () => {
  it.each([SYNTAX.explicit, SYNTAX.implicit])("reads pixels and the values that turn them into HU (%s)", async (syntax) => {
    const b = makeDicom({ 2625618: "-1024", 2625619: "1", 2625616: "40\\500", 2625617: "400\\2000" }, words([0, 1024, 1064, 4000]), syntax);
    const info = readInfo(b);
    expect(info.planes[0]).toMatchObject({ slope: 1, intercept: -1024, window: { center: 40, width: 400 } });
    expect(await pixels(b)).toEqual([0, 1024, 1064, 4000]);
  });

  it("keeps the sign of samples stored in fewer bits than they are given", async () => {
    const b = makeDicom({ 2621697: 12, 2621699: 1 }, words([0x0fff, 0x0800, 5, 0xf001]));
    expect(await pixels(b)).toEqual([-1, -2048, 5, 1]);
  });

  it("reads run-length images", async () => {
    const head = new Uint8Array(64);
    new DataView(head.buffer).setUint32(0, 2, true);
    new DataView(head.buffer).setUint32(4, 64, true);
    new DataView(head.buffer).setUint32(8, 66, true);
    const body = new Uint8Array([...head, 253, 1, 3, 10, 20, 30, 40]);
    expect(await pixels(makeDicom({}, wrap([body]), SYNTAX.rle))).toEqual([266, 276, 286, 296]);
  });

  it("reads any lossless JPEG image back exactly", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(1, 4),
        fc
          .integer({ min: 1, max: 6 })
          .chain((cols) =>
            fc.tuple(
              fc.constant(cols),
              fc.array(fc.array(fc.integer({ min: 0, max: 65_535 }), { minLength: cols, maxLength: cols }), { minLength: 1, maxLength: 6 }),
            ),
          ),
        async (predictor, [cols, rows]) => {
          const flat = rows.flat();
          const b = makeDicom(
            { 2621456: rows.length, 2621457: cols },
            wrap([makeLossless(flat, rows.length, cols, predictor)]),
            SYNTAX.lossless1,
          );
          expect(await pixels(b)).toEqual(flat);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("refuses cut-off or damaged files with its own error, never a crash or wrong pixels", async () => {
    const whole = makeDicom({}, wrap([makeLossless([1, 2, 3, 4], 2, 2)]), SYNTAX.lossless1);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: whole.length - 1 }), async (n) => {
        const r = await pixels(whole.slice(0, n)).catch((e: unknown) => e);
        expect(r instanceof DicomError || JSON.stringify(r) === "[1,2,3,4]").toBe(true);
      }),
    );
    await expect(pixels(makeDicom({}, words([1, 2])))).rejects.toMatchObject({ code: "broken" });
  });
});

describe("opening what a hospital hands out", () => {
  const scan = [3, 1, 2].map((n) => makeDicom(at(n * 5, 10 - n), words([n, n, n, n])));

  it("orders slices by where they lie in the body, not by file or number", async () => {
    const got = await openScans(scan.map((b) => file(b)));
    expect(got.series).toHaveLength(1);
    expect(got.series[0]?.slices.map((s) => s.plane.position?.[2])).toEqual([5, 10, 15]);
    const load = createLoader(2, noJpeg);
    for (const [i, s] of (got.series[0]?.slices ?? []).entries()) expect((await load(s)).data[0]).toBe(i + 1);
  });

  it("opens a zip of the disc, passing over the viewer program and counting a file twice on it once", async () => {
    const disc = zipSync({
      "DICOM/A": scan[0] as Uint8Array,
      "DICOM/B": scan[1] as Uint8Array,
      "COPY/B": scan[1] as Uint8Array,
      "VIEWER.EXE": new Uint8Array(900),
      DICOMDIR: makeDicom({}, null),
    });
    const got = await openScans([file(disc as Uint8Array<ArrayBuffer>, "disc.zip")]);
    expect(got).toMatchObject({ skipped: 0, unsupported: 0 });
    expect(got.series[0]?.slices).toHaveLength(2);
    expect((await createLoader(2, noJpeg)(got.series[0]?.slices[1] as never)).data[0]).toBe(3);
  });

  it("says how many files it could not show", async () => {
    const jp2 = makeDicom(at(1, 1), wrap([new Uint8Array(4)]), "1.2.840.10008.1.2.4.90");
    const cut = makeDicom(at(1, 1), null).slice(0, 200);
    expect(await openScans([file(jp2), file(cut), file(new Uint8Array(500))])).toEqual({ series: [], skipped: 1, unsupported: 1 });
  });

  it("keeps different series apart", () => {
    const info = (tags: Tags) => ({ src: 0, info: readInfo(makeDicom(tags, words([0, 0, 0, 0]))) });
    expect(groupSeries([info(at(1, 1)), info(at(1, 2, { 2097166: "9.9" }))]).map((s) => s.slices.length)).toEqual([1, 1]);
  });
});

describe("drawing", () => {
  const frame = { rows: 1, cols: 3, color: false, data: new Int16Array([-160, 40, 240]) };
  const plane = { slope: 1, intercept: 0, window: null, position: null, orientation: null, spacing: null };
  const reds = (x: Uint8ClampedArray) => [x[0], x[4], x[8]];

  it("maps the window to black, middle grey and white, and turns it round for MONOCHROME1", () => {
    expect(reds(paint(frame, plane, { center: 40, width: 400 }, "MONOCHROME2"))).toEqual([0, 128, 255]);
    expect(reds(paint(frame, plane, { center: 40, width: 400 }, "MONOCHROME1"))).toEqual([255, 127, 0]);
  });

  it("falls back to the image's own range when the file names no window", () => {
    expect(windowOf(frame, plane)).toEqual({ center: 40, width: 400 });
  });

  it("marks the patient's left on the right of an axial image", () => {
    expect(edgesOf([1, 0, 0, 0, 1, 0])).toEqual({ left: "R", right: "L", top: "A", bottom: "P" });
    expect(edgesOf([0, 1, 0, 0, 0, -1])).toEqual({ left: "A", right: "P", top: "S", bottom: "I" });
    expect(edgesOf(null)).toBeNull();
  });
});
