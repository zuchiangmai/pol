// 布告栏: the city's notices. A notice is a notice/post record written to the
// city by a coordinator; taking one down removes the record. Anyone can sign
// such a record, so the board shows only those signed by someone who holds
// the office now: the office is judged where the notice is read.
//
// This is the app's object layer, run in its compartment: it registers a pure
// projection unit on `ctx.projections`, derives `board` synchronously, and
// hands the model to `ctx.views.show("bulletin", ...)`.

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { boardOf } from "./board.ts";
import { Notices } from "./records.ts";
import { types } from "./types.ts";

export { types };

export const name = "bulletin";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["notice/post"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("bulletin", boardOf(ctx, Notices));
}
