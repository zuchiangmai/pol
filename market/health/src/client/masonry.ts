import { useLayoutEffect, useState } from "react";

const SNAP = 48;

interface Slot {
  col: number;
  top: number;
}

export function placeCards(heights: readonly number[], cols: number, gap: number, snap: number): Slot[] {
  const n = Math.max(1, cols);
  const raw = Array.from({ length: n }, () => 0);
  const fixed: (number | null)[] = Array.from({ length: n }, () => null);
  return heights.map((height) => {
    const starts = startsOf(raw, fixed, snap);
    let col = 0;
    for (let c = 1; c < n; c++) if (at(starts, c) < at(starts, col)) col = c;
    const top = at(starts, col);
    for (let c = 0; c < n; c++) if (c !== col && fixed[c] === null && at(starts, c) === top) fixed[c] = top;
    raw[col] = top + Math.max(0, height) + gap;
    fixed[col] = null;
    return { col, top };
  });
}

const at = (xs: readonly number[], i: number): number => xs[i] ?? 0;

function startsOf(raw: readonly number[], fixed: readonly (number | null)[], snap: number): number[] {
  const starts = raw.map((r, c) => fixed[c] ?? r);
  const free = raw.map((_, c) => c).filter((c) => fixed[c] === null);
  free.sort((a, b) => at(raw, b) - at(raw, a) || a - b);
  let i = 0;
  while (i < free.length) {
    const line = at(raw, free[i] ?? 0);
    let j = i;
    while (j + 1 < free.length && line - at(raw, free[j + 1] ?? 0) <= snap) j++;
    for (let k = i; k <= j; k++) starts[free[k] ?? 0] = line;
    i = j + 1;
  }
  return starts;
}

export function useMasonry() {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const lay = () => {
      const items = [...box.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
      const style = getComputedStyle(box);
      const cols = Number.parseInt(style.getPropertyValue("--h-cols"), 10) || 1;
      for (const el of items) {
        el.style.gridColumn = "";
        el.style.gridRow = "";
      }
      if (cols < 2) {
        delete box.dataset.masonry;
        return;
      }
      box.dataset.masonry = "";
      const gap = Number.parseFloat(style.columnGap) || 0;
      const heights = items.map((el) => Math.max(1, el.offsetHeight));
      const slots = placeCards(heights, cols, gap, SNAP);
      items.forEach((el, i) => {
        const slot = slots[i];
        if (!slot) return;
        el.style.gridColumn = String(slot.col + 1);
        el.style.gridRow = `${slot.top + 1} / span ${heights[i]}`;
      });
    };
    const sizes = new ResizeObserver(lay);
    const watch = () => {
      sizes.disconnect();
      for (const el of box.children) sizes.observe(el);
      lay();
    };
    const kids = new MutationObserver(watch);
    kids.observe(box, { childList: true });
    watch();
    return () => {
      kids.disconnect();
      sizes.disconnect();
    };
  }, [box]);
  return setBox;
}
