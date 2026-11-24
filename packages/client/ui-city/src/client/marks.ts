// An installed app's mark, as on its tile: one of the city's pictures, which
// has its own ground, or a plain icon on one of the seven colours a listing
// picks from (market.ts COLORS).

import { isPicture } from "@pol/contract/market";

/** What an app's mark is made of: its icon, and the colour a plain icon stands on. */
export interface Marked {
  readonly icon: string;
  readonly color: string;
}

const APP_COLORS: Readonly<Record<string, { readonly c: string; readonly l: string }>> = {
  blue: { c: "#2e6fa6", l: "#eaf3fb" },
  ink: { c: "#14202b", l: "#dce3ea" },
  green: { c: "#3e7b3b", l: "#e4eccb" },
  violet: { c: "#4a3a7a", l: "#e4def5" },
  clay: { c: "#c8643c", l: "#fbe3d2" },
  teal: { c: "#1f6f6b", l: "#d2efea" },
  rose: { c: "#4e1f2b", l: "#f4d9df" },
};
const ICON_NAME = /^[aip]-[a-z]+$/;

/** The mark an app has none of its own: a sheet, on blue. */
export const NO_MARK: Marked = { icon: "a-sheet", color: "blue" };

/** The sprite an app's mark is drawn from. */
export const markIcon = (a: Marked): string => (ICON_NAME.test(a.icon) ? a.icon : "a-sheet");

/** The class of an app's mark: a picture's own name, which gives its ground; else "app". */
export const markClass = (a: Marked): string => (isPicture(a.icon) && ICON_NAME.test(a.icon) ? a.icon : "app");

/** The ground and ink of a plain icon (--c, --l); a picture has its own. */
export function markColors(a: Marked): { readonly c: string; readonly l: string } | undefined {
  if (isPicture(a.icon)) return undefined;
  return APP_COLORS[a.color] ?? APP_COLORS.blue;
}
