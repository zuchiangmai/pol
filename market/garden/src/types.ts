// The record types garden defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "site/card", word: "网站", reach: "public", growth: "state", key: "card" },
  { type: "site/page", word: "网站", reach: "public", growth: "state", key: "the page's id" },
  { type: "site/index", word: "网站", reach: "public", growth: "state", key: "site" },
  { type: "garden/name", word: "网站", reach: "public", growth: "state", key: "the name" },
  { type: "garden/draft", word: "网站", reach: "device", growth: "state" },
  { type: "garden/local", word: "网站", reach: "device", growth: "state" },
]);
