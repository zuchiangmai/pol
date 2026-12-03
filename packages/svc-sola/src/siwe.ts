import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { fromHex, toHex } from "@pol/zu";

const ENCODER = new TextEncoder();

/** Generates a 32-byte secp256k1 private key encoded as 64 lowercase hex characters. */
export function generateWalletKey(): string {
  return toHex(secp256k1.keygen().secretKey);
}

/** Derives the EIP-55 mixed-case checksummed Ethereum address (`0x...`) for a hex secp256k1 private key. */
export function walletAddress(secretHex: string): string {
  const pub = secp256k1.getPublicKey(fromHex(secretHex), false);
  const rawHex = toHex(keccak_256(pub.subarray(1)).subarray(12));
  const hashHex = toHex(keccak_256(ENCODER.encode(rawHex)));
  let out = "0x";
  for (let i = 0; i < 40; i++) {
    const ch = rawHex[i] ?? "0";
    const nibble = Number.parseInt(hashHex[i] ?? "0", 16);
    out += nibble >= 8 ? ch.toUpperCase() : ch;
  }
  return out;
}

/** Builds an EIP-4361 Sign-In with Ethereum message matching Social Layer's `/auth/verify_wallet` verifier. */
export function buildSiweMessage(opts: {
  readonly domain: string;
  readonly origin: string;
  readonly address: string;
  readonly nonce: string;
  readonly issuedAt: string;
}): string {
  return [
    `${opts.domain} wants you to sign in with your Ethereum account:`,
    opts.address,
    "",
    "Sign in with Ethereum to the app.",
    "",
    `URI: ${opts.origin}`,
    "Version: 1",
    "Chain ID: 1",
    `Nonce: ${opts.nonce}`,
    `Issued At: ${opts.issuedAt}`,
  ].join("\n");
}

/** Signs a UTF-8 message using Ethereum EIP-191 `personal_sign` (`0x<r><s ><v>`, `v` in `27..28`). */
export function signSiweMessage(message: string, secretHex: string): string {
  const msgBytes = ENCODER.encode(message);
  const prefix = ENCODER.encode(`\x19Ethereum Signed Message:\n${msgBytes.byteLength}`);
  const framed = new Uint8Array(prefix.byteLength + msgBytes.byteLength);
  framed.set(prefix, 0);
  framed.set(msgBytes, prefix.byteLength);
  const digest = keccak_256(framed);
  const rec = secp256k1.sign(digest, fromHex(secretHex), { prehash: false, format: "recovered" });
  const sig = new Uint8Array(65);
  sig.set(rec.subarray(1), 0);
  sig[64] = (rec[0] ?? 0) + 27;
  return `0x${toHex(sig)}`;
}

/** Default Social Layer handle (`pol-<8hex>`) assigned when a newly created wallet account has no handle yet. */
export function defaultWalletHandle(address: string): string {
  return `pol-${address.slice(2, 10).toLowerCase()}`;
}

/** Extracts the `exp` claim from a 3-part JWT in milliseconds since 1970, or `undefined` when absent. */
export function jwtExpMs(token: string): number | undefined {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const raw: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const exp = (raw as Record<string, unknown>).exp;
    if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= 0) return undefined;
    return Math.round(exp * 1000);
  } catch {
    return undefined;
  }
}
