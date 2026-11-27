// The city's interface (the row ui-city's browser half, as dsh's ui-session
// keeps its own in src/client): the city's sheet over every page, in
// shell.overlay, and three Component Factories other pages draw with
// `renderFactorySlot` (dsh's reusable parts; their types are in @pol/ui
// dsh.ts): city.bar, a page's bar with the city's word at its end; city.line,
// the line under it; city.button, the desktop's city button. Each is handed
// the city's model (../state.ts, the service's) and the words of the domains
// it says sentences in where they were said first. Once this plugin unloads,
// with the row, the sheet and the factories go, and a page draws the
// factory's fallback.

import { cell, type Source } from "@pol/app-kit/source";
import type { PolLoader } from "@pol/boot";
import { domain } from "@pol/locale/words";
import { defineStore } from "@pol/ui/helpers";
import type { LayoutService } from "@pol/ui-layout";
import type { Context } from "cordis";
import type { UiCityService } from "../index.ts";
import type { CityMarkFace, CitySheetFace, CitySheetUi, CityWords, SwitchApp } from "../model.ts";
import { CityBar, CityButton, CityLine, CitySwitcherPart } from "./bar.tsx";
import { CitySheetView } from "./sheet.tsx";
import "@pol/ui-kit/kiln.css";
import "./city.css";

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
      next.push({
        id: app.id,
        name: app.name,
        title: app.title,
        icon: app.icon,
        color: app.color,
        path: layout.appBase({
          id: app.id,
          name: app.name,
          publisher: app.publisher ?? "pol",
          byDefault: app.byDefault ?? false,
        }),
        for: app.for ?? [],
      });
    }
    if (!sameApps(apps.getSnapshot(), next)) apps.set(next);
  };
  ctx.on("apps/changed", read);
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

export function apply(ctx: Context): void {
  const model = (ctx.uiCity as UiCityService).model;
  const words: CityWords = {
    os: domain("os"),
    kernel: domain("kernel"),
    passport: domain("passport"),
    "pol-passport": domain("pol-passport"),
    kiln: domain("kiln"),
  };
  const preload = (appName: string): void => {
    const apps = ctx.get("apps", false) as { warmByName?: (name: string) => void } | undefined;
    apps?.warmByName?.(appName);
    const loader = ctx.get("loader") as PolLoader | undefined;
    const client = `@pol-market/${appName}/client`;
    if (loader?.has(client)) void loader.import(client).catch(() => undefined);
  };
  const mark: CityMarkFace = {
    hooks: { mark: model.sources.mark, switchApps: switchAppsOf(ctx, ctx.layout), sheet: model.sources.sheet },
    words,
    open: model.open,
    need: model.need,
    back: () => ctx.layout.back(),
    preload,
  };
  ctx.slots.registerFactory({ name: "city.bar", scope: "root", locale: "pol-shell", inject: () => mark }, CityBar);
  ctx.slots.registerFactory({ name: "city.switcher", scope: "root", locale: "pol-shell", inject: () => mark }, CitySwitcherPart);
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
  // What is typed in the sheet's field, kept while the row stands: the sheet closed and opened again finds it.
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
  ctx.inject(["ui"], (ready) => {
    ready.slots.inject("shell.overlay", () =>
      ready.slots.register(
        { name: "shell.overlay", id: "city-sheet", order: 10, locale: "pol-shell", store, inject: () => sheet },
        CitySheetView,
      ),
    );
  });
}
