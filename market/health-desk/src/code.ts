// The person's code, byte for byte as V0.2 had it (protocol 1):
// `SBH1:<UID>:<PK>`, UID 64 upper-case hex digits, PK the person's X25519
// public key in 52 characters of upper-case RFC 4648 base32 without padding.
// In pol the UID is SHA-256 over the UTF-8 bytes of the person's DID. The
// desk reads it to keep the codes read lately (desk.ts).

import { sha256, toHex, utf8 } from "@pol/zu";

const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Strict: the upper-case alphabet only, no padding, the spare bits zero (one way to write each key). V0.2's unbase32. */
export function unbase32(text: string, length: number): Uint8Array | null {
  if (text.length !== Math.ceil((length * 8) / 5)) return null;
  const out = new Uint8Array(length);
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of text) {
    const v = A.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out[n++] = (acc >>> (bits - 8)) & 255;
      bits -= 8;
    }
    acc &= (1 << bits) - 1;
  }
  return acc === 0 ? out : null;
}

/** V0.2's decodeIdentity: the UID (lower case) and the public key, or null. */
export function decodeIdentity(text: string): { readonly uid: string; readonly pk: Uint8Array } | null {
  const m = /^SBH1:([0-9A-F]{64}):([A-Z2-7]{52})$/.exec(text);
  if (!m) return null;
  const pk = unbase32(m[2] as string, 32);
  return pk ? { uid: (m[1] as string).toLowerCase(), pk } : null;
}

/** The UID a DID shows in its code. */
export const uidOf = (did: string): string => toHex(sha256(utf8(did)));
