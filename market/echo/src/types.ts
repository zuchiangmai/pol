// The record types echo defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "echo/cat", word: "回声", reach: "public", growth: "state", key: "the event's ref" },
  { type: "echo/plan", word: "回声", reach: "public", growth: "state" },
  { type: "echo/pref", word: "回声", reach: "device", growth: "state" },
  { type: "echo/note", word: "回声", reach: "device", growth: "state" },
]);
