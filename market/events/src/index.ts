// 活动: the city's calendar. Record types (shared, packages/app-kit kinds/events.ts):
//   ev/event  by its host, to the city; key: the event's own key
//   ev/join   by who is coming, to the city; key: the event's ref
//   ev/seen   by the host, to the city; key: <event key>~<who>
// ev/review is only read: an event by someone not in office is pending until
// a curator or coordinator reviews it (in the 策展 app). Offices are judged
// where records are read: the fold counts a review only from someone in
// office now and a check-in only from one of the event's hosts.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, api.ts), the tile's
// count and dot with it. What the page draws is the app's interface plugin
// (client/), which came with pol.

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { eventsOf, MARKS, OPTIONAL, PREF } from "./api.ts";

export { types } from "./types.ts";

export const name = "events";
// Link cards, place suggestions and Social Layer are the city's, and only some of the page needs them.
// `keys` signs door tickets, which are never written (app-kit/ticket.ts).
export const inject = { required: [...PAGE_SERVICES, "pod", "data", "files", "keys"], optional: OPTIONAL } as const;
export const grants: Grants = {
  keys: { types: ["ev/event", "ev/edit", "ev/hosts", "ev/join", "ev/ok", "ev/seen", "ev/checkin", "ev/review", "ev/ticket"] },
  data: { read: [PREF, MARKS], write: [PREF, MARKS] },
  files: { write: ["image/*"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.views.show("events", eventsOf(ctx));
}
