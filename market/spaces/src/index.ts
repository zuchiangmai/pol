// 空间 (`@pol-market/spaces`): the city's public spaces and rooms, their daily
// schedule, and slot bookings or requests.
//
// Record types (`src/types.ts`, shared readers in `@pol/app-kit/kinds`):
//   space/item    by a coordinator or curator, to the city
//   space/hold    by a resident or event host, to the city
//   space/review  by a coordinator or curator, to the city

import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type SpacesCtx, spacesOf } from "./spaces.ts";

export { types } from "./types.ts";

export const name = "spaces";

export const inject = [...PAGE_SERVICES] as const;

export const grants: Grants = {
  keys: { types: ["space/item", "space/hold", "space/review"] },
};

export function apply(ctx: SpacesCtx): void {
  ctx.views.show("spaces", spacesOf(ctx));
}
