// The record types health-desk defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "desk/note", word: "健康服务台", reach: "device", growth: "state" },
  { type: "desk/recent", word: "健康服务台", reach: "device", growth: "state" },
  { type: "desk/account", word: "健康服务台", reach: "device", growth: "state" },
]);
