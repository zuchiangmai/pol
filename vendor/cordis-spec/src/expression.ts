import { valueMap } from './cosmokit.ts'

export interface SourceLocation {
  filename: string
  line: number
  column: number
}

/** Where an expression is written, and the frames of the declaration that contains it. */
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

export function interpolate(_ctx: object, value: any, _path?: PropertyKey[], _locate?: (path: PropertyKey[], offset?: number) => SourceLocation | undefined, _getStack?: () => string[]): any {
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

export function formatLocation(location: SourceLocation) {
  return `${location.filename}:${location.line}:${location.column}`
}

export function formatIssue(message: string, location?: SourceLocation, path?: string) {
  const where = [path, location && formatLocation(location)].filter(Boolean).join(', ')
  return where ? `  - ${message} (at ${where})` : `  - ${message}`
}

export interface Issue {
  message: string
  path: PropertyKey[]
}

export type Locate = (path: PropertyKey[]) => SourceLocation | undefined

export function formatIssues(title: string, issues: readonly Issue[], locate?: Locate) {
  const lines = issues.map(({ message, path }) => {
    return formatIssue(message, locate?.(path), path.length ? path.map(String).join('.') : undefined)
  })
  return `${title}:\n${lines.join('\n')}`
}

export function relocate(error: Error, message: string, frames: string[]) {
  error.message = message
  error.stack = [`${error.name}: ${message}`, ...frames].join('\n')
}
