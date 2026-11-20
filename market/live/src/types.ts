// The record types live defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "live/say", word: "现场", reach: "public", growth: "event" },
  { type: "live/lean", word: "现场", reach: "public", growth: "state", key: "the thought's ref" },
  { type: "live/hide", word: "现场", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/answer", word: "现场", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/view", word: "现场", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
]);
