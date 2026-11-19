// The codes the desk reads and makes, byte for byte as V0.2 had them, and the
// mark a session carries instead of the person.
//
// The person's code is V0.2's identity code (protocol 1):
// `SBH1:<UID>:<PK>`, UID 64 upper-case hex digits, PK the person's X25519
// public key in 52 characters of upper-case RFC 4648 base32 without padding.
// In pol the UID is SHA-256 over the UTF-8 bytes of the person's DID.
//
// A session record never names the person. It carries a mark: SHA-256 over
// the session's key and the person's UID and public key. Only someone holding
// the person's code (the staff who read it) can tell whose session it is;
// the public key is not in any record, so the mark cannot be matched by
// hashing the city's residents.

import { concat, sha256, toHex, utf8 } from "@pol/zu";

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

const MARK = utf8("health-desk/session");

/** The mark a session at `key` carries for the person with this UID and public key. */
export function markOf(key: string, uid: string, pk: Uint8Array): string {
  return toHex(sha256(concat(MARK, Uint8Array.of(0), utf8(key), Uint8Array.of(0), utf8(uid), Uint8Array.of(0), pk)));
}

/** V0.2's short code (protocol 3.3): two digits of the day, three of the day's serial, one Luhn check digit. */
export function luhn(payload: string): number {
  let sum = 0;
  for (let i = 0; i < payload.length; i++) {
    let d = payload.charCodeAt(payload.length - 1 - i) - 48;
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

export function codeOf(day: number, serial: number): string {
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new RangeError("day");
  if (!Number.isInteger(serial) || serial < 1 || serial > 999) throw new RangeError("serial");
  const payload = String(day).padStart(2, "0") + String(serial).padStart(3, "0");
  return payload + luhn(payload);
}

const DAY = 86_400_000;

/** The day around `at` in a zone `zone` minutes ahead of UTC: its start, and the YYYY-MM-DD it is called. */
export function dayOf(at: number, zone: number): { readonly from: number; readonly name: string; readonly date: number } {
  const shift = zone * 60_000;
  const from = Math.floor((at + shift) / DAY) * DAY - shift;
  const iso = new Date(from + shift).toISOString();
  return { from, name: iso.slice(0, 10), date: Number(iso.slice(8, 10)) };
}
