// did:zu operations (specs/did-zu.md): did:plc v0.3.0 under another name and
// directory. Building, signing and checking operations, deriving the DID from
// the genesis operation, rendering the DID document, and checking an audit log
// so that a directory's answer need not be taken on trust.
//
// Operations are encoded in DAG-CBOR. They hold only strings, lists, maps and
// null, for which the DRISL encoder of drisl.ts writes the same bytes.

import { p256 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base32Encode, base58Decode, base58Encode } from "./base.ts";
import { concat, equalBytes } from "./bytes.ts";
import { Cid, DRISL } from "./cid.ts";
import type { AuditEntry } from "./did.ts";
import { encode, type ValueMap } from "./drisl.ts";
import { fromMultikey, toMultikey } from "./ed25519.ts";
import { zuFragment } from "./zukey.ts";

// ------------------------------------------------------------ did:key

export type Curve = "p256" | "k256" | "ed25519";

const PREFIX: Record<Curve, Uint8Array> = {
  p256: Uint8Array.of(0x80, 0x24), // multicodec p256-pub 0x1200
  k256: Uint8Array.of(0xe7, 0x01), // multicodec secp256k1-pub 0xe7
  ed25519: Uint8Array.of(0xed, 0x01), // multicodec ed25519-pub 0xed
};

/** A public key as did:key; P-256 and secp256k1 keys are written compressed (33 bytes). */
export function toDidKey(curve: Curve, publicKey: Uint8Array): string {
  if (curve === "ed25519") return `did:key:${toMultikey(publicKey)}`;
  if (publicKey.length !== 33) throw new Error("a compressed EC public key is 33 bytes");
  return `did:key:z${base58Encode(concat(PREFIX[curve], publicKey))}`;
}

export function parseDidKey(didKey: string): { curve: Curve; publicKey: Uint8Array } {
  if (!didKey.startsWith("did:key:z")) throw new Error("not a base58btc did:key");
  const bytes = base58Decode(didKey.slice("did:key:z".length));
  for (const curve of ["p256", "k256", "ed25519"] as const) {
    const p = PREFIX[curve];
    if (equalBytes(bytes.subarray(0, 2), p)) {
      const publicKey = bytes.slice(2);
      if (curve === "ed25519") fromMultikey(didKey.slice("did:key:".length));
      else if (publicKey.length !== 33) throw new Error("a did:key EC public key is compressed, 33 bytes");
      return { curve, publicKey };
    }
  }
  throw new Error("did:key of a key type Zu does not know");
}

// -------------------------------------------------------- rotation keys

