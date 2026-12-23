import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { FeedModel } from "../model.ts";
import { type FeedFace, FeedPage } from "./page.tsx";
import { feedStore } from "./store.ts";

export const inject = ["slots", "model.feed"];

export function apply(ctx: Context): void {
  const model: FeedModel = ctx["model.feed"];
  bindCommands(model.commands, "feed");
  const face = (): FeedFace => ({ hooks: model.sources });
  const store = feedStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "feed", locale: "feed", store, inject: face }, FeedPage));
}
