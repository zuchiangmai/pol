// The parts of cosmokit 1.8.1 that Cordis uses, taken from its published
// lib/index.mjs and lib/index.d.ts unchanged except for TypeScript types.
// cosmokit is MIT, Copyright (c) 2021-present Shigma; see LICENSE.cosmokit.
// pol patch (Inline minimal dependencies, README.md): Cordis imports these locally instead of installing cosmokit.

export type Dict<T = any, K extends string | symbol = string> = {
  [key in K]: T
}

export type Promisify<T> = Promise<T extends Promise<infer S> ? S : T>

export type Awaitable<T> = [T] extends [Promise<unknown>] ? T : T | Promise<T>

export function isNullable(value: any): value is null | undefined | void {
  return value === null || value === void 0
}

export function defineProperty<T, K extends keyof T>(object: T, key: K, value: T[K]): T
export function defineProperty<T, K extends keyof any>(object: T, key: K, value: any): T
export function defineProperty(object: any, key: keyof any, value: any) {
  return Object.defineProperty(object, key, { writable: true, value, enumerable: false })
}

function tokenize(source: string, delimiters: number[], delimiter: number) {
  const output: number[] = []
  let state = 0 /* DELIM */
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i)
    if (code >= 65 && code <= 90) {
      if (state === 1 /* UPPER */) {
        const next = source.charCodeAt(i + 1)
        if (next >= 97 && next <= 122) {
          output.push(delimiter)
        }
        output.push(code + 32)
      } else {
        if (state !== 0 /* DELIM */) {
          output.push(delimiter)
        }
        output.push(code + 32)
      }
      state = 1 /* UPPER */
    } else if (code >= 97 && code <= 122) {
      output.push(code)
      state = 2 /* LOWER */
    } else if (delimiters.includes(code)) {
      if (state !== 0 /* DELIM */) {
        output.push(delimiter)
      }
      state = 0 /* DELIM */
    } else {
      output.push(code)
    }
  }
  return String.fromCharCode(...output)
}

export function hyphenate(source: string): string {
  return tokenize(source, [45, 95], 45)
}

/** Shared config references used by schema validators and plugin runtimes. */

const volatileWriters = new WeakMap<object, (value: unknown) => void>()

/** Recursively readonly data returned by a volatile config reference. */
export type VolatileSnapshot<T> = T extends object ? { readonly [K in keyof T]: VolatileSnapshot<T[K]> } : T

/** A stable reference; keep the reference, or capture its value for one operation only. */
export interface Volatile<T> {
  /** @returns the current immutable snapshot, including undefined for an absent value. */
  get(): VolatileSnapshot<T>
}

function snapshot(value: unknown, ancestors = new Set<object>()): unknown {
  if (typeof value === 'function') throw new TypeError('volatile config cannot contain functions')
  if (value === null || typeof value !== 'object') return value
  if (ancestors.has(value)) throw new TypeError('volatile config cannot contain cycles')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return Object.freeze(value.map(item => snapshot(item, ancestors)))
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new TypeError('volatile config objects must be plain objects or arrays')
    }
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, ancestors)])))
  } finally {
    ancestors.delete(value)
  }
}

/**
 * Create a detached reference containing an immutable copy of the supplied data.
 * @param value - validated config data; class instances and functions are unsupported.
 * @returns a reference whose value is updated only by its owning runtime.
 */
export function createVolatile<T>(value: T): Volatile<T> {
  let current = snapshot(value)
  const ref = Object.freeze({
    get: () => current,
  }) as Volatile<T>
  volatileWriters.set(ref, (next: unknown) => { current = next })
  return ref
}

/**
 * Identify references created by this runtime's volatile protocol.
 * @param value - a parsed config value.
 * @returns whether the value is a kernel-created volatile reference.
 */
export function isVolatile(value: unknown): value is Volatile<unknown> {
  return typeof value === 'object' && value !== null && volatileWriters.has(value)
}

/**
 * Collect config references without descending into their snapshots or opaque objects.
 * @internal
 * @param value - parsed config; cyclic ordinary fields are visited once per path.
 * @returns references and their object-key paths, including an empty path for a root reference.
 */
