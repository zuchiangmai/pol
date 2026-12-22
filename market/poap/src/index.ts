import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type PoapCtx, poapOf } from "./poap.ts";
import { types } from "./types.ts";

export { types };

export const name = "poap";
export const inject = {
  required: [...PAGE_SERVICES, "files"],
  optional: ["svc.art", "domain.services", "domain.events", "garden"],
} as const;
export const grants: Grants = {
  keys: { types: ["poap/drop", "poap/claim", "poap/grant"] },
  files: { write: ["image/*"] },
};

export function apply(ctx: PoapCtx): void {
  ctx.provide("model.poap", poapOf(ctx));
}
