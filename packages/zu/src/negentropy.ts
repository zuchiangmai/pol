// Comparing two parties' sets of records (specs/sync.md). For now the item, the
// order, the fingerprint and the messages are those of Negentropy protocol
// version 1 (https://github.com/hoytech/negentropy/blob/master/docs/negentropy-protocol-v1.md),
// and the logic follows its reference implementations (cpp/negentropy.h,
// js/Negentropy.js at fe0bb8a), so that the messages are the same byte for byte.
//
// What differs from the reference JavaScript: timestamps are bigints throughout.
// A record's `at` is in milliseconds, which that code's 32-bit integer operations
// truncate (zumind 0068, 0070), while the protocol takes any unsigned 64-bit
// timestamp (specs/sync.md "Usage and Implementation Guidelines").
// The storage is a plain sorted array, as the reference's Vector (zumind 0068).

import { sha256 } from "@noble/hashes/sha2.js";
import { compareBytes, equalBytes, toHex } from "./bytes.ts";
import { CID_LENGTH, Cid, DRISL } from "./cid.ts";
import { type Header, recordCid } from "./record.ts";

/** The version byte of Negentropy protocol version 1. */
export const NEGENTROPY_V1 = 0x61;
const ID_SIZE = 32;
const FINGERPRINT_SIZE = 16;
/** 2^64 - 1, reserved by Negentropy for "infinity"; no item may use it. */
const INFINITY = 2n ** 64n - 1n;

const SKIP = 0;
const FINGERPRINT = 1;
const ID_LIST = 2;

// Into how many ranges a range is split, and below how many records they are
// listed, is each party's own choice (specs/sync.md "Comparing"). These are the
// reference implementations' numbers (zumind 0065, point 5).
const BUCKETS = 16;
const LIST_BELOW = BUCKETS * 2;

/** A message that cannot be parsed, or that breaks the protocol. */
export class NegentropyError extends Error {
  override name = "NegentropyError";
}

export interface NegentropyItem {
  /** An unsigned 64-bit integer below 2^64 - 1. For a record, its `at` in milliseconds. */
  timestamp: number | bigint;
  /** 32 bytes. For a record, the SHA-256 hash its CID carries. */
  id: Uint8Array;
}

/** A record as an item (specs/sync.md "The Items"): its `at`, and the SHA-256 hash that its CID carries. */
export function recordItem(header: Header): NegentropyItem {
  return { timestamp: header.at, id: recordCid(header).digest };
}

/** The CID of a record from its ID in a comparison: a record's CID is its header's hash under the DRISL codec. */
export function recordCidOfId(id: Uint8Array): Cid {
  if (id.length !== ID_SIZE) throw new RangeError(`an ID is ${ID_SIZE} bytes, got ${id.length}`);
  const bytes = new Uint8Array(CID_LENGTH);
  bytes.set([1, DRISL, 0x12, ID_SIZE]);
  bytes.set(id, 4);
  return Cid.fromBytes(bytes);
}

// --------------------------------------------------------------- encoding

/** Negentropy's Varint: base-128 digits, most significant first, the high bit set on all but the last. */
function varint(value: bigint | number): Uint8Array {
  if (typeof value === "number" && value >= 0 && value < 0x80) return new Uint8Array([value]);
  let n = BigInt(value);
  if (n < 0n || n > INFINITY) throw new RangeError("a varint holds an unsigned 64-bit integer");
  const digits: number[] = [];
  do {
    digits.push(Number(n & 0x7fn));
    n >>= 7n;
  } while (n > 0n);
  digits.reverse();
  for (let i = 0; i < digits.length - 1; i++) digits[i] = (digits[i] as number) | 0x80;
  return Uint8Array.from(digits);
}

class Writer {
  private buf = new Uint8Array(64);
  length = 0;

  private room(n: number): void {
    if (this.length + n <= this.buf.length) return;
    const grown = new Uint8Array(Math.max(this.buf.length * 2, this.length + n));
    grown.set(this.buf.subarray(0, this.length));
    this.buf = grown;
  }

  byte(b: number): void {
    this.room(1);
    this.buf[this.length++] = b;
  }

