import { type BlobRef, isBlobRef } from "./blob.ts";
import { Cid, DRISL } from "./cid.ts";
import { DecodeError, decode, encode, isValueMap, type Value, type ValueMap } from "./drisl.ts";
import type { Signer } from "./ed25519.ts";
import { normalizeVv, parseVv, type VersionVector } from "./lattice.ts";
import { isAcceptedDid, isKey } from "./path.ts";
import { checkSignature, signMap } from "./signed.ts";

/** Default plaintext padding block size in bytes (1 KiB) for encrypted cell payloads. */
export const CELL_PAD_BLOCK = 1024;

/** Signed, non-log state cell (`$type: "cell"`, `v: 1`) carrying an encrypted join-semilattice snapshot or tombstone. */
export interface StateCell extends ValueMap {
  $type: "cell";
  v: 1;
  by: string;
  /** Opaque slot identifier derived from the person's naming secret. */
  slot: string;
  /** Per-device version vector (`pub -> counter`). */
  vv: VersionVector;
  /** Milliseconds since 1970, as reported by the signer. */
  at: number | bigint;
  /** VaultKeyring generation used to seal `box`. */
  kv: number | bigint;
  /** Encrypted padded semilattice bytes, or `null` for a cell tombstone. */
  box: Uint8Array | null;
  /** Optional encrypted blob references kept alive by this cell. */
  blobs?: BlobRef[];
  pub: string;
  sig: Uint8Array;
}

/** Input fields chosen by the device when signing a `StateCell`. */
export interface CellInput {
  by: string;
  slot: string;
  vv: Readonly<VersionVector>;
  at: number;
  kv: number;
  box: Uint8Array | null;
  blobs?: readonly BlobRef[];
}

/** Validation failure classes for `verifyCell`. */
export type CellInvalid = "shape" | "did" | "slot" | "vv" | "sig" | "pub";

/** Verification outcome for `verifyCell`. */
export type CellVerdict = { ok: true; cid: Cid } | { ok: false; invalid: CellInvalid; detail: string };

/** Verification context for `verifyCell`. */
export interface CellVerifyContext {
  /** Whether `pub` is a current Zu signing key of `by`. */
  isCurrentKey(by: string, pub: string): boolean | Promise<boolean>;
  /** Accept `did:web:localhost`, for tests and development. */
  dev?: boolean;
}

function isInteger(v: Value | undefined): v is number | bigint {
  return typeof v === "bigint" || (typeof v === "number" && Number.isSafeInteger(v));
}

function cellShapeProblem(value: Value): string | undefined {
  if (!isValueMap(value)) return "not a map";
  if (value.$type !== "cell") return "$type is not cell";
  if (value.v !== 1) return "v is not 1";
  if (typeof value.by !== "string") return "by is not a string";
  if (typeof value.slot !== "string") return "slot is not a string";
  if (parseVv(value.vv) === undefined) return "vv is not a non-empty version vector";
  if (!isInteger(value.at)) return "at is not an integer";
  if (!isInteger(value.kv) || BigInt(value.kv) < 1n) return "kv is not a positive integer";
  if (value.box !== null && !(value.box instanceof Uint8Array)) return "box is neither bytes nor null";
  if ("blobs" in value) {
    if (value.box === null) return "tombstone cell may not carry blobs";
    if (!Array.isArray(value.blobs) || !value.blobs.every((b) => isBlobRef(b))) {
      return "blobs is not a list of blob references";
    }
  }
  if (typeof value.pub !== "string") return "pub is not a string";
  if (!(value.sig instanceof Uint8Array)) return "sig is not bytes";
  return undefined;
}

