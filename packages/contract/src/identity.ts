import {
  base32Encode,
  concat,
  decode,
  decodeVaultKeyring,
  encode,
  type Signer,
  secretKeySigner,
  utf8,
  type ValueMap,
  type VaultKeyring,
  zuSecretToAgeIdentity,
} from "@pol/zu";

/** Seals, opens, and derives blind slot keys for a person's private `me/box` records. */
export interface SelfKey {
  /** Seals `plain` for this person alone, bound to `bound`. */
  seal(plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array>;
  /** Opens `sealed` bound to `bound` (optionally targeting key generation `kv`); `undefined` on mismatch. */
  open(sealed: Uint8Array, bound: Uint8Array, kv?: number): Promise<Uint8Array | undefined>;
  /** Deterministic blind slot key for `name`, identical across all of the person's devices. */
  slot(name: string): Promise<string>;
  /** Active sealing key generation (`1` initially; incremented on vault rotation). */
  readonly kv?: number;
  /** Active multi-generation keyring when backed by a decoupled vault key. */
  readonly keyring?: VaultKeyring;
}

const SALT = utf8("pol/self/v1");
const STEP = 1024;
const NONCE = 12;
const TAG = 16;
const COUNT = 4;

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

interface Derived {
  readonly sealing: CryptoKey;
  readonly naming: CryptoKey;
}

async function deriveSealingKey(secretKey: Uint8Array): Promise<CryptoKey> {
  const ikm = await subtle().importKey("raw", secretKey.slice(), "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT.slice(), info: utf8("seal").slice() },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function deriveNamingKey(secretKey: Uint8Array): Promise<CryptoKey> {
  const ikm = await subtle().importKey("raw", secretKey.slice(), "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT.slice(), info: utf8("slot").slice() },
    ikm,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
}

async function derive(secretKey: Uint8Array): Promise<Derived> {
  const [sealing, naming] = await Promise.all([deriveSealingKey(secretKey), deriveNamingKey(secretKey)]);
  return { sealing, naming };
}

async function encryptWithKey(sealing: CryptoKey, plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array> {
  const padded = new Uint8Array(Math.ceil((COUNT + plain.length) / STEP) * STEP);
  new DataView(padded.buffer).setUint32(0, plain.length);
  padded.set(plain, COUNT);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(NONCE));
  const sealed = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: bound.slice() }, sealing, padded);
  return concat(iv, new Uint8Array(sealed));
}

async function decryptWithKey(sealing: CryptoKey, sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | undefined> {
  if (sealed.length < NONCE + TAG + COUNT) return undefined;
  let padded: Uint8Array;
  try {
    padded = new Uint8Array(
      await subtle().decrypt({ name: "AES-GCM", iv: sealed.slice(0, NONCE), additionalData: bound.slice() }, sealing, sealed.slice(NONCE)),
    );
  } catch {
    return undefined;
  }
  const count = new DataView(padded.buffer).getUint32(0);
  return count <= padded.length - COUNT ? padded.slice(COUNT, COUNT + count) : undefined;
}

/** Single-secret `SelfKey` derived from 32 secret bytes. */
export function selfKey(secretKey: Uint8Array): SelfKey {
  const secret = secretKey.slice();
  let derived: Promise<Derived> | undefined;
  const keys = (): Promise<Derived> => {
    derived ??= derive(secret);
    return derived;
  };
  return {
    kv: 1,
    async seal(plain, bound) {
      const { sealing } = await keys();
      return encryptWithKey(sealing, plain, bound);
    },
    async open(sealed, bound) {
      const { sealing } = await keys();
      return decryptWithKey(sealing, sealed, bound);
    },
    async slot(name) {
      const { naming } = await keys();
      const mac = new Uint8Array(await subtle().sign("HMAC", naming, utf8(name).slice()));
      return base32Encode(mac.subarray(0, 16));
    },
  };
}

/** Multi-generation `SelfKey` backed by a decoupled `VaultKeyring`. */
export function vaultSelfKey(ring: VaultKeyring): SelfKey {
  const sealingCache = new Map<number, Promise<CryptoKey>>();
  let namingPromise: Promise<CryptoKey> | undefined;
  const getNaming = (): Promise<CryptoKey> => {
    namingPromise ??= deriveNamingKey(ring.namingSecret);
    return namingPromise;
  };
  const getSealing = (kv: number): Promise<CryptoKey> | undefined => {
    const raw = ring.keys[kv];
    if (!raw) return undefined;
    let cached = sealingCache.get(kv);
    if (!cached) {
      cached = deriveSealingKey(raw);
      sealingCache.set(kv, cached);
    }
    return cached;
  };
  const generationsDesc = Object.keys(ring.keys)
    .map(Number)
    .sort((a, b) => b - a);

  return {
    kv: ring.currentKv,
    keyring: ring,
    async seal(plain, bound) {
      const sealing = getSealing(ring.currentKv);
      if (!sealing) throw new Error("missing active vault key generation");
      return encryptWithKey(await sealing, plain, bound);
    },
    async open(sealed, bound, kv) {
      if (kv !== undefined) {
        const specific = getSealing(kv);
        if (!specific) return undefined;
        return decryptWithKey(await specific, sealed, bound);
      }
      for (const gen of generationsDesc) {
        const candidate = getSealing(gen);
        if (!candidate) continue;
        const opened = await decryptWithKey(await candidate, sealed, bound);
        if (opened) return opened;
      }
      return undefined;
    },
    async slot(name) {
      const naming = await getNaming();
      const mac = new Uint8Array(await subtle().sign("HMAC", naming, utf8(name).slice()));
      return base32Encode(mac.subarray(0, 16));
    },
  };
}

/** Active person unlocked in the device's `KeyService`. */
export interface Identity {
  readonly did: string;
  readonly signer: Signer;
  /** Active `SelfKey` sealing and opening `me/box` records. */
  readonly self?: SelfKey;
  /** Optional read-only fallback `SelfKey` derived from `secretKey` to migrate pre-vault `me/box` records. */
  readonly legacySelf?: SelfKey;
  /** Device X25519 `AGE-SECRET-KEY-1...` identity mapped birationally from the device's Zu signing key. */
  readonly ageIdentity?: string;
  /** Optional recovery `AGE-SECRET-KEY-1...` identity provided transiently during account recovery. */
  readonly recoveryAgeIdentity?: string;
}

/** Builds an `Identity` from a Zu signing secret and an optional decoupled vault keyring. */
export function identityOf(did: string, secretKey: Uint8Array, vault?: Uint8Array, recoveryAgeIdentity?: string): Identity {
  const signer = secretKeySigner(secretKey);
  const ageIdentity = zuSecretToAgeIdentity(secretKey);
  const legacy = selfKey(secretKey);
  const parsedRing = vault ? decodeVaultKeyring(vault) : undefined;
  return {
    did,
    signer,
    self: parsedRing ? vaultSelfKey(parsedRing) : legacy,
    ...(parsedRing ? { legacySelf: legacy } : {}),
    ageIdentity,
    ...(recoveryAgeIdentity ? { recoveryAgeIdentity } : {}),
  };
}

/** One account's keys and cached metadata held in this device's keyring. */
export interface Held {
  did: string;
  /** The 32 bytes of the Ed25519 private key. */
  secret: Uint8Array;
  /** The rotation key's 32 secret bytes, on the device that made the identity. */
  rotation?: { curve: "p256" | "k256"; secret: Uint8Array };
  /**
   * When the person first filled the recovery key back on this device. With `rotation` the device keeps its copy
   * (owner 2026-11-21); without it, a device from before that dropped its copy then. Absent with neither: this
   * device never held the key (it was logged in from another one).
   */
  saved?: number;
  /** When the person last filled the key back here (recovery.ts nextCheck: when they are asked again). */
  checked?: number;
  /** When they chose "Later" on being asked to fill it back: not asked again before a week has passed. */
  later?: number;
  /** Cached name in the city, so the account switcher can show it offline and while signed out. */
  name?: string;
  /** Cached handle (<name>.<domain>), when known. */
  handle?: string;
  /** First-city sync anchor DID (`homeCity`) carrying unaddressed personal records (`me/box`). */
  homeCity?: string;
  /** Serialized `VaultKeyring` for multi-device E2EE `me/box` sealing and opening. */
  vault?: Uint8Array;
  /** Transient `AGE-SECRET-KEY-1...` recovery identity held on a recovered device to unwrap `me/box("keychain")`. */
  recoveryAge?: string;
  /** Per-city cached display names and handles (`cityDid -> { name?, handle? }`), preventing cross-city overwrites. */
  profiles?: Readonly<Record<string, { readonly name?: string; readonly handle?: string }>>;
  /** When this account was last active on this device, for ordering the switcher. */
  used?: number;
}

/** Byte-level persistent key/value store backing the device's multi-account keyring (`pol-keys`). */
export interface KeyringKv {
  get(key: string): Promise<Uint8Array | undefined>;
  entries(): Promise<readonly (readonly [string, Uint8Array])[]>;
  put(key: string, value: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
  batch?(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): Promise<void>;
  close(): void;
}

function asHeldBytes(val: unknown): Uint8Array | undefined {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return undefined;
}

function asHeldInt(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return Math.trunc(val);
  if (typeof val === "bigint") return Number(val);
  return undefined;
}

/** Validates and normalizes an untrusted or decoded object into a `Held` account record, or `undefined` when invalid. */
export function normalizeHeld(raw: unknown): Held | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  const did = typeof obj.did === "string" && obj.did !== "" ? obj.did : undefined;
  const secret = asHeldBytes(obj.secret);
  if (!did || !secret) return undefined;

  let rotation: Held["rotation"];
  if (typeof obj.rotation === "object" && obj.rotation !== null) {
    const rot = obj.rotation as Record<string, unknown>;
    const rotSecret = asHeldBytes(rot.secret);
    if ((rot.curve === "p256" || rot.curve === "k256") && rotSecret) {
      rotation = { curve: rot.curve, secret: rotSecret };
    }
  }

  let profiles: Record<string, { readonly name?: string; readonly handle?: string }> | undefined;
  if (typeof obj.profiles === "object" && obj.profiles !== null && !Array.isArray(obj.profiles)) {
    for (const [city, entry] of Object.entries(obj.profiles as Record<string, unknown>)) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      const name = typeof rec.name === "string" ? rec.name : undefined;
      const handle = typeof rec.handle === "string" ? rec.handle : undefined;
      if (name !== undefined || handle !== undefined) {
        profiles ??= {};
        profiles[city] = { ...(name !== undefined ? { name } : {}), ...(handle !== undefined ? { handle } : {}) };
      }
    }
  }

  const saved = asHeldInt(obj.saved);
  const checked = asHeldInt(obj.checked);
  const later = asHeldInt(obj.later);
  const used = asHeldInt(obj.used);
  const vault = asHeldBytes(obj.vault);

  return {
    did,
    secret,
    ...(rotation ? { rotation } : {}),
    ...(saved !== undefined ? { saved } : {}),
    ...(checked !== undefined ? { checked } : {}),
    ...(later !== undefined ? { later } : {}),
    ...(typeof obj.name === "string" ? { name: obj.name } : {}),
    ...(typeof obj.handle === "string" ? { handle: obj.handle } : {}),
    ...(typeof obj.homeCity === "string" ? { homeCity: obj.homeCity } : {}),
    ...(vault ? { vault } : {}),
    ...(typeof obj.recoveryAge === "string" && obj.recoveryAge !== "" ? { recoveryAge: obj.recoveryAge } : {}),
    ...(profiles ? { profiles } : {}),
    ...(used !== undefined ? { used } : {}),
  };
}

/** Merges an incoming `Held` update over any previously stored entry for the same DID without dropping rotation keys or cached profiles. */
export function mergeHeld(before: Held | undefined, incoming: Held, used: number): Held {
  if (!before) return { ...incoming, used };
  const keepRotation = incoming.rotation === undefined && before.rotation !== undefined;
  const profiles = before.profiles || incoming.profiles ? { ...(before.profiles ?? {}), ...(incoming.profiles ?? {}) } : undefined;
  const homeCity = incoming.homeCity ?? before.homeCity;
  const vault = incoming.vault ?? before.vault;
  const recoveryAge = incoming.recoveryAge ?? before.recoveryAge;
  return {
    ...incoming,
    ...(keepRotation
      ? {
          rotation: before.rotation,
          ...(before.saved === undefined ? {} : { saved: before.saved }),
          ...(before.checked === undefined ? {} : { checked: before.checked }),
          ...(before.later === undefined ? {} : { later: before.later }),
        }
      : {}),
    ...(incoming.name !== undefined ? { name: incoming.name } : before.name !== undefined ? { name: before.name } : {}),
    ...(incoming.handle !== undefined ? { handle: incoming.handle } : before.handle !== undefined ? { handle: before.handle } : {}),
    ...(homeCity === undefined ? {} : { homeCity }),
    ...(vault === undefined ? {} : { vault }),
    ...(recoveryAge === undefined ? {} : { recoveryAge }),
    ...(profiles === undefined ? {} : { profiles }),
    used,
  };
}

/** Canonical DRISL encoding of a `Held` account record, omitting `undefined` optional fields. */
export function encodeHeld(held: Held): Uint8Array {
  const normalized = normalizeHeld(held);
  if (!normalized) throw new TypeError("invalid Held account record");
  const profilesMap: ValueMap | undefined = normalized.profiles
    ? Object.fromEntries(
        Object.entries(normalized.profiles).map(([city, p]) => [
          city,
          {
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.handle !== undefined ? { handle: p.handle } : {}),
          },
        ]),
      )
    : undefined;
  const map: ValueMap = {
    did: normalized.did,
    secret: normalized.secret,
    ...(normalized.rotation ? { rotation: { curve: normalized.rotation.curve, secret: normalized.rotation.secret } } : {}),
    ...(normalized.saved !== undefined ? { saved: normalized.saved } : {}),
    ...(normalized.checked !== undefined ? { checked: normalized.checked } : {}),
    ...(normalized.later !== undefined ? { later: normalized.later } : {}),
    ...(normalized.name !== undefined ? { name: normalized.name } : {}),
    ...(normalized.handle !== undefined ? { handle: normalized.handle } : {}),
    ...(normalized.homeCity !== undefined ? { homeCity: normalized.homeCity } : {}),
    ...(normalized.vault ? { vault: normalized.vault } : {}),
    ...(normalized.recoveryAge !== undefined ? { recoveryAge: normalized.recoveryAge } : {}),
    ...(profilesMap !== undefined ? { profiles: profilesMap } : {}),
    ...(normalized.used !== undefined ? { used: normalized.used } : {}),
  };
  return encode(map);
}

/** Decodes DRISL bytes back into a validated `Held` account record, or `undefined` when malformed. */
export function decodeHeld(bytes: Uint8Array): Held | undefined {
  try {
    return normalizeHeld(decode(bytes));
  } catch {
    return undefined;
  }
}
