// DRISL, the strict CBOR that Zu signs and hashes (specs/data-model.md;
// https://dasl.ing/drisl.html, which defers to CBOR/c for what it does not say).
//
// One value has exactly one encoding, and the decoder accepts only that
// encoding. That is what lets a header be decoded, re-encoded without `sig`,
// and checked against a signature made by another implementation: if the
// decoder accepted a second spelling of the same value, two programs could
// hash the "same" record to two CIDs.
//
// Zu narrows DRISL further: no floats at all, integers within signed 64 bits,
// and only the DASL CIDs of cid.ts inside tag 42.

import { compareBytes, concatAll, fromUtf8, isWellFormed, utf8 } from "./bytes.ts";
import { Cid } from "./cid.ts";

export type Value = null | boolean | number | bigint | string | Uint8Array | Cid | Value[] | ValueMap;
export interface ValueMap {
  [key: string]: Value;
}

/** True when `value` is a valid DRISL value (no floats, undefined, or class instances other than Uint8Array/Cid). */
export function isValue(value: unknown, depth = 0): value is Value {
  if (depth > MAX_DEPTH) return false;
  if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "bigint") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (value instanceof Uint8Array || value instanceof Cid) return true;
  if (Array.isArray(value)) return value.every((item) => isValue(item, depth + 1));
  if (isPlainObject(value)) return Object.values(value).every((v) => isValue(v, depth + 1));
  return false;
}

/** True when `value` is a plain object whose own property values are DRISL values. */
export function isValueMap(value: unknown): value is ValueMap {
  return isPlainObject(value) && Object.values(value).every((v) => isValue(v, 1));
}

const INT64_MAX = 2n ** 63n - 1n;
const INT64_MIN = -(2n ** 63n);

// ---------------------------------------------------------------- encoding

export function encode(value: Value): Uint8Array {
  const parts: Uint8Array[] = [];
  write(value, parts, 0);
  // As a list: a page of large records is more parts than a call takes as arguments.
  return concatAll(parts);
}

function head(major: number, n: number | bigint): Uint8Array {
  const big = BigInt(n);
  const m = major << 5;
  if (big < 24n) return Uint8Array.of(m | Number(big));
  if (big < 0x100n) return Uint8Array.of(m | 24, Number(big));
  if (big < 0x10000n) {
    const v = Number(big);
    return Uint8Array.of(m | 25, v >> 8, v & 0xff);
  }
  if (big < 0x100000000n) {
    const out = new Uint8Array(5);
    out[0] = m | 26;
    new DataView(out.buffer).setUint32(1, Number(big));
    return out;
  }
  const out = new Uint8Array(9);
  out[0] = m | 27;
  new DataView(out.buffer).setBigUint64(1, big);
  return out;
}

/** Map keys are ordered by their encoded bytes: shorter keys first, then byte by byte. */
function compareKeys(a: Uint8Array, b: Uint8Array): number {
  return a.length - b.length || compareBytes(a, b);
}

function write(value: Value, parts: Uint8Array[], depth: number): void {
  if (depth > MAX_DEPTH) throw new Error("value nested too deeply");
  if (value === null) {
    parts.push(Uint8Array.of(0xf6));
  } else if (value === false) {
    parts.push(Uint8Array.of(0xf4));
  } else if (value === true) {
    parts.push(Uint8Array.of(0xf5));
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`not an integer that a number holds exactly: ${value}; floats are not allowed in Zu, use a bigint beyond 2^53`);
    }
    parts.push(value >= 0 ? head(0, value) : head(1, -1 - value));
  } else if (typeof value === "bigint") {
    if (value > INT64_MAX || value < INT64_MIN) throw new Error("integer outside signed 64 bits");
    parts.push(value >= 0n ? head(0, value) : head(1, -1n - value));
  } else if (typeof value === "string") {
    if (!isWellFormed(value)) throw new Error("string has a lone surrogate");
    const bytes = utf8(value);
    parts.push(head(3, bytes.length), bytes);
  } else if (value instanceof Uint8Array) {
    parts.push(head(2, value.length), value);
  } else if (value instanceof Cid) {
    // tag 42, holding a byte string of 0x00 followed by the binary CID
    parts.push(Uint8Array.of(0xd8, 42), head(2, value.bytes.length + 1), Uint8Array.of(0), value.bytes);
  } else if (Array.isArray(value)) {
    parts.push(head(4, value.length));
    for (const item of value) write(item, parts, depth + 1);
  } else if (isPlainObject(value)) {
    const entries = Object.keys(value).map((k) => {
      if (!isWellFormed(k)) throw new Error("map key has a lone surrogate");
      return [utf8(k), value[k]] as const;
    });
    entries.sort((a, b) => compareKeys(a[0], b[0]));
    parts.push(head(5, entries.length));
    for (const [k, v] of entries) {
      if (v === undefined) throw new Error("map value is undefined; leave the key out instead");
      parts.push(head(3, k.length), k);
      write(v, parts, depth + 1);
    }
  } else {
    throw new Error(`cannot encode ${describe(value)} in DRISL`);
  }
}

function isPlainObject(value: unknown): value is ValueMap {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function describe(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "object") return value?.constructor?.name ?? "object";
  return typeof value;
}

