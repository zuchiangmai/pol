import { cell, type Source } from "@pol/app-kit";
import { bindCommands, sentence } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { BulletinModel } from "../model.ts";
import { BulletinCard, type BulletinCardFace, BulletinQuick } from "./card.tsx";
import { type BulletinFace, BulletinPage } from "./page.tsx";
import { bulletinStore } from "./store.ts";

export const inject = ["slots", "model.bulletin"];

function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "bulletin.minute");
  return now;
}

export function apply(ctx: Context): void {
  const model: BulletinModel = ctx["model.bulletin"];
  const cmds = bindCommands(model.commands, "bulletin");
  const face = (): BulletinFace => ({
    hooks: model.sources,
    post: (text: string) => cmds.post({ text }),
    takeDown: (id: string) => cmds.takeDown({ id }),
  });
  const store = bulletinStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "bulletin", locale: "bulletin", store, inject: face }, BulletinPage),
  );
  const cardFace: BulletinCardFace = { hooks: { board: model.sources.board, now: minute(ctx) } };
  const widget: DeskWidget = {
    shape: "medium",
    shapes: ["small"],
    page: "city",
    what: () => sentence("bulletin", "The newest notice and how many more"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "bulletin/latest",
        label: () => sentence("bulletin", "Latest Notice"),
        order: 10,
        locale: "bulletin",
        inject: () => ({ ...cardFace, widget }),
      },
      BulletinCard,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "bulletin/latest",
        locale: "bulletin",
        inject: () => cardFace,
      },
      BulletinQuick,
    ),
  );
}
