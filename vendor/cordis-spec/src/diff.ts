import type { Component } from 'cordis'
import { deepEqual } from './cosmokit.ts'
import { isRawValue } from './expression.ts'

interface ConfigNodeMeta {
  readonly kind: 'volatile' | 'object'
  readonly hasVolatile: boolean
  readonly fields?: Readonly<Record<string, ConfigNodeMeta>>
  readonly defaultValue?: Readonly<Record<string, unknown>>
}

interface SchemasteryNode {
  readonly type?: string
  readonly meta?: { readonly volatile?: boolean, readonly default?: unknown }
  readonly dict?: Readonly<Record<string, SchemasteryNode>>
}

type Node = ConfigNodeMeta | SchemasteryNode

const kConfigMeta = Symbol.for('pol.config.meta')

function getConfigMeta(schema: Component.Runtime['Config']): Node | undefined {
  if (!schema || (typeof schema !== 'object' && typeof schema !== 'function')) return undefined
  if (schema['~standard']?.vendor === 'schemastery') return schema as SchemasteryNode
  const meta = Reflect.get(schema, kConfigMeta) as ConfigNodeMeta | undefined
  return meta?.hasVolatile ? meta : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isRawValue(value)) return false
  if (typeof Object.getOwnPropertyDescriptor(value, '__jsExpr')?.value === 'string') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function equal(a: unknown, b: unknown, meta: Node | undefined, ancestors: Set<Node>): boolean {
  if (!meta || ancestors.has(meta)) return deepEqual(a, b, true)
  const local = 'kind' in meta
  if (local ? meta.kind === 'volatile' : meta.meta?.volatile) return true
  const fields = local ? meta.fields : meta.type === 'object' ? meta.dict : undefined
  if (!fields || (local && !meta.hasVolatile)) return deepEqual(a, b, true)
  const fallback = local ? meta.defaultValue : meta.meta?.default
  const left = a ?? fallback
  const right = b ?? fallback
  if (!isRecord(left) || !isRecord(right)) return deepEqual(left, right, true)
  ancestors.add(meta)
  try {
    return Object.keys({ ...left, ...right }).every((key) => {
      const child = Object.hasOwn(fields, key) ? fields[key] : undefined
      if (!child && Object.hasOwn(left, key) !== Object.hasOwn(right, key)) return false
      return equal(left[key], right[key], child, ancestors)
    })
  } finally {
    ancestors.delete(meta)
  }
}

/**
 * Compare two raw configs, treating schema-declared volatile fields at fixed object paths as equal
 * and absent objects as their schema default, without validating config or modifying inputs.
 */
export function equalExceptVolatile(previous: unknown, next: unknown, schema: Component.Runtime['Config']): boolean {
  return equal(previous, next, getConfigMeta(schema), new Set())
}
