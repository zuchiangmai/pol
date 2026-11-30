import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type PoapCtx, poapOf } from "./poap.ts";
import { types } from "./types.ts";

export { types };

export const name = "poap";
export const inject = { required: [...PAGE_SERVICES, "files"], optional: ["svc.art", "domain.events"] } as const;
export const grants: Grants = {
  keys: { types: ["poap/drop", "poap/claim", "poap/grant"] },
  files: { write: ["image/*"] },
};

/** Installs the POAP domain model into the app compartment. */
export function apply(ctx: PoapCtx): void {
  ctx.provide("model.poap", poapOf(ctx));
}
