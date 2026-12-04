import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "health/secret", word: "Health", reach: "device", growth: "state" },
  { type: "health/scratch", word: "Health", reach: "device", growth: "state" },
]);
