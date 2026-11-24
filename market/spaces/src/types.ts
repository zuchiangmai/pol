// Record types declared by `@pol-market/spaces` (zumind 0168):
// - `space/item`: a space in the city (by a coordinator or curator, to the city).
// - `space/hold`: a time-slot booking or request on a space (by a person, to the city).
// - `space/review`: approval, rejection, or cancellation of a hold (by a coordinator or curator, to the city).

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "space/item", word: "空间", reach: "public", growth: "state", sign: "office" },
  { type: "space/hold", word: "空间", reach: "public", growth: "state" },
  { type: "space/review", word: "空间", reach: "public", growth: "state", sign: "office", key: "the hold's id" },
]);
