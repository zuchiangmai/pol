// 布告栏's interface plugin: injects `slots` and `model.bulletin`, wraps
// coordinator actions with `withSaid`, and registers `BulletinPage` into `main`.

import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { BulletinModel } from "../model.ts";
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
}
