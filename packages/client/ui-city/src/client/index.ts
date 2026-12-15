import { cell, type Source } from "@pol/app-kit/source";
import type { PolLoader } from "@pol/boot";
import type { AppCommandBus } from "@pol/contract/app";
import { appTitle, domain } from "@pol/locale/words";
import { defineStore } from "@pol/ui/helpers";
import type { LayoutService } from "@pol/ui-layout";
import type { Context } from "cordis";
import type { UiCityService } from "../index.ts";
import type { CityMarkFace, CitySheetFace, CitySheetUi, CityWords, CommandPaletteFace, CommandPaletteUi, SwitchApp } from "../model.ts";
import { CityBar, CityButton, CityLine, CitySearch, CitySwitcherPart } from "./bar.tsx";
import { CommandPaletteView, isAppleShortcutPlatform, matchesCommandShortcut, shortcutHint } from "./command.tsx";
import { searchWatcher } from "./search-watch.ts";
import { CitySheetView } from "./sheet.tsx";
import "@pol/ui-kit/kiln.css";
import "./city.css";
import "./search.css";

export const inject = ["slots", "layout", "uiCity"];

interface InstalledLike {
  readonly id: string;
  readonly name: string;
  readonly publisher?: string;
  readonly byDefault?: boolean;
  readonly title: string;
  readonly icon: string;
  readonly color: string;
  readonly enabled?: boolean;
  readonly desk?: boolean;
  readonly error?: string;
  readonly for?: readonly string[];
}

interface AppsLike {
  list(): readonly InstalledLike[];
}

const sameApps = (a: readonly SwitchApp[], b: readonly SwitchApp[]): boolean =>
  a.length === b.length &&
  a.every(
    (x, i) =>
      x.id === b[i]?.id &&
      x.name === b[i]?.name &&
      x.publisher === b[i]?.publisher &&
      x.title === b[i]?.title &&
      x.icon === b[i]?.icon &&
      x.color === b[i]?.color &&
      x.path === b[i]?.path &&
      x.for.length === b[i]?.for.length &&
      x.for.every((role, j) => role === b[i]?.for[j]),
  );

function switchAppsOf(ctx: Context, layout: LayoutService): Source<readonly SwitchApp[]> {
  const apps = cell<readonly SwitchApp[]>([]);
  const read = (): void => {
    const list = (ctx.get("apps", false) as AppsLike | undefined)?.list() ?? [];
    const next: SwitchApp[] = [];
    for (const app of list) {
      if (app.enabled === false || app.desk === false || app.error !== undefined) continue;
      const publisher = app.publisher ?? "pol";
      next.push({
        id: app.id,
        name: app.name,
        ...(app.publisher ? { publisher: app.publisher } : {}),
        title: publisher === "pol" ? appTitle(app.name, app.title) : app.title,
        icon: app.icon,
        color: app.color,
        path: layout.appBase({
          id: app.id,
          name: app.name,
          publisher,
          byDefault: app.byDefault ?? false,
        }),
        for: app.for ?? [],
      });
    }
    if (!sameApps(apps.getSnapshot(), next)) apps.set(next);
  };
  ctx.on("apps/changed", read);
  ctx.on("locale/change", read);
  ctx.on("internal/service", (name) => {
    if (name === "apps") read();
  });
  read();
  return {
    getSnapshot: apps.getSnapshot,
    subscribe(listener) {
      const off = apps.subscribe(listener);
      read();
      return off;
    },
  };
}

function detectAppleHost(): boolean {
  if (typeof navigator === "undefined") return false;
  const uaData = (navigator as Navigator & { readonly userAgentData?: { readonly platform?: string } }).userAgentData;
  const platform = uaData?.platform ?? navigator.platform ?? "";
  return isAppleShortcutPlatform(platform, navigator.userAgent ?? "");
}

