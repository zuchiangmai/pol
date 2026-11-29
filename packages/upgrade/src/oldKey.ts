import { base58Decode, concat, secretKeySigner, sha256, utf8 } from "@pol/zu";
import type { OldIdentity } from "./identity.ts";
import { identityOf } from "./v02.ts";

export const OLD_KEY_PREFIX = "sibian-key-1:";
const B58_MAX = 128;
const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const PERSON_OS = /^PC[1-9A-HJ-NP-Za-km-z]{50}$/;
const PERSON_OS_HEAD = Uint8Array.of(0x96, 0x01);

/**
 * Why a text is not an old recovery key:
 *   empty        nothing was typed
 *   not-old-key  it does not look like one (other characters, another length; a V0.3 recovery key)
 *   checksum     it looks like one and its check digits do not fit: a character is wrong
 */
export type OldKeyRefusal = "empty" | "not-old-key" | "checksum";

/** The identity an old recovery key gives: the one a keyring of version 1 holds, its seed the recovery secret. */
export interface OldKeyIdentity extends OldIdentity {
  readonly privateKey: { readonly type: "seed"; readonly seed: Uint8Array };
}

export type OldKey = { readonly old: OldKeyIdentity } | { readonly reason: OldKeyRefusal };

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

function identityFrom(seed: Uint8Array): OldKey {
  return { old: { id: identityOf(`did:key:${secretKeySigner(seed).pub}`), privateKey: { type: "seed", seed } } };
}

/** Reads what a person typed or pasted as their V0.2 recovery key. */
export function parseOldKey(text: string): OldKey {
  const typed = text.replace(/\s+/g, "");
  if (typed === "") return { reason: "empty" };
  const rest = typed.startsWith(OLD_KEY_PREFIX) ? typed.slice(OLD_KEY_PREFIX.length) : typed;
  if (rest.length > B58_MAX || !B58.test(rest)) return { reason: "not-old-key" };
  const bytes = base58Decode(rest);
  if (PERSON_OS.test(rest) && bytes.length === 38 && sameBytes(bytes.subarray(0, 2), PERSON_OS_HEAD)) {
    const seed = bytes.slice(2, 34);
    const sum = sha256(concat(PERSON_OS_HEAD, seed)).subarray(0, 4);
    return sameBytes(sum, bytes.subarray(34)) ? identityFrom(seed) : { reason: "checksum" };
  }
  if (bytes.length !== 36) return { reason: "not-old-key" };
  const seed = bytes.slice(0, 32);
  const sum = sha256(concat(utf8(OLD_KEY_PREFIX), seed)).subarray(0, 4);
  return sameBytes(sum, bytes.subarray(32)) ? identityFrom(seed) : { reason: "checksum" };
}
