// The record types clock defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([{ type: "clock/log", word: "水钟", reach: "device", growth: "event" }]);
