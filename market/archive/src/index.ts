import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { archiveOf, type Ctx } from "./archive.ts";

export { types } from "./types.ts";

export const name = "archive";
export const inject = { required: [...PAGE_SERVICES, "data", "files"], optional: ["svc.ai", "svc.link", "svc.stt"] } as const;
export const grants: Grants = {
  keys: { types: ["arc/item", "arc/file", "arc/hide", "arc/mark", "arc/comment", "arc/channel", "arc/connect", "arc/edit", "arc/sharer"] },
  data: { read: ["arc/pref"], write: ["arc/pref"] },
  files: {
    write: [
      "image/*",
      "video/*",
      "audio/*",
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
  },
};

export function apply(ctx: Ctx): void {
  ctx.views.show("archive", archiveOf(ctx));
}
