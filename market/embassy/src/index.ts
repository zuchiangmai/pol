import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { INVITE_TYPE, ROLE_TYPE } from "@pol/zu";
import { ASK_TYPE } from "./card.ts";
import { APP_SERVICES, CITY_SERVICES, embassyOf, SECRET_TYPE, SWITCH_SERVICE } from "./embassy.ts";

export { types } from "./types.ts";

export const name = "embassy";
export const inject = {
  required: [...PAGE_SERVICES, "random", "data"],
  optional: [...CITY_SERVICES, ...APP_SERVICES, SWITCH_SERVICE],
} as const;
export const grants: Grants = { keys: { types: [ROLE_TYPE, INVITE_TYPE, ASK_TYPE] }, data: { read: [SECRET_TYPE], write: [SECRET_TYPE] } };

export function apply(
  ctx: AppContext<
    (typeof PAGE_SERVICES)[number] | "random" | "data",
    (typeof CITY_SERVICES)[number] | (typeof APP_SERVICES)[number] | typeof SWITCH_SERVICE
  >,
): void {
  ctx.views.show("embassy", embassyOf(ctx));
}