export function volatileEntries(value: unknown): { path: string[]; ref: Volatile<unknown> }[] {
  const ancestors = new Set<object>()
  function visit(value: unknown, path: string[]): { path: string[]; ref: Volatile<unknown> }[] {
    if (isVolatile(value)) return [{ path, ref: value }]
    if (!value || typeof value !== 'object' || ancestors.has(value)) return []
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return []
    ancestors.add(value)
    try {
      return Object.entries(value).flatMap(([key, child]) => visit(child, [...path, key]))
    } finally {
      ancestors.delete(value)
    }
  }
  return visit(value, [])
}

/**
 * Commit an already validated immutable snapshot from another reference.
 * @internal
 * @param target - the owning plugin's stable reference.
 * @param source - a newly parsed candidate reference.
 */
export function updateVolatile(target: Volatile<unknown>, source: Volatile<unknown>): void {
  const writer = typeof target === 'object' && target !== null ? volatileWriters.get(target) : undefined
  if (!writer || !isVolatile(source)) {
    throw new TypeError('expected volatile config reference')
  }
  writer(source.get())
}

type GlobalConstructorNames = keyof {
  [K in keyof typeof globalThis as typeof globalThis[K] extends abstract new (...args: any) => any ? K : never]: K
}

/** Create a predicate for a global constructor name. */
function is<K extends GlobalConstructorNames>(type: K): (value: any) => value is InstanceType<typeof globalThis[K]>
/** Test whether a value matches a global constructor name. */
function is<K extends GlobalConstructorNames>(type: K, value: any): value is InstanceType<typeof globalThis[K]>
/** Test values using `instanceof` with a `toStringTag` fallback. */
function is<K extends GlobalConstructorNames>(type: K, value?: any): any {
  if (arguments.length === 1) return (value: any) => is(type, value)
  return type in globalThis && value instanceof (globalThis[type] as any)
    || Object.prototype.toString.call(value).slice(8, -1) === type
}

function isArrayBufferLike(value: any): value is ArrayBufferLike {
  return is('ArrayBuffer', value) || is('SharedArrayBuffer', value)
}

export function deepEqual(a: any, b: any, strict?: boolean): boolean {
  const ancestors = new Set<object>()
  function compare(a: any, b: any): boolean {
    if (a === b) return true
    if (isVolatile(a) || isVolatile(b)) return isVolatile(a) && isVolatile(b)
    if (!strict && isNullable(a) && isNullable(b)) return true
    if (typeof a !== typeof b || typeof a !== 'object' || !a || !b) return false
    if (ancestors.has(a)) return false

    function check<T>(test: (x: any) => x is T, then: (a: T, b: T) => boolean) {
      return test(a) ? test(b) ? then(a, b) : false : test(b) ? false : undefined
    }

    ancestors.add(a)
    try {
      return check(Array.isArray, (a, b) => {
        if (a.length !== b.length) return false
        for (let index = 0; index < a.length; index++) {
          if (!compare(a[index], b[index])) return false
        }
        return true
      })
        ?? check(is('Date'), (a, b) => a.valueOf() === b.valueOf())
        ?? check(is('URL'), (a, b) => a.href === b.href)
        ?? check(is('RegExp'), (a, b) => a.source === b.source && a.flags === b.flags)
        ?? check(isArrayBufferLike, (a, b) => {
          if (a.byteLength !== b.byteLength) return false
          const viewA = new Uint8Array(a)
          const viewB = new Uint8Array(b)
          for (let i = 0; i < viewA.length; i++) {
            if (viewA[i] !== viewB[i]) return false
          }
          return true
        })
        ?? ((!strict || [a, b].every(value => Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null))
          && (!strict || Object.keys(a).length === Object.keys(b).length)
          && Object.keys(strict ? a : { ...a, ...b }).every(key => (!strict || Object.hasOwn(b, key)) && compare(a[key], b[key])))
    } finally {
      ancestors.delete(a)
    }
  }
  return compare(a, b)
}