  bytes(b: Uint8Array): void {
    this.room(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }

  varint(n: bigint | number): void {
    this.bytes(varint(n));
  }

  view(): Uint8Array {
    return this.buf.subarray(0, this.length);
  }

  done(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.length);
  }
}

class Reader {
  private readonly bytes: Uint8Array;
  private pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  byte(): number {
    if (this.pos >= this.bytes.length) throw new NegentropyError("message ends prematurely");
    return this.bytes[this.pos++] as number;
  }

  take(n: number): Uint8Array {
    if (n > this.remaining) throw new NegentropyError("message ends prematurely");
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  varint(): bigint {
    let n = 0n;
    for (;;) {
      const b = this.byte();
      n = (n << 7n) | BigInt(b & 0x7f);
      // A Varint is unsigned 64-bit; the C++ reference would silently drop the high bits.
      if (n > INFINITY) throw new NegentropyError("varint beyond 64 bits");
      if ((b & 0x80) === 0) return n;
    }
  }
}

// ---------------------------------------------------------------- storage

/** A Bound: a timestamp, and an ID prefix of 0 to 32 bytes whose omitted trailing bytes are 0. */
export interface NegentropyBound {
  timestamp: bigint;
  prefix: Uint8Array;
}

const NO_PREFIX = new Uint8Array(0);
const INFINITY_BOUND: NegentropyBound = { timestamp: INFINITY, prefix: NO_PREFIX };

function toTimestamp(t: number | bigint): bigint {
  if (typeof t === "number" && !Number.isSafeInteger(t)) throw new RangeError("a timestamp given as a number is a safe integer");
  const n = BigInt(t);
  if (n < 0n || n >= INFINITY) throw new RangeError("a timestamp is an unsigned 64-bit integer below 2^64 - 1");
  return n;
}

/**
 * A party's set as a comparison reads it: its items in Negentropy's order (specs/sync.md "The Order"), by index.
 * `NegentropyStorage` is a set built once; `NegentropyIndex` one that grows and answers many comparisons.
 */
export interface NegentropyView {
  readonly size: number;
  timestamp(i: number): bigint;
  id(i: number): Uint8Array;
  /** The first index in [begin, end) whose item is not below `bound`, or `end`. */
  lowerBound(begin: number, end: number, bound: NegentropyBound): number;
  /** The fingerprint of the items in [begin, end) (Negentropy "Fingerprint Algorithm"). */
  fingerprint(begin: number, end: number): Uint8Array;
}

/** Whether the item at `at` (its timestamp `t`, its ID at byte `at * 32` of `ids`) comes before `bound`. */
function itemBelow(t: bigint, ids: Uint8Array, at: number, bound: NegentropyBound): boolean {
  if (t !== bound.timestamp) return t < bound.timestamp;
  const from = at * ID_SIZE;
  for (let k = 0; k < bound.prefix.length; k++) {
    const a = ids[from + k] as number;
    const b = bound.prefix[k] as number;
    if (a !== b) return a < b;
  }
  return false; // equal on the prefix; the bound's omitted bytes are 0, so the item is not below it
}

/** The fingerprint of `count` items whose IDs add up to `sum` (eight 32-bit words, least significant first). */
function fingerprintOf(sum: Uint32Array, count: number): Uint8Array {
  const input = new Writer();
  const bytes = new Uint8Array(ID_SIZE);
  const out = new DataView(bytes.buffer);
  for (let w = 0; w < 8; w++) out.setUint32(w * 4, sum[w] as number, true);
  input.bytes(bytes);
  input.varint(count);
  return sha256(input.view()).slice(0, FINGERPRINT_SIZE);
}

/** Sorts items as Negentropy does, each held once. */
function sortedItems(items: Iterable<NegentropyItem>): { t: bigint; id: Uint8Array }[] {
  const list: { t: bigint; id: Uint8Array }[] = [];
  for (const item of items) {
    if (item.id.length !== ID_SIZE) throw new RangeError(`an ID is ${ID_SIZE} bytes, got ${item.id.length}`);
    list.push({ t: toTimestamp(item.timestamp), id: item.id });
  }
  list.sort((a, b) => (a.t !== b.t ? (a.t < b.t ? -1 : 1) : compareBytes(a.id, b.id)));
  return list.filter((x, i) => {
    const prev = list[i - 1];
    return prev === undefined || prev.t !== x.t || !equalBytes(prev.id, x.id);
  });
}

/** A party's set, sorted as Negentropy sorts items (specs/sync.md "The Order"): by timestamp, then by ID byte by byte. */
export class NegentropyStorage implements NegentropyView {
  private readonly timestamps: BigUint64Array;
  private readonly ids: Uint8Array;
  private readonly view: DataView;

