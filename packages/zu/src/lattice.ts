import { compareBytes } from "./bytes.ts";
import { encode, isValueMap, type Value, type ValueMap } from "./drisl.ts";

/** Per-device monotonic counter map (`pub -> positive integer`), omitting zero entries. */
export type VersionVector = Record<string, number>;

/** Partial-order comparison between two version vectors. */
export type VvOrder = "equal" | "dominates" | "dominated" | "concurrent";

/** Last-writer-wins register storing a value with logical timestamp and actor tie-breaker. */
export interface LwwReg<T extends Value = Value> extends ValueMap {
  readonly v: T;
  readonly at: number;
  readonly by: string;
}

/** One entry in a causal-length map: odd `n` is present with `v`, even `n` is absent. */
export interface ClEntry<T extends Value = Value> extends ValueMap {
  readonly n: number;
  readonly v?: T;
  readonly at?: number;
  readonly by?: string;
}

/** Causal-length map: repeated puts and deletes advance a single integer `n` without growing tombstones. */
export type ClMap<T extends Value = Value> = Record<string, ClEntry<T>>;

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;

function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function getOwn<T>(source: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(source, key) ? source[key] : undefined;
}

function toPositiveCount(v: Value | undefined): number | undefined {
  if (typeof v === "bigint") {
    if (v < 1n || v > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    return Number(v);
  }
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : undefined;
}

/** Validates a raw DRISL value as a non-empty `VersionVector` of positive safe integers, or returns undefined. */
export function parseVv(value: Value | undefined): VersionVector | undefined {
  if (!isValueMap(value)) return undefined;
  const keys = Object.keys(value).sort();
  if (keys.length === 0) return undefined;
  const out: VersionVector = {};
  for (const key of keys) {
    if (key.length === 0) return undefined;
    const count = toPositiveCount(value[key]);
    if (count === undefined) return undefined;
    setOwn(out, key, count);
  }
  return out;
}

/** Returns a canonical copy of `vv` with zero entries omitted and keys sorted. */
export function normalizeVv(vv: Readonly<VersionVector>): VersionVector {
  const out: VersionVector = {};
  for (const key of Object.keys(vv).sort()) {
    const count = vv[key];
    if (count === undefined || count === 0) continue;
    if (!Number.isSafeInteger(count) || count < 1) throw new RangeError(`invalid version counter for ${key}`);
    setOwn(out, key, count);
  }
  return out;
}

/** Compares two version vectors in the product partial order. */
export function vvOrder(a: Readonly<VersionVector>, b: Readonly<VersionVector>): VvOrder {
  let aGreater = false;
  let bGreater = false;
  for (const key of Object.keys(a)) {
    const av = a[key] ?? 0;
    const bv = getOwn(b, key) ?? 0;
    if (av > bv) aGreater = true;
    else if (bv > av) bGreater = true;
  }
  for (const key of Object.keys(b)) {
    if (Object.hasOwn(a, key)) continue;
    const bv = b[key] ?? 0;
    if (bv > 0) bGreater = true;
  }
  if (!aGreater && !bGreater) return "equal";
  if (aGreater && !bGreater) return "dominates";
  if (!aGreater && bGreater) return "dominated";
  return "concurrent";
}

/** Pointwise maximum of two version vectors (join-semilattice join). */
export function joinVv(a: Readonly<VersionVector>, b: Readonly<VersionVector>): VersionVector {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: VersionVector = {};
  for (const key of [...keys].sort()) {
    const max = Math.max(getOwn(a, key) ?? 0, getOwn(b, key) ?? 0);
    if (max > 0) setOwn(out, key, max);
  }
  return out;
}

/** Increments `actor`'s counter in `vv` by one and returns a canonical copy. */
export function tickVv(vv: Readonly<VersionVector>, actor: string): VersionVector {
  if (actor.length === 0) throw new RangeError("actor must be non-empty");
  const next = normalizeVv(vv);
  const current = getOwn(next, actor) ?? 0;
  if (!Number.isSafeInteger(current + 1)) throw new RangeError("version counter overflow");
  setOwn(next, actor, current + 1);
  return normalizeVv(next);
}

/** Keeps only the pairwise-incomparable maximal items under `vvOrder`, breaking equal-vv ties by `tieBreak`. */
export function compactAntichain<T>(
  items: readonly T[],
  vvOf: (item: T) => Readonly<VersionVector>,
  tieBreak?: (a: T, b: T) => number,
): T[] {
  const kept: T[] = [];
  for (const item of items) {
    const vv = vvOf(item);
    let dropped = false;
    for (let i = kept.length - 1; i >= 0; i--) {
      const existing = kept[i] as T;
      const cmp = vvOrder(vv, vvOf(existing));
      if (cmp === "dominated") {
        dropped = true;
        break;
      }
      if (cmp === "equal") {
        if (tieBreak && tieBreak(item, existing) > 0) {
          kept.splice(i, 1);
        } else {
          dropped = true;
          break;
        }
      } else if (cmp === "dominates") {
        kept.splice(i, 1);
      }
    }
    if (!dropped) kept.push(item);
  }
  return kept;
}

/** Join-semilattice maximum for monotonic numeric registers. */
export function mergeMax(a: number, b: number): number {
  return Math.max(a, b);
}

function compareCanonicalValue(a: Value | undefined, b: Value | undefined): number {
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return compareBytes(encode(a), encode(b));
}

function cleanEntry<T extends ValueMap>(entry: Readonly<T>): T {
  const out: ValueMap = {};
  for (const key of Object.keys(entry)) {
    const val = entry[key];
    if (val !== undefined) setOwn(out, key, val);
  }
  return out as T;
}

function normalizeClEntry<T extends Value>(entry: Readonly<ClEntry<T>>): ClEntry<T> {
  if (entry.n % 2 === 0) return { n: entry.n };
  return cleanEntry(entry);
}

/** Produces a new `LwwReg` whose timestamp strictly advances past `prev` when present. */
export function writeLww<T extends Value>(value: T, at: number, by: string, prev?: Readonly<LwwReg<T>>): LwwReg<T> {
  const nextAt = prev !== undefined && at <= prev.at ? prev.at + 1 : at;
  return { v: value, at: nextAt, by };
}

/** Commutative, associative, idempotent merge of two `LwwReg` values. */
export function mergeLww<T extends Value>(a: Readonly<LwwReg<T>>, b: Readonly<LwwReg<T>>): LwwReg<T> {
  if (a.at !== b.at) return cleanEntry(a.at > b.at ? a : b);
  if (a.by !== b.by) return cleanEntry(a.by > b.by ? a : b);
  const order = compareCanonicalValue(a.v, b.v);
  if (order !== 0) return cleanEntry(order > 0 ? a : b);
  const left = cleanEntry(a);
  const right = cleanEntry(b);
  return compareBytes(encode(left), encode(right)) >= 0 ? left : right;
}

/** Whether a causal-length entry is currently present (odd `n`). */
export function isClAlive(entry: Readonly<ClEntry<Value>> | undefined): boolean {
  return entry !== undefined && entry.n > 0 && entry.n % 2 === 1;
}

/** Inserts or updates one key in a causal-length map. */
export function putClEntry<T extends Value>(prev: Readonly<ClEntry<T>> | undefined, value: T, at: number, by: string): ClEntry<T> {
  if (prev === undefined || prev.n % 2 === 0) {
    return { n: (prev?.n ?? 0) + 1, v: value, at, by };
  }
  const nextAt = prev.at !== undefined && at <= prev.at ? prev.at + 1 : at;
  return { n: prev.n, v: value, at: nextAt, by };
}

/** Deletes one key in a causal-length map, advancing an odd `n` to the next even `n` and dropping its value. */
export function deleteClEntry<T extends Value>(prev: Readonly<ClEntry<T>> | undefined): ClEntry<T> {
  if (prev === undefined) return { n: 0 };
  if (prev.n % 2 === 1) return { n: prev.n + 1 };
  return { n: prev.n };
}

/** Commutative, associative, idempotent merge of two causal-length entries. */
export function mergeClEntry<T extends Value>(a: Readonly<ClEntry<T>>, b: Readonly<ClEntry<T>>): ClEntry<T> {
  if (a.n !== b.n) return normalizeClEntry(a.n > b.n ? a : b);
  if (a.n % 2 === 0) return { n: a.n };
  const aAt = a.at ?? 0;
  const bAt = b.at ?? 0;
  if (aAt !== bAt) return cleanEntry(aAt > bAt ? a : b);
  const aBy = a.by ?? "";
  const bBy = b.by ?? "";
  if (aBy !== bBy) return cleanEntry(aBy > bBy ? a : b);
  const order = compareCanonicalValue(a.v, b.v);
  if (order !== 0) return cleanEntry(order > 0 ? a : b);
  if (a.at !== b.at) return cleanEntry(a.at !== undefined ? a : b);
  if (a.by !== b.by) return cleanEntry(a.by !== undefined ? a : b);
  const left = cleanEntry(a);
  const right = cleanEntry(b);
  return compareBytes(encode(left), encode(right)) >= 0 ? left : right;
}

/** Pointwise join-semilattice merge of two causal-length maps. */
export function mergeClMap<T extends Value>(a: Readonly<ClMap<T>>, b: Readonly<ClMap<T>>): ClMap<T> {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: ClMap<T> = {};
  for (const key of [...keys].sort()) {
    const ae = getOwn(a, key);
    const be = getOwn(b, key);
    if (ae !== undefined && be !== undefined) setOwn(out, key, mergeClEntry(ae, be));
    else if (ae !== undefined) setOwn(out, key, normalizeClEntry(ae));
    else if (be !== undefined) setOwn(out, key, normalizeClEntry(be));
  }
  return out;
}

/** Projects a causal-length map to its currently alive key-value pairs. */
export function liveClEntries<T extends Value>(map: Readonly<ClMap<T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(map).sort()) {
    const entry = map[key];
    if (entry !== undefined && isClAlive(entry) && entry.v !== undefined) setOwn(out, key, entry.v);
  }
  return out;
}

