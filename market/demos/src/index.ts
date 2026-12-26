import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type DemosCtx, demosStudio } from "./studio.ts";

export { types } from "./types.ts";

export const name = "demos";
export const inject = {
  required: [...PAGE_SERVICES, "data", "random", "files"],
  optional: ["svc.demos", "svc.workflow", "domain.services", "commandBus", "domain.events", "domain.post"],
} as const;

export const grants: Grants = {
  keys: { types: ["post/note", "arc/item", "arc/article", "arc/file", "notice/post"] },
  files: { write: ["application/json", "image/*"] },
  data: {
    read: [
      "demos/bots",
      "demos/connectors",
      "demos/tasks",
      "demos/deleted-tasks",
      "demos/local-receipts",
      "demos/memories",
      "demos/routines",
      "post/draft",
    ],
    write: [
      "demos/bots",
      "demos/connectors",
      "demos/tasks",
      "demos/deleted-tasks",
      "demos/local-receipts",
      "demos/memories",
      "demos/routines",
      "post/draft",
    ],
  },
};

export function apply(ctx: DemosCtx): void {
  ctx.provide("model.demos", demosStudio(ctx));
}
