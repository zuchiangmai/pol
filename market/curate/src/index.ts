// 策展: where curators and coordinators review the city's events and keep its
// list of usual places.
//
//   ev/review, ev/hosts, ev/trash  shared (kinds/events.ts): reviews, host
//              lists, and taking an event off every app or putting it back
//   ev/places  策展's own (records.ts): the city's usual places
//
// Offices are judged where records are read: a review counts only from
// someone in office now, and the places shown are the newest ev/places
// signed by someone in office now.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, desk.ts). What the
// page draws is the app's interface plugin (client/), which came with pol.

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { deskOf } from "./desk.ts";
import { types } from "./types.ts";

export { types };

export const name = "curate";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["ev/review", "ev/places", "ev/trash", "ev/hosts"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("curate", deskOf(ctx));
}
