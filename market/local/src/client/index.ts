import type { Context } from "cordis";
import type { LocalModel } from "../model.ts";
import { createLocalFace } from "./bridge.ts";
import { LocalPage, localUiStore } from "./page.tsx";

export const inject = ["slots", "model.local"];

export function apply(ctx: Context): void {
  const model: LocalModel = ctx["model.local"];
  const { face, dispose } = createLocalFace(model);
  ctx.effect(() => dispose, "local.client");
  const store = localUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "local", locale: "local", store, inject: () => face }, LocalPage));
}
