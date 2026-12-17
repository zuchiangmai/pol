import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "demos/bot", word: "Assistant", reach: "public", growth: "state", sign: "office", key: "the bot's id" },
  { type: "demos/receipt", word: "Assistant", reach: "public", growth: "state" },
  { type: "demos/bots", word: "Assistant", reach: "device", growth: "state" },
  { type: "demos/connectors", word: "Assistant", reach: "device", growth: "state" },
  { type: "demos/tasks", word: "Assistant", reach: "device", growth: "state" },
  { type: "demos/deleted-tasks", word: "Assistant", reach: "device", growth: "state" },
  { type: "demos/local-receipts", word: "Assistant", reach: "device", growth: "state" },
  { type: "demos/memories", word: "Assistant", reach: "device", growth: "state" },
  { type: "demos/memory", word: "Assistant", reach: "self", growth: "state", key: "entry@version.edit" },
  { type: "demos/routines", word: "Assistant", reach: "device", growth: "state" },
]);
