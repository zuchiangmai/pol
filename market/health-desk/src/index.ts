// 健康服务台: for a lab's staff. The desk is V0.2's and talks to the health
// backend, as in V0.2: who is staff, the board, starting and ending a test,
// results waiting to be claimed. This is the app's object layer, run in its
// compartment: it signs each request with the staff member's own desk account
// (a JWS, as the health backend's protocol asks) and keeps the account, their
// notes and the codes read lately on this device only, and hands
// the page its model (model.ts, desk.ts). The backend, the camera, sealing a
// result to the person's key and printing touch the page, which a
// compartment cannot see: they are the interface plugin's (client/), which
// came with pol. Nothing here signs a record.

import type { AppContext, Grants } from "@pol/app-kit";
import { Accounts, deskOf, Notes, Recent } from "./desk.ts";

export { types } from "./types.ts";

export const name = "health-desk";
export const inject = ["views", "clock", "data", "random"] as const;
export const grants: Grants = {
  data: { read: [Notes.type, Recent.type, Accounts.type], write: [Notes.type, Recent.type, Accounts.type] },
};

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.views.show("health-desk", deskOf(ctx));
}
