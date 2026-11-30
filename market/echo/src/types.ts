import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "echo/watch", word: "回声", reach: "public", growth: "state" },
  { type: "echo/draft", word: "回声", reach: "public", growth: "state", key: "the watch's ref" },
  { type: "echo/seed", word: "回声", reach: "public", growth: "state", key: "the event's ref" },
  { type: "echo/mention", word: "回声", reach: "public", growth: "state" },
  { type: "echo/judge", word: "回声", reach: "public", growth: "state", key: "<watch or event ref>~<mention key>" },
  { type: "echo/cat", word: "回声", reach: "public", growth: "state", key: "the event's ref" },
  { type: "echo/plan", word: "回声", reach: "public", growth: "state", key: "the event's ref" },
  { type: "echo/pref", word: "回声", reach: "device", growth: "state" },
  { type: "echo/note", word: "回声", reach: "device", growth: "state" },
]);
