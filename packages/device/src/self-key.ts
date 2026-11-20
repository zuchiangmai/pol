// The key a person seals their own private records with (sealed.ts, zumind
// 0163). It is derived from their Zu signing key, so every device that holds
// the identity derives the same one: what is handed over between devices
// (specs/login.md "Between Devices") stays the signing key and nothing more.
// A person who comes back with their recovery key has a new signing key, and
// so a new key here: what the old one sealed is not opened by the new one.
//
// Zu leaves encryption to a later version (specs/cryptography.md); this is
// pol's own practice (zumind 0110). Only WebCrypto is used. HKDF-SHA-256 over
// the 32 secret bytes gives two keys:
//   - one seals: AES-256-GCM, a fresh 96-bit nonce each time, bound to where
//     the sealed bytes are kept, so they open nowhere else;
//   - one names slots: HMAC-SHA-256, so a record's path does not say what the
//     record holds.
// What is sealed is padded to whole kibibytes first: the length of a sealed
// body says how many kibibytes, not what is in them.

import { base32Encode, concat, utf8 } from "@pol/zu";

export interface SelfKey {
  /** Seals `plain` for this person alone. `bound` is where it will be kept: it opens only when given the same. */
  seal(plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array>;
  /** The bytes that were sealed; undefined when this key did not seal them, or they changed, or `bound` differs. */
  open(sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | undefined>;
  /** The record key of the slot with this name: the same on each of the person's devices, and it does not give the name away. */
  slot(name: string): Promise<string>;
}

const SALT = utf8("pol/self/v1");
/** A sealed body grows in steps of this many bytes. */
const STEP = 1024;
const NONCE = 12;
const TAG = 16;
/** The padded bytes start with how many of them are the sealed ones. */
const COUNT = 4;

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

interface Derived {
  readonly sealing: CryptoKey;
  readonly naming: CryptoKey;
}

async function derive(secretKey: Uint8Array): Promise<Derived> {
  const ikm = await subtle().importKey("raw", secretKey.slice(), "HKDF", false, ["deriveKey"]);
  const from = (use: string): HkdfParams => ({ name: "HKDF", hash: "SHA-256", salt: SALT.slice(), info: utf8(use).slice() });
  return {
    sealing: await subtle().deriveKey(from("seal"), ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
    naming: await subtle().deriveKey(from("slot"), ikm, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]),
  };
}

/** The self key of the person whose Zu signing key has these 32 secret bytes. */
export function selfKey(secretKey: Uint8Array): SelfKey {
  const secret = secretKey.slice();
  // Derived when first used: a device that seals nothing derives nothing.
  let derived: Promise<Derived> | undefined;
  const keys = (): Promise<Derived> => {
    derived ??= derive(secret);
    return derived;
  };
  return {
    async seal(plain, bound) {
      const padded = new Uint8Array(Math.ceil((COUNT + plain.length) / STEP) * STEP);
      new DataView(padded.buffer).setUint32(0, plain.length);
      padded.set(plain, COUNT);
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(NONCE));
      const { sealing } = await keys();
      const sealed = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: bound.slice() }, sealing, padded);
      return concat(iv, new Uint8Array(sealed));
    },
    async open(sealed, bound) {
      if (sealed.length < NONCE + TAG + COUNT) return undefined;
      const { sealing } = await keys();
      let padded: Uint8Array;
      try {
        padded = new Uint8Array(
          await subtle().decrypt(
            { name: "AES-GCM", iv: sealed.slice(0, NONCE), additionalData: bound.slice() },
            sealing,
            sealed.slice(NONCE),
          ),
        );
      } catch {
        return undefined; // another key sealed it, or it is not what was sealed, or it was kept somewhere else
      }
      const count = new DataView(padded.buffer).getUint32(0);
      return count <= padded.length - COUNT ? padded.slice(COUNT, COUNT + count) : undefined;
    },
    async slot(name) {
      const { naming } = await keys();
      const mac = new Uint8Array(await subtle().sign("HMAC", naming, utf8(name).slice()));
      return base32Encode(mac.subarray(0, 16));
    },
  };
}
