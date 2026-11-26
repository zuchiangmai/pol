// 广场: configurable showcase of city events, archive materials, and resident
// websites. Coordinators and curators configure top order and topic/organizer/
// personal priority rules (`key: "_config"`), pin events, choose covers, or
// hide individual events and recurring series via `plaza/show`.

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { plazaOf } from "./feed.ts";
import { Shows } from "./records.ts";

export type { ShowChoice } from "./records.ts";
export { types } from "./types.ts";

export const name = "plaza";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["plaza/show"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("plaza", plazaOf(ctx, Shows));
}
