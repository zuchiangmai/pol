// 布告栏: the city's notices. A notice is a notice/post record written to the
// city by a coordinator; taking one down removes the record. Anyone can sign
// such a record, so the board shows only those signed by someone who holds
// the office now: the office is judged where the notice is read.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, board.ts). What the
// page draws is the app's interface plugin (client/), which came with pol.

import { type AppContext, type Grants, type Infer, PAGE_SERVICES, record, s } from "@pol/app-kit";
import { boardOf } from "./board.ts";

export { types } from "./types.ts";

export const name = "bulletin";
export const inject = [...PAGE_SERVICES, "projections"] as const;
export const grants: Grants = { keys: { types: ["notice/post"] } };

// A notice is its text; one written with a title (by the city's earlier software) shows it above the text.
const NoticeBody = s.object({ title: s.optional(s.text(80)), text: s.string(4000), pinned: s.optional(s.boolean()) });
export type Notice = Infer<typeof NoticeBody>;
export const Notices = record("notice/post", NoticeBody);

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number] | "projections">): void {
  ctx.views.show("bulletin", boardOf(ctx, Notices));
}
