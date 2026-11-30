import { type AppContext, type Grants as AppGrants, PAGE_SERVICES } from "@pol/app-kit";
import { deskOf } from "./desk.ts";
import { Grants } from "./records.ts";
import { types } from "./types.ts";

export { types };

export const name = "zutalk";
export const inject = PAGE_SERVICES;
export const grants: AppGrants = { keys: { types: ["talk/grant"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.provide("model.zutalk", deskOf(ctx, Grants));
}
