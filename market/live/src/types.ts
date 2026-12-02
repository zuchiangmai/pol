import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "live/say", word: "现场", reach: "public", growth: "event" },
  { type: "live/lean", word: "现场", reach: "public", growth: "state", key: "the thought's ref" },
  { type: "live/hide", word: "现场", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/mark", word: "现场", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/answer", word: "现场", reach: "public", growth: "state", sign: "host", key: "the thought's ref" },
  { type: "live/view", word: "现场", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "live/report", word: "现场", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "live/pass", word: "现场", reach: "device", growth: "state" },
]);
