import { base58Encode, concat, sha256, utf8 } from "@pol/zu";
import { OLD_KEY_PREFIX } from "../src/oldKey.ts";

export const keyStringOf = (seed: Uint8Array): string =>
  OLD_KEY_PREFIX + base58Encode(concat(seed, sha256(concat(utf8(OLD_KEY_PREFIX), seed)).subarray(0, 4)));

export const personOsOf = (seed: Uint8Array): string => {
  const head = Uint8Array.of(0x96, 0x01);
  return base58Encode(concat(head, seed, sha256(concat(head, seed)).subarray(0, 4)));
};
