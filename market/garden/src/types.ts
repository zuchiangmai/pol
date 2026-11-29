import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "site/card", word: "网站", reach: "public", growth: "state", key: "card" },
  { type: "site/page", word: "网站", reach: "public", growth: "state", key: "the page's id" },
  { type: "site/index", word: "网站", reach: "public", growth: "state", key: "site" },
  { type: "garden/name", word: "网站", reach: "public", growth: "state", key: "the name" },
  { type: "garden/draft", word: "网站", reach: "device", growth: "state" },
  { type: "garden/local", word: "网站", reach: "device", growth: "state" },
]);
