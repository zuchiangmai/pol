import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { BulletinModel } from "../model.ts";
import { BulletinCard, type BulletinCardFace } from "./card.tsx";
import { type BulletinFace, BulletinPage } from "./page.tsx";
import { bulletinStore } from "./store.ts";

export const inject = ["slots", "model.bulletin"];

export function apply(ctx: Context): void {
  const model: BulletinModel = ctx["model.bulletin"];
  const actions = withSaid({ post: model.post, takeDown: model.takeDown }, "bulletin");
  const face = (): BulletinFace => ({ hooks: model.sources, post: actions.post, takeDown: actions.takeDown });
  const store = bulletinStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "bulletin", locale: "bulletin", store, inject: face }, BulletinPage),
  );
  const cardFace: BulletinCardFace = { hooks: model.sources };
  ctx.slots.inject("desk.card", () =>
    ctx.slots.register({ name: "desk.card", key: "bulletin", locale: "bulletin", inject: () => cardFace }, BulletinCard),
  );
}
