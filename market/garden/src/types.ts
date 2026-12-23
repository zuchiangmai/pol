import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "site/page", word: "Garden Page", reach: "public", growth: "state", key: "the page's id" },
  { type: "site/index", word: "Garden Site", reach: "public", growth: "state", key: "site" },
  { type: "site/curation", word: "园地策展", reach: "public", growth: "state", key: "the curation's id" },
  { type: "site/work", word: "Garden Work", reach: "public", growth: "state", key: "the work's key" },
  { type: "garden/featured", word: "园地精选", reach: "public", growth: "state", sign: "office", key: "_config" },
  { type: "garden/revoke", word: "Revoked Visitor Garden", reach: "public", growth: "state", sign: "office", key: "the visitor's DID" },
  { type: "garden/draft", word: "Garden Draft", reach: "device", growth: "state" },
  { type: "garden/studio", word: "园地工坊", reach: "device", growth: "state" },
  { type: "garden/local", word: "Garden Preferences", reach: "device", growth: "state" },
]);
