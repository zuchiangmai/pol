// Record types owned by `@pol-market/podcast` (zumind 0168):
// - `pod/draft`: encrypted device-local episode projects (stems, mute ranges, transcript segments, outline, chapters, polish).
// - `pod/kit`: encrypted device-local persistent show sound template (intro, jingle, outro) and draft show metadata.
// Public `pod/show` and `pod/episode` are declared in `@pol/app-kit` (`POL_TYPES`) and requested via `grants.keys.types`.

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "pod/draft", word: "播客", reach: "device", growth: "state" },
  { type: "pod/kit", word: "播客", reach: "device", growth: "state" },
]);
