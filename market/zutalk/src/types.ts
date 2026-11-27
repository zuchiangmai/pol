// Record type declared by `@pol-market/zutalk` (zumind 0168): a coordinator's
// signed community quota grant (`talk/grant`), matching `zutalk-server`'s
// `POST /grants` ledger record (`{ to, cents, until }`).

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([{ type: "talk/grant", word: "字幕额度", reach: "public", growth: "event", sign: "office" }]);
