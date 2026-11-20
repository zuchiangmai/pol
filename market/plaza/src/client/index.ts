// 广场's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry and its
// object layer's service, the model the door provides for the app
// (packages/device views.ts show). It registers the app's page under its name
// in `main`; when the app unloads, the model goes, this plugin stops, and the
// registration with it.
//
// What touches the browser is here, in `apply`, not in a component (dsh's
// interface adapter; zumind 0160): the minute, by which the page works out
// what is under way and what comes next, and Esc, which closes the sheet of
// choosing. The page is given them as a source and a function, and draws.

import { cell, type Source } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { type PlazaFace, PlazaPage } from "./page.tsx";

export const inject = ["slots", "model.plaza"];

/** The minute: the page draws again as one passes, for what is under way and what comes next. */
function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "plaza.minute");
  return now;
}

/** Esc pressed on the page, wherever the focus is (V0.2's sheet of choosing listened on the window). */
function onEscape(fn: () => void): () => void {
  const on = (k: KeyboardEvent): void => {
    if (k.key === "Escape") fn();
  };
  window.addEventListener("keydown", on);
  return () => window.removeEventListener("keydown", on);
}

export function apply(ctx: Context): void {
  const model = ctx["model.plaza"];
  // What the action throws is in source words; it reaches the page in the person's.
  const { show } = withSaid({ show: model.show }, "plaza");
  const face: PlazaFace = { hooks: { plaza: model.sources.plaza, now: minute(ctx) }, show, onEscape };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "plaza", locale: "plaza", inject: () => face }, PlazaPage));
}
