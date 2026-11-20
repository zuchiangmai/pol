// 在地传输: files and text sent between nearby devices. This is the app's
// object layer, run in its compartment: it keeps the history of what was sent
// and received on this device (sealed, never signed, never sent) and opens the
// kernel's 同网 (ctx.near, end-to-end encrypted) for the page, handing the page
// its model (model.ts, history.ts). Keeping the page on the channel while it
// is open, finding where the device is, reading the files picked and saving
// the ones received touch the page, which a compartment cannot see: they are
// the interface plugin's (client/), which came with pol.
//
// Record types: none. It signs nothing, so there is no office to judge. 同网
// is optional: a device without it still opens the page and its history.

import type { AppContext, Grants } from "@pol/app-kit";
import { historyOf } from "./history.ts";

export { types } from "./types.ts";

export const name = "local";
export const inject = { required: ["views", "clock", "data", "random"], optional: ["near"] } as const;
export const grants: Grants = {
  data: { read: ["local/history"], write: ["local/history"] },
  near: { topics: ["local"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.views.show("local", historyOf(ctx));
}
