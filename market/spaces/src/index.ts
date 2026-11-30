import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type SpacesCtx, spacesOf } from "./spaces.ts";

export { types } from "./types.ts";

export const name = "spaces";

export const inject = [...PAGE_SERVICES] as const;

export const grants: Grants = {
  keys: { types: ["space/item", "space/hold", "space/review", "form/def", "form/entry", "form/review"] },
};

export function apply(ctx: SpacesCtx): void {
  ctx.provide("model.spaces", spacesOf(ctx));
}
