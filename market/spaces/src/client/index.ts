// Interface plugin for `@pol-market/spaces`: binds `model.spaces` sources and
// actions into `main` under key `"spaces"`. Pure dsh registration: no DOM or
// store subscriptions in components, and automatic teardown on app unload.

import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { SpacesModel } from "../model.ts";
import { type SpacesFace, SpacesPage } from "./page.tsx";
import { spacesStore } from "./store.ts";

export const inject = ["slots", "model.spaces"];

export function apply(ctx: Context): void {
  const model: SpacesModel = ctx["model.spaces"];
  const actions = withSaid(
    {
      saveSpace: model.saveSpace,
      removeSpace: model.removeSpace,
      book: model.book,
      cancelHold: model.cancelHold,
      reviewHold: model.reviewHold,
    },
    "spaces",
  );
  const face = (): SpacesFace => ({
    hooks: model.sources,
    saveSpace: actions.saveSpace,
    removeSpace: actions.removeSpace,
    book: actions.book,
    cancelHold: actions.cancelHold,
    reviewHold: actions.reviewHold,
  });
  const store = spacesStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "spaces", locale: "spaces", store, inject: face }, SpacesPage));
}
