// 大使馆: a city's residents, invitations and offices, by specs/city.md.
// It signs two record types, both written to the city:
//
//   city/role    { who, kind, ok }: an admission, an appointment or dismissal,
//                a vote about a coordinator, giving up an office.
//                Written once, after the chain's last record (`prev`).
//   city/invite  { hash }: the SHA-256 of an invitation's secret; removed to
//                withdraw it.
//
// and a coordinator's word for the city's card (pol/card), which the city's
// host signs into the card.
//
// Offices are judged by @pol/zu's cityState over the chain this app reads
// itself (src/town.ts): a step is signed only when the folded state says the
// record would take effect, and a record the rules give no effect to changes
// nothing that is shown.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, embassy.ts). What the
// page draws is the app's interface plugin (client/), which came with pol.

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { INVITE_TYPE, ROLE_TYPE } from "@pol/zu";
import { ASK_TYPE } from "./card.ts";
import { APP_SERVICES, CITY_SERVICES, embassyOf, SECRET_TYPE, SWITCH_SERVICE } from "./embassy.ts";

export { types } from "./types.ts";

export const name = "embassy";
// The city's services, for a coordinator's 服务与密钥 (embassy.ts `keys`, `apps`, `services`, `switches`): absent where the host offers none.
export const inject = {
  required: [...PAGE_SERVICES, "random", "data"],
  optional: [...CITY_SERVICES, ...APP_SERVICES, SWITCH_SERVICE],
} as const;
// The secret of an invitation opened here stays on this device (ctx.data), so its link can be shown again (V0.2 kept it in its scratch).
export const grants: Grants = { keys: { types: [ROLE_TYPE, INVITE_TYPE, ASK_TYPE] }, data: { read: [SECRET_TYPE], write: [SECRET_TYPE] } };

export function apply(
  ctx: AppContext<
    (typeof PAGE_SERVICES)[number] | "random" | "data",
    (typeof CITY_SERVICES)[number] | (typeof APP_SERVICES)[number] | typeof SWITCH_SERVICE
  >,
): void {
  ctx.views.show("embassy", embassyOf(ctx));
}
