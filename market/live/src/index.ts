// 现场: what the room thinks while an event runs. People write thoughts
// during an event, lean on them, and see the room's views, summarised by the
// city's AI; the event's hosts and the city's reviewers hide what does not
// belong. The record types are in records.ts.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, live.ts). What the page
// draws is the app's interface plugin (client/), which came with pol: 现场's
// page, the boxes it fills on an event's page (events.says, events.live) and
// its line in 策展 (curate.review).

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { liveOf } from "./live.ts";

export { Hides, Leans, type Say, Says } from "./records.ts";
export { types } from "./types.ts";

export const name = "live";
// The city's AI summarises the room; without it the room works and says the summary is off.
export const inject = { required: PAGE_SERVICES, optional: ["svc.ai"] } as const;
// arc/item: a host puts the room's thoughts into the archive under the event (V0.2's 收入档案馆).
// live/view: the room's views, signed by the moderator whose device asked the city's AI.
export const grants: Grants = { keys: { types: ["live/say", "live/lean", "live/hide", "live/view", "arc/item"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number], "svc.ai">): void {
  ctx.views.show("live", liveOf(ctx));
}
