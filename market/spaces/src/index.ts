import { derive, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type SpacesCtx, spacesOf } from "./spaces.ts";

export { types } from "./types.ts";

export const name = "spaces";

export const inject = {
  required: [...PAGE_SERVICES],
  optional: ["files", "data", "random", "domain.events"],
} as const;

export const grants: Grants = {
  keys: {
    types: [
      "space/item",
      "space/hold",
      "space/review",
      "space/policy",
      "space/checkin",
      "id/badge",
      "id/grant",
      "id/cohort",
      "form/def",
      "form/entry",
      "form/review",
    ],
  },
  files: { write: ["image/*"] },
  data: { read: ["spaces/venue"], write: ["spaces/venue"] },
};

export function apply(ctx: SpacesCtx): void {
  const model = spacesOf(ctx);
  ctx.provide("model.spaces", model);
  ctx.provide("domain.spaces", {
    board: derive([model.sources.board], (snap) => snap),
  });
}
