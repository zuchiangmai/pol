import type { PolLoader } from "@pol/boot";
import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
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

/**
 * A way the whole page looks and is used, which a plugin offers and the person picks on this device: not only its
 * colours but which home screen it draws and how one moves between apps. The plugin that offers it draws it while
 * it is chosen and draws nothing of it otherwise.
 */
export interface Theme {
  /** What the device keeps; the same across versions. */
  readonly id: string;
  /** Where it stands among the themes offered: lower first. With none picked and no default offered, the first offered is in use. */
  readonly order: number;
  /** What it is called, in the person's words now: a word or two, which `sketch` shows rather than explains. */
  readonly title: () => string;
  /** What its home looks like, drawn as boxes: one sketch for a phone's screen, one for a computer's. */
  readonly sketch?: Sketch;
}

/** A box of a sketch, in its screen's units: where it stands and how large; with `cols` and `rows`, that many app icons. */
export type SketchBox = readonly [x: number, y: number, width: number, height: number, cols?: number, rows?: number];

/** A home drawn as boxes on a phone's screen, 30 wide by 52 high, and on a computer's, 64 wide by 40 high. */
export interface Sketch {
  readonly phone: readonly SketchBox[];
  readonly computer: readonly SketchBox[];
}

export interface ThemeService {
  /** The look now: the same object until it changes, then `theme/change` carries the new one. */
  getTheme(): ThemeSnapshot;
  /** Offers a theme for the person to pick; what it returns takes the offer back. Two offers of one ID throw. */
  offer(theme: Theme): () => void;
  /** The themes offered, in their order; `theme/themes` says when one is offered or taken back. */
  themes(): readonly Theme[];
  /**
   * The ID of the theme in use: the one picked on this device, else the page's default (Config `default`). While the
   * page's rows start it is that one even before its row offers it, so each row draws, or does not, what the page will
   * show and no other theme is drawn and taken back meanwhile. Once they have started, it is that one while it is
   * offered, else the first offered; "" with none. `theme/chosen` says when it turns.
   */
  chosen(): string;
  /** Picks the theme in use on this device and keeps the pick; false, and nothing changes, for one not offered. */
  choose(id: string): boolean;
  resetChoice(): void;
  /** Whether developer mode is enabled on this device; experimental themes are unlocked only while enabled. */
  developerMode(): boolean;
  /** Turns developer mode on or off on this device; turning it off clears any custom theme pick and returns to default. */
  setDeveloperMode(on: boolean): void;
}

declare module "cordis" {
  interface Context {
    theme: ThemeService;
  }
  interface Events {
    "theme/change"(snapshot: ThemeSnapshot): void;
    "theme/themes"(themes: readonly Theme[]): void;
    "theme/chosen"(id: string): void;
    "theme/home-ready"(id: string): void;
    "theme/dev-mode"(on: boolean): void;
  }
}

export const name = "ui-theme";
export const inject: string[] = [];
export const about = {
  title: "Theme",
  summary: "Light and dark, themes, icons, and illustrations",
  version: VERSION,
};

/** Where this device keeps the ID of the theme the person picked. */
export const PICKED = "pol.theme";

/** Where this device keeps whether developer mode is turned on. */
export const DEVELOPER_MODE = "pol.dev-mode";

/** Reads whether developer mode is turned on in storage. */
export function readDeveloperMode(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(DEVELOPER_MODE) === "1";
  } catch {
    return false;
  }
}

function storageOf(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function elementOf(markup: string): Element {
  const parsed = new DOMParser().parseFromString(markup, "text/html").body.firstElementChild;
  if (!parsed) throw new Error("ui-theme: a sprite came out empty");
  return document.adoptNode(parsed);
}

export interface ThemeConfig {
  /** The theme in use on a device where none was picked, by its ID; empty: the first offered. */
  readonly default: Volatile<string>;
}

export const Config = fields<ThemeConfig>({ default: field.volatile(field.string("")) });

export function apply(ctx: Context, config: LiveFields<ThemeConfig> = { default: "" }): void {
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

  const storage = storageOf();
  let devMode = readDeveloperMode(storage);
  let picked = ((): string => {
    try {
      return storage?.getItem(PICKED) ?? "";
    } catch {
      return "";
    }
  })();
  let offered: readonly Theme[] = [];
  const loader = ctx.get("loader") as PolLoader | undefined;
  let started = loader === undefined;
  const inUse = (): string => {
    const wanted = picked || readLive(config.default);
    if (!started && wanted !== "") return wanted;
    if (offered.some((one) => one.id === wanted)) return wanted;
    return offered[0]?.id ?? "";
  };
  let using = inUse();
  const settle = (): void => {
    const next = inUse();
    if (next === using) return;
    using = next;
    ctx.emit("theme/chosen", using);
  };
  const clearChoice = (): void => {
    picked = "";
    try {
      storage?.removeItem(PICKED);
    } catch {}
  };
  ctx.on("loader/volatile-update", () => {
    settle();
  });

  ctx.effect(() => {
    let gone = false;
    void loader?.await().then(() => {
      if (gone) return;
      started = true;
      settle();
    });
    return () => {
      gone = true;
    };
  }, "ui-theme.started");

  ctx.provide("theme", {
    getTheme: () => snapshot,
    offer: (theme) => {
      if (offered.some((one) => one.id === theme.id)) throw new Error(`ui-theme: the theme ${theme.id} is offered already`);
      offered = [...offered, theme].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      ctx.emit("theme/themes", offered);
      settle();
      return () => {
        if (!offered.includes(theme)) return;
        offered = offered.filter((one) => one !== theme);
        ctx.emit("theme/themes", offered);
        settle();
      };
    },
    themes: () => offered,
    chosen: () => using,
    choose: (id) => {
      if (!offered.some((one) => one.id === id)) return false;
      picked = id;
      try {
        storage?.setItem(PICKED, id);
      } catch {}
      settle();
      return true;
    },
    resetChoice: () => {
      clearChoice();
      settle();
    },
    developerMode: () => devMode,
    setDeveloperMode: (on) => {
      if (devMode === on) return;
      devMode = on;
      try {
        if (on) storage?.setItem(DEVELOPER_MODE, "1");
        else storage?.removeItem(DEVELOPER_MODE);
      } catch {}
      if (!on) clearChoice();
      ctx.emit("theme/dev-mode", devMode);
      settle();
    },
  } satisfies ThemeService);
}
