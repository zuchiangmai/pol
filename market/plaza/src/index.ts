// 广场: the city's live showcase of flagship moments, active events, and
// resident creators. Everyone reads; events and visuals update automatically
// from local/synced records (including Social Layer automatic intake), while
// curators and coordinators in office may pin flagship events to the Hero
// Bento or hide specific events via `plaza/show`.
//
//   plaza/show  by a curator or coordinator, to the city; key: the event's
//               ref; body { on?: boolean, pin?: boolean }. Legacy `{}` records
//               count as pinned & shown (`on: true, pin: true`).

import { type AppContext, type Grants, type Infer, PAGE_SERVICES, record, s } from "@pol/app-kit";
import { plazaOf } from "./feed.ts";

export { types } from "./types.ts";

export const name = "plaza";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["plaza/show"] } };

const ShowBody = s.object({
  on: s.optional(s.boolean()),
  pin: s.optional(s.boolean()),
});
export type ShowChoice = Infer<typeof ShowBody>;

export const Shows = record("plaza/show", ShowBody);

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("plaza", plazaOf(ctx, Shows));
}
