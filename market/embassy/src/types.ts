// The record types embassy defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([{ type: "embassy/invite", word: "大使馆", reach: "device", growth: "state" }]);
