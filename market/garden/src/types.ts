import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "site/page", word: "园地页面", reach: "public", growth: "state", key: "the page's id" },
  { type: "site/index", word: "园地站点", reach: "public", growth: "state", key: "site" },
  { type: "site/curation", word: "园地策展", reach: "public", growth: "state", key: "the curation's id" },
  { type: "garden/featured", word: "园地精选", reach: "public", growth: "state", sign: "office", key: "_config" },
  { type: "garden/draft", word: "园地草稿", reach: "device", growth: "state" },
  { type: "garden/studio", word: "园地工坊", reach: "device", growth: "state" },
  { type: "garden/local", word: "园地偏好", reach: "device", growth: "state" },
]);
