import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "arc/item", word: "Archive", reach: "public", growth: "state" },
  { type: "arc/file", word: "Archive", reach: "public", growth: "state" },
  { type: "arc/hide", word: "Archive", reach: "public", growth: "state", sign: "office", key: "the item's ref" },
  { type: "arc/mark", word: "Archive", reach: "public", growth: "state", key: "the item's ref" },
  { type: "arc/comment", word: "Archive", reach: "public", growth: "event" },
  { type: "arc/channel", word: "Archive", reach: "public", growth: "state" },
  { type: "arc/connect", word: "Archive", reach: "public", growth: "state" },
  { type: "arc/auto", word: "Archive", reach: "public", growth: "state", key: "the topic's ref" },
  { type: "arc/order", word: "Archive", reach: "public", growth: "state", key: "the collection's ref" },
  { type: "arc/edit", word: "Archive", reach: "public", growth: "state", key: "the item's ref or a community collection field" },
  { type: "arc/sharer", word: "Archive", reach: "public", growth: "state", key: "the item's ref" },
  { type: "arc/deck", word: "Archive", reach: "public", growth: "state" },
  { type: "arc/flip", word: "Archive", reach: "public", growth: "state", key: "the item's ref" },
  { type: "arc/tr", word: "Archive", reach: "public", growth: "state", key: "take ref and language" },
  { type: "arc/article", word: "Archive", reach: "public", growth: "state", key: "work or deck ref and language" },
  { type: "tape/take", word: "Recording", reach: "public", growth: "state" },
  { type: "arc/question", word: "Archive", reach: "public", growth: "state" },
  { type: "arc/pref", word: "Archive", reach: "device", growth: "state" },
]);
