// ZuTalk's interface plugin: injects `slots` and `model.zutalk`, wraps
// coordinator actions with `withSaid`, and mounts `ZutalkPage` in `main`.

import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { ZutalkModel } from "../model.ts";
import { type ZutalkFace, ZutalkPage } from "./page.tsx";

export const inject = ["slots", "model.zutalk"];

export function apply(ctx: Context): void {
  const model: ZutalkModel = ctx["model.zutalk"];
  const actions = withSaid({ grant: model.grant, revoke: model.revoke }, "zutalk");
  const face = (): ZutalkFace => ({ hooks: model.sources, grant: actions.grant, revoke: actions.revoke });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "zutalk", locale: "zutalk", inject: face }, ZutalkPage));
}
