import { type AppContext, GARDEN_REVOKE_TYPE, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import { SOCIAL_ENTITY_TYPE, SOCIAL_GRANT_TYPE } from "@pol/contract/svc/social";
import { INVITE_TYPE, ROLE_TYPE } from "@pol/zu";
import { ASK_TYPE } from "./card.ts";
import { CITY_SERVICES, CONFIG_SERVICE, embassyOf, SEAT_SITE_TYPES, SECRET_TYPE, SOCIAL_SERVICES, SWITCH_SERVICE } from "./embassy.ts";
import { QUOTA_SERVICE, TALK_GRANT_TYPE } from "./quota.ts";

export { types } from "./types.ts";

export const name = "embassy";
export const inject = {
  required: [...PAGE_SERVICES, "random", "data"],
  optional: [...CITY_SERVICES, ...SOCIAL_SERVICES, SWITCH_SERVICE, CONFIG_SERVICE, QUOTA_SERVICE, "domain.services"],
} as const;
export const grants: Grants = {
  keys: {
    types: [
      ROLE_TYPE,
      INVITE_TYPE,
      ASK_TYPE,
      GARDEN_REVOKE_TYPE,
      SOCIAL_GRANT_TYPE,
      SOCIAL_ENTITY_TYPE,
      QUOTA_GRANT_TYPE,
      TALK_GRANT_TYPE,
      ...SEAT_SITE_TYPES,
    ],
  },
  data: { read: [SECRET_TYPE], write: [SECRET_TYPE] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.provide("model.embassy", embassyOf(ctx));
}
