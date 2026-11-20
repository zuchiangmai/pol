// The record types sola defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "sola/bind", word: "Social Layer", reach: "public", growth: "state", sign: "office", key: "bind" },
  { type: "sola/pick", word: "Social Layer", reach: "public", growth: "state", sign: "office", key: "the event's ref" },
  { type: "sola/rule", word: "Social Layer", reach: "public", growth: "state", sign: "office" },
  { type: "sola/follow", word: "Social Layer", reach: "public", growth: "state", sign: "office", key: "the group's id" },
  { type: "sola/skip", word: "Social Layer", reach: "public", growth: "state", sign: "office", key: "the event's id there" },
  { type: "sola/auto", word: "Social Layer", reach: "public", growth: "state", sign: "office", key: "the group's id" },
  { type: "sola/account", word: "Social Layer", reach: "public", growth: "state", sign: "office" },
  { type: "sola/sent", word: "Social Layer", reach: "public", growth: "state", sign: "office", key: "the event's ref" },
]);
