import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { deskOf } from "./desk.ts";
import { types } from "./types.ts";

export { types };

export const name = "curate";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["ev/review", "ev/places", "ev/trash", "ev/hosts", "form/def", "form/review"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.provide("model.curate", deskOf(ctx));
}
