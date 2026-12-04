import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "embassy/invite", word: "大使馆", reach: "device", growth: "state" },
  { type: "social/entity", word: "大使馆", reach: "public", growth: "state", sign: "office", key: "the entity's id" },
]);
