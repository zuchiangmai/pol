import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "space/item", word: "空间", reach: "public", growth: "state", sign: "office" },
  { type: "space/hold", word: "空间", reach: "public", growth: "state" },
  { type: "space/review", word: "空间", reach: "public", growth: "state", sign: "office", key: "the hold's id" },
]);
