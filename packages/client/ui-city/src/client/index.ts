// The city's interface (the row ui-city's browser half, as dsh's ui-session
// keeps its own in src/client): the city's sheet over every page, in
// shell.overlay, and three Component Factories other pages draw with
// `renderFactorySlot` (dsh's reusable parts; their types are in @pol/ui
// dsh.ts): city.bar, a page's bar with the city's mark at its end; city.line,
// the line under it; city.button, the desktop's city button. Each is handed
// the city's model (../state.ts, the service's) and the words of the domains
// it says sentences in where they were said first. Once this plugin unloads,
// with the row, the sheet and the factories go, and a page draws the
// factory's fallback.

import { domain } from "@pol/locale/words";
import { defineStore } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import type { UiCityService } from "../index.ts";
import type { CityMarkFace, CitySheetFace, CitySheetUi, CityWords } from "../model.ts";
import { CityBar, CityButton, CityLine } from "./bar.tsx";
import { CitySheetView } from "./sheet.tsx";
import "@pol/ui-kit/kiln.css";
import "./city.css";

export const inject = ["slots", "layout", "uiCity"];

export function apply(ctx: Context): void {
  const model = (ctx.uiCity as UiCityService).model;
  const words: CityWords = {
    os: domain("os"),
    kernel: domain("kernel"),
    passport: domain("passport"),
    "pol-passport": domain("pol-passport"),
  };
  const mark: CityMarkFace = {
    hooks: { mark: model.sources.mark },
    words,
    open: model.open,
    need: model.need,
    back: () => ctx.layout.back(),
  };
  ctx.slots.registerFactory({ name: "city.bar", scope: "root", locale: "pol-shell", inject: () => mark }, CityBar);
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
    need: model.need,
  };
  // What is typed in the sheet's field, kept while the row stands: the sheet closed and opened again finds it.
  const store = defineStore({
    init: (): CitySheetUi => ({ typed: "" }),
    actions: {
      type(state: CitySheetUi, text: string) {
        state.typed = text;
      },
    },
  });
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register(
      { name: "shell.overlay", id: "city-sheet", order: 10, locale: "pol-shell", store, inject: () => sheet },
      CitySheetView,
    ),
  );
}
