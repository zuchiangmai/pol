import { fmt } from "@pol/ui/helpers";
import type { T } from "../face.ts";

const SCALE: Readonly<Record<string, number>> = { seconds: 60, bytes: 1_000_000, "usd-micros": 1_000_000 };
const scale = (unit: string): number => SCALE[unit] ?? 1;

/** A count in a meter's native unit, as the number a coordinator types: minutes, megabytes and dollars for the units counted finer. */
export const shownIn = (n: number, unit: string): number => Math.round((n / scale(unit)) * 100) / 100;

/** The number a coordinator typed, back in the meter's native unit. */
export const nativeOf = (n: number, unit: string): number => Math.round(n * scale(unit));

/** What a coordinator types a meter's amounts in. */
export function unitWord(t: T, unit: string): string {
  switch (unit) {
    case "tokens":
      return t("tokens", { $ctx: "Quota unit: tokens of an AI model" });
    case "seconds":
      return t("minutes", { $ctx: "Quota unit: minutes of audio" });
    case "images":
      return t("images", { $ctx: "Quota unit: generated pictures" });
    case "posts":
      return t("posts", { $ctx: "Quota unit: posts to a social platform" });
    case "shots":
      return t("screenshots", { $ctx: "Quota unit: screenshots of web pages" });
    case "calls":
      return t("calls", { $ctx: "Quota unit: calls to a service" });
    case "bytes":
      return "MB";
    case "usd-micros":
      return t("US dollars", { $ctx: "Quota unit: money, in US dollars" });
    default:
      return unit;
  }
}

/** A count in a meter's native unit, said for reading. */
export function amountIn(t: T, n: number, unit: string): string {
  switch (unit) {
    case "tokens":
      return t("{n} tokens", { n: fmt.number(n, { notation: "compact", maximumFractionDigits: 1 }) });
    case "seconds":
      return t("{n} min", { n: fmt.number(n / 60, { maximumFractionDigits: 1 }), $ctx: "Quota amount: minutes of audio" });
    case "images":
      return t("{n, plural, one {# image} other {# images}}", { n });
    case "posts":
      return t("{n, plural, one {# post} other {# posts}}", { n });
    case "shots":
      return t("{n, plural, one {# screenshot} other {# screenshots}}", { n });
    case "calls":
      return t("{n, plural, one {# call} other {# calls}}", { n });
    case "bytes":
      return n === 0 ? fmt.number(0, { style: "unit", unit: "megabyte", unitDisplay: "short" }) : fmt.bytes(n);
    case "usd-micros":
      return fmt.number(n / 1_000_000, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" });
    default:
      return `${fmt.number(n)} ${unit}`;
  }
}