// ---------------------------------------------------------------- decoding

/** Deeper than any record needs; guards the decoder against stack exhaustion. */
export const MAX_DEPTH = 64;

export class DecodeError extends Error {
  override name = "DecodeError";
}

/** Decodes exactly one DRISL value that fills `bytes`, rejecting every non-canonical spelling. */
export function decode(bytes: Uint8Array): Value {
  const reader = new Reader(bytes);
  const value = reader.value(0);
  if (reader.pos !== bytes.length) throw new DecodeError("bytes left over after the value");
  return value;
}

class Reader {
  pos = 0;
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  private byte(): number {
    const b = this.bytes[this.pos];
    if (b === undefined) throw new DecodeError("unexpected end of input");
    this.pos++;
    return b;
  }

  private take(n: number): Uint8Array {
    if (n > this.bytes.length - this.pos) throw new DecodeError("length runs past the end of input");
    const out = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** The argument of a head, which must be in its shortest form. */
  private argument(info: number): bigint {
    if (info < 24) return BigInt(info);
    if (info === 24) {
      const v = this.byte();
      if (v < 24) throw new DecodeError("integer not in shortest form");
      return BigInt(v);
    }
    if (info === 25) {
      const v = new DataView(this.take(2).buffer).getUint16(0);
      if (v < 0x100) throw new DecodeError("integer not in shortest form");
      return BigInt(v);
    }
    if (info === 26) {
      const v = new DataView(this.take(4).buffer).getUint32(0);
      if (v < 0x10000) throw new DecodeError("integer not in shortest form");
      return BigInt(v);
    }
    if (info === 27) {
      const v = new DataView(this.take(8).buffer).getBigUint64(0);
      if (v < 0x100000000n) throw new DecodeError("integer not in shortest form");
      return v;
    }
    if (info === 31) throw new DecodeError("indefinite lengths are not allowed");
    throw new DecodeError("reserved additional information");
  }

  private length(info: number): number {
    const n = this.argument(info);
    // Every item takes at least one byte, so no honest length exceeds what is left.
    if (n > BigInt(this.bytes.length - this.pos)) throw new DecodeError("length runs past the end of input");
    return Number(n);
  }

  value(depth: number): Value {
    if (depth > MAX_DEPTH) throw new DecodeError("value nested too deeply");
    const initial = this.byte();
    const major = initial >> 5;
    const info = initial & 31;
    switch (major) {
      case 0: {
        const n = this.argument(info);
        if (n > INT64_MAX) throw new DecodeError("integer outside signed 64 bits");
        return toNumber(n);
      }
      case 1: {
        const n = this.argument(info);
        if (n > INT64_MAX) throw new DecodeError("integer outside signed 64 bits");
        return toNumber(-1n - n);
      }
      case 2:
        return this.take(this.length(info));
      case 3:
        return this.text(info);
      case 4: {
        const n = this.length(info);
        const out: Value[] = [];
        for (let i = 0; i < n; i++) out.push(this.value(depth + 1));
        return out;
      }
      case 5:
        return this.map(info, depth);
      case 6: {
        const tag = this.argument(info);
        if (tag !== 42n) throw new DecodeError(`tag ${tag} is not allowed; only 42`);
        const inner = this.byte();
        if (inner >> 5 !== 2) throw new DecodeError("tag 42 must hold a byte string");
        const content = this.take(this.length(inner & 31));
        if (content[0] !== 0) throw new DecodeError("tag 42 content must start with 0x00");
        try {
          return Cid.fromBytes(content.subarray(1));
        } catch (err) {
          throw new DecodeError(`tag 42: ${(err as Error).message}`);
        }
      }
      default: {
        // major 7: only false, true and null
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        if (info >= 25 && info <= 27) throw new DecodeError("floats are not allowed in Zu");
        throw new DecodeError(`simple value ${info} is not allowed`);
      }
    }
  }

  private text(info: number): string {
    const bytes = this.take(this.length(info));
    try {
      return fromUtf8(bytes);
    } catch {
      throw new DecodeError("string is not valid UTF-8");
    }
  }

  private map(info: number, depth: number): ValueMap {
    const n = this.length(info);
    const out: ValueMap = {};
    let previous: Uint8Array | undefined;
    for (let i = 0; i < n; i++) {
      const start = this.pos;
      const initial = this.byte();
      if (initial >> 5 !== 3) throw new DecodeError("map keys must be strings");
      const key = this.text(initial & 31);
      // The whole encoding of the key, head included. Byte order over these is
      // the order of RFC 8949 section 4.2.1, which encode() produces by length first.
      const keyBytes = this.bytes.subarray(start, this.pos);
      if (previous) {
        const order = compareBytes(previous, keyBytes);
        if (order === 0) throw new DecodeError(`duplicate map key ${JSON.stringify(key)}`);
        if (order > 0) throw new DecodeError("map keys are not in order");
      }
      previous = keyBytes;
      // defineProperty, so that a key such as "__proto__" is an ordinary field.
      Object.defineProperty(out, key, {
        value: this.value(depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
}

function toNumber(n: bigint): number | bigint {
  return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
}
