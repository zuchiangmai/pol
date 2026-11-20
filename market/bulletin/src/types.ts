// The record types bulletin defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([{ type: "notice/post", word: "布告栏", reach: "public", growth: "event", sign: "office" }]);
