import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "post/note", word: "发布", reach: "public", growth: "state" },
  { type: "post/draft", word: "发布", reach: "device", growth: "state" },
  { type: "post/slot", word: "发布", reach: "device", growth: "state" },
  { type: "post/account", word: "发布", reach: "self", growth: "state", key: "city|platform|account id" },
  { type: "social/grant", word: "发布", reach: "public", growth: "state", key: "platform~holder~account" },
]);
