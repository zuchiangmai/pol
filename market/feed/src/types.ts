import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  {
    type: "feed/post",
    word: "Feed",
    reach: "public",
    growth: "state",
    sign: "office",
    key: "deterministic hash of the event's ref",
  },
]);