/** A rotation key: signs operations that change a did:zu DID. P-256 or secp256k1. */
export interface RotationKey {
  readonly didKey: string;
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

const ECDSA = { p256, k256: secp256k1 } as const;

/** A rotation key from its 32 secret bytes. ECDSA over SHA-256, low-S, 64 bytes r || s. */
export function rotationKey(curve: "p256" | "k256", secretKey: Uint8Array): RotationKey {
  const c = ECDSA[curve];
  return {
    didKey: toDidKey(curve, c.getPublicKey(secretKey, true)),
    sign: async (bytes) => c.sign(bytes, secretKey, { prehash: true, lowS: true, format: "compact" }),
  };
}

export function randomRotationSecret(curve: "p256" | "k256"): Uint8Array {
  return ECDSA[curve].utils.randomSecretKey();
}

// ----------------------------------------------------------- operations

export interface PlcOperation extends ValueMap {
  type: "plc_operation";
  rotationKeys: string[];
  verificationMethods: { [name: string]: string };
  alsoKnownAs: string[];
  services: { [name: string]: { type: string; endpoint: string } };
  prev: string | null;
  sig: string;
}

export interface PlcTombstone extends ValueMap {
  type: "plc_tombstone";
  prev: string;
  sig: string;
}

export type Operation = PlcOperation | PlcTombstone | ValueMap;

/** The largest operation the directory accepts, encoded. */
export const MAX_OPERATION_BYTES = 7500;

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Strict: no padding, URL-safe alphabet, unused bits zero (specs/did-zu.md). */
function fromBase64url(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  const std = text.replaceAll("-", "+").replaceAll("_", "/");
  const bytes = Uint8Array.from(atob(std + "=".repeat((4 - (std.length % 4)) % 4)), (c) => c.charCodeAt(0));
  return base64url(bytes) === text ? bytes : undefined;
}

/** The bytes a rotation key signs: the operation in DAG-CBOR without its `sig` field. */
export function unsignedBytes(op: ValueMap): Uint8Array {
  const { sig: _sig, ...rest } = op;
  return encode(rest);
}

export async function signOperation<T extends ValueMap>(unsigned: T, key: RotationKey): Promise<T & { sig: string }> {
  return { ...unsigned, sig: base64url(await key.sign(unsignedBytes(unsigned))) };
}

/** The CID of an operation, as `prev` refers to it. */
export function operationCid(op: ValueMap): string {
  return Cid.of(DRISL, encode(op)).toString();
}

/** The DID a signed genesis operation makes: the first 24 base32 characters of its SHA-256. */
export function didOfGenesis(op: ValueMap, method: "zu" | "plc" = "zu"): string {
  return `did:${method}:${base32Encode(sha256(encode(op))).slice(0, 24)}`;
}

/** Whether `op.sig` is a valid signature over the operation by one of `rotationKeys`. */
export function verifyOperation(op: ValueMap, rotationKeys: readonly string[]): boolean {
  if (typeof op.sig !== "string") return false;
  const sig = fromBase64url(op.sig);
  if (sig?.length !== 64) return false;
  const bytes = unsignedBytes(op);
  for (const didKey of rotationKeys) {
    let key: { curve: Curve; publicKey: Uint8Array };
    try {
      key = parseDidKey(didKey);
    } catch {
      continue;
    }
    if (key.curve === "ed25519") continue; // rotation keys are P-256 or secp256k1
    try {
      if (ECDSA[key.curve].verify(sig, bytes, key.publicKey, { prehash: true, lowS: true, format: "compact" })) return true;
    } catch {
      // a malformed key or signature is not a match
    }
  }
  return false;
}

/**
 * The fields of an operation in the regular format. A legacy `create`
 * (did:plc's first format, allowed only as a genesis) is converted.
 */
export function normalizeOperation(op: ValueMap): PlcOperation | PlcTombstone {
  if (op.type === "create") {
    const s = (v: unknown) => (typeof v === "string" ? v : "");
    return {
      type: "plc_operation",
      rotationKeys: [s(op.recoveryKey), s(op.signingKey)],
      verificationMethods: { atproto: s(op.signingKey) },
      alsoKnownAs: [`at://${s(op.handle)}`],
      services: { atproto_pds: { type: "AtprotoPersonalDataServer", endpoint: s(op.service) } },
      prev: null,
      sig: s(op.sig),
    };
  }
  return op as PlcOperation | PlcTombstone;
}

// ---------------------------------------------------- making identities

export interface GenesisInput {
  /** Rotation keys in order of descending authority, as did:key. The first signs the genesis. */
  rotation: RotationKey;
  otherRotationKeys?: string[];
  /** Zu signing keys, as multikeys; each gets the fragment zu-<8> derived from it. */
  zuKeys: string[];
  /** Handles the DID claims, such as alice.4seas.example. */
  handles?: string[];
}

function zuMethods(zuKeys: readonly string[]): { [name: string]: string } {
  const out: { [name: string]: string } = {};
  for (const mk of zuKeys) out[zuFragment(fromMultikey(mk))] = `did:key:${mk}`;
  return out;
}

/** A signed genesis operation, and the did:zu it makes (specs/did-zu.md "DID Creation"). */
export async function createGenesis(input: GenesisInput): Promise<{ did: string; op: PlcOperation }> {
  const unsigned = {
    type: "plc_operation" as const,
    rotationKeys: [input.rotation.didKey, ...(input.otherRotationKeys ?? [])],
    verificationMethods: zuMethods(input.zuKeys),
    alsoKnownAs: (input.handles ?? []).map((h) => `zu://${h}`),
    services: {},
    prev: null,
  };
  const op = (await signOperation(unsigned, input.rotation)) as PlcOperation;
  if (encode(op).length > MAX_OPERATION_BYTES) throw new Error("operation larger than the directory accepts");
  return { did: didOfGenesis(op), op };
}

/** An update: the previous operation's data with changes, pointing at it, signed by one of its rotation keys. */
export async function updateOperation(
  previous: PlcOperation,
  changes: Partial<Pick<PlcOperation, "rotationKeys" | "alsoKnownAs" | "services">> & { zuKeys?: string[] },
  key: RotationKey,
): Promise<PlcOperation> {
  const { zuKeys, ...rest } = changes;
  const methods = { ...previous.verificationMethods };
  if (zuKeys) {
    for (const name of Object.keys(methods)) if (/^zu(-[a-z2-7]{8})?$/.test(name)) delete methods[name];
    Object.assign(methods, zuMethods(zuKeys));
  }
  const unsigned = {
    type: "plc_operation" as const,
    rotationKeys: rest.rotationKeys ?? previous.rotationKeys,
    verificationMethods: methods,
    alsoKnownAs: rest.alsoKnownAs ?? previous.alsoKnownAs,
    services: rest.services ?? previous.services,
    prev: operationCid(previous),
  };
  return (await signOperation(unsigned, key)) as PlcOperation;
}

/** Sends a signed operation to the directory: POST <directory>/<did>, as JSON. */
export async function submitOperation(directory: string, did: string, op: ValueMap, fetchFn: typeof fetch = fetch): Promise<void> {
  const res = await fetchFn(`${directory.replace(/\/$/, "")}/${did}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(op),
  });
  if (!res.ok) throw new Error(`the directory refused the operation: ${res.status} ${await res.text()}`);
}

// ------------------------------------------------------- DID documents

/** The DID document of a DID whose latest operation is `op` (specs/did-zu.md "Presentation as DID Document"). */
export function renderDocument(did: string, op: PlcOperation): Record<string, unknown> {
  return {
    "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1", "https://w3id.org/security/suites/ecdsa-2019/v1"],
    id: did,
    alsoKnownAs: op.alsoKnownAs,
    verificationMethod: Object.entries(op.verificationMethods).map(([name, didKey]) => ({
      id: `#${name}`,
      type: "Multikey",
      controller: did,
      publicKeyMultibase: didKey.slice("did:key:".length),
    })),
    service: Object.entries(op.services).map(([name, s]) => ({ id: `#${name}`, type: s.type, serviceEndpoint: s.endpoint })),
  };
}

