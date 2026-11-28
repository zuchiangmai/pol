import { declareTypes } from "@pol/app-kit";

/** Declared record types for the independent POAP plugin. */
export const types = declareTypes([
  { type: "poap/drop", word: "纪念章", reach: "public", growth: "state" },
  { type: "poap/claim", word: "领取纪念章", reach: "public", growth: "state" },
  { type: "poap/grant", word: "空投纪念章", reach: "public", growth: "state" },
]);
