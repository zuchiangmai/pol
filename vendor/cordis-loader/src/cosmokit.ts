// The parts of cosmokit 1.8.1 that the Cordis loader uses, taken from its
// published lib/index.mjs and lib/index.d.ts unchanged except for TypeScript types.
// cosmokit is MIT, Copyright (c) 2021-present Shigma; see LICENSE.cosmokit.
// pol change V1 (README.md): the loader imports these from here, not from the cosmokit package.

export type Dict<T = any, K extends string | symbol = string> = {
  [key in K]: T
}

export type Awaitable<T> = [T] extends [Promise<unknown>] ? T : T | Promise<T>

export function isNullable(value: any): value is null | undefined | void {
  return value === null || value === void 0
}

export function isNonNullable<T>(value: T): value is NonNullable<T> {
  return !isNullable(value)
}

export function defineProperty<T, K extends keyof T>(object: T, key: K, value: T[K]): T
export function defineProperty<T, K extends keyof any>(object: T, key: K, value: any): T
export function defineProperty(object: any, key: keyof any, value: any) {
  return Object.defineProperty(object, key, { writable: true, value, enumerable: false })
}

export function valueMap<U, T, K extends string>(object: Dict<T, K>, transform: (value: T, key: K) => U): Dict<U, K> {
  return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, transform(value as T, key as K)])) as Dict<U, K>
}

function is(type: string): (value: any) => boolean
function is(type: string, value: any): boolean
function is(type: string, value?: any): any {
  if (arguments.length === 1) return (value2: any) => is(type, value2)
  return (type in globalThis && value instanceof globalThis[type]) || Object.prototype.toString.call(value).slice(8, -1) === type
}

function isArrayBufferLike(value: any): value is ArrayBufferLike {
  return is('ArrayBuffer', value) || is('SharedArrayBuffer', value)
}

export function deepEqual(a: any, b: any, strict?: boolean): boolean {
  if (a === b) return true
  if (!strict && isNullable(a) && isNullable(b)) return true
  if (typeof a !== typeof b) return false
  if (typeof a !== 'object') return false
  if (!a || !b) return false
  function check(test: (value: any) => boolean, then: (a: any, b: any) => boolean) {
    return test(a) ? (test(b) ? then(a, b) : false) : test(b) ? false : void 0
  }
  return (
    check(Array.isArray, (a2, b2) => a2.length === b2.length && a2.every((item: any, index: number) => deepEqual(item, b2[index]))) ??
    check(is('Date'), (a2, b2) => a2.valueOf() === b2.valueOf()) ??
    check(is('RegExp'), (a2, b2) => a2.source === b2.source && a2.flags === b2.flags) ??
    check(isArrayBufferLike, (a2, b2) => {
      if (a2.byteLength !== b2.byteLength) return false
      const viewA = new Uint8Array(a2)
      const viewB = new Uint8Array(b2)
      for (let i = 0; i < viewA.length; i++) {
        if (viewA[i] !== viewB[i]) return false
      }
      return true
    }) ??
    Object.keys({ ...a, ...b }).every((key) => deepEqual(a[key], b[key], strict))
  )
}
