import { cell, type Source } from "@pol/app-kit";
import { bindCommands, sentence, shareSnapshot } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { PlazaConfig } from "../model.ts";
import { PlazaCard, type PlazaCardFace, PlazaFlash, PlazaWindow } from "./card.tsx";
import { type PlazaFace, PlazaPage } from "./page.tsx";
import { EventShowcase } from "./promote.tsx";
import { PlazaMomentsQuick, PlazaWindowQuick } from "./quick.tsx";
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
  const plaza = shareSnapshot(model.sources.plaza);
  const face: PlazaFace = {
    hooks: { plaza, now },
    show: (id: string, on: boolean, hideSeries?: boolean) => cmds.present({ id, on, ...(hideSeries !== undefined ? { hideSeries } : {}) }),
    star: (id, on) => cmds.star({ id, on }),
    pin: (id: string, on: boolean) => cmds.pin({ id, on }),
    movePin: (id: string, dir: -1 | 1) => cmds.movePin({ id, direction: dir < 0 ? "up" : "down" }),
    setCover: (id: string, cover: string) => cmds.setCover({ id, cover }),
    configure: (patch: Partial<PlazaConfig>) => cmds.configure(patch),
    ...(model.readArticlePreview ? { readArticlePreview: (cid: string) => model.readArticlePreview?.(cid) ?? Promise.resolve(null) } : {}),
    ...(model.readArticle
      ? { readArticle: (cid: string, maxPages?: number) => model.readArticle?.(cid, maxPages) ?? Promise.resolve(null) }
      : {}),
    onArticleAvailable(cid, ready) {
      const stop = model.onArticleAvailable?.(cid, ready);
      window.addEventListener("online", ready, { once: true });
      return () => {
        stop?.();
        window.removeEventListener("online", ready);
      };
    },
    ...(model.readSlideBytes ? { readSlideBytes: (cid: string) => model.readSlideBytes?.(cid) ?? Promise.resolve(null) } : {}),
    onEscape,
  };
  const store = plazaStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: "plaza",
        locale: "plaza",
        store,
        children: { "plaza.article": { kind: "keyed", scope: "root" } },
        inject: () => face,
      },
      PlazaPage,
    ),
  );
  ctx.slots.inject("events.promote", () =>
    ctx.slots.register({ name: "events.promote", id: "plaza", order: 10, locale: "plaza", inject: () => face }, EventShowcase),
  );
  const cardFace: PlazaCardFace = { hooks: { plaza, now } };
  const moments: DeskWidget = {
    shape: "large",
    shapes: ["medium", "small"],
    page: "share",
    what: () => sentence("plaza", "Pinned events in the plaza and the photos of the day"),
  };
  const flash: DeskWidget = {
    shape: "wide",
    shapes: ["row"],
    what: () => sentence("plaza", "Photos and posts people shared at recent events"),
  };
  const windowWidget: DeskWidget = {
    shape: "small",
    shapes: ["medium"],
    page: "admin",
    for: ["coordinator", "curator"],
    what: () => sentence("plaza", "Featured showcase events and days since the last update"),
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
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "plaza/window",
        label: () => sentence("plaza", "Plaza Showcase"),
        order: 40,
        locale: "plaza",
        inject: () => ({ ...cardFace, widget: windowWidget }),
      },
      PlazaWindow,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register({ name: "desk.quick", id: "plaza/moments", locale: "plaza", inject: () => cardFace }, PlazaMomentsQuick),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register({ name: "desk.quick", id: "plaza/flash", locale: "plaza", inject: () => cardFace }, PlazaMomentsQuick),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register({ name: "desk.quick", id: "plaza/window", locale: "plaza", inject: () => cardFace }, PlazaWindowQuick),
  );
}
