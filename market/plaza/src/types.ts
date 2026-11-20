// The record types plaza defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "plaza/show", word: "广场", reach: "public", growth: "state", sign: "office", key: "the event's ref" },
]);
