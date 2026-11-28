// 广场's interface plugin (dsh ui-slots adapter): binds `model.plaza` from the
// object layer into `main` under key `plaza`, supplies the minute clock source
// and Escape handler from `apply`, and tears everything down cleanly on unload.

import { cell, type Source } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { type PlazaFace, PlazaPage } from "./page.tsx";
import { plazaStore } from "./store.ts";

export const inject = ["slots", "model.plaza"];

function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "plaza.minute");
  return now;
}

function onEscape(fn: () => void): () => void {
  const on = (k: KeyboardEvent): void => {
    if (k.key === "Escape") fn();
  };
  window.addEventListener("keydown", on);
  return () => window.removeEventListener("keydown", on);
}

export function apply(ctx: Context): void {
  const model = ctx["model.plaza"];
  const actions = withSaid(
    {
      show: model.show,
      pin: model.pin,
      movePin: model.movePin,
      setCover: model.setCover,
      configure: model.configure,
    },
    "plaza",
  );
  const face: PlazaFace = {
    hooks: { plaza: model.sources.plaza, now: minute(ctx) },
    show: actions.show,
    pin: actions.pin,
    movePin: actions.movePin,
    setCover: actions.setCover,
    configure: actions.configure,
    onEscape,
  };
  const store = plazaStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "plaza", locale: "plaza", store, inject: () => face }, PlazaPage));
}
