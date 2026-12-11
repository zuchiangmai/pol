import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "demos/bot", word: "Demos", reach: "public", growth: "state", sign: "office", key: "the bot's id" },
  { type: "demos/receipt", word: "Demos", reach: "public", growth: "state" },
  { type: "demos/bots", word: "Demos", reach: "device", growth: "state" },
  { type: "demos/tasks", word: "Demos", reach: "device", growth: "state" },
  { type: "demos/deleted-tasks", word: "Demos", reach: "device", growth: "state" },
  { type: "demos/local-receipts", word: "Demos", reach: "device", growth: "state" },
  { type: "demos/memories", word: "Demos", reach: "device", growth: "state" },
  { type: "demos/routines", word: "Demos", reach: "device", growth: "state" },
]);
