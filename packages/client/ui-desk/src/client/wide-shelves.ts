import type { WidgetShape } from "../model.ts";

/** How many columns of widgets one page of the home holds on a computer. */
export const SHELF_COLUMNS = 4;
/** How many rows of widgets one page of the home holds on a computer. */
export const SHELF_ROWS = 3;

const WIDE_SPANS: Readonly<Record<WidgetShape, readonly [columns: number, rows: number]>> = {
  small: [1, 1],
  medium: [2, 1],
  large: [2, 2],
  wide: [3, 1],
  row: [4, 1],
};

/** How many cells of a computer's page a widget of this shape covers. Loaded with the computer's home only. */
export const wideCellsOf = (shape: WidgetShape): number => WIDE_SPANS[shape][0] * WIDE_SPANS[shape][1];

/** How many apps a computer's Dock holds after the passport; every app is also on the last page, 全部应用. */
export const DOCK_APPS = 8;
