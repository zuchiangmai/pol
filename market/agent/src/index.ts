import type { Grants } from "@pol/app-kit";
import { assistantOf, type Ctx } from "./assistant.ts";

export { types } from "./types.ts";

export const name = "agent";
export const inject = { required: ["clock", "data", "random"], optional: ["svc.agent", "svc.ai"] } as const;
export const grants: Grants = {
  data: { read: ["agent/history"], write: ["agent/history"] },
};

export function apply(ctx: Ctx): void {
  ctx.provide("model.agent", assistantOf(ctx));
}
