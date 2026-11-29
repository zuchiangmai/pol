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

function canonicalPoint(bytes: Uint8Array) {
  return Point.fromBytes(bytes, false);
}

/**
 * Whether `sig` is a valid signature of `message` under `publicKey`, by every
 * rule of specs/cryptography.md "Verifying Signatures".
 */
export function verify(publicKey: Uint8Array, message: Uint8Array, sig: Uint8Array): boolean {
  if (publicKey.length !== PUBLIC_KEY_LENGTH || sig.length !== SIGNATURE_LENGTH) return false;
  const rBytes = sig.subarray(0, 32);
  const sBytes = sig.subarray(32);
  let A: ReturnType<typeof canonicalPoint>;
  let R: ReturnType<typeof canonicalPoint>;
  try {
    A = canonicalPoint(publicKey);
    R = canonicalPoint(rBytes);
  } catch {
    return false;
  }
  if (A.isSmallOrder() || R.isSmallOrder()) return false;
  const S = numberLE(sBytes);
  if (S >= L) return false;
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

const ED25519_PKCS8_PREFIX = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20);

/** Wraps an Ed25519 WebCrypto private `CryptoKey` and its 32-byte public key as a `Signer`. */
export function webCryptoSigner(privateKey: CryptoKey, publicKey: Uint8Array, subtle: SubtleCrypto = globalThis.crypto.subtle): Signer {
  if (privateKey.type !== "private" || privateKey.algorithm.name !== "Ed25519") {
    throw new Error("webCryptoSigner requires an Ed25519 private CryptoKey");
  }
  const pub = toMultikey(publicKey);
  return {
    pub,
    sign: async (message) => {
      const copy = new Uint8Array(message.byteLength);
      copy.set(message);
      const sig = await subtle.sign({ name: "Ed25519" }, privateKey, copy);
      return new Uint8Array(sig);
    },
  };
}

/** Generates a fresh non-extractable (`extractable: false`) Ed25519 WebCrypto keypair and `Signer`. */
export async function generateWebCryptoSigner(
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<{ readonly signer: Signer; readonly privateKey: CryptoKey; readonly publicKey: CryptoKey }> {
  const pair = (await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  const pubBytes = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  return {
    signer: webCryptoSigner(pair.privateKey, pubBytes, subtle),
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
  };
}

/** Imports a 32-byte Ed25519 seed into a non-extractable (`extractable: false`) WebCrypto `CryptoKey` and zeroes temporary PKCS#8 bytes. */
export async function importWebCryptoSigner(
  secretKey: Uint8Array,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<{ readonly signer: Signer; readonly privateKey: CryptoKey }> {
  if (secretKey.length !== 32) throw new Error("an Ed25519 secret key seed is 32 bytes");
  const pubBytes = publicKeyOf(secretKey);
  const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + secretKey.length);
  pkcs8.set(ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(secretKey, ED25519_PKCS8_PREFIX.length);
  try {
    const privateKey = await subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
    return {
      signer: webCryptoSigner(privateKey, pubBytes, subtle),
      privateKey,
    };
  } finally {
    pkcs8.fill(0);
  }
}
