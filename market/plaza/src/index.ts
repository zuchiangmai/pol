import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { plazaOf } from "./feed.ts";
import { Shows } from "./records.ts";

export type { ShowChoice } from "./records.ts";
export { types } from "./types.ts";

export const name = "plaza";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["plaza/show"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.provide("model.plaza", plazaOf(ctx, Shows));
}
