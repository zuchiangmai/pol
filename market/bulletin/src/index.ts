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

export const name = "bulletin";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["notice/post"] } };

// V0.2's board writes a notice as its text alone; one written with a title (pol's earlier page) shows it above the text.
const NoticeBody = s.object({ title: s.optional(s.text(80)), text: s.string(4000), pinned: s.optional(s.boolean()) });
export type Notice = Infer<typeof NoticeBody>;
export const Notices = record("notice/post", NoticeBody);

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.views.show("bulletin", boardOf(ctx, Notices));
}
