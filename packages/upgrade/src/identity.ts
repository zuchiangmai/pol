// An old identity's keys, and the did:zu it continues as (README.md "设备一面"
// steps 1 and 2). No network and no storage: what V0.2's keyring or a V0.2
// recovery key (oldKey.ts) gives is read, and the did:zu is worked out from
// its genesis. device.ts gives these out again under the names they had there.

import type { HeldRecord } from "@pol/device";
import { createGenesis, type PlcOperation, randomRotationSecret, rotationKey, type Signer, secretKeySigner } from "@pol/zu";
import { FROM_TYPE } from "./records.ts";
import { identityOf } from "./v02.ts";

/** One identity in V0.2's keyring (src/kernel/keyring.js), as far as the upgrade reads it. */
export interface OldIdentity {
  readonly id: string;
  readonly v?: number;
  /** Version 1: the key whose seed is the recovery secret S, the inception key K₀. */
  readonly privateKey?: unknown;
  /** Version 2: the signing key Kⱼ. */
  readonly sign?: { readonly privateKey?: unknown };
}

const enc = new TextEncoder();

/** The 32-byte seed of a V0.2 private key: a CryptoKey, or `{ type: "seed", seed }` where there was no WebCrypto Ed25519. */
export async function seedOf(key: unknown): Promise<Uint8Array> {
  if (key !== null && typeof key === "object" && "seed" in key && key.seed instanceof Uint8Array) return key.seed.slice();
  if (typeof CryptoKey !== "undefined" && key instanceof CryptoKey) {
    return new Uint8Array(await crypto.subtle.exportKey("pkcs8", key)).slice(-32);
  }
  throw new Error("not a V0.2 private key");
}

/** K₁ from the recovery secret: HKDF-SHA256(S, salt "sibian-did-1", info "sign/1"), V0.2's own derivation (src/lib/keyroot.js). */
async function firstSigningSeed(secret: Uint8Array): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", secret.slice(), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("sibian-did-1"), info: enc.encode("sign/1") },
    base,
    256,
  );
  return new Uint8Array(bits);
}

/**
 * The keys an old identity gives: the one its statement is signed with
 * (K₀ for a keyring of version 1, whose identity number comes from it; Kⱼ for
 * version 2) and the seed its did:zu signs with (Kⱼ, or K₁ derived from S,
 * as the shell's upgrade.ts has always done, so S is never a Zu key).
 */
export async function keysOf(old: OldIdentity): Promise<{ statement: Signer; zuSeed: Uint8Array }> {
  if (old.v === 2) {
    const seed = await seedOf(old.sign?.privateKey);
    return { statement: secretKeySigner(seed), zuSeed: seed };
  }
  const s = await seedOf(old.privateKey);
  const statement = secretKeySigner(s);
  if (identityOf(`did:key:${statement.pub}`) !== old.id) throw new Error("the keyring's key is not this identity's");
  return { statement, zuSeed: await firstSigningSeed(s) };
}

/** The Zu key an old identity signs with in its did:zu. */
export async function zuPubOf(old: OldIdentity): Promise<string> {
  return secretKeySigner((await keysOf(old)).zuSeed).pub;
}

/** What continuing as an old identity makes on this device. */
export interface Continued {
  readonly did: string;
  /** The Zu signing key's seed: the person's key on this device. */
  readonly secret: Uint8Array;
  /** The new rotation key: the person saves it (zumind 0033). Undefined when an existing DID was taken. */
  readonly rotation?: { readonly curve: "p256"; readonly secret: Uint8Array };
  /** The genesis to give the directory, before any record goes out. Undefined when the DID existed. */
  readonly genesis?: PlcOperation;
}

/**
 * Continues as an old identity: the did:zu a v02/from already names for it
 * with this same key, or a new one from a genesis made here. Needs no network.
 */
export async function continueAs(old: OldIdentity, known: readonly HeldRecord[] = []): Promise<Continued> {
  const { zuSeed } = await keysOf(old);
  const pub = secretKeySigner(zuSeed).pub;
  const mine = known.filter((r) => r.header.type === FROM_TYPE && r.header.key === old.id && r.header.pub === pub);
  const earliest = mine.sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.compare(b.cid))[0];
  if (earliest) return { did: earliest.header.by, secret: zuSeed };
  const rotationSecret = randomRotationSecret("p256");
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotationSecret), zuKeys: [pub] });
  return { did, secret: zuSeed, rotation: { curve: "p256", secret: rotationSecret }, genesis: op };
}
