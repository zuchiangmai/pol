import { cell, type Source } from "@pol/app-kit";
import { bindCommands, sentence } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { PlazaConfig } from "../model.ts";
import { PlazaCard, type PlazaCardFace, PlazaFlash } from "./card.tsx";
import { type PlazaFace, PlazaPage } from "./page.tsx";
import { EventShowcase } from "./promote.tsx";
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
  const cmds = bindCommands(model.commands, "plaza");
  const now = minute(ctx);
  const face: PlazaFace = {
    hooks: { plaza: model.sources.plaza, now },
    show: (id: string, on: boolean, hideSeries?: boolean) => cmds.present({ id, on, ...(hideSeries !== undefined ? { hideSeries } : {}) }),
    pin: (id: string, on: boolean) => cmds.pin({ id, on }),
    movePin: (id: string, dir: -1 | 1) => cmds.movePin({ id, direction: dir < 0 ? "up" : "down" }),
    setCover: (id: string, cover: string) => cmds.setCover({ id, cover }),
    configure: (patch: Partial<PlazaConfig>) => cmds.configure(patch),
    onEscape,
  };
  const store = plazaStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "plaza", locale: "plaza", store, inject: () => face }, PlazaPage));
  ctx.slots.inject("events.promote", () =>
    ctx.slots.register({ name: "events.promote", id: "plaza", order: 10, locale: "plaza", inject: () => face }, EventShowcase),
  );
  const cardFace: PlazaCardFace = { hooks: { plaza: model.sources.plaza, now } };
  const moments: DeskWidget = {
    shape: "large",
    shapes: ["wide"],
    page: "share",
    what: () => sentence("plaza", "Pinned events in the plaza and the photos of the day"),
  };
  const flash: DeskWidget = {
    shape: "wide",
    shapes: ["row"],
    page: "events",
    what: () => sentence("plaza", "Photos and notes people shared at recent events"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "plaza/moments",
        label: () => sentence("plaza", "Moments"),
        order: 0,
        locale: "plaza",
        inject: () => ({ ...cardFace, widget: moments }),
      },
      PlazaCard,
    ),
  );
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "plaza/flash",
        label: () => sentence("plaza", "Event Moments"),
        order: 1,
        locale: "plaza",
        inject: () => ({ ...cardFace, widget: flash }),
      },
      PlazaFlash,
    ),
  );
}
