import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { boardOf } from "./board.ts";
import { Notices } from "./records.ts";
import { types } from "./types.ts";

export { types };

export const name = "bulletin";
export const inject = { required: PAGE_SERVICES, optional: ["domain.events"] } as const;
export const grants: Grants = { keys: { types: ["notice/post"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number], "domain.events">): void {
  ctx.provide("model.bulletin", boardOf(ctx, Notices));
}