export function apply(ctx: Context): void {
  const model = (ctx.uiCity as UiCityService).model;
  const words: CityWords = {
    os: domain("os"),
    kernel: domain("kernel"),
    passport: domain("passport"),
    "pol-passport": domain("pol-passport"),
  };
  const preload = (appName: string): void => {
    const apps = ctx.get("apps", false) as { warmByName?: (name: string) => void } | undefined;
    apps?.warmByName?.(appName);
    const loader = ctx.get("loader") as PolLoader | undefined;
    const client = `@pol-market/${appName}/client`;
    if (loader?.has(client)) void loader.import(client).catch(() => undefined);
  };
  const activate = (appName: string): void => {
    const apps = ctx.get("apps", false) as { activateByName?: (name: string) => Promise<void> } | undefined;
    if (apps?.activateByName) void apps.activateByName(appName);
    else preload(appName);
  };
  const switchApps = switchAppsOf(ctx, ctx.layout);
  const commandOpen = cell(false);
  const viewportWidth = cell(typeof window === "undefined" ? 1280 : window.innerWidth || 1280);
  const apple = detectAppleHost();
  const shortcut = shortcutHint(apple);

  ctx.effect(() => {
    if (typeof window === "undefined") return () => undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!matchesCommandShortcut(event, apple)) return;
      event.preventDefault();
      commandOpen.set(!commandOpen.getSnapshot());
    };
    const onResize = (): void => {
      const next = window.innerWidth || 1280;
      if (viewportWidth.getSnapshot() !== next) viewportWidth.set(next);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, "ui-city.command-shortcut");

  const search = { openCommand: () => commandOpen.set(true), shortcut, shortcutKeys: apple ? "Meta+K" : "Control+K" };
  const mark: CityMarkFace = {
    hooks: { mark: model.sources.mark, switchApps, navigation: ctx.layout.navigation, sheet: model.sources.sheet, viewportWidth },
    words,
    open: model.open,
    need: model.need,
    back: () => ctx.layout.back(),
    preload,
    activate,
    openCommand: search.openCommand,
    shortcut,
  };
  ctx.slots.registerFactory({ name: "city.bar", scope: "root", locale: "pol-shell", inject: () => mark }, CityBar);
  ctx.slots.registerFactory({ name: "city.switcher", scope: "root", locale: "pol-shell", inject: () => mark }, CitySwitcherPart);
  ctx.slots.registerFactory({ name: "city.search", scope: "root", locale: "pol-shell", inject: () => search }, CitySearch);
  ctx.slots.registerFactory({ name: "city.line", scope: "root", inject: () => mark }, CityLine);
  ctx.slots.registerFactory({ name: "city.button", scope: "root", locale: "pol-shell", inject: () => mark }, CityButton);

  const sheet: CitySheetFace = {
    hooks: { sheet: model.sources.sheet },
    words,
    close: model.close,
    go: model.go,
    forget: model.forget,
    look: model.look,
    goTo: model.goTo,
    pick: model.pick,
    join: model.join,
    ...(model.signIn ? { signIn: model.signIn } : {}),
    need: model.need,
  };
  const store = defineStore({
    init: (): CitySheetUi => ({ typed: "", joinNote: "" }),
    actions: {
      type(state: CitySheetUi, text: string) {
        state.typed = text;
      },
      note(state: CitySheetUi, text: string) {
        state.joinNote = text;
      },
    },
  });
  const commandFace: CommandPaletteFace = {
    chatHome: () => ctx.get("theme", false)?.chosen() === "pol.agent",
    searchBus: () => ctx.get("commandBus", false) as AppCommandBus | undefined,
    watchSearch: searchWatcher(ctx),
    hooks: { commandOpen, mark: model.sources.mark, switchApps, navigation: ctx.layout.navigation },
    close: () => commandOpen.set(false),
    shortcut,
    preload,
  };
  const commandStore = defineStore({
    init: (): CommandPaletteUi => ({ query: "", active: "" }),
    actions: {
      setQuery(state: CommandPaletteUi, query: string) {
        state.query = query;
        state.active = "";
      },
      setActive(state: CommandPaletteUi, key: string) {
        state.active = key;
      },
      reset(state: CommandPaletteUi) {
        state.query = "";
        state.active = "";
      },
    },
  });
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register(
      { name: "shell.overlay", id: "city-sheet", order: 10, locale: "pol-shell", store, inject: () => sheet },
      CitySheetView,
    ),
  );
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register(
      { name: "shell.overlay", id: "city-command", order: 20, locale: "pol-shell", store: commandStore, inject: () => commandFace },
      CommandPaletteView,
    ),
  );
}
