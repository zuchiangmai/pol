import type { Grants } from "@pol/app-kit";
import { PAGE_SERVICES } from "@pol/app-kit";
import { filesOf } from "./files.ts";
import { LOCAL, TYPES } from "./records.ts";
import { type Ctx, gardenOf } from "./site.ts";

export { types } from "./types.ts";

export const name = "garden";
/** Files are needed for static pages and media; `svc.link` enriches bookmark cards and `svc.ai` generates bespoke static gardens. */
export const inject = { required: [...PAGE_SERVICES, "garden", "data", "random", "files"], optional: ["svc.link", "svc.ai"] } as const;
export const grants: Grants = {
  keys: { types: [...TYPES] },
  data: { read: [...LOCAL], write: [...LOCAL] },
  files: { write: ["*/*"] },
};

export function apply(ctx: Ctx): void {
  ctx.provide("model.garden", gardenOf(ctx, filesOf(ctx.files)));
}
