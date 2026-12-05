import type { WidgetShape } from "../model.ts";

type Word = (key: string) => string;

const SHAPE_WORDS: Readonly<Record<WidgetShape, (t: Word) => string>> = {
  small: (t) => t("Small"),
  medium: (t) => t("Medium"),
  large: (t) => t("Large"),
  wide: (t) => t("Wide"),
  row: (t) => t("Full Row"),
};

/** What a widget's shape is called where the person picks one: 小, 中, 大, 宽, 整行. */
export const shapeWord = (shape: WidgetShape, t: Word): string => SHAPE_WORDS[shape](t);
