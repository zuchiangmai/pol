// 水钟: how long each opening of the city took and how much it loaded, kept
// on this device only. This is the app's object layer, run in its
// compartment: it keeps the measurements with ctx.data (sealed, never signed,
// never sent) and hands the page its model (model.ts, log.ts). Measuring the
// page, probing the network and exporting touch the page, which a compartment
// cannot see: they are the interface plugin's (client/), which came with pol.

import type { AppContext, Grants } from "@pol/app-kit";
import { logOf } from "./log.ts";

export { types } from "./types.ts";

export const name = "clock";
export const inject = ["views", "data"] as const;
export const grants: Grants = { data: { read: ["clock/log"], write: ["clock/log"] } };

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.views.show("clock", logOf(ctx));
}
