// 广场: what the city's events left behind. Each event that is on and has
// material is a band of the archive's pieces that name it.
//
//   plaza/show  by a curator or coordinator, to the city; key: the event's
//               ref; body {}. Removing it un-shows the event.
//
// It reads ev/* and arc/* through the shared kinds and signs only plaza/show.
// Offices are judged where records are read: a plaza/show counts only from
// someone in office now. While none counts, every event with material is
// presented; once one does, only the shown events are. Curators and
// coordinators also see what is not presented, and choose.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, feed.ts). What the
// page draws is the app's interface plugin (client/), which came with pol.

import { type AppContext, type Grants, PAGE_SERVICES, record, s } from "@pol/app-kit";
import { plazaOf } from "./feed.ts";

export { types } from "./types.ts";

export const name = "plaza";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["plaza/show"] } };

export const Shows = record("plaza/show", s.object({}));

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("plaza", plazaOf(ctx, Shows));
}
