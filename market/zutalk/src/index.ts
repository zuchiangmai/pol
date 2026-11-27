// ZuTalk (`@pol-market/zutalk`): desktop live captions download and community
// quota allocation. Coordinators sign `talk/grant` records (`{ to, cents, until }`)
// to the city; residents inspect their granted quota and sign into the desktop
// client with their city identity. Only grants signed by someone currently in
// the coordinator office count when read.

import { type AppContext, type Grants as AppGrants, PAGE_SERVICES } from "@pol/app-kit";
import { deskOf } from "./desk.ts";
import { Grants } from "./records.ts";
import { types } from "./types.ts";

export { types };

export const name = "zutalk";
export const inject = PAGE_SERVICES;
export const grants: AppGrants = { keys: { types: ["talk/grant"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("zutalk", deskOf(ctx, Grants));
}
