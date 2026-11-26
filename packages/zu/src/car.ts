// Content-Addressed Archives, DASL CAR v1 (specs/data-model.md "Relationship
// With DASL and IPLD"; https://dasl.ing/car.html, zumind 0043).
//
//   [varint header-len][DRISL { version: 1, roots: Cid[] }]
//   [varint (36 + block-len)][36-byte binary DASL CID][block bytes] ...
//
// Every block is hashed and checked against its CID as it is read, and every
// DRISL block is checked for canonical encoding. `writeCarChunks` yields byte
// slices without joining them into one buffer so large archives with media
// blobs can go straight into a browser Blob or stream.

import { concatAll } from "./bytes.ts";
import { CID_LENGTH, Cid, DRISL } from "./cid.ts";
import { DecodeError, decode, encode, isValueMap } from "./drisl.ts";

export interface CarBlock {
  readonly cid: Cid;
  readonly bytes: Uint8Array;
}

export interface CarArchive {
  readonly roots: readonly Cid[];
  readonly blocks: readonly CarBlock[];
}

export class CarError extends Error {
  override name = "CarError";
}

/** Minimal unsigned LEB128 varint for a non-negative safe integer. */
export function encodeVarint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new CarError(`invalid varint length: ${value}`);
  }
  const bytes: number[] = [];
  let rem = BigInt(value);
  while (rem >= 0x80n) {
    bytes.push(Number(rem & 0x7fn) | 0x80);
    rem >>= 7n;
  }
  bytes.push(Number(rem));
  return Uint8Array.from(bytes);
}

/** Reads one minimal unsigned LEB128 varint at `offset`. */
export function decodeVarint(bytes: Uint8Array, offset: number): { readonly value: number; readonly next: number } {
  let acc = 0n;
  let shift = 0n;
  let pos = offset;
  while (true) {
    const byte = bytes[pos];
    if (byte === undefined) throw new CarError("unexpected end of CAR varint");
    pos += 1;
    if (byte === 0 && shift > 0n) throw new CarError("varint is not in minimal form");
    acc |= BigInt(byte & 0x7f) << shift;
    if (acc > BigInt(Number.MAX_SAFE_INTEGER)) throw new CarError("varint exceeds safe integer limit");
    if ((byte & 0x80) === 0) return { value: Number(acc), next: pos };
    shift += 7n;
    if (shift > 56n) throw new CarError("varint too long");
  }
}

/**
 * Encodes a DASL CAR v1 archive as an array of byte chunks ready for `new Blob(chunks)`
 * or streaming writes, checking each block against its CID before emitting.
 */
export function writeCarChunks(roots: readonly Cid[], blocks: Iterable<CarBlock>): Uint8Array[] {
  const headerBytes = encode({ version: 1, roots: [...roots] });
  const chunks: Uint8Array[] = [encodeVarint(headerBytes.length), headerBytes];
  for (const block of blocks) {
    const cid = Cid.fromBytes(block.cid.bytes);
    if (!cid.matches(block.bytes)) {
      throw new CarError(`block ${cid.toString()} does not match its bytes`);
    }
    chunks.push(encodeVarint(CID_LENGTH + block.bytes.length), cid.bytes, block.bytes);
  }
  return chunks;
}

/** Encodes a DASL CAR v1 archive into a single `Uint8Array`. */
export function writeCar(roots: readonly Cid[], blocks: Iterable<CarBlock>): Uint8Array {
  return concatAll(writeCarChunks(roots, blocks));
}

function readHeader(bytes: Uint8Array): { readonly roots: readonly Cid[]; readonly next: number } {
  if (bytes.length === 0) throw new CarError("empty CAR input");
  const { value: headerLen, next: start } = decodeVarint(bytes, 0);
  if (headerLen === 0 || headerLen > bytes.length - start) {
    throw new CarError("CAR header length runs past end of input");
  }
  let decoded: unknown;
  try {
    decoded = decode(bytes.subarray(start, start + headerLen));
  } catch (err) {
    throw new CarError(`invalid CAR header DRISL: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isValueMap(decoded) || decoded.version !== 1) {
    throw new CarError("CAR header version must be 1");
  }
  if (!Array.isArray(decoded.roots) || !decoded.roots.every(Cid.isCid)) {
    throw new CarError("CAR header roots must be an array of CIDs");
  }
  return { roots: decoded.roots, next: start + headerLen };
}

/**
 * Reads and verifies every block of a DASL CAR v1 archive. Each block's hash is
 * checked against its 36-byte DASL CID, and DRISL blocks must decode canonically.
 */
export function readCar(bytes: Uint8Array): CarArchive {
  const { roots, next } = readHeader(bytes);
  const blocks: CarBlock[] = [];
  let pos = next;
  while (pos < bytes.length) {
    const { value: sectionLen, next: bodyStart } = decodeVarint(bytes, pos);
    if (sectionLen < CID_LENGTH) {
      throw new CarError(`CAR section shorter than a DASL CID (${sectionLen} bytes)`);
    }
    if (sectionLen > bytes.length - bodyStart) {
      throw new CarError("CAR block runs past end of input");
    }
    let cid: Cid;
    try {
      cid = Cid.fromBytes(bytes.subarray(bodyStart, bodyStart + CID_LENGTH));
    } catch (err) {
      throw new CarError(`invalid CID in CAR block: ${err instanceof Error ? err.message : String(err)}`);
    }
    const data = bytes.slice(bodyStart + CID_LENGTH, bodyStart + sectionLen);
    if (!cid.matches(data)) {
      throw new CarError(`CAR block ${cid.toString()} failed SHA-256 verification`);
    }
    if (cid.codec === DRISL) {
      try {
        decode(data);
      } catch (err) {
        throw new CarError(`CAR DRISL block ${cid.toString()} is not canonical: ${err instanceof DecodeError ? err.message : String(err)}`);
      }
    }
    blocks.push({ cid, bytes: data });
    pos = bodyStart + sectionLen;
  }
  return { roots, blocks };
}