/** Pads plaintext bytes with a 4-byte length prefix up to a multiple of `blockSize` (default 1 KiB). */
export function padCellPlain(plain: Uint8Array, blockSize = CELL_PAD_BLOCK): Uint8Array {
  if (!Number.isSafeInteger(blockSize) || blockSize < 8) throw new RangeError("blockSize must be at least 8 bytes");
  const total = 4 + plain.length;
  const paddedLen = Math.ceil(total / blockSize) * blockSize;
  const out = new Uint8Array(paddedLen);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, plain.length, false);
  out.set(plain, 4);
  return out;
}

/** Removes padding produced by `padCellPlain`, returning undefined on malformed input. */
export function unpadCellPlain(padded: Uint8Array): Uint8Array | undefined {
  if (padded.length < 4) return undefined;
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const len = view.getUint32(0, false);
  if (4 + len > padded.length) return undefined;
  return padded.slice(4, 4 + len);
}

/** Content-addressed CID of a signed `StateCell` in DRISL. */
export function cellCid(cell: StateCell): Cid {
  return Cid.of(DRISL, encode(cell));
}

/** Signs a `StateCell` with `signer`, enforcing canonical `vv`, valid shape, and `vv[signer.pub] >= 1`. */
export async function signCell(input: CellInput, signer: Signer): Promise<StateCell> {
  const vv = normalizeVv(input.vv);
  if ((vv[signer.pub] ?? 0) < 1) {
    throw new Error("cannot sign cell: vv must include a positive counter for signer.pub");
  }
  const unsigned: ValueMap = {
    $type: "cell",
    v: 1,
    by: input.by,
    slot: input.slot,
    vv,
    at: input.at,
    kv: input.kv,
    box: input.box,
    pub: signer.pub,
  };
  if (input.blobs !== undefined && input.blobs.length > 0) {
    unsigned.blobs = input.blobs.map((b) => ({
      $type: "blob",
      ref: b.ref,
      mime: b.mime,
      size: b.size,
    }));
  }
  const signed = await signMap(unsigned, signer);
  const problem = cellShapeProblem(signed);
  if (problem) throw new Error(`cannot sign this cell: ${problem}`);
  return signed as StateCell;
}

/** Narrows a decoded DRISL value to a `StateCell`, or returns the reason it is not one. */
export function asCell(value: Value): StateCell | string {
  const problem = cellShapeProblem(value);
  if (problem) return problem;
  const raw = value as StateCell;
  const vv = parseVv(raw.vv);
  if (!vv) return "vv is not a non-empty version vector";
  return { ...raw, vv };
}

/** Decodes a `StateCell` from its DRISL bytes. */
export function decodeCell(bytes: Uint8Array): StateCell | string {
  try {
    return asCell(decode(bytes));
  } catch (err) {
    if (err instanceof DecodeError) return `not DRISL: ${err.message}`;
    throw err;
  }
}

/** Verifies shape, DID, slot key, self-counter in `vv`, signature, and active signing key for a `StateCell`. */
export async function verifyCell(value: Value, ctx: CellVerifyContext): Promise<CellVerdict> {
  const fail = (invalid: CellInvalid, detail: string): CellVerdict => ({ ok: false, invalid, detail });
  const parsed = asCell(value);
  if (typeof parsed === "string") return fail("shape", parsed);
  const didOptions = ctx.dev ? { dev: true } : {};
  if (!isAcceptedDid(parsed.by, didOptions)) return fail("did", `by: ${parsed.by}`);
  if (!isKey(parsed.slot)) return fail("slot", `slot: ${parsed.slot}`);
  if (!Object.hasOwn(parsed.vv, parsed.pub) || (parsed.vv[parsed.pub] ?? 0) < 1) return fail("vv", "vv missing positive counter for pub");
  if (!checkSignature(value as ValueMap, parsed.pub)) return fail("sig", "signature does not verify under pub");
  if (!(await ctx.isCurrentKey(parsed.by, parsed.pub))) return fail("pub", `${parsed.pub} is not a current Zu signing key of ${parsed.by}`);
  return { ok: true, cid: cellCid(parsed) };
}
