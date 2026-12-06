// The parts of cosmokit 1.8.1 that @cordisjs/spec uses, re-exporting shared
// deepEqual and volatile helpers from vendored cordis.
// cosmokit is MIT, Copyright (c) 2021-present Shigma; see LICENSE.cosmokit.
// pol patch (Inline minimal dependencies, README.md).

export {
  deepEqual,
  isVolatile,
  updateVolatile,
  volatileEntries,
  type Volatile,
  type VolatileSnapshot,
} from 'cordis'

export type Dict<T = any, K extends string | symbol = string> = {
  [key in K]: T
}

export function noop(): any {}

export function isNullable(value: any): value is null | undefined | void {
  return value === null || value === void 0
}

export function valueMap<U, T, K extends string>(
  object: Record<K, T>,
  transform: (value: T, key: K) => U,
): Record<K, U> {
  return Object.fromEntries(
    Object.entries(object).map(([key, value]) => [key, transform(value as T, key as K)]),
  ) as Record<K, U>
}
