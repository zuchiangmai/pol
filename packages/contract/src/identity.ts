import { base32Encode, concat, decode, encode, type Signer, secretKeySigner, utf8, type ValueMap } from "@pol/zu";

export interface SelfKey {
  /** Seals `plain` for this person alone. `bound` is where it will be kept: it opens only when given the same. */
  seal(plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array>;
  /** The bytes that were sealed; undefined when this key did not seal them, or they changed, or `bound` differs. */
  open(sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | undefined>;
  /** The record key of the slot with this name: the same on each of the person's devices, and it does not give the name away. */
  slot(name: string): Promise<string>;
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
        return undefined;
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

/** The person on this device: their DID and the signer of their key. */
export interface Identity {
  readonly did: string;
  readonly signer: Signer;
  /** The key that seals what only this person reads (selfKey); without it nothing is sealed or opened here. */
  readonly self?: SelfKey;
}

/** The person whose Zu signing key has these 32 secret bytes, as the page gives them to the keys service: they sign with it and seal with what it gives. */
export function identityOf(did: string, secretKey: Uint8Array): Identity {
  return { did, signer: secretKeySigner(secretKey), self: selfKey(secretKey) };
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
  /** When they pressed 稍后 on being asked to fill it back: not asked again before a week has passed. */
  later?: number;
  /** Cached name in the city, so the account switcher can show it offline and while signed out. */
  name?: string;
  /** Cached handle (<name>.<domain>), when known. */
  handle?: string;
  /** First-city sync anchor DID (`homeCity`) carrying unaddressed personal records (`me/box`). */
  homeCity?: string;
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
