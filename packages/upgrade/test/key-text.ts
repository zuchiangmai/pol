// How V0.2 wrote a recovery key, for the tests: its own key string and
// person-os's backup code of the same seed (V0.2's src/lib/did.js
// `keyString`, `fromPersonOs`). Made-up seeds only.

import { base58Encode, concat, sha256, utf8 } from "@pol/zu";
import { OLD_KEY_PREFIX } from "../src/oldKey.ts";

/** sibian-key-1: + base58(seed ‖ the first 4 bytes of SHA-256("sibian-key-1:" ‖ seed)). */
export const keyStringOf = (seed: Uint8Array): string =>
  OLD_KEY_PREFIX + base58Encode(concat(seed, sha256(concat(utf8(OLD_KEY_PREFIX), seed)).subarray(0, 4)));

/** base58(0x96 0x01 ‖ seed ‖ the first 4 bytes of SHA-256(0x96 0x01 ‖ seed)). */
export const personOsOf = (seed: Uint8Array): string => {
  const head = Uint8Array.of(0x96, 0x01);
  return base58Encode(concat(head, seed, sha256(concat(head, seed)).subarray(0, 4)));
};
