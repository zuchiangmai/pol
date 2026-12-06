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

// Volatile config reference protocol and volatile-aware deepEqual, adapted from
// deepseek-ai/deepseek-harness (dsh-v0.2.3-alpha.4, packages/cosmokit/src/volatile.ts & types.ts).
// pol patch (Volatile configuration, README.md).

const kVolatileWrite = Symbol.for('cosmokit.volatile.write')

export type VolatileSnapshot<T> = T extends object ? { readonly [K in keyof T]: VolatileSnapshot<T[K]> } : T

export interface Volatile<T> {
  get(): VolatileSnapshot<T>
}

interface WritableVolatile extends Volatile<unknown> {
  [kVolatileWrite](value: unknown): void
}

function isPlainRecord(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function snapshot(value: unknown, ancestors = new Set<object>()): unknown {
  if (typeof value === 'function') throw new TypeError('volatile config cannot contain functions')
  if (value === null || typeof value !== 'object') return value
  if (ancestors.has(value)) throw new TypeError('volatile config cannot contain cycles')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return Object.freeze(value.map(item => snapshot(item, ancestors)))
    if (!isPlainRecord(value)) throw new TypeError('volatile config objects must be plain objects or arrays')
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([k, v]) => [k, snapshot(v, ancestors)])))
  } finally {
    ancestors.delete(value)
  }
}

export function createVolatile<T>(value: T): Volatile<T> {
  let current = snapshot(value)
  return Object.freeze({
    get: () => current,
    [kVolatileWrite]: (next: unknown) => { current = next },
  }) as Volatile<T>
}

export function isVolatile(value: unknown): value is Volatile<unknown> {
  return typeof value === 'object' && value !== null && kVolatileWrite in value
}

export function volatileEntries(value: unknown): { path: string[]; ref: Volatile<unknown> }[] {
  const ancestors = new Set<object>()
  const visit = (cur: unknown, path: string[]): { path: string[]; ref: Volatile<unknown> }[] => {
    if (isVolatile(cur)) return [{ path, ref: cur }]
    if (!cur || typeof cur !== 'object' || ancestors.has(cur)) return []
    if (!Array.isArray(cur) && !isPlainRecord(cur)) return []
    ancestors.add(cur)
    try {
      return Object.entries(cur).flatMap(([k, child]) => visit(child, [...path, k]))
    } finally {
      ancestors.delete(cur)
    }
  }
  return visit(value, [])
}

export function updateVolatile(target: Volatile<unknown>, source: Volatile<unknown>): void {
  ;(target as WritableVolatile)[kVolatileWrite](source.get())
}

const tagOf = (v: unknown) => Object.prototype.toString.call(v).slice(8, -1)
const isDate = (v: unknown): v is Date => v instanceof Date || tagOf(v) === 'Date'
const isRegExp = (v: unknown): v is RegExp => v instanceof RegExp || tagOf(v) === 'RegExp'
const isUrl = (v: unknown): v is URL => v instanceof URL || tagOf(v) === 'URL'
const isBuf = (v: unknown): v is ArrayBufferLike => {
  const t = tagOf(v)
  return t === 'ArrayBuffer' || t === 'SharedArrayBuffer'
}

export function deepEqual(a: any, b: any, strict?: boolean): boolean {
  return _eq(a, b, strict, new Set(), new Set())
}

function _eq(a: any, b: any, strict: boolean | undefined, seenA: Set<object>, seenB: Set<object>): boolean {
  if (a === b) return true
  if (!strict && isNullable(a) && isNullable(b)) return true
  if (typeof a !== typeof b || typeof a !== 'object' || !a || !b) return false
  if (seenA.has(a) || seenB.has(b)) return false
  const pair = <U>(test: (v: unknown) => v is U, cmp: (x: U, y: U) => boolean) =>
    test(a) ? (test(b) ? cmp(a, b) : false) : test(b) ? false : undefined
  seenA.add(a)
  seenB.add(b)
  try {
    return (
      pair(isVolatile, () => true) ??
      pair(Array.isArray, (x, y) => {
        if (x.length !== y.length) return false
        for (let i = 0; i < x.length; i++) if (!_eq(x[i], y[i], strict, seenA, seenB)) return false
        return true
      }) ??
      pair(isDate, (x, y) => x.valueOf() === y.valueOf()) ??
      pair(isRegExp, (x, y) => x.source === y.source && x.flags === y.flags) ??
      pair(isUrl, (x, y) => x.href === y.href) ??
      pair(isBuf, (x, y) => {
        if (x.byteLength !== y.byteLength) return false
        const va = new Uint8Array(x), vb = new Uint8Array(y)
        for (let i = 0; i < va.length; i++) if (va[i] !== vb[i]) return false
        return true
      }) ??
      (isPlainRecord(a) && isPlainRecord(b) && Object.keys({ ...a, ...b }).every(k => _eq(a[k], b[k], strict, seenA, seenB)))
    )
  } finally {
    seenA.delete(a)
    seenB.delete(b)
  }
}
