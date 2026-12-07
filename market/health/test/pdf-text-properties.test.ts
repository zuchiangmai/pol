import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { imageShare } from "../src/client/lib/health/ocr/pdf-text.ts";

const OPS = {
  save: 1,
  restore: 2,
  transform: 3,
  paintFormXObjectBegin: 4,
  paintFormXObjectEnd: 5,
  paintImageXObject: 6,
  paintInlineImageXObject: 7,
  paintImageMaskXObject: 8,
  paintImageXObjectRepeat: 9,
  paintImageMaskXObjectRepeat: 10,
  paintInlineImageXObjectGroup: 11,
  paintImageMaskXObjectGroup: 12,
  showText: 13,
};

type Matrix = [number, number, number, number, number, number];
type Draw =
  | { kind: "image"; paint: number; m: Matrix }
  | { kind: "repeat"; sx: number; sy: number; at: [number, number][]; typed: boolean }
  | { kind: "maskRepeat"; m: Matrix; at: [number, number][]; typed: boolean }
  | { kind: "inlineGroup"; ms: Matrix[] }
  | { kind: "maskGroup"; ms: Matrix[] }
  | { kind: "text" }
  | { kind: "nest"; form: boolean; m: Matrix; kids: Draw[] };

interface Ops {
  fnArray: number[];
  argsArray: unknown[];
}

const det = (m: Matrix): number => m[0] * m[3] - m[1] * m[2];
const flat = (at: [number, number][], typed: boolean): unknown => (typed ? new Float32Array(at.flat()) : at.flat());

function emit(out: Ops, d: Draw): void {
  const push = (fn: number, args: unknown) => {
    out.fnArray.push(fn);
    out.argsArray.push(args);
  };
  if (d.kind === "text") push(OPS.showText, [[{ unicode: "A" }]]);
  else if (d.kind === "image") {
    push(OPS.save, null);
    push(OPS.transform, d.m);
    push(d.paint, ["img", 1, 1]);
    push(OPS.restore, null);
  } else if (d.kind === "repeat") push(OPS.paintImageXObjectRepeat, ["img", d.sx, d.sy, flat(d.at, d.typed)]);
  else if (d.kind === "maskRepeat") push(OPS.paintImageMaskXObjectRepeat, [{}, d.m[0], d.m[1], d.m[2], d.m[3], flat(d.at, d.typed)]);
  else if (d.kind === "inlineGroup") push(OPS.paintInlineImageXObjectGroup, [{}, d.ms.map((transform) => ({ transform }))]);
  else if (d.kind === "maskGroup") push(OPS.paintImageMaskXObjectGroup, [d.ms.map((transform) => ({ transform }))]);
  else {
    if (d.form) push(OPS.paintFormXObjectBegin, [d.m, [0, 0, 1, 1]]);
    else {
      push(OPS.save, null);
      push(OPS.transform, d.m);
    }
    for (const k of d.kids) emit(out, k);
    push(d.form ? OPS.paintFormXObjectEnd : OPS.restore, []);
  }
}

const opsOf = (draws: readonly Draw[]): Ops => {
  const out: Ops = { fnArray: [], argsArray: [] };
  for (const d of draws) emit(out, d);
  return out;
};

function areaOf(d: Draw, scale: number): number {
  if (d.kind === "text") return 0;
  if (d.kind === "image") return Math.abs(scale * det(d.m));
  if (d.kind === "repeat") return Math.abs(scale * d.sx * d.sy) * d.at.length;
  if (d.kind === "maskRepeat") return Math.abs(scale * det(d.m)) * d.at.length;
  if (d.kind === "inlineGroup" || d.kind === "maskGroup") return d.ms.reduce((n, m) => n + Math.abs(scale * det(m)), 0);
  return d.kids.reduce((n, k) => n + areaOf(k, scale * det(d.m)), 0);
}

function unfolded(d: Draw): Draw[] {
  const one = (m: Matrix): Draw => ({ kind: "image", paint: OPS.paintImageXObject, m });
  if (d.kind === "repeat") return d.at.map(([x, y]) => one([d.sx, 0, 0, d.sy, x, y]));
  if (d.kind === "maskRepeat") return d.at.map(([x, y]) => one([d.m[0], d.m[1], d.m[2], d.m[3], x, y]));
  if (d.kind === "inlineGroup" || d.kind === "maskGroup") return d.ms.map(one);
  if (d.kind === "nest") return [{ ...d, kids: d.kids.flatMap(unfolded) }];
  return [d];
}

const arbInt = fc.integer({ min: -4, max: 4 });
const arbMatrix: fc.Arbitrary<Matrix> = fc.tuple(arbInt, arbInt, arbInt, arbInt, arbInt, arbInt);
const arbAt = fc.array(fc.tuple(arbInt, arbInt), { minLength: 1, maxLength: 5 });
const arbImage: fc.Arbitrary<Draw> = fc.record({
  kind: fc.constant("image" as const),
  paint: fc.constantFrom(OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject),
  m: arbMatrix,
});
const arbFolded: fc.Arbitrary<Draw> = fc.oneof(
  fc.record({ kind: fc.constant("repeat" as const), sx: arbInt, sy: arbInt, at: arbAt, typed: fc.boolean() }),
  fc.record({ kind: fc.constant("maskRepeat" as const), m: arbMatrix, at: arbAt, typed: fc.boolean() }),
  fc.record({ kind: fc.constant("inlineGroup" as const), ms: fc.array(arbMatrix, { minLength: 1, maxLength: 4 }) }),
  fc.record({ kind: fc.constant("maskGroup" as const), ms: fc.array(arbMatrix, { minLength: 1, maxLength: 4 }) }),
);
const arbText: fc.Arbitrary<Draw> = fc.constant({ kind: "text" as const });

const drawsOf = (leaf: fc.Arbitrary<Draw>): fc.Arbitrary<Draw[]> =>
  fc.letrec<{ draw: Draw; list: Draw[] }>((tie) => ({
    draw: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      leaf,
      fc.record({ kind: fc.constant("nest" as const), form: fc.boolean(), m: arbMatrix, kids: tie("list") }),
    ),
    list: fc.array(tie("draw"), { maxLength: 4 }),
  })).list;

const arbPlainPage = drawsOf(fc.oneof(arbImage, arbText));
const arbFoldedPage = drawsOf(fc.oneof(arbImage, arbFolded, arbText));
const arbPageArea = fc.integer({ min: 1, max: 4000 });

describe("how much of a PDF page its images cover, over generated operator lists", () => {
  it("is the summed area of every image under the transforms around it, capped at the whole page (fix e6c7bdd64)", () => {
    fc.assert(
      fc.property(arbPlainPage, arbPageArea, (draws, pageArea) => {
        const area = draws.reduce((n, d) => n + areaOf(d, 1), 0);
        const share = imageShare(opsOf(draws), OPS, pageArea);
        expect(share).toBeCloseTo(Math.min(1, area / pageArea), 9);
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(1);
      }),
      { numRuns: 200 },
    );
  });

  it("counts repeated and grouped draws exactly as the same images drawn one by one, typed position lists included (fix 07ada894c)", () => {
    fc.assert(
      fc.property(arbFoldedPage, arbPageArea, (draws, pageArea) => {
        const folded = imageShare(opsOf(draws), OPS, pageArea);
        expect(folded).toBeCloseTo(imageShare(opsOf(draws.flatMap(unfolded)), OPS, pageArea), 9);
        expect(folded).toBeCloseTo(Math.min(1, draws.reduce((n, d) => n + areaOf(d, 1), 0) / pageArea), 9);
      }),
      { numRuns: 200 },
    );
  });
});
