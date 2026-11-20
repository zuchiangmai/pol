// The record types health defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "health/key", word: "健康", reach: "public", growth: "state" },
  { type: "health/self", word: "健康", reach: "public", growth: "state" },
  { type: "health/seca", word: "健康", reach: "public", growth: "state" },
  { type: "health/reading", word: "健康", reach: "device", growth: "event" },
  { type: "health/secret", word: "健康", reach: "device", growth: "state" },
  { type: "health/scratch", word: "健康", reach: "device", growth: "state" },
]);
