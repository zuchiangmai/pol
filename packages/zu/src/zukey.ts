// Names of Zu signing keys in a DID document (specs/did.md, DID Documents).

import { sha256 } from "@noble/hashes/sha2.js";
import { base32Encode } from "./base.ts";

/** The fragment of a Zu signing key: "zu", or "zu-" and eight characters of a-z2-7. */
export const ZU_FRAGMENT = /^zu(-[a-z2-7]{8})?$/;

/** The fragment for a Zu signing key: "zu-" and the first 8 characters of base32(sha256(public key)). */
export function zuFragment(publicKey: Uint8Array): string {
  return `zu-${base32Encode(sha256(publicKey)).slice(0, 8)}`;
}
