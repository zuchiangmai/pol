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
import { base32Encode, base58Decode, base58Encode, base64urlDecode, base64urlEncode } from "./base.ts";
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

/** Strict: no padding, URL-safe alphabet, unused bits zero (specs/did-zu.md). */
function fromBase64url(text: string): Uint8Array | undefined {
  try {
    return base64urlDecode(text);
  } catch {
    return undefined;
  }
}

/** The bytes a rotation key signs: the operation in DAG-CBOR without its `sig` field. */
export function unsignedBytes(op: ValueMap): Uint8Array {
  const { sig: _sig, ...rest } = op;
  return encode(rest);
}

export async function signOperation<T extends ValueMap>(unsigned: T, key: RotationKey): Promise<T & { sig: string }> {
  return { ...unsigned, sig: base64urlEncode(await key.sign(unsignedBytes(unsigned))) };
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
  return signerIndex(op, rotationKeys) >= 0;
}

/** Which of `rotationKeys` signed the operation: its index, the lower the more authority; -1 for none. */
export function signerIndex(op: ValueMap, rotationKeys: readonly string[]): number {
  if (typeof op.sig !== "string") return -1;
  const sig = fromBase64url(op.sig);
  if (sig?.length !== 64) return -1;
  const bytes = unsignedBytes(op);
  for (const [index, didKey] of rotationKeys.entries()) {
    let key: { curve: Curve; publicKey: Uint8Array };
    try {
      key = parseDidKey(didKey);
    } catch {
      continue;
    }
    if (key.curve === "ed25519") continue; // rotation keys are P-256 or secp256k1
    try {
      if (ECDSA[key.curve].verify(sig, bytes, key.publicKey, { prehash: true, lowS: true, format: "compact" })) return index;
    } catch {
      // a malformed key or signature is not a match
    }
  }
  return -1;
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
  /** Service entries, such as a city's `pol` entry (specs/city.md). */
  services?: PlcOperation["services"];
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
    services: input.services ?? {},
    prev: null,
  };
  const op = (await signOperation(unsigned, input.rotation)) as PlcOperation;
  if (encode(op).length > MAX_OPERATION_BYTES) throw new Error("operation larger than the directory accepts");
  return { did: didOfGenesis(op), op };
}

/**
 * The genesis that made `did` out of these two keys: the rotation key that signed it and the one Zu key it names,
 * with no handle and no service, as a device makes an identity. The signature is deterministic, so the same keys
 * give the same operation and the same DID again, with nothing kept from the first time. Undefined when they give
 * another DID: another key, or a genesis that named more than these.
 */
export async function genesisOf(did: string, rotation: RotationKey, zuKey: string): Promise<PlcOperation | undefined> {
  const made = await createGenesis({ rotation, zuKeys: [zuKey] });
  return made.did === did ? made.op : undefined;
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
 * Nullified operations are checked against the recovery rule of did-zu.md
 * "Key Rotation & Account Recovery": each run of nullified operations was
 * forked away from by a valid operation that points at the same operation,
 * is signed by a rotation key of higher authority (a lower index in that
 * operation's rotationKeys) than the first nullified one, and was recorded
 * within 72 hours of it.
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

  const keysOf = (cid: unknown): string[] => {
    const op = typeof cid === "string" ? byCid.get(cid) : undefined;
    const n = op ? normalizeOperation(op) : undefined;
    return n && n.type === "plc_operation" ? n.rotationKeys : [];
  };
  const validCids = new Set(valid.map((e) => e.cid));
  for (const e of entries) {
    if (!e.nullified) continue;
    const fork = (e.operation as ValueMap).prev;
    // only the first nullified operation after a fork point needs a recovery; later ones fall with it
    if (typeof fork !== "string" || !validCids.has(fork)) continue;
    const recovery = valid.find((r) => (r.operation as ValueMap).prev === fork && r.cid !== e.cid);
    if (!recovery) return { ok: false, why: `${e.cid} is nullified, but no valid operation forks from ${fork}` };
    const keys = keysOf(fork);
    const nullifiedBy = signerIndex(e.operation as ValueMap, keys);
    const recoveredBy = signerIndex(recovery.operation as ValueMap, keys);
    if (!(recoveredBy >= 0 && recoveredBy < nullifiedBy)) {
      return { ok: false, why: `${e.cid} is nullified by ${recovery.cid}, whose key has no higher authority` };
    }
    if (Date.parse(recovery.createdAt) - Date.parse(e.createdAt) > RECOVERY_WINDOW_MS) {
      return { ok: false, why: `${e.cid} is nullified by ${recovery.cid} after the 72-hour window` };
    }
  }
  return { ok: true };
}

/** The window in which a key of higher authority can undo an operation (did-zu.md "Recovery Window"). */
export const RECOVERY_WINDOW_MS = 72 * 60 * 60 * 1000;
