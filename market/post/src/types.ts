import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "post/note", word: "Post", reach: "public", growth: "state" },
  { type: "post/draft", word: "Post", reach: "device", growth: "state" },
  { type: "post/slot", word: "Post", reach: "device", growth: "state" },
  { type: "post/account", word: "Post", reach: "self", growth: "state", key: "city|platform|account id" },
  { type: "social/grant", word: "Post", reach: "public", growth: "state", key: "platform~holder~account" },
]);
