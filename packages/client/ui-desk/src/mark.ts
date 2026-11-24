// An app's mark on its tile: one of the city's pictures (p-…), which has its
// own ground in the theme's stylesheet, or a plain icon on one of the seven
// colours a listing picks from (packages/device market.ts COLORS). No DOM
// here: the tile draws what these say.

import { isPicture } from "@pol/contract/market";

/** The seven colours as a tile's ground (--c) and ink (--l). */
const APP_COLORS: Readonly<Record<string, { readonly c: string; readonly l: string }>> = {
  blue: { c: "#2e6fa6", l: "#eaf3fb" },
  ink: { c: "#14202b", l: "#dce3ea" },
  green: { c: "#3e7b3b", l: "#e4eccb" },
  violet: { c: "#4a3a7a", l: "#e4def5" },
  clay: { c: "#c8643c", l: "#fbe3d2" },
  teal: { c: "#1f6f6b", l: "#d2efea" },
  rose: { c: "#4e1f2b", l: "#f4d9df" },
};

/** The names the page's sprite has: a-… (apps' icons), i-… (the interface's), p-… (the city's pictures). */
const ICON_NAME = /^[aip]-[a-z]+$/;

export interface Marked {
  readonly icon: string;
  readonly color: string;
}

/** The sprite the tile shows: the app's own, or the plain sheet for a name the sprite does not have. */
export const markIcon = (app: Marked): string => (ICON_NAME.test(app.icon) ? app.icon : "a-sheet");

/** The tile's class for its ground: the picture's own, or `app` for a plain icon on a colour. */
export const markClass = (app: Marked): string => (isPicture(app.icon) && ICON_NAME.test(app.icon) ? app.icon : "app");

/** The ground and ink of a plain icon's tile; none for a picture, whose ground is its class's. */
export function markColors(app: Marked): { readonly c: string; readonly l: string } | undefined {
  if (isPicture(app.icon)) return undefined;
  return APP_COLORS[app.color] ?? APP_COLORS.blue;
}