function digitAt(s: string, index: number): number {
  const idx = DIGITS.indexOf(s[index] as string);
  if (idx < 0) throw new RangeError(`invalid fractional index character: ${s[index]}`);
  return idx;
}

function assertValidIndexKey(key: string): void {
  if (key.length === 0 || key.endsWith("0")) {
    throw new RangeError(`invalid fractional index key: ${JSON.stringify(key)}`);
  }
  for (let i = 0; i < key.length; i++) digitAt(key, i);
}

/**
 * Generates a compact base62 fractional-index string strictly between `before` and `after`
 * in standard UTF-16 / UTF-8 lexicographic order (`before < result < after`), never ending in `"0"`.
 */
export function betweenKeys(before?: string, after?: string): string {
  if (before !== undefined) assertValidIndexKey(before);
  if (after !== undefined) assertValidIndexKey(after);
  if (before !== undefined && after !== undefined && before >= after) {
    throw new RangeError(`before (${before}) must be strictly less than after (${after})`);
  }

  if (before === undefined && after === undefined) {
    return DIGITS[Math.floor(BASE / 2)] as string;
  }

  if (before !== undefined && after === undefined) {
    for (let i = 0; i < before.length; i++) {
      const lo = digitAt(before, i);
      if (lo < BASE - 1) return before.slice(0, i) + (DIGITS[lo + 1] as string);
    }
    return before + (DIGITS[Math.floor(BASE / 2)] as string);
  }

  if (before === undefined && after !== undefined) {
    for (let i = 0; i < after.length; i++) {
      const hi = digitAt(after, i);
      if (hi === 0) continue;
      if (hi > 1) return after.slice(0, i) + (DIGITS[Math.floor(hi / 2)] as string);
      return `${after.slice(0, i)}0${DIGITS[Math.floor(BASE / 2)] as string}`;
    }
    throw new RangeError(`invalid fractional index key: ${JSON.stringify(after)}`);
  }

  const a = before as string;
  const b = after as string;
  let prefix = "";
  for (let i = 0; ; i++) {
    const lo = i < a.length ? digitAt(a, i) : 0;
    const hi = i < b.length ? digitAt(b, i) : 0;
    if (lo === hi) {
      prefix += DIGITS[lo] as string;
      continue;
    }
    if (hi - lo > 1) {
      return prefix + (DIGITS[Math.floor((lo + hi) / 2)] as string);
    }
    prefix += DIGITS[lo] as string;
    for (let j = i + 1; ; j++) {
      const aDigit = j < a.length ? digitAt(a, j) : 0;
      if (aDigit < BASE - 1) {
        return prefix + (DIGITS[Math.floor((aDigit + BASE) / 2)] as string);
      }
      prefix += DIGITS[aDigit] as string;
    }
  }
}
