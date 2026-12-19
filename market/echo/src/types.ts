import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "echo/watch", word: "Echo", reach: "public", growth: "state" },
  { type: "echo/identity", word: "Echo", reach: "public", growth: "state", key: "<platform>:<immutable id or handle>" },
  { type: "echo/draft", word: "Echo", reach: "public", growth: "state", key: "the watch's ref" },
  { type: "echo/seed", word: "Echo", reach: "public", growth: "state", key: "the event's ref" },
  { type: "echo/mention", word: "Echo", reach: "public", growth: "state" },
  { type: "echo/judge", word: "Echo", reach: "public", growth: "state", key: "<watch or event ref>~<mention key>" },
  { type: "echo/cat", word: "Echo", reach: "public", growth: "state", key: "the event's ref" },
  { type: "echo/plan", word: "Echo", reach: "public", growth: "state", key: "the event's ref" },
  { type: "echo/pref", word: "Echo", reach: "device", growth: "state" },
  { type: "echo/note", word: "Echo", reach: "device", growth: "state" },
  { type: "echo/cache", word: "Echo", reach: "device", growth: "state" },
]);
