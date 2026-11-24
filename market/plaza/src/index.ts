// 广场: configurable live showcase of flagship moments, active events, and
// resident creators. Coordinators and curators configure automation rules
// (`key: "_config"`), pin and order Hero Bento flagships, or hide individual
// events and recurring series via `plaza/show`.

import { type AppContext, type Grants, type Infer, PAGE_SERVICES, record, s } from "@pol/app-kit";
import { plazaOf } from "./feed.ts";

export { types } from "./types.ts";

export const name = "plaza";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["plaza/show"] } };

export const CONFIG_KEY = "_config";
export const SERIES_PREFIX = "series~";

const ShowBody = s.object({
  on: s.optional(s.boolean()),
  pin: s.optional(s.boolean()),
  order: s.optional(s.int()),
  cover: s.optional(s.string(600)),
  mode: s.optional(s.oneOf("smart", "manual")),
  media: s.optional(s.oneOf("photos", "covers")),
  dedup: s.optional(s.boolean()),
  showResidents: s.optional(s.boolean()),
  showSoon: s.optional(s.boolean()),
  showStats: s.optional(s.boolean()),
});
export type ShowChoice = Infer<typeof ShowBody>;

export const Shows = record("plaza/show", ShowBody);

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("plaza", plazaOf(ctx, Shows));
}