// ---------------------------------------------------- checking a log

export type LogCheck = { ok: true } | { ok: false; why: string };

/**
 * Checks what a directory serves as a DID's audit log, so it need not be
 * trusted (specs/did-zu.md "Audit Logs"): the genesis makes the DID, each
 * entry's CID is its operation's, each valid operation follows the one before
 * it, and every operation is signed by a rotation key of the operation it
 * follows (the genesis by one of its own).
 *
 * Not checked yet: whether nullified operations were nullified within the
 * 72-hour recovery window by a key of higher authority.
 */
export function checkLog(did: string, log: readonly AuditEntry[]): LogCheck {
  const method = did.startsWith("did:plc:") ? "plc" : "zu";
  const entries = log.filter((e) => e.did === did);
  if (entries.length === 0) return { ok: false, why: "no operations for this DID" };
  const byCid = new Map<string, ValueMap>();
  for (const e of entries) {
    if (operationCid(e.operation as ValueMap) !== e.cid) return { ok: false, why: `entry ${e.cid} does not hold the operation it names` };
    byCid.set(e.cid, e.operation as ValueMap);
  }
  const genesis = entries[0]?.operation as ValueMap;
  if (genesis.prev !== null) return { ok: false, why: "the first operation is not a genesis" };
  if (didOfGenesis(genesis, method) !== did) return { ok: false, why: "the genesis does not make this DID" };

  for (const e of entries) {
    const op = e.operation as ValueMap;
    let keys: string[];
    if (op.prev === null) {
      if (e !== entries[0]) return { ok: false, why: `${e.cid} is a second genesis` };
      keys = (normalizeOperation(op) as PlcOperation).rotationKeys;
    } else {
      const prev = typeof op.prev === "string" ? byCid.get(op.prev) : undefined;
      if (!prev) return { ok: false, why: `${e.cid} follows an operation not in the log` };
      const p = normalizeOperation(prev);
      if (p.type !== "plc_operation") return { ok: false, why: `${e.cid} follows a tombstone` };
      keys = p.rotationKeys;
    }
    if (!verifyOperation(op, keys)) return { ok: false, why: `${e.cid} is not signed by a rotation key in effect` };
  }

  const valid = entries.filter((e) => !e.nullified);
  for (let i = 1; i < valid.length; i++) {
    const [before, entry] = [valid[i - 1] as AuditEntry, valid[i] as AuditEntry];
    if ((entry.operation as ValueMap).prev !== before.cid) {
      return { ok: false, why: `${entry.cid} does not follow the valid operation before it` };
    }
  }
  return { ok: true };
}
