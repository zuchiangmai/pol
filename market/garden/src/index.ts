import type { Grants } from "@pol/app-kit";
import { PAGE_SERVICES } from "@pol/app-kit";
import { filesOf } from "./files.ts";
import { LOCAL, TYPES } from "./records.ts";
import { type Ctx, gardenOf } from "./site.ts";

export { types } from "./types.ts";

export const name = "garden";
/** Files are needed (pictures, a cover, an avatar, videos); the link service only for a bookmark's card. */
export const inject = { required: [...PAGE_SERVICES, "garden", "data", "random", "files"], optional: ["svc.link"] } as const;
export const grants: Grants = {
  keys: { types: [...TYPES] },
  data: { read: [...LOCAL], write: [...LOCAL] },
  files: { write: ["*/*"] },
};

export function apply(ctx: Ctx): void {
  ctx.provide("model.garden", gardenOf(ctx, filesOf(ctx.files)));
}
