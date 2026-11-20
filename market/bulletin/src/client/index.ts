// 布告栏's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry and its
// object layer's service, the model the door provides for the app
// (packages/device views.ts show). It registers the app's page under its name
// in `main` once the root has declared it; when the app unloads, the model
// goes, this plugin stops, and the registration with it.

import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { type BulletinFace, BulletinPage } from "./page.tsx";

export const inject = ["slots", "model.bulletin"];

export function apply(ctx: Context): void {
  const model = ctx["model.bulletin"];
  // What an action throws is in source words (app-kit refusal); it reaches the page in the person's.
  const actions = withSaid({ post: model.post, takeDown: model.takeDown }, "bulletin");
  const face = (): BulletinFace => ({ hooks: model.sources, post: actions.post, takeDown: actions.takeDown });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "bulletin", locale: "bulletin", inject: face }, BulletinPage));
}
