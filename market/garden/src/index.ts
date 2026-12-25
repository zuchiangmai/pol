import type { Grants } from "@pol/app-kit";
import { derive, PAGE_SERVICES } from "@pol/app-kit";
import { filesOf } from "./files.ts";
import { LOCAL, TYPES } from "./records.ts";
import { type Ctx, gardenOf } from "./site.ts";

export { types } from "./types.ts";

export const name = "garden";
export const inject = {
  required: [...PAGE_SERVICES, "garden", "data", "random", "files"],
  optional: ["svc.link", "svc.ai", "svc.demos", "domain.services", "commandBus"],
} as const;
export const grants: Grants = {
  keys: { types: [...TYPES] },
  data: { read: [...LOCAL], write: [...LOCAL] },
  files: { write: ["*/*"] },
};

export function apply(ctx: Ctx): void {
  const model = gardenOf(ctx, filesOf(ctx.files));
  ctx.provide("model.garden", model);
  ctx.provide("domain.garden", {
    garden: derive([model.sources.garden], (snap) => snap),
  });
}
