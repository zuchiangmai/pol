// 广场's interface plugin (dsh ui-slots adapter): binds `model.plaza` from the
// object layer into `main` under key `plaza`, supplies the minute clock source
// and window keyboard shortcuts (`Escape`, `ArrowLeft`, `ArrowRight`) from
// `apply`, and tears everything down cleanly when unloaded.

import { cell, type Source } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { type PlazaFace, PlazaPage } from "./page.tsx";

export const inject = ["slots", "model.plaza"];

/** Minute clock source so live/upcoming event states advance automatically. */
function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "plaza.minute");
  return now;
}

/** Subscribes to Escape on the window while a sheet or lightbox is open. */
function onEscape(fn: () => void): () => void {
  const on = (k: KeyboardEvent): void => {
    if (k.key === "Escape") fn();
  };
  window.addEventListener("keydown", on);
  return () => window.removeEventListener("keydown", on);
}

export function apply(ctx: Context): void {
  const model = ctx["model.plaza"];
  const { show, pin } = withSaid({ show: model.show, pin: model.pin }, "plaza");
  const face: PlazaFace = {
    hooks: { plaza: model.sources.plaza, now: minute(ctx) },
    show,
    pin,
    onEscape,
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "plaza", locale: "plaza", inject: () => face }, PlazaPage));
}
