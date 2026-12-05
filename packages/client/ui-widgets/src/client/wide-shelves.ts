import type { ScreenGrid } from "../home.ts";
import type { WidgetShape } from "../model.ts";

const WIDE_SPANS: Readonly<Record<WidgetShape, readonly [columns: number, rows: number]>> = {
  small: [1, 1],
  medium: [2, 1],
  large: [2, 2],
  wide: [3, 1],
  row: [4, 1],
};

/** How many columns and rows of a computer's page a widget of this shape covers. Loaded with the computer's home only. */
export const wideSpansOf = (shape: WidgetShape): readonly [columns: number, rows: number] => WIDE_SPANS[shape];

/** A computer's page of widgets: four columns, three rows, a widget filling a hole another left as the grid does. */
export const SHELF_GRID: ScreenGrid = { columns: 4, rows: 3, spans: wideSpansOf, dense: true };

/** How many apps a computer's Dock holds after the passport; every app is also on the last page, 全部应用. */
export const DOCK_APPS = 8;
