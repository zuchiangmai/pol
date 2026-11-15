// Zu signing keys (specs/cryptography.md): plain Ed25519, verified by one
// strict set of rules so that every implementation gives the same answer.
//
// noble-curves supplies the curve arithmetic. Its own verify() is not used:
// even with zip215 off it checks the equation with the cofactor and does not
// reject a small-order R, while Zu requires the equation without the cofactor
// and rejects small-order A and R. The spec says software adds what its
// library leaves out; here that is the whole check, written out step by step.

import { ed25519 } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { base58Decode, base58Encode } from "./base.ts";
import { concat, equalBytes } from "./bytes.ts";

export const PUBLIC_KEY_LENGTH = 32;
export const SIGNATURE_LENGTH = 64;

const Point = ed25519.Point;
const L = Point.Fn.ORDER;

function numberLE(bytes: Uint8Array): bigint {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i] as number);
  return n;
}

/** Point decoding as RFC 8032 section 5.1.3; throws on a y that is not below the field prime. */
function canonicalPoint(bytes: Uint8Array) {
  return Point.fromBytes(bytes, false);
}

/**
 * Whether `sig` is a valid signature of `message` under `publicKey`, by every
 * rule of specs/cryptography.md "Verifying Signatures".
 */
export function verify(publicKey: Uint8Array, message: Uint8Array, sig: Uint8Array): boolean {
  // 1. sizes
  if (publicKey.length !== PUBLIC_KEY_LENGTH || sig.length !== SIGNATURE_LENGTH) return false;
  const rBytes = sig.subarray(0, 32);
  const sBytes = sig.subarray(32);
  // 2. A and R are canonical encodings of points on the curve
  let A: ReturnType<typeof canonicalPoint>;
  let R: ReturnType<typeof canonicalPoint>;
  try {
    A = canonicalPoint(publicKey);
    R = canonicalPoint(rBytes);
  } catch {
    return false;
  }
  // 3. neither is of small order (one of the 8 points whose order divides 8)
  if (A.isSmallOrder() || R.isSmallOrder()) return false;
  // 4. S < L
  const S = numberLE(sBytes);
  if (S >= L) return false;
  // 5. [S]B = R + [k]A, without the cofactor; k = SHA-512(R || A || M) mod L
  const k = numberLE(sha512(concat(rBytes, publicKey, message))) % L;
  const left = Point.BASE.multiplyUnsafe(S);
  const right = R.add(A.multiplyUnsafe(k));
  return left.equals(right);
}

/** A fresh private key: 32 random bytes. */
export function randomSecretKey(): Uint8Array {
  return ed25519.utils.randomSecretKey();
}

export function publicKeyOf(secretKey: Uint8Array): Uint8Array {
  return ed25519.getPublicKey(secretKey);
}

/** Plain Ed25519 (RFC 8032), deterministic. */
export function signBytes(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  return ed25519.sign(message, secretKey);
}

// ------------------------------------------------------------ multikey

const ED25519_PUB_PREFIX = Uint8Array.of(0xed, 0x01);

/** The multikey string of a public key: "z" + base58btc(0xed 0x01 || key). Starts with "z6Mk". */
export function toMultikey(publicKey: Uint8Array): string {
  if (publicKey.length !== PUBLIC_KEY_LENGTH) throw new Error("an Ed25519 public key is 32 bytes");
  return `z${base58Encode(concat(ED25519_PUB_PREFIX, publicKey))}`;
}

/** Reads a multikey string back to the 32 key bytes; anything but an Ed25519 key is an error. */
export function fromMultikey(text: string): Uint8Array {
  if (!text.startsWith("z")) throw new Error('a multikey starts with "z" (base58btc)');
  const bytes = base58Decode(text.slice(1));
  if (bytes.length !== 34 || !equalBytes(bytes.subarray(0, 2), ED25519_PUB_PREFIX)) {
    throw new Error("not an ed25519-pub multikey");
  }
  return bytes.slice(2);
}

// ------------------------------------------------------------ signers

/**
 * Whatever holds a private key and signs with it. In the browser this will be
 * a non-extractable WebCrypto key; in tests and on the host, raw key bytes.
 */
export interface Signer {
  /** The public key, as a multikey string. */
  readonly pub: string;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export function secretKeySigner(secretKey: Uint8Array): Signer {
  const pub = toMultikey(publicKeyOf(secretKey));
  return {
    pub,
    sign: async (message) => signBytes(secretKey, message),
  };
}
