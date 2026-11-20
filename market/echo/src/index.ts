// 回声: what came of the city's events, for its coordinators: how many signed
// up, how many the host saw there, what was said of an event in the city and
// outside it. It signs no event: it reads the shared calendar (ev/*) and
// archive (arc/*), whose offices are judged there, and keeps its own records
// (echo/cat, echo/plan).
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, echo.ts). What the page
// draws is the app's interface plugin (client/), which came with pol: 回声's
// page, and its block on an event's page (the place events.echo).

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { echoOf } from "./echo.ts";

export { types } from "./types.ts";

export const name = "echo";
// The city's AI writes the web queries a coordinator previews; without it the rest works and says so.
export const inject = { required: [...PAGE_SERVICES, "data"], optional: ["svc.ai"] } as const;
export const grants: Grants = {
  keys: { types: ["echo/cat", "echo/plan", "arc/item", "arc/hide"] },
  data: { read: ["echo/pref", "echo/note"], write: ["echo/pref", "echo/note"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.views.show("echo", echoOf(ctx));
}
