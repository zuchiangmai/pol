import { valueMap } from './cosmokit.ts'

export interface JsExpr {
  __jsExpr: string
}

export interface RawValue<T = any> {
  __rawValue: T
}

// pol patch (Configuration never executes code, README.md):
// `{ __jsExpr }` is treated as plain data, never an executable expression.
export function isJsExpr(_value: any): _value is JsExpr {
  return false
}

export function isRawValue(value: any): value is RawValue {
  return value instanceof Object && '__rawValue' in value
}

/** 1-based, with columns in UTF-16 code units. */
export interface SourceLocation {
  filename: string
  line: number
  column: number
}

/** Where an expression is written, and the frames of the declaration that contains it. */
export interface ExprTrace {
  label: string
  locate: (offset: number) => SourceLocation | undefined
  getStack: () => string[]
}

// pol patch (Configuration never executes code, README.md):
// There is no `new Function` or `eval` wrapper; `evaluate()` always throws.
export function evaluate(_ctx: object, _expr: string, _trace?: ExprTrace): never {
  throw new Error('pol does not evaluate expressions in config')
}

/** Evaluate the expressions in a value, skipping `RawValue` nodes. */
export function interpolate(
  ctx: object,
  value: any,
  path: PropertyKey[],
  getLocation?: (path: PropertyKey[], offset?: number) => SourceLocation | undefined,
  getStack?: () => string[],
): any {
  if (isRawValue(value)) {
    return value.__rawValue
  } else if (isJsExpr(value)) {
    const trace = getLocation ? {
      label: path.map(String).join('.'),
      locate: (offset: number) => getLocation(path, offset),
      getStack: getStack ?? (() => []),
    } : undefined
    return evaluate(ctx, value.__jsExpr, trace)
  } else if (!value || typeof value !== 'object') {
    return value
  } else if (Array.isArray(value)) {
    return value.map((item, index) => interpolate(ctx, item, [...path, index], getLocation, getStack))
  } else {
    return valueMap(value, (item, key) => interpolate(ctx, item, [...path, key], getLocation, getStack))
  }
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
