import type { WidgetShape } from "../model.ts";

type Word = (key: string) => string;

const SHAPE_WORDS: Readonly<Record<WidgetShape, (t: Word) => string>> = {
  small: (t) => t("Small"),
  medium: (t) => t("Medium"),
  large: (t) => t("Large"),
  wide: (t) => t("Wide"),
  row: (t) => t("Full Row"),
};

export const shapeWord = (shape: WidgetShape, t: Word): string => SHAPE_WORDS[shape](t);
