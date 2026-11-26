// DASL CIDs, the only content identifiers Zu allows (specs/data-model.md,
// "Link and CID Formats"; https://dasl.ing/cid.html).
//
//   version 0x01 | codec 0x71 (DRISL) or 0x55 (raw) | sha-256 0x12 | size 0x20 | 32-byte digest
//
// 36 bytes in binary; "b" + lowercase base32 without padding as a string.

import { sha256 } from "@noble/hashes/sha2.js";
import { base32Decode, base32Encode } from "./base.ts";
import { compareBytes, equalBytes } from "./bytes.ts";

export const DRISL = 0x71;
export const RAW = 0x55;
export type Codec = typeof DRISL | typeof RAW;

const SHA256 = 0x12;
const DIGEST_SIZE = 0x20;
export const CID_LENGTH = 36;
const CID_BRAND = Symbol.for("pol.zu.cid");

function hasValidCidBytes(bytes: unknown): bytes is Uint8Array {
  return (
    bytes instanceof Uint8Array &&
    bytes.length === CID_LENGTH &&
    bytes[0] === 1 &&
    (bytes[1] === DRISL || bytes[1] === RAW) &&
    bytes[2] === SHA256 &&
    bytes[3] === DIGEST_SIZE
  );
}

export class Cid {
  readonly bytes: Uint8Array;

  private constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  /**
   * True when `value` is a valid DASL CID instance from this copy of `@pol/zu`
   * or from a workshop app bundle evaluated in its own SES compartment.
   */
  static isCid(value: unknown): value is Cid {
    if (typeof value !== "object" || value === null) return false;
    if (Object.getPrototypeOf(value) === Cid.prototype) return true;
    const candidate = value as {
      readonly [CID_BRAND]?: unknown;
      readonly bytes?: unknown;
      readonly toString?: unknown;
      readonly toJSON?: unknown;
      readonly constructor?: { readonly name?: unknown };
    };
    if (candidate[CID_BRAND] !== true && candidate.constructor?.name !== "Cid") return false;
    return hasValidCidBytes(candidate.bytes) && typeof candidate.toString === "function" && typeof candidate.toJSON === "function";
  }

  static [Symbol.hasInstance](value: unknown): value is Cid {
    return Cid.isCid(value);
  }

  /** The CID of `data`, which is a DRISL block or the raw bytes of a blob. */
  static of(codec: Codec, data: Uint8Array): Cid {
    const bytes = new Uint8Array(CID_LENGTH);
    bytes.set([1, codec, SHA256, DIGEST_SIZE]);
    bytes.set(sha256(data), 4);
    return new Cid(bytes);
  }

  /** Reads the binary form. Anything but a DASL CID is an error. */
  static fromBytes(bytes: Uint8Array): Cid {
    if (bytes.length !== CID_LENGTH) throw new Error(`a CID is ${CID_LENGTH} bytes, got ${bytes.length}`);
    if (bytes[0] !== 1) throw new Error("CID version is not 1");
    if (bytes[1] !== DRISL && bytes[1] !== RAW) throw new Error("CID codec is neither DRISL nor raw");
    if (bytes[2] !== SHA256) throw new Error("CID hash is not sha-256");
    if (bytes[3] !== DIGEST_SIZE) throw new Error("CID hash size is not 32");
    return new Cid(bytes.slice());
  }

  /** Reads the string form: "b" followed by lowercase base32 without padding. */
  static parse(text: string): Cid {
    if (!text.startsWith("b")) throw new Error('a CID string starts with "b"');
    return Cid.fromBytes(base32Decode(text.slice(1)));
  }

  get codec(): Codec {
    return this.bytes[1] as Codec;
  }

  get digest(): Uint8Array {
    return this.bytes.subarray(4);
  }

  /** Whether `data` hashes to this CID. */
  matches(data: Uint8Array): boolean {
    return equalBytes(sha256(data), this.digest);
  }

  equals(other: Cid): boolean {
    return equalBytes(this.bytes, other.bytes);
  }

  compare(other: Cid): number {
    return compareBytes(this.bytes, other.bytes);
  }

  toString(): string {
    return `b${base32Encode(this.bytes)}`;
  }

  toJSON(): { $link: string } {
    return { $link: this.toString() };
  }
}

Object.defineProperty(Cid.prototype, CID_BRAND, { value: true });
