import type { AppContext, Grants } from "@pol/app-kit";
import { historyOf } from "./history.ts";

export { types } from "./types.ts";

export const name = "local";
export const inject = { required: ["city", "clock", "data", "random"], optional: ["near"] } as const;
export const grants: Grants = {
  data: { read: ["local/history"], write: ["local/history"] },
  near: { topics: ["local"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.provide("model.local", historyOf(ctx));
}
