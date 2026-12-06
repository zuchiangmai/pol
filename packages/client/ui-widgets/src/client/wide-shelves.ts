import type { ScreenGrid } from "../home.ts";
import type { WidgetShape } from "../model.ts";

const WIDE_SPANS: Readonly<Record<WidgetShape, readonly [columns: number, rows: number]>> = {
  small: [1, 1],
  medium: [2, 1],
  large: [2, 2],
  wide: [3, 1],
  row: [4, 1],
};

export const wideSpansOf = (shape: WidgetShape): readonly [columns: number, rows: number] => WIDE_SPANS[shape];

export const SHELF_GRID: ScreenGrid = { columns: 4, rows: 3, spans: wideSpansOf, dense: true };

export const DOCK_APPS = 8;
