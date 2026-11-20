// The record types tape defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "tape/take", word: "录制", reach: "public", growth: "state" },
  { type: "tape/part", word: "录制", reach: "public", growth: "state", key: "the take's key, then the part's number" },
  { type: "tape/text", word: "录制", reach: "public", growth: "state" },
  { type: "tape/mark", word: "录制", reach: "public", growth: "event" },
  { type: "tape/translation", word: "录制", reach: "public", growth: "state" },
  { type: "tape/speaker", word: "录制", reach: "public", growth: "state", key: "the take's key, then the speaker" },
  { type: "tape/turn", word: "录制", reach: "public", growth: "state" },
]);
