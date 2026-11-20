// The page's look, as dsh's `ui-theme` row gives it (ARCHITECTURE.md "React
// 层"): `ctx.theme.getTheme()` says whether the page is light or dark, and a
// `theme/change` event says when that changes. As in dsh, the service only
// senses and tells; it paints nothing. What it senses is pol's own: the
// system's colour scheme, unless `<html data-theme>` says light or dark (the
// rule the style sheets follow, tokens.css).
//
// dsh's row also puts its icon sprite in the document; so does this one, with
// pol's: the design's icons (icons.ts) and V0.2's pictures (art.ts), with the
// rules that give each picture's tile its colours.
//
// dsh's theme registry (themes plugins register, token overrides, font sizes,
// a settings form) is not taken: pol's palette is V0.2's style sheets, which
// stay as they are, and pol has no setting for it. Its variables are this
// package's tokens.css, on the page from this module on, as dsh's ui-theme
// puts its global styles.

import type { Context } from "cordis";
import "./tokens.css";
import { ART_SPRITE, ART_STYLE } from "./art.ts";
import { SPRITE } from "./icons.ts";
import { VERSION } from "./version.ts";

export type ColorScheme = "light" | "dark";

/** The page's look at one moment; the same object until the next change. Field names are dsh's. */
export interface ThemeSnapshot {
  /** What the page is asked for: the system's scheme, or the one `<html data-theme>` names. */
  readonly preference: "system" | ColorScheme;
  /** The theme in use, the system's scheme resolved. */
  readonly active: { readonly id: ColorScheme; readonly colorScheme: ColorScheme };
  /** One more on each change. */
  readonly revision: number;
}

export interface ThemeService {
  /** The look now: the same object until it changes, then `theme/change` carries the new one. */
  getTheme(): ThemeSnapshot;
}

declare module "cordis" {
  interface Context {
    theme: ThemeService;
  }
  interface Events {
    /** The page turned light or dark: the system's scheme changed, or `<html data-theme>` did. */
    "theme/change"(snapshot: ThemeSnapshot): void;
  }
}

export const name = "ui-theme";
export const inject: string[] = [];
export const about = { title: "外观", summary: "明暗，以及页面上的图标和图", version: VERSION };

/** A piece of markup the page itself holds, as an element of this document. Never anything a record or an app gave. */
function elementOf(markup: string): Element {
  const parsed = new DOMParser().parseFromString(markup, "text/html").body.firstElementChild;
  if (!parsed) throw new Error("ui-theme: a sprite came out empty");
  return document.adoptNode(parsed);
}

export function apply(ctx: Context): void {
  const page = typeof document === "undefined" ? undefined : document.documentElement;
  // A tree started where nothing is drawn has no media queries; it is light, as the style sheets are by default.
  const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
  const preferenceOf = (): ThemeSnapshot["preference"] => {
    const asked = page?.getAttribute("data-theme");
    return asked === "light" || asked === "dark" ? asked : "system";
  };
  const resolve = (revision: number): ThemeSnapshot => {
    const preference = preferenceOf();
    const id: ColorScheme = preference === "system" ? (media?.matches ? "dark" : "light") : preference;
    return { preference, active: { id, colorScheme: id }, revision };
  };
  let snapshot = resolve(0);
  const sense = (): void => {
    const next = resolve(snapshot.revision + 1);
    if (next.preference === snapshot.preference && next.active.id === snapshot.active.id) return;
    snapshot = next;
    ctx.emit("theme/change", snapshot);
  };

  ctx.effect(() => {
    media?.addEventListener("change", sense);
    const watcher = page && typeof MutationObserver === "function" ? new MutationObserver(sense) : undefined;
    if (page) watcher?.observe(page, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      media?.removeEventListener("change", sense);
      watcher?.disconnect();
    };
  }, "ui-theme.sense");

  // The sprites go first in the body, the pictures' sprite before the icons', as the shell put them there.
  ctx.effect(() => {
    if (typeof document === "undefined") return () => {};
    const icons = elementOf(SPRITE);
    const pictures = elementOf(ART_SPRITE);
    const colours = Object.assign(document.createElement("style"), { textContent: ART_STYLE });
    document.body.prepend(pictures, icons);
    document.head.append(colours);
    return () => {
      icons.remove();
      pictures.remove();
      colours.remove();
    };
  }, "ui-theme.sprites");

  ctx.provide("theme", { getTheme: () => snapshot } satisfies ThemeService);
}
