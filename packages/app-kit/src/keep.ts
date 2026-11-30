import { derive, type Source } from "@pol/contract/source";
import { Cid } from "@pol/zu";

const DAY_MS = 86_400_000;

/** Local calendar day `[from, to)` around `now` for a timezone `zone` minutes ahead of UTC. */
export function dayBounds(now: number, zone: number): readonly [from: number, to: number] {
  const shift = zone * 60_000;
  const from = Math.floor((now + shift) / DAY_MS) * DAY_MS - shift;
  return [from, from + DAY_MS];
}

function isPlainObject(value: object): value is Readonly<Record<string, unknown>> {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Structural equality over Zu / model values without `JSON.stringify`. */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (a instanceof Cid || b instanceof Cid) {
    return a instanceof Cid && b instanceof Cid && a.equals(b);
  }
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    if (!(a instanceof Uint8Array && b instanceof Uint8Array) || a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!(Array.isArray(a) && Array.isArray(b)) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !sameData(v, b.get(k))) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const key of ka) {
    if (!Object.hasOwn(b, key) || !sameData(a[key], b[key])) return false;
  }
  return true;
}

/** Keeps `was` when `next` has the same data. */
export function keepSame<T>(was: T, next: T): T {
  return sameData(was, next) ? was : next;
}

/**
 * Preserves unchanged top-level field references from `was` onto `next`, and
 * returns `was` itself when every top-level field kept its reference.
 */
export function keepFields<T extends object>(was: T, next: T): T {
  if (Object.is(was, next)) return was;
  if (!isPlainObject(was) || !isPlainObject(next)) return keepSame(was, next);
  const prevKeys = Object.keys(was);
  const nextKeys = Object.keys(next);
  const merged: T & Record<string, unknown> = { ...next };
  let changed = prevKeys.length !== nextKeys.length;
  for (const key of nextKeys) {
    if (!Object.hasOwn(was, key)) {
      changed = true;
      continue;
    }
    const prevVal: unknown = Reflect.get(was, key);
    const nextVal: unknown = Reflect.get(next, key);
    if (sameData(prevVal, nextVal)) {
      Reflect.set(merged, key, prevVal);
    } else {
      changed = true;
    }
  }
  return changed ? merged : was;
}

type DerivedSnapshots<T extends readonly Source<unknown>[]> = {
  readonly [K in keyof T]: T[K] extends Source<infer V> ? V : never;
};

/**
 * Derives an object `Source<R>` while reconciling each new snapshot against the previous one
 * (`keepFields` by default) so unchanged top-level field references stay referentially identical.
 */
export function deriveKept<const T extends readonly Source<unknown>[], R extends object>(
  initial: R,
  sources: T,
  compute: (prev: R, ...values: DerivedSnapshots<T>) => R,
  reconcile: (was: R, next: R) => R = keepFields,
): Source<R> {
  let prev = initial;
  return derive(sources, (...values) => {
    prev = reconcile(prev, compute(prev, ...values));
    return prev;
  });
}
