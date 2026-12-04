import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "ev/event", word: "Events", reach: "public", growth: "state" },
  { type: "ev/edit", word: "Events", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "ev/hosts", word: "Events", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "ev/join", word: "Events", reach: "public", growth: "state", key: "the event's ref" },
  { type: "ev/ok", word: "Events", reach: "public", growth: "state", sign: "host", key: "the event's ref, then the person" },
  { type: "ev/seen", word: "Events", reach: "public", growth: "state", sign: "host", key: "the event's key, then the person" },
  { type: "ev/checkin", word: "Events", reach: "public", growth: "state", key: "the event's ref" },
  { type: "ev/review", word: "Events", reach: "public", growth: "state", sign: "office", key: "the event's ref" },
  { type: "ev/places", word: "Events", reach: "public", growth: "state", sign: "office" },
  { type: "ev/trash", word: "Events", reach: "public", growth: "state", sign: "office", key: "the event's ref" },
  { type: "ev/season", word: "Events", reach: "public", growth: "state", sign: "host", key: "the event's ref" },
  { type: "ev/capability", word: "Events", reach: "public", growth: "state", sign: "host", key: "the event's ref, then the capability" },
  { type: "ev/ticket", word: "Events", reach: "device", growth: "event" },
  { type: "events/pref", word: "Events", reach: "device", growth: "state" },
  { type: "events/marks", word: "Events", reach: "device", growth: "state" },
  { type: "events/draft", word: "Events", reach: "device", growth: "state" },
]);
