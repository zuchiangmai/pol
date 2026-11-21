// The few signature helpers 健康 checks results with (the health backend's protocol 2): bytes as base64url, the
// SHA-256 of bytes, RFC 8785 canonical JSON (JCS) and Ed25519 under a did:key. A lab gateway signs its results with
// a did:key built into the app (lib/health/config.ts); a signature is checked here, on this device.
//
// Ed25519 is checked the same way everywhere (the backend and edge-node hold to the same list): before the equation,
// S must be below the group's order L, the public key must be canonically encoded (y < p), and neither the key nor
// R may be one of the seven small-order encodings (compared without the sign bit). A small-order key with S = 0
// verifies any message; keys and signatures made the usual way never meet this list. Then noble's check without the
// cofactor (zip215 off), as OpenSSL and BoringSSL do.

import { ed25519 } from "@noble/curves/ed25519.js";

const enc = new TextEncoder();

/** base64url without padding. */
export const b64url = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const unb64url = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

export const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
/** The SHA-256 of `bytes`, in lower-case hex. */
export const sha256 = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));

/** Nesting deeper than this is not made canonical (a record is never near it); the backend counts the same way. */
export const MAX_DEPTH = 400;
function canon(v: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw new RangeError(`jcs: nested deeper than ${MAX_DEPTH}`);
  if (Array.isArray(v)) return `[${v.map((x) => canon(x, depth + 1)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(o[k], depth + 1)}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}
/** RFC 8785: object keys sorted by UTF-16 code units, numbers and strings as JSON.stringify writes them. */
export const jcs = (v: unknown): string => canon(v, 0);
export const bytesOf = (v: unknown): Uint8Array<ArrayBuffer> => enc.encode(jcs(v));

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function unbase58(s: string): Uint8Array | null {
  if (s.length > 128) return null;
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const c of s) {
    if (c !== "1") break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

/** The Ed25519 public key a did:key names (multicodec 0xed01); null when it names none. */
export function keyOf(did: string): Uint8Array | null {
  if (!did.startsWith("did:key:z")) return null;
  const b = unbase58(did.slice("did:key:z".length));
  return b && b.length === 34 && b[0] === 0xed && b[1] === 0x01 ? b.slice(2) : null;
}
export const isEd25519Key = (did: string): boolean => keyOf(did) !== null;

const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const P = 2n ** 255n - 19n;
const SMALL = [
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
].map((h) => Uint8Array.from(h.match(/../g) ?? [], (x) => Number.parseInt(x, 16)));
/** Little-endian bytes as a number. */
const le = (b: Uint8Array): bigint => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);
const small = (p: Uint8Array): boolean => SMALL.some((q) => q.every((b, i) => b === (i === 31 ? (p[i] ?? 0) & 0x7f : p[i])));
/** Whether a 32-byte key and a 64-byte signature pass the list above; the signature itself is not checked. */
export const edShape = (pub: Uint8Array, sig: Uint8Array): boolean =>
  pub.length === 32 &&
  sig.length === 64 &&
  le(sig.subarray(32)) < L &&
  (le(pub) & (2n ** 255n - 1n)) < P &&
  !small(pub) &&
  !small(sig.subarray(0, 32));

/** Whether `sig` is `did`'s Ed25519 signature over `bytes`. */
export async function verify(did: string, bytes: Uint8Array, sig: Uint8Array): Promise<boolean> {
  const pub = keyOf(did);
  if (!pub || !edShape(pub, sig)) return false;
  try {
    return ed25519.verify(sig, bytes, pub, { zip215: false });
  } catch {
    return false;
  }
}
