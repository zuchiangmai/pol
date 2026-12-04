import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "live/say", word: "Live", reach: "public", growth: "event" },
  { type: "live/lean", word: "Live", reach: "public", growth: "state", key: "the thought's ref" },
  { type: "live/hide", word: "Live", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/mark", word: "Live", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/answer", word: "Live", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/view", word: "Live", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "live/report", word: "Live", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "live/pass", word: "Live", reach: "device", growth: "state" },
]);
