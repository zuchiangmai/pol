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
    "theme/change"(snapshot: ThemeSnapshot): void;
  }
}

export const name = "ui-theme";
export const inject: string[] = [];
export const about = { title: "Appearance", summary: "Light and dark themes, icons, and illustrations", version: VERSION };

function elementOf(markup: string): Element {
  const parsed = new DOMParser().parseFromString(markup, "text/html").body.firstElementChild;
  if (!parsed) throw new Error("ui-theme: a sprite came out empty");
  return document.adoptNode(parsed);
}

export function apply(ctx: Context): void {
  const page = typeof document === "undefined" ? undefined : document.documentElement;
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
