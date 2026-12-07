import type { AppContext, Grants } from "@pol/app-kit";
import { logOf } from "./log.ts";

export { types } from "./types.ts";

export const name = "clock";
export const inject = ["data", "clock", "city", "store"] as const;
export const grants: Grants = { data: { read: ["clock/log"], write: ["clock/log"] } };

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.provide("model.clock", logOf(ctx));
}