  private constructor(timestamps: BigUint64Array, ids: Uint8Array) {
    this.timestamps = timestamps;
    this.ids = ids;
    this.view = new DataView(ids.buffer, ids.byteOffset, ids.byteLength);
  }

  /** Sorts the items. An item given more than once is held once. */
  static of(items: Iterable<NegentropyItem>): NegentropyStorage {
    const unique = sortedItems(items);
    const timestamps = new BigUint64Array(unique.length);
    const ids = new Uint8Array(unique.length * ID_SIZE);
    unique.forEach((x, i) => {
      timestamps[i] = x.t;
      ids.set(x.id, i * ID_SIZE);
    });
    return new NegentropyStorage(timestamps, ids);
  }

  get size(): number {
    return this.timestamps.length;
  }

  timestamp(i: number): bigint {
    return this.timestamps[i] as bigint;
  }

  id(i: number): Uint8Array {
    return this.ids.subarray(i * ID_SIZE, (i + 1) * ID_SIZE);
  }

  /** The first index in [begin, end) whose item is not below `bound`, or `end`. */
  lowerBound(begin: number, end: number, bound: NegentropyBound): number {
    let lo = begin;
    let hi = end;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (itemBelow(this.timestamp(mid), this.ids, mid, bound)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * The fingerprint of the items in [begin, end) (Negentropy "Fingerprint Algorithm"): the IDs added
   * as 256-bit little-endian integers mod 2^256, then the count as a Varint, hashed with SHA-256, first 16 bytes.
   */
  fingerprint(begin: number, end: number): Uint8Array {
    const sum = new Uint32Array(8); // eight 32-bit words, least significant first; assignment wraps mod 2^32
    for (let i = begin; i < end; i++) {
      let carry = 0;
      for (let w = 0; w < 8; w++) {
        const s = (sum[w] as number) + this.view.getUint32(i * ID_SIZE + w * 4, true) + carry;
        sum[w] = s;
        carry = s > 0xffffffff ? 1 : 0;
      }
    }
    return fingerprintOf(sum, end - begin);
  }
}

/**
 * A set that grows, kept in Negentropy's order, for a party that answers many comparisons of the same set and only
 * adds to it: a host, whose headers are never discarded (specs/sync.md "The Set"). Beside the IDs it keeps their
 * running sums, so the fingerprint of any range is the difference of two sums mod 2^256 and costs the same however
 * many items the range holds. An item added in the middle shifts the ones after it; their sums are worked out again
 * when a fingerprint first reaches them.
 */
export class NegentropyIndex implements NegentropyView {
  private timestamps: BigUint64Array;
  private ids: Uint8Array;
  private view: DataView;
  /** Eight 32-bit words for each item and one more: the words from `8 * i` are the sum of the IDs before item `i`. */
  private sums: Uint32Array;
  /** The sums up to this item are worked out; those after it are not. */
  private summed = 0;
  private count = 0;

  private constructor(capacity: number) {
    this.timestamps = new BigUint64Array(capacity);
    this.ids = new Uint8Array(capacity * ID_SIZE);
    this.view = new DataView(this.ids.buffer);
    this.sums = new Uint32Array((capacity + 1) * 8);
  }

  /** Sorts the items. An item given more than once is held once. */
  static of(items: Iterable<NegentropyItem>): NegentropyIndex {
    const unique = sortedItems(items);
    const index = new NegentropyIndex(Math.max(16, unique.length));
    unique.forEach((x, i) => {
      index.timestamps[i] = x.t;
      index.ids.set(x.id, i * ID_SIZE);
    });
    index.count = unique.length;
    return index;
  }

  get size(): number {
    return this.count;
  }

  timestamp(i: number): bigint {
    return this.timestamps[i] as bigint;
  }

  id(i: number): Uint8Array {
    return this.ids.subarray(i * ID_SIZE, (i + 1) * ID_SIZE);
  }

  lowerBound(begin: number, end: number, bound: NegentropyBound): number {
    let lo = begin;
    let hi = end;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (itemBelow(this.timestamp(mid), this.ids, mid, bound)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Adds an item in its place. False when it is held already. */
  insert(item: NegentropyItem): boolean {
    if (item.id.length !== ID_SIZE) throw new RangeError(`an ID is ${ID_SIZE} bytes, got ${item.id.length}`);
    const t = toTimestamp(item.timestamp);
    const at = this.lowerBound(0, this.count, { timestamp: t, prefix: item.id });
    if (at < this.count && this.timestamp(at) === t && equalBytes(this.id(at), item.id)) return false;
    if (this.count === this.timestamps.length) this.grow();
    this.timestamps.copyWithin(at + 1, at, this.count);
    this.ids.copyWithin((at + 1) * ID_SIZE, at * ID_SIZE, this.count * ID_SIZE);
    this.timestamps[at] = t;
    this.ids.set(item.id, at * ID_SIZE);
    this.count++;
    // The sums before `at` and the one at it count only the items before it, which did not move.
    if (this.summed > at) this.summed = at;
    return true;
  }

  private grow(): void {
    const capacity = this.timestamps.length * 2;
    const timestamps = new BigUint64Array(capacity);
    timestamps.set(this.timestamps.subarray(0, this.count));
    const ids = new Uint8Array(capacity * ID_SIZE);
    ids.set(this.ids.subarray(0, this.count * ID_SIZE));
    const sums = new Uint32Array((capacity + 1) * 8);
    sums.set(this.sums.subarray(0, (this.summed + 1) * 8));
    this.timestamps = timestamps;
    this.ids = ids;
    this.view = new DataView(ids.buffer);
    this.sums = sums;
  }

  /** Works out the running sums up to item `end`. */
  private sumTo(end: number): void {
    const sums = this.sums;
    for (let i = this.summed; i < end; i++) {
      let carry = 0;
      for (let w = 0; w < 8; w++) {
        const s = (sums[i * 8 + w] as number) + this.view.getUint32(i * ID_SIZE + w * 4, true) + carry;
        sums[(i + 1) * 8 + w] = s; // assignment wraps mod 2^32
        carry = s > 0xffffffff ? 1 : 0;
      }
    }
    if (end > this.summed) this.summed = end;
  }

  fingerprint(begin: number, end: number): Uint8Array {
    this.sumTo(end);
    const sums = this.sums;
    const sum = new Uint32Array(8);
    let borrow = 0;
    for (let w = 0; w < 8; w++) {
      let d = (sums[end * 8 + w] as number) - (sums[begin * 8 + w] as number) - borrow;
      borrow = d < 0 ? 1 : 0;
      if (d < 0) d += 0x100000000;
      sum[w] = d;
    }
    return fingerprintOf(sum, end - begin);
  }

  /**
   * The items with `since <= timestamp < until`, as a set of their own: a comparison of a set narrowed by time
   * (zu-diff `since`, `until`). The view is read as the index stands; it is for one message, not to be kept.
   */
  window(since?: number | bigint, until?: number | bigint): NegentropyView {
    const lo = since === undefined ? 0 : this.lowerBound(0, this.count, { timestamp: BigInt(since), prefix: NO_PREFIX });
    const hi = until === undefined ? this.count : this.lowerBound(lo, this.count, { timestamp: BigInt(until), prefix: NO_PREFIX });
    if (lo === 0 && hi === this.count) return this;
    return {
      size: hi - lo,
      timestamp: (i) => this.timestamp(lo + i),
      id: (i) => this.id(lo + i),
      lowerBound: (begin, end, bound) => this.lowerBound(lo + begin, lo + end, bound) - lo,
      fingerprint: (begin, end) => this.fingerprint(lo + begin, lo + end),
    };
  }

  /** Roughly how many bytes it takes in memory, room to grow included. */
  get bytes(): number {
    return this.timestamps.byteLength + this.ids.byteLength + this.sums.byteLength;
  }
}

// ----------------------------------------------------------- reconciling

export interface Reconciled {
  /** The next message to send, or null when no range is left to compare. */
  output: Uint8Array<ArrayBuffer> | null;
  /** IDs this party has and the other lacks, found in this message. */
  have: Uint8Array[];
  /** IDs the other party has and this one lacks, found in this message. */
  need: Uint8Array[];
  /**
   * For each ID in `need`, the least timestamp it can have: the lower bound of the range the other party listed it
   * in. A party that lacks many records can read them by time from there (specs/query.md `since`).
   */
  needSince: bigint[];
}

/**
 * One party of a comparison. The initiator calls `initiate`, then `reconcile` with each answer;
 * the other party calls `respond` with each message, and needs no state between messages:
 * a fresh object per message answers the same.
 */
export class Negentropy {
  private readonly storage: NegentropyView;
  private readonly frameSizeLimit: number;
  private initiator = false;
  // Timestamps in a message are offsets from the previous one, from 0 at the start of each message.
  private lastIn = 0n;
  private lastOut = 0n;

  /**
   * `frameSizeLimit`: the largest message this party writes, in bytes, or 0 for no limit. Past it, the
   * rest of the set goes as one fingerprint and is compared in later rounds (the reference's frameSizeLimit).
   */
  constructor(storage: NegentropyView, frameSizeLimit = 0) {
    if (frameSizeLimit !== 0 && frameSizeLimit < 4096) throw new RangeError("frameSizeLimit is 0 or at least 4096");
    this.storage = storage;
    this.frameSizeLimit = frameSizeLimit;
  }

  /** The first message of a comparison: the whole set, split. */
  initiate(): Uint8Array<ArrayBuffer> {
    if (this.initiator) throw new Error("already initiated");
    this.initiator = true;
    this.lastOut = 0n;
    const out = new Writer();
    out.byte(NEGENTROPY_V1);
    this.splitRange(0, this.storage.size, INFINITY_BOUND, out);
    return out.done();
  }

  /** The initiator: reads the other party's answer; returns the next message, or null when done, and the differences found. */
  reconcile(message: Uint8Array): Reconciled {
    if (!this.initiator) throw new Error("reconcile is for the initiator; the other party uses respond");
    return this.process(message);
  }

  /** The other party: the answer to one message. */
  respond(message: Uint8Array): Uint8Array<ArrayBuffer> {
    if (this.initiator) throw new Error("respond is for the party that did not initiate");
    return this.process(message).output as Uint8Array<ArrayBuffer>;
  }

  private process(message: Uint8Array): Reconciled {
    this.lastIn = 0n;
    this.lastOut = 0n;
    const have: Uint8Array[] = [];
    const need: Uint8Array[] = [];
    const needSince: bigint[] = [];
    const input = new Reader(message);
    const full = new Writer();
    full.byte(NEGENTROPY_V1);

    const version = input.byte();
    if (version < 0x60 || version > 0x6f) throw new NegentropyError("invalid protocol version byte");
    if (version !== NEGENTROPY_V1) {
      if (this.initiator) throw new NegentropyError(`the other party supports only protocol version ${version - 0x60}`);
      // Negentropy: answer an unknown version with one byte, the highest version supported.
      return { output: full.done(), have, need, needSince };
    }

    const size = this.storage.size;
    let prevBound: NegentropyBound = { timestamp: 0n, prefix: NO_PREFIX };
    let prevIndex = 0;
    let skip = false;
    let emittedIndex = 0; // the items below the last bound written to `full` end here

    while (input.remaining > 0) {
      let o = new Writer();
      const doSkip = (): void => {
        if (!skip) return;
        skip = false;
        this.writeBound(o, prevBound);
        o.varint(SKIP);
      };

      const currBound = this.readBound(input);
      const mode = input.varint();
      const lower = prevIndex;
      let upper = this.storage.lowerBound(prevIndex, size, currBound);

      if (mode === BigInt(SKIP)) {
        skip = true;
      } else if (mode === BigInt(FINGERPRINT)) {
        const theirs = input.take(FINGERPRINT_SIZE);
        if (equalBytes(theirs, this.storage.fingerprint(lower, upper))) {
          skip = true;
        } else {
          doSkip();
          this.splitRange(lower, upper, currBound, o);
        }
      } else if (mode === BigInt(ID_LIST)) {
        const n = input.varint();
        if (n * BigInt(ID_SIZE) > BigInt(input.remaining)) throw new NegentropyError("message ends prematurely");
        const count = Number(n);
        if (this.initiator) {
          const theirs = new Map<string, Uint8Array>();
          for (let i = 0; i < count; i++) {
            const id = input.take(ID_SIZE);
            theirs.set(toHex(id), id);
          }
          skip = true;
          for (let i = lower; i < upper; i++) {
            const id = this.storage.id(i);
            const key = toHex(id);
            if (theirs.has(key)) theirs.delete(key);
            else have.push(id.slice());
          }
          for (const id of theirs.values()) {
            need.push(id.slice());
            needSince.push(prevBound.timestamp);
          }
        } else {
          input.take(count * ID_SIZE); // only the initiator learns the differences
          doSkip();
          const ids = new Writer();
          let listed = 0;
          let endBound = currBound;
          for (let i = lower; i < upper; i++) {
            if (this.exceeded(full.length + ids.length)) {
              endBound = { timestamp: this.storage.timestamp(i), prefix: this.storage.id(i) };
              upper = i; // the rest of the range goes into the fingerprint below
              break;
            }
            ids.bytes(this.storage.id(i));
            listed++;
          }
          this.writeBound(o, endBound);
          o.varint(ID_LIST);
          o.varint(listed);
          o.bytes(ids.view());
          full.bytes(o.view());
          o = new Writer();
          emittedIndex = upper;
        }
      } else {
        throw new NegentropyError("unexpected mode");
      }

      if (this.exceeded(full.length + o.length)) {
        // Stop, and send one fingerprint for the rest. The receiver reads that range as starting at the
        // last bound written, so it is computed from there (the reference's fix fc53c6c).
        this.writeBound(full, INFINITY_BOUND);
        full.varint(FINGERPRINT);
        full.bytes(this.storage.fingerprint(emittedIndex, size));
        break;
      }
      if (o.length > 0) emittedIndex = upper;
      full.bytes(o.view());
      prevIndex = upper;
      prevBound = currBound;
    }

    return { output: full.length === 1 && this.initiator ? null : full.done(), have, need, needSince };
  }

  private splitRange(lower: number, upper: number, upperBound: NegentropyBound, o: Writer): void {
    const n = upper - lower;
    if (n < LIST_BELOW) {
      this.writeBound(o, upperBound);
      o.varint(ID_LIST);
      o.varint(n);
      for (let i = lower; i < upper; i++) o.bytes(this.storage.id(i));
      return;
    }
    const perBucket = Math.floor(n / BUCKETS);
    const withExtra = n % BUCKETS;
    let curr = lower;
    for (let b = 0; b < BUCKETS; b++) {
      const bucketSize = perBucket + (b < withExtra ? 1 : 0);
      const fingerprint = this.storage.fingerprint(curr, curr + bucketSize);
      curr += bucketSize;
      this.writeBound(o, curr === upper ? upperBound : this.minimalBound(curr - 1, curr));
      o.varint(FINGERPRINT);
      o.bytes(fingerprint);
    }
  }

  /** The shortest bound that separates item `prev` from item `curr`, the next one. */
  private minimalBound(prev: number, curr: number): NegentropyBound {
    const t = this.storage.timestamp(curr);
    if (t !== this.storage.timestamp(prev)) return { timestamp: t, prefix: NO_PREFIX };
    const a = this.storage.id(prev);
    const b = this.storage.id(curr);
    let shared = 0;
    while (shared < ID_SIZE && a[shared] === b[shared]) shared++;
    return { timestamp: t, prefix: b.subarray(0, shared + 1) };
  }

  private exceeded(n: number): boolean {
    return this.frameSizeLimit > 0 && n > this.frameSizeLimit - 200;
  }

  private writeBound(w: Writer, bound: NegentropyBound): void {
    if (bound.timestamp === INFINITY) {
      this.lastOut = INFINITY;
      w.varint(0);
    } else {
      const offset = bound.timestamp - this.lastOut;
      if (offset < 0n) throw new NegentropyError("bounds out of order");
      this.lastOut = bound.timestamp;
      w.varint(offset + 1n);
    }
    w.varint(bound.prefix.length);
    w.bytes(bound.prefix);
  }

  private readBound(r: Reader): NegentropyBound {
    const encoded = r.varint();
    // 0 is infinity, anything else 1 + the offset; past 2^64 - 1 it saturates to infinity, as in the C++ reference.
    let t = (encoded === 0n ? INFINITY : encoded - 1n) + this.lastIn;
    if (t > INFINITY) t = INFINITY;
    this.lastIn = t;
    const length = r.varint();
    if (length > BigInt(ID_SIZE)) throw new NegentropyError("bound prefix longer than 32 bytes");
    return { timestamp: t, prefix: r.take(Number(length)) };
  }
}

// ---------------------------------------------------------- over HTTP

/** The filter that names the set to compare (specs/sync.md "The Set"), with optional Willow-style `[since, until)` time bounds. */
export interface DiffFilter {
  by?: string;
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
  /** Inclusive lower timestamp bound (`at >= since`). */
  since?: number | bigint;
  /** Exclusive upper timestamp bound (`at < until`). */
  until?: number | bigint;
}

export interface DiffWithHostOptions {
  fetch?: typeof fetch;
  /** The largest message sent, in bytes; see `Negentropy`. Default 512 KiB, well within what a host takes in one request. */
  frameSizeLimit?: number;
  signal?: AbortSignal;
}

export interface Diff {
  /** IDs of the records the client holds and the host lacks. */
  have: Uint8Array[];
  /** IDs of the records the host holds and the client lacks. */
  need: Uint8Array[];
  /** For each ID in `need`, the least `at` the record can have (see `Reconciled`). */
  needSince: bigint[];
  /** How many requests the comparison took. */
  rounds: number;
}

/** The host answered a request of a comparison with another status than 200. */
export class DiffRequestError extends Error {
  override name = "DiffRequestError";
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Compares the client's `items` with the records a host holds that match `filter` (specs/sync.md
 * "The Request"): one Negentropy message per POST to the host's zu-diff URL, the same filter on each,
 * until the client has nothing further to send. `items` may be a set already sorted (a `NegentropyView`).
 */
export async function diffWithHost(
  endpoint: string | URL,
  filter: DiffFilter,
  items: Iterable<NegentropyItem> | NegentropyView,
  opts: DiffWithHostOptions = {},
): Promise<Diff> {
  const doFetch = opts.fetch ?? fetch;
  const url = new URL(endpoint);
  for (const name of ["by", "to", "type"] as const) {
    url.searchParams.delete(name);
    const value = filter[name];
    if (value !== undefined) url.searchParams.set(name, value);
  }
  for (const name of ["since", "until"] as const) {
    url.searchParams.delete(name);
    const value = filter[name];
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  const view = Symbol.iterator in items ? NegentropyStorage.of(items) : items;
  const ne = new Negentropy(view, opts.frameSizeLimit ?? 512 * 1024);
  // The same ID can come up again in a later round when a frame was cut short.
  const have = new Map<string, Uint8Array>();
  const need = new Map<string, { id: Uint8Array; since: bigint }>();
  let message: Uint8Array<ArrayBuffer> | null = ne.initiate();
  let rounds = 0;
  while (message !== null) {
    rounds++;
    const res = await doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: message,
      signal: opts.signal ?? null,
    });
    if (res.status !== 200) {
      const text = await res.text().catch(() => "");
      throw new DiffRequestError(res.status, `zu-diff answered ${res.status}${text ? `: ${text.trim()}` : ""}`);
    }
    const step = ne.reconcile(new Uint8Array(await res.arrayBuffer()));
    for (const id of step.have) have.set(toHex(id), id);
    for (const [i, id] of step.need.entries()) {
      const key = toHex(id);
      const since = step.needSince[i] as bigint;
      const was = need.get(key);
      if (!was || since < was.since) need.set(key, { id, since });
    }
    message = step.output;
  }
  const needed = [...need.values()];
  return { have: [...have.values()], need: needed.map((n) => n.id), needSince: needed.map((n) => n.since), rounds };
}
