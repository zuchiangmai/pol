// 广场: configurable showcase of city events, archive materials, and resident
// websites. Coordinators and curators configure top order and topic/organizer/
// personal priority rules (`key: "_config"`), pin events, choose covers, or
// hide individual events and recurring series via `plaza/show`.

import { type AppContext, type Grants, type Infer, PAGE_SERVICES, record, s } from "@pol/app-kit";
import { plazaOf } from "./feed.ts";

export { types } from "./types.ts";

export const name = "plaza";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["plaza/show"] } };

export const CONFIG_KEY = "_config";
export const SERIES_PREFIX = "series~";

const RuleBody = s.object({
  id: s.string(80),
  label: s.text(60),
  kind: s.oneOf("topic", "organizer", "group", "tag", "resident", "person"),
  value: s.string(200),
  on: s.boolean(),
});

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
  rules: s.optional(s.array(RuleBody, 24)),
});
export type ShowChoice = Infer<typeof ShowBody>;

export const Shows = record("plaza/show", ShowBody);

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("plaza", plazaOf(ctx, Shows));
}
