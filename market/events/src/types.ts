import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "ev/event", word: "活动", reach: "public", growth: "state" },
  { type: "ev/edit", word: "活动", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "ev/hosts", word: "活动", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "ev/join", word: "活动", reach: "public", growth: "state", key: "the event's ref" },
  { type: "ev/ok", word: "活动", reach: "public", growth: "state", sign: "host", key: "the event's ref, then the person" },
  { type: "ev/seen", word: "活动", reach: "public", growth: "state", sign: "host", key: "the event's key, then the person" },
  { type: "ev/checkin", word: "活动", reach: "public", growth: "state", key: "the event's ref" },
  { type: "ev/review", word: "活动", reach: "public", growth: "state", sign: "office", key: "the event's ref" },
  { type: "ev/places", word: "活动", reach: "public", growth: "state", sign: "office" },
  { type: "ev/trash", word: "活动", reach: "public", growth: "state", sign: "office", key: "the event's ref" },
  { type: "ev/capability", word: "活动", reach: "public", growth: "state", sign: "host", key: "the event's ref, then the capability" },
  { type: "ev/ticket", word: "活动", reach: "device", growth: "event" },
  { type: "events/pref", word: "活动", reach: "device", growth: "state" },
  { type: "events/marks", word: "活动", reach: "device", growth: "state" },
  { type: "events/draft", word: "活动", reach: "device", growth: "state" },
]);
