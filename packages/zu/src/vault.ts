import { ed25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { equalBytes, utf8 } from "./bytes.ts";
import { DecodeError, decode, encode, isValueMap, type ValueMap } from "./drisl.ts";
import { fromMultikey } from "./ed25519.ts";

/** Fixed record key under `me/box` storing the `age`-encrypted multi-device keyring. */
export const KEYCHAIN_KEY = "keychain";

const VAULT_SALT = utf8("zu/vault/v1");
const RECOVERY_AGE_SALT = utf8("zu/age-recovery/v1");

/** Versioned symmetric keyring shared across a person's authorized devices. */
export interface VaultKeyring {
  readonly currentKv: number;
  readonly namingSecret: Uint8Array;
  readonly keys: Readonly<Record<number, Uint8Array>>;
  readonly recoveryRecipient?: string;
}

/** Derives the 32-byte root vault key one-way from a DID's rotation secret. */
export function deriveVaultKey(did: string, rotationSecret: Uint8Array): Uint8Array {
  return hkdf(sha256, rotationSecret, VAULT_SALT, utf8(did), 32);
}

/** Derives a deterministic native `AGE-SECRET-KEY-1...` identity from a DID's rotation secret. */
export function deriveRecoveryAgeIdentity(did: string, rotationSecret: Uint8Array): string {
  const scalar = hkdf(sha256, rotationSecret, RECOVERY_AGE_SALT, utf8(did), 32);
  return bech32.encodeFromBytes("AGE-SECRET-KEY-", scalar).toUpperCase();
}

/** Derives and encodes the initial `kv = 1` `VaultKeyring` (including recovery `age` recipient) from a DID's rotation secret. */
export async function deriveInitialVault(did: string, rotationSecret: Uint8Array): Promise<Uint8Array> {
  const vaultRoot = deriveVaultKey(did, rotationSecret);
  const recoveryRecipient = await identityToRecipient(deriveRecoveryAgeIdentity(did, rotationSecret));
  return encodeVaultKeyring(createVaultKeyring(vaultRoot, recoveryRecipient));
}

/** Maps a 32-byte Zu Ed25519 private seed birationally to its matching `AGE-SECRET-KEY-1...` X25519 identity. */
export function zuSecretToAgeIdentity(secretKey: Uint8Array): string {
  const scalar = ed25519.utils.toMontgomerySecret(secretKey);
  return bech32.encodeFromBytes("AGE-SECRET-KEY-", scalar).toUpperCase();
}

/** Maps a Zu Ed25519 public multikey (`z6Mk...`) birationally to its matching `age1...` X25519 recipient. */
export function zuPubToAgeRecipient(multikey: string): string {
  const montPub = ed25519.utils.toMontgomery(fromMultikey(multikey));
  return bech32.encodeFromBytes("age", montPub);
}

/** Creates an initial `kv = 1` keyring from a 32-byte vault root secret. */
export function createVaultKeyring(vaultKey: Uint8Array, recoveryRecipient?: string): VaultKeyring {
  if (vaultKey.length !== 32) throw new RangeError("vaultKey must be 32 bytes");
  const root = vaultKey.slice();
  return {
    currentKv: 1,
    namingSecret: root,
    keys: { 1: root.slice() },
    ...(recoveryRecipient !== undefined && recoveryRecipient !== "" ? { recoveryRecipient } : {}),
  };
}

/** Advances a keyring to `currentKv + 1` with a fresh 32-byte sealing secret while keeping `namingSecret` stable. */
export function rotateVaultKeyring(ring: VaultKeyring, nextSecret?: Uint8Array): VaultKeyring {
  const secret = nextSecret ? nextSecret.slice() : globalThis.crypto.getRandomValues(new Uint8Array(32));
  if (secret.length !== 32) throw new RangeError("vault sealing key must be 32 bytes");
  const nextKv = ring.currentKv + 1;
  if (!Number.isSafeInteger(nextKv) || nextKv < 2) throw new RangeError("vault key generation overflow");
  const nextKeys: Record<number, Uint8Array> = {};
  for (const [k, v] of Object.entries(ring.keys)) {
    nextKeys[Number(k)] = v.slice();
  }
  nextKeys[nextKv] = secret;
  return {
    currentKv: nextKv,
    namingSecret: ring.namingSecret.slice(),
    keys: nextKeys,
    ...(ring.recoveryRecipient === undefined ? {} : { recoveryRecipient: ring.recoveryRecipient }),
  };
}

/** Validates continuity (`namingSecret`, historical keys, `recoveryRecipient`) and merges a newer `VaultKeyring`. */
export function mergeVaultKeyring(current: VaultKeyring | undefined, incoming: VaultKeyring): VaultKeyring | undefined {
  if (!Number.isSafeInteger(incoming.currentKv) || incoming.currentKv < 1 || !(incoming.currentKv in incoming.keys)) {
    return undefined;
  }
  if (!current) return incoming;
  if (incoming.currentKv <= current.currentKv) return undefined;
  if (!equalBytes(incoming.namingSecret, current.namingSecret)) return undefined;
  if (
    current.recoveryRecipient !== undefined &&
    incoming.recoveryRecipient !== undefined &&
    incoming.recoveryRecipient !== current.recoveryRecipient
  ) {
    return undefined;
  }
  const mergedKeys: Record<number, Uint8Array> = {};
  for (const [k, prevSecret] of Object.entries(current.keys)) {
    const gen = Number(k);
    const incSecret = incoming.keys[gen];
    if (incSecret !== undefined && !equalBytes(prevSecret, incSecret)) return undefined;
    mergedKeys[gen] = prevSecret.slice();
  }
  for (const [k, incSecret] of Object.entries(incoming.keys)) {
    const gen = Number(k);
    if (!(gen in mergedKeys)) mergedKeys[gen] = incSecret.slice();
  }
  const rec = incoming.recoveryRecipient ?? current.recoveryRecipient;
  return {
    currentKv: incoming.currentKv,
    namingSecret: current.namingSecret.slice(),
    keys: mergedKeys,
    ...(rec === undefined ? {} : { recoveryRecipient: rec }),
  };
}

/** Serializes a `VaultKeyring` into canonical DRISL bytes for storage or login handover. */
export function encodeVaultKeyring(ring: VaultKeyring): Uint8Array {
  const keysMap: ValueMap = {};
  for (const k of Object.keys(ring.keys)
    .map(Number)
    .sort((a, b) => a - b)) {
    const val = ring.keys[k];
    if (val instanceof Uint8Array && val.length === 32) keysMap[String(k)] = val;
  }
  return encode({
    $type: "keyring",
    v: 1,
    kv: ring.currentKv,
    naming: ring.namingSecret,
    keys: keysMap,
    ...(ring.recoveryRecipient === undefined ? {} : { rec: ring.recoveryRecipient }),
  });
}

/** Parses either a 32-byte raw vault root or canonical DRISL `VaultKeyring` bytes. */
export function decodeVaultKeyring(bytes: Uint8Array): VaultKeyring | undefined {
  if (bytes.length === 32) return createVaultKeyring(bytes);
  try {
    const parsed = decode(bytes);
    if (!isValueMap(parsed) || parsed.$type !== "keyring" || parsed.v !== 1) return undefined;
    const kv = typeof parsed.kv === "bigint" ? Number(parsed.kv) : parsed.kv;
    if (typeof kv !== "number" || !Number.isSafeInteger(kv) || kv < 1) return undefined;
    if (!(parsed.naming instanceof Uint8Array) || parsed.naming.length !== 32) return undefined;
    if (!isValueMap(parsed.keys)) return undefined;
    const keys: Record<number, Uint8Array> = {};
    for (const [k, v] of Object.entries(parsed.keys)) {
      const gen = Number(k);
      if (!Number.isSafeInteger(gen) || gen < 1 || String(gen) !== k || !(v instanceof Uint8Array) || v.length !== 32) return undefined;
      keys[gen] = v.slice();
    }
    if (!(kv in keys)) return undefined;
    const rec = parsed.rec;
    if (rec !== undefined && (typeof rec !== "string" || !rec.startsWith("age1"))) return undefined;
    return {
      currentKv: kv,
      namingSecret: parsed.naming.slice(),
      keys,
      ...(rec === undefined ? {} : { recoveryRecipient: rec }),
    };
  } catch (err) {
    if (err instanceof DecodeError) return undefined;
    throw err;
  }
}

/** Encrypts a `VaultKeyring` to one or more `age1...` recipients. */
export async function sealVaultKeychain(ring: VaultKeyring, recipients: readonly string[]): Promise<Uint8Array> {
  const unique = [...new Set(recipients.filter((r) => r.startsWith("age1")))];
  if (unique.length === 0) throw new Error("at least one age recipient is required");
  const enc = new Encrypter();
  for (const r of unique) enc.addRecipient(r);
  return enc.encrypt(encodeVaultKeyring(ring));
}

/** Attempts to decrypt a `VaultKeyring` using one or more `AGE-SECRET-KEY-1...` identities. */
export async function openVaultKeychain(cipher: Uint8Array, identities: readonly string[]): Promise<VaultKeyring | undefined> {
  const valid = [...new Set(identities.filter((id) => id.startsWith("AGE-SECRET-KEY-")))];
  if (valid.length === 0) return undefined;
  const dec = new Decrypter();
  for (const id of valid) dec.addIdentity(id);
  try {
    const plain = await dec.decrypt(cipher);
    return decodeVaultKeyring(plain);
  } catch {
    return undefined;
  }
}

/** Result of sealing a file or stream with a fresh one-time `age` X25519 identity. */
export interface SealedAgeBlob<T extends Uint8Array | ReadableStream<Uint8Array>> {
  readonly fileIdentity: string;
  readonly cipher: T;
}

/** Encrypts bytes or a `ReadableStream` using a fresh one-time `age` identity (`64 KiB` STREAM chunks). */
export async function sealAgeBlob(plain: Uint8Array): Promise<SealedAgeBlob<Uint8Array>>;
export async function sealAgeBlob(plain: ReadableStream<Uint8Array>): Promise<SealedAgeBlob<ReadableStream<Uint8Array>>>;
export async function sealAgeBlob(
  plain: Uint8Array | ReadableStream<Uint8Array>,
): Promise<SealedAgeBlob<Uint8Array | ReadableStream<Uint8Array>>> {
  const fileIdentity = await generateX25519Identity();
  const recipient = await identityToRecipient(fileIdentity);
  const enc = new Encrypter();
  enc.addRecipient(recipient);
  if (plain instanceof Uint8Array) {
    return { fileIdentity, cipher: await enc.encrypt(plain) };
  }
  return { fileIdentity, cipher: await enc.encrypt(plain) };
}

/** Decrypts an `age` blob or `ReadableStream` with its one-time `fileIdentity`. */
export async function openAgeBlob(cipher: Uint8Array, fileIdentity: string): Promise<Uint8Array>;
export async function openAgeBlob(cipher: ReadableStream<Uint8Array>, fileIdentity: string): Promise<ReadableStream<Uint8Array>>;
export async function openAgeBlob(
  cipher: Uint8Array | ReadableStream<Uint8Array>,
  fileIdentity: string,
): Promise<Uint8Array | ReadableStream<Uint8Array>> {
  const dec = new Decrypter();
  dec.addIdentity(fileIdentity);
  if (cipher instanceof Uint8Array) {
    return dec.decrypt(cipher);
  }
  return dec.decrypt(cipher);
}
