import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { feedModelOf } from "./feed.ts";
import { types } from "./types.ts";

export { types };

export const name = "feed";
export const inject = {
  required: PAGE_SERVICES,
  optional: ["domain.events", "domain.archive", "domain.garden"],
} as const;
export const grants: Grants = { keys: { types: ["feed/post"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number], "domain.events" | "domain.archive" | "domain.garden">): void {
  ctx.provide("model.feed", feedModelOf(ctx));
}
