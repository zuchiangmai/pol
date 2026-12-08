import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { placeCards } from "../src/client/masonry.ts";

const GAP = 16;
const SNAP = 48;

describe("placeCards", () => {
  it("fills the first row left to right", () => {
    expect(placeCards([300, 200, 400], 3, GAP, SNAP)).toEqual([
      { col: 0, top: 0 },
      { col: 1, top: 0 },
      { col: 2, top: 0 },
    ]);
  });

  it("aligns the next row like a grid when the heights are close", () => {
    const slots = placeCards([500, 520, 530, 100, 100, 100], 3, GAP, SNAP);
    expect(slots.slice(3)).toEqual([
      { col: 0, top: 546 },
      { col: 1, top: 546 },
      { col: 2, top: 546 },
    ]);
  });

  it("aligns the close columns and lets a much taller one flow on", () => {
    const slots = placeCards([455, 499, 613, 566, 656, 608], 3, GAP, SNAP);
    expect(slots.slice(3)).toEqual([
      { col: 0, top: 515 },
      { col: 1, top: 515 },
      { col: 2, top: 629 },
    ]);
  });

  it("lets a much shorter column take the next card without waiting", () => {
    const slots = placeCards([300, 500, 520, 100], 3, GAP, SNAP);
    expect(slots[3]).toEqual({ col: 0, top: 316 });
    const next = placeCards([300, 500, 520, 100, 100, 100], 3, GAP, SNAP);
    expect(next.slice(4)).toEqual([
      { col: 0, top: 432 },
      { col: 0, top: 548 },
    ]);
  });

  it("groups close bottoms from the lowest one up without chaining", () => {
    const slots = placeCards([500, 540, 580, 10, 10, 10], 3, GAP, SNAP);
    expect(slots.slice(3)).toEqual([
      { col: 0, top: 516 },
      { col: 0, top: 542 },
      { col: 0, top: 596 },
    ]);
  });

  it("keeps a started row's line when a new bottom lands close to it", () => {
    const slots = placeCards([500, 520, 900, 10, 10], 3, GAP, SNAP);
    expect(slots.slice(3)).toEqual([
      { col: 0, top: 536 },
      { col: 1, top: 536 },
    ]);
  });

  it("treats a gap exactly at the threshold as close", () => {
    const slots = placeCards([500, 548, 10], 2, GAP, SNAP);
    expect(slots[2]).toEqual({ col: 0, top: 564 });
  });

  it("puts every card in one column when there is one column", () => {
    expect(placeCards([100, 200], 1, GAP, SNAP)).toEqual([
      { col: 0, top: 0 },
      { col: 0, top: 116 },
    ]);
  });

  it("never overlaps a card and never leaves more than the threshold under one", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 900 }), { maxLength: 14 }), fc.integer({ min: 1, max: 4 }), (heights, cols) => {
        const slots = placeCards(heights, cols, GAP, SNAP);
        const bottom = Array.from({ length: cols }, () => 0);
        slots.forEach((slot, i) => {
          const open = bottom[slot.col] ?? 0;
          expect(slot.top).toBeGreaterThanOrEqual(open);
          expect(slot.top - open).toBeLessThanOrEqual(SNAP);
          bottom[slot.col] = slot.top + (heights[i] ?? 0) + GAP;
        });
      }),
    );
  });
});
