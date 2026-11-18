// SHA-256, for software that builds on Zu (plugin IDs, invitation secrets).

import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";

export function sha256(bytes: Uint8Array): Uint8Array {
  return nobleSha256(bytes);
}
