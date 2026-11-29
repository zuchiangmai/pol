import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { liveOf } from "./live.ts";

export type { Say } from "./records.ts";
export { types } from "./types.ts";

export const name = "live";
export const inject = { required: PAGE_SERVICES, optional: ["svc.ai"] } as const;
export const grants: Grants = { keys: { types: ["live/say", "live/lean", "live/hide", "live/view", "arc/item"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number], "svc.ai">): void {
  ctx.views.show("live", liveOf(ctx));
}
