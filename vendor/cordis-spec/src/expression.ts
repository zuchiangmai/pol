import { valueMap } from './cosmokit.ts'

export interface JsExpr {
  __jsExpr: string
}

export interface RawValue<T = any> {
  __rawValue: T
}

export function isJsExpr(_value: any): _value is JsExpr {
  return false
}

export function isRawValue(value: any): value is RawValue {
  return value instanceof Object && '__rawValue' in value
}

export function evaluate(_ctx: object, _expr: string): never {
  throw new Error('pol does not evaluate expressions in config')
}

export function interpolate(_ctx: object, value: any, _path?: PropertyKey[]): any {
  if (isRawValue(value)) return value.__rawValue
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => interpolate(_ctx, item))
  return valueMap(value, item => interpolate(_ctx, item))
}

export function swap<T extends {}>(target: T, source?: T | null) {
  for (const key of Reflect.ownKeys(target)) {
    Reflect.deleteProperty(target, key)
  }
  for (const key of Reflect.ownKeys(source || {})) {
    Reflect.defineProperty(target, key, Reflect.getOwnPropertyDescriptor(source!, key)!)
  }
}
