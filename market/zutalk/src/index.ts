import { type AppContext, type Grants as AppGrants, PAGE_SERVICES } from "@pol/app-kit";
import { deskOf } from "./desk.ts";
import { Grants } from "./records.ts";
import { types } from "./types.ts";

export { types };

export const name = "zutalk";
export const inject = { required: PAGE_SERVICES, optional: ["svc.zutalk", "domain.services", "domain.events", "commandBus"] } as const;
export const grants: AppGrants = { keys: { types: ["talk/grant"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number], (typeof inject.optional)[number]>): void {
  ctx.provide("model.zutalk", deskOf(ctx, Grants));
}
