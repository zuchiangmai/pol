// Record types declared by `@pol-market/post` (zumind 0168):
// - `post/note`: public POSSE original note signed to the city, carrying thread segments, media refs, and external links.
// - `post/draft`: encrypted device-local drafts (threads, target platforms, channel, card theme, tags, pinned flag).
// - `post/slot`: encrypted device-local schedule configuration and locally queued items.
// - `post/account`: the person's own connected social accounts, sealed to them and carried to their devices (pol#122).

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "post/note", word: "发布", reach: "public", growth: "state" },
  { type: "post/draft", word: "发布", reach: "device", growth: "state" },
  { type: "post/slot", word: "发布", reach: "device", growth: "state" },
  { type: "post/account", word: "发布", reach: "self", growth: "state", key: "city|platform|account id" },
]);
