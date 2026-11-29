import type { AppContext, Grants } from "@pol/app-kit";
import { logOf } from "./log.ts";

export { types } from "./types.ts";

export const name = "clock";
export const inject = ["views", "data"] as const;
export const grants: Grants = { data: { read: ["clock/log"], write: ["clock/log"] } };

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.views.show("clock", logOf(ctx));
}
