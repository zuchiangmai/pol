import { derive, GARDEN_REVOKE_TYPE, type Grants, PAGE_SERVICES, SEAT_ASSIGN_TYPE, SEAT_WITHDRAW_TYPE } from "@pol/app-kit";
import { INVITE_TYPE } from "@pol/zu";
import { type Ctx, EMBASSY_SECRET_TYPE, QUOTA_SERVICE, SEAT_SITE_TYPES, SECRET_TYPE, whoOf } from "./board.ts";

export { types } from "./types.ts";

export const name = "who";
export const inject = { required: [...PAGE_SERVICES, "data", "random"], optional: [QUOTA_SERVICE, "garden"] } as const;
export const grants: Grants = {
  keys: { types: [INVITE_TYPE, SEAT_ASSIGN_TYPE, SEAT_WITHDRAW_TYPE, GARDEN_REVOKE_TYPE, ...SEAT_SITE_TYPES] },
  data: { read: [SECRET_TYPE, EMBASSY_SECRET_TYPE], write: [SECRET_TYPE] },
};

export function apply(ctx: Ctx): void {
  const model = whoOf(ctx);
  ctx.provide("model.who", model);
  ctx.provide("domain.who", {
    board: derive([model.sources.board], (snap) => snap),
    names: derive([model.sources.names], (snap) => snap),
    spaces: derive([model.sources.spaces], (snap) => snap),
  });
}
