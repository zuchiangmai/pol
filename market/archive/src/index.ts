import { derive, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { archiveOf, type Ctx } from "./archive.ts";

import { eventMaterialsOf } from "./event-materials.ts";

export { types } from "./types.ts";

export const name = "archive";
export const inject = {
  required: [...PAGE_SERVICES, "data", "files"],
  optional: ["svc.ai", "svc.eventinbox", "svc.link", "svc.stt", "svc.shot", "domain.services", "domain.events"],
} as const;
export const grants: Grants = {
  keys: {
    types: [
      "arc/item",
      "arc/file",
      "arc/deck",
      "arc/flip",
      "arc/tr",
      "arc/article",
      "arc/hide",
      "arc/mark",
      "arc/comment",
      "arc/channel",
      "arc/connect",
      "arc/auto",
      "arc/order",
      "arc/edit",
      "arc/sharer",
      "tape/take",
    ],
  },
  data: { read: ["arc/pref"], write: ["arc/pref"] },
  files: {
    write: [
      "image/*",
      "video/*",
      "audio/*",
      "application/json",
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
  },
};

export function apply(ctx: Ctx): void {
  const model = archiveOf(ctx);
  ctx.provide("model.archive", model);
  const { archive } = model.sources;
  ctx.provide("domain.archive", { archive, eventMaterials: derive([archive], eventMaterialsOf) });
}
