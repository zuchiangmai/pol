import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "embassy/invite", word: "Embassy", reach: "device", growth: "state" },
  { type: "social/entity", word: "Embassy", reach: "public", growth: "state", sign: "office", key: "the entity's id" },
  { type: "pol/grant", word: "Quota", reach: "public", growth: "event", sign: "office" },
]);
