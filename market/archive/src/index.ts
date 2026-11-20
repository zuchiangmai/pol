// 档案馆: the city's archive. Record types, all written to the city:
//   arc/item     a link or a note, by who added it; key newKey.
//   arc/file     a picture or a document, by who added it; key newKey.
//   arc/hide     by a curator or coordinator; key: the item's ref.
//   arc/mark     open, hide, drop or mine; key: the item's ref.
//   arc/comment  key newKey; body { item: <item ref>, text }.
//   arc/channel, arc/connect, arc/edit, arc/sharer: see records.ts.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts, archive.ts). What the
// page draws is the app's interface plugin (client/), which came with pol:
// the archive's page, and its block on an event's page (the place
// events.materials).

import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { archiveOf, type Ctx } from "./archive.ts";
import { Comments } from "./records.ts";

export { types } from "./types.ts";

export { Comments };
export const name = "archive";
// Files are needed (pictures, documents); each city service only for its own button: a link's card, the design
// assistant, transcribing. A city that does not run one shows V0.2's "not enabled" state where it is used.
export const inject = { required: [...PAGE_SERVICES, "data", "files"], optional: ["svc.ai", "svc.link", "svc.stt"] } as const;
export const grants: Grants = {
  keys: { types: ["arc/item", "arc/file", "arc/hide", "arc/mark", "arc/comment", "arc/channel", "arc/connect", "arc/edit", "arc/sharer"] },
  data: { read: ["arc/pref"], write: ["arc/pref"] },
  files: { write: ["image/*", "application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation"] },
};

export function apply(ctx: Ctx): void {
  ctx.views.show("archive", archiveOf(ctx));
}
