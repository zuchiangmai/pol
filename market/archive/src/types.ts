import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "arc/item", word: "档案馆", reach: "public", growth: "state" },
  { type: "arc/file", word: "档案馆", reach: "public", growth: "state" },
  { type: "arc/hide", word: "档案馆", reach: "public", growth: "state", sign: "office", key: "the item's ref" },
  { type: "arc/mark", word: "档案馆", reach: "public", growth: "state", key: "the item's ref" },
  { type: "arc/comment", word: "档案馆", reach: "public", growth: "event" },
  { type: "arc/channel", word: "档案馆", reach: "public", growth: "state" },
  { type: "arc/connect", word: "档案馆", reach: "public", growth: "state" },
  { type: "arc/edit", word: "档案馆", reach: "public", growth: "state", key: "the item's ref" },
  { type: "arc/sharer", word: "档案馆", reach: "public", growth: "state", key: "the item's ref" },
  { type: "arc/deck", word: "档案馆", reach: "public", growth: "state" },
  { type: "arc/flip", word: "档案馆", reach: "public", growth: "state", key: "the item's ref" },
  { type: "arc/tr", word: "档案馆", reach: "public", growth: "state", key: "take ref and language" },
  { type: "tape/take", word: "录音", reach: "public", growth: "state" },
  { type: "arc/question", word: "档案馆", reach: "public", growth: "state" },
  { type: "arc/pref", word: "档案馆", reach: "device", growth: "state" },
]);
