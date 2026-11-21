// The record types tape defines (zumind 0168; packages/app-kit types.ts): what each is called, who reads it and how it
// grows. Another app that signs one of these asks for it in its grants. A recording is one record and a few files
// (app-kit kinds/tape.ts).

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([{ type: "tape/take", word: "录制", reach: "public", growth: "state" }]);
