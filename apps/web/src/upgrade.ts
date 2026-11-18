// Upgrading an identity from V0.2 (sibian-os) to Zu. V0.3 replaces V0.2 at
// the same origins, so this page can read the keyring V0.2 left: IndexedDB
// "sibian-os-keys" (store "keys", the current one named in store "meta").
// V0.2's identities are did:webvh, which Zu does not accept (zumind 0026), so
// each person gets a new did:zu: a genesis with their V0.2 signing key as its
// Zu key and a new P-256 rotation key, which they then save (0033).
//   - keyring v2: the signing key Kⱼ is kept as it is;
//   - keyring v1: it keeps the recovery secret S itself; the signing key is
//     K₁ = HKDF-SHA256(S, salt "sibian-did-1", info "sign/1"), V0.2's own
//     derivation, so S is never handed to other pages at login (0032).
// The old keyring is only read, never changed.

import { createGenesis, randomRotationSecret, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import type { Held } from "./keys.ts";

/** One identity in V0.2's keyring, as far as the upgrade reads it. */
export interface OldIdentity {
  readonly id: string;
  readonly name?: string;
  readonly v?: number;
  /** v1: the key whose seed is the recovery secret S. */
  readonly privateKey?: unknown;
  /** v2: the signing key Kⱼ. */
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

/** The Ed25519 seed the identity signs with in Zu. */
export async function signingSeedOf(old: OldIdentity): Promise<Uint8Array> {
  if (old.v === 2) return seedOf(old.sign?.privateKey);
  const s = await seedOf(old.privateKey);
  const base = await crypto.subtle.importKey("raw", s.slice(), "HKDF", false, ["deriveBits"]);
  const k1 = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("sibian-did-1"), info: enc.encode("sign/1") },
    base,
    256,
  );
  return new Uint8Array(k1);
}

/** Makes the identity's did:zu in the directory and returns what this page keeps. */
export async function upgrade(old: OldIdentity, directory: string, submit: typeof submitOperation = submitOperation): Promise<Held> {
  const secret = await signingSeedOf(old);
  const rotationSecret = randomRotationSecret("p256");
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotationSecret), zuKeys: [secretKeySigner(secret).pub] });
  await submit(directory, did, op);
  return { did, secret, rotation: { curve: "p256", secret: rotationSecret } };
}

const DB = "sibian-os-keys";
const UPGRADED = "pol.upgraded";

/** V0.2's current identity on this origin, unless it was upgraded here already; never creates the old database. */
export async function findOld(): Promise<OldIdentity | undefined> {
  if (localStorage.getItem(UPGRADED)) return undefined;
  const names = (await indexedDB.databases?.()) ?? [];
  if (!names.some((d) => d.name === DB)) return undefined;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    const get = <T>(store: string, key: IDBValidKey): Promise<T | undefined> =>
      new Promise((resolve) => {
        if (!db.objectStoreNames.contains(store)) return resolve(undefined);
        const req = db.transaction(store, "readonly").objectStore(store).get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => resolve(undefined);
      });
    const current = await get<string>("meta", "current");
    return current === undefined ? undefined : await get<OldIdentity>("keys", current);
  } finally {
    db.close();
  }
}

/** Remembers that this origin's V0.2 identity became `did`, so the page does not offer it again. */
export function markUpgraded(old: OldIdentity, did: string): void {
  localStorage.setItem(UPGRADED, JSON.stringify({ from: old.id, to: did, at: Date.now() }));
}
