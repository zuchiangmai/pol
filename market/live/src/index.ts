import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { liveOf } from "./live.ts";

export type { Say } from "./records.ts";
export { types } from "./types.ts";

export const name = "live";
export const inject = { required: [...PAGE_SERVICES, "files"], optional: ["svc.ai"] } as const;
export const grants: Grants = {
  keys: { types: ["live/say", "live/lean", "live/hide", "live/mark", "live/view", "live/report"] },
  files: { write: ["application/json"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], "svc.ai">): void {
  ctx.views.show("live", liveOf(ctx));
}
