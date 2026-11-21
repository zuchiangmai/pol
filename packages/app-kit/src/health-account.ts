// The health account (the health backend's protocol 0.1, 0.2, 2.1, 3.5): what 健康 and 健康服务台 sign their
// requests to the health backend with, as that protocol asks. An account is 32 random bytes, the AMK, kept on the
// person's own devices; everything else is derived from it, so any device or app holding the same AMK has the same
// account id, signing key and receiving key. The backend trusts the key itself: the account id is the SHA-256 of
// the Ed25519 public key, and nothing is looked up anywhere.
//
// Pure functions only, so the same code runs in 健康's view and in 健康服务台's compartment (which has no
// crypto, atob, btoa or clock): random bytes and the time are always handed in by the caller.

import { ed25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const SALT = utf8("health-amk-v1");

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** base64url without padding. */
export function b64u(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] as number) << 8) | (bytes[i + 2] as number);
    out += B64[n >> 18] + (B64[(n >> 12) & 63] as string) + (B64[(n >> 6) & 63] as string) + (B64[n & 63] as string);
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = (bytes[i] as number) << 16;
    out += (B64[n >> 18] as string) + (B64[(n >> 12) & 63] as string);
  } else if (rest === 2) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] as number) << 8);
    out += (B64[n >> 18] as string) + (B64[(n >> 12) & 63] as string) + (B64[(n >> 6) & 63] as string);
  }
  return out;
}
/** The bytes of a base64url text without padding; null when it is not one, or not written the one way. */
export function unb64u(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of text) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 255;
    }
    acc &= (1 << bits) - 1;
  }
  return acc === 0 ? out : null;
}
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export interface Account {
  /** The account id: lower-case hex SHA-256 of the Ed25519 public key (the UID in the person's code). */
  readonly id: string;
  /** The Ed25519 public key, 32 bytes. */
  readonly signPub: Uint8Array;
  /** The X25519 secret key results are sealed to. */
  readonly inboxSecret: Uint8Array;
  /** Signs a compact JWS of `typ` over `payload`. */
  sign(typ: string, payload: Record<string, unknown>): string;
}

/** The account an AMK makes (protocol 0.2). */
export function accountOf(amk: Uint8Array): Account {
  if (amk.length !== 32) throw new Error("an AMK is 32 bytes");
  const seed = hkdf(sha256, amk, SALT, utf8("sign/v1"), 32);
  const inboxSecret = hkdf(sha256, amk, SALT, utf8("inbox/v1"), 32);
  const signPub = ed25519.getPublicKey(seed);
  const jwk = { kty: "OKP", crv: "Ed25519", x: b64u(signPub) };
  return {
    id: hex(sha256(signPub)),
    signPub,
    inboxSecret,
    sign(typ, payload) {
      const head = b64u(utf8(JSON.stringify({ alg: "EdDSA", typ, jwk })));
      const body = b64u(utf8(JSON.stringify(payload)));
      return `${head}.${body}.${b64u(ed25519.sign(utf8(`${head}.${body}`), seed))}`;
    },
  };
}

/** A request's payload (protocol 0.1): the body with the backend's host, the time and 16 random bytes. */
export function requestPayload(body: Record<string, unknown>, aud: string, at: number, random16: Uint8Array): Record<string, unknown> {
  if (random16.length !== 16) throw new Error("jti is 16 random bytes");
  return { ...body, aud, at, jti: b64u(random16) };
}

/** The account id a compact JWS was signed by, read without checking it (for showing; the backend checks). */
export function signerOf(jws: string): string | null {
  const head = unb64u(jws.split(".")[0] ?? "");
  if (!head) return null;
  try {
    const x = (JSON.parse(new TextDecoder().decode(head)) as { jwk?: { x?: unknown } }).jwk?.x;
    const pub = typeof x === "string" ? unb64u(x) : null;
    return pub && pub.length === 32 ? hex(sha256(pub)) : null;
  } catch {
    return null;
  }
}

/** What the backend vouched for in a manual result (protocol 2.1, 4 `attest`). */
export interface Attestation {
  readonly h: string;
  /** The account id of the staff member who asked. */
  readonly staff: string;
  readonly iss: string;
  readonly at: number;
}

/**
 * Checks a backend's attestation against the key built into the app for that backend, never against anything the
 * attestation says of itself: its header is exactly { alg: EdDSA, typ: health-att }, and `iss` is the backend.
 */
export function verifyAtt(att: unknown, key: Uint8Array, iss: string): Attestation | null {
  if (typeof att !== "string" || att.length > 2048 || key.length !== 32) return null;
  const parts = att.split(".");
  if (parts.length !== 3) return null;
  const [h64, p64, s64] = parts as [string, string, string];
  const head = unb64u(h64);
  const body = unb64u(p64);
  const sig = unb64u(s64);
  if (!head || !body || !sig || sig.length !== 64) return null;
  try {
    const h = JSON.parse(new TextDecoder().decode(head)) as Record<string, unknown>;
    if (Object.keys(h).sort().join() !== "alg,typ" || h.alg !== "EdDSA" || h.typ !== "health-att") return null;
    if (!ed25519.verify(sig, utf8(`${h64}.${p64}`), key)) return null;
    const p = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
    if (typeof p.h !== "string" || !/^[0-9a-f]{64}$/.test(p.h) || typeof p.staff !== "string" || !/^[0-9a-f]{64}$/.test(p.staff))
      return null;
    if (p.iss !== iss || typeof p.at !== "number") return null;
    return { h: p.h, staff: p.staff, iss: p.iss, at: p.at };
  } catch {
    return null;
  }
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** RFC 4648 base32, upper case, no padding. */
export function base32(bytes: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
  return out;
}
/** Strict: upper case only, no padding, the spare bits zero; null when not `length` bytes written that way. */
export function unbase32(text: string, length: number): Uint8Array | null {
  if (text.length !== Math.ceil((length * 8) / 5)) return null;
  const out = new Uint8Array(length);
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of text) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 255;
    }
    acc &= (1 << bits) - 1;
  }
  return acc === 0 ? out : null;
}

/** The QR a new device shows to be handed an account (protocol 3.5): SBHL1:<channel>:<one-time X25519 public key>. */
export const LINK_PREFIX = "SBHL1:";
export function linkCode(channel: string, pk: Uint8Array): string {
  return `${LINK_PREFIX}${channel}:${base32(pk)}`;
}
export function readLinkCode(text: string): { channel: string; pk: Uint8Array } | null {
  const m = /^SBHL1:([A-Z2-7]{26}):([A-Z2-7]{52})$/.exec(text.trim());
  if (!m || !unbase32(m[1] as string, 16)) return null;
  const pk = unbase32(m[2] as string, 32);
  return pk ? { channel: m[1] as string, pk } : null;
}

/** The code both devices show during a link (protocol 3.5): eight digits bound to this link and this account. */
export function linkCheck(channel: string, pk: Uint8Array, accountId: string): string {
  const d = sha256(utf8(`health-link-1:${channel}:${base32(pk)}:${accountId}`));
  const n = (((d[0] as number) << 24) | ((d[1] as number) << 16) | ((d[2] as number) << 8) | (d[3] as number)) >>> 0;
  const s = String(n % 100_000_000).padStart(8, "0");
  return `${s.slice(0, 4)} ${s.slice(4)}`;
}
