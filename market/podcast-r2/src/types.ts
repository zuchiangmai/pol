// Device-only encrypted configuration type declared by `@pol-market/podcast-r2`:
// - `pod-r2/config`: stores S3 / Cloudflare R2 credentials and the 256-bit vault
//   encryption key inside `ctx.data` (never signed as a public record).

import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([{ type: "pod-r2/config", word: "播客", reach: "device", growth: "state" }]);
