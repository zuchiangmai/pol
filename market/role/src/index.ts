import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type RoleCtx, roleOf } from "./role.ts";

export { types } from "./types.ts";

export const name = "role";
export const inject = [...PAGE_SERVICES] as const;
export const grants: Grants = {
  keys: {
    types: ["id/badge", "id/grant", "id/cohort"],
  },
};

export function apply(ctx: RoleCtx): void {
  ctx.provide("model.role", roleOf(ctx));
}
