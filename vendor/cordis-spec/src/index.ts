import { composeError, Context, CordisError, Fiber, Inject } from 'cordis'
import type { StandardSchemaV1 } from './standard-schema.ts'
import { deepEqual, Dict, isNullable, noop } from './cosmokit.ts'
import { formatLocation, interpolate, isJsExpr, isRawValue, JsExpr, SourceLocation, swap } from './expression.ts'
import { callHost, isObject, SpecRuntime } from './runtime.ts'

export * from './expression.ts'
export { getImporter, setImporter, unwrapExports } from './import.ts'
export type { Importer } from './import.ts'

declare module 'cordis' {
  interface Context {
    [Spec.key]?: Spec
    [Spec.hostKey]?: SpecHost
  }
}

export interface SpecConfig {
  id?: string
  name: string
  config?: any
  disabled?: boolean | JsExpr | null
  intercept?: Dict | null
  inject?: Inject | JsExpr | null
  isolate?: Dict<true | string> | null
}

/** The capabilities that a container provides to the specs within its context through `ctx[Spec.hostKey]`. */
export interface SpecHost {
  /** Host context whose `logger` reports errors and whose optional `std.fs` resolves relative `name` values. */
  ctx: Context
  /** Resolve and load a component module for this tree; falls back to `importModule` when omitted. */
  import?(name: string, baseUrl?: string, getStack?: () => string[]): Promise<unknown>
  /** Locate a value (or an offset inside a JS expression) of the declaration of `spec` in its source. */
  locate?(spec: Spec, path: PropertyKey[], offset?: number): SourceLocation | undefined
  /** Report a lifecycle step of the inner fiber of `spec`. */
  report?(type: 'apply' | 'reload' | 'unload', fiber: Fiber, spec: Spec): void
  /**
   * Persist a change written back by the component of `spec`:
   * - `{ config }` for a self-update;
   * - `{ disabled: true }` for a self-disposal.
   */
  commit?(spec: Spec, patch: Partial<SpecConfig>): void
  /** Register `spec`, called on its construction. */
  attach?(spec: Spec): void
  /** Notify that `spec` is unloading, where `task` settles once it has unloaded. */
  detach?(spec: Spec, task: Promise<void>): void
  /** Wait until every declaration of the host has settled. */
  settle?(): Promise<void>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !isJsExpr(value) && !isRawValue(value)
}

export function validateSpecConfig(value: unknown): StandardSchemaV1.Issue[] {
  if (!isObject(value)) return [{ message: 'spec must be an object', path: [] }]
  const issues: StandardSchemaV1.Issue[] = []
  const check = (key: string, expected: string, valid: (val: any) => boolean, required = false) => {
    const field = value[key]
    if (field === undefined || field === null) {
      if (required) issues.push({ message: `${key} is required`, path: [key] })
    } else if (!valid(field)) {
      issues.push({ message: `${key} must be ${expected}`, path: [key] })
    }
  }
  check('id', 'a non-empty string', val => typeof val === 'string' && !!val)
  check('name', 'a string', val => typeof val === 'string', true)
  check('disabled', 'a boolean', val => typeof val === 'boolean' || isJsExpr(val))
  check('intercept', 'an object', isObject)
  check('inject', 'an array or an object', val => Array.isArray(val) || isObject(val))
  if (Array.isArray(value.inject)) {
    for (let index = 0; index < value.inject.length; index++) {
      if (typeof value.inject[index] === 'string') continue
      issues.push({ message: `inject.${index} must be a string`, path: ['inject', index] })
    }
  }
  check('isolate', 'an object', isPlainObject)
  if (isPlainObject(value.isolate)) {
    for (const [name, label] of Object.entries(value.isolate)) {
      if (label === true || typeof label === 'string') continue
      issues.push({ message: `isolate.${name} must be true or a string`, path: ['isolate', name] })
    }
  }
  return issues
}

function hasSameKeys(a: Dict, b: Dict) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key))
}

function quote(value: string) {
  return /^\w*$/.test(value) ? value : JSON.stringify(value)
}

/** The symbol of a service in a global realm, shared by every declaration with the same label. */
function accessGlobal(key: string, label: string) {
  return Symbol.for(`cordis.isolate.${quote(key)}@${quote(label)}`)
}

/**
 * Whether `table` resolves `name` through `boundary`, that is, `boundary` is
 * in the prototype chain of `table` and no table between them maps `name`.
 */
function within(table: Dict<symbol> | null, boundary: Dict<symbol>, name: string) {
  while (table) {
    if (table === boundary) return true
    if (Object.hasOwn(table, name)) return false
    table = Object.getPrototypeOf(table)
  }
  return false
}

/**
 * Realizes the declaration of a component within the lifecycle of its spec fiber,
 * and exposes `update()` and `settle()` for reconciling and awaiting it.
 */
export class Spec {
  static readonly key: unique symbol = Symbol.for('cordis.spec')
  static readonly hostKey: unique symbol = Symbol.for('cordis.spec.host')

  static Config: StandardSchemaV1<SpecConfig> = {
    '~standard': {
      version: 1,
      vendor: 'cordis',
      validate(value) {
        const issues = validateSpecConfig(value)
        return issues.length ? { issues } : { value: value as SpecConfig }
      },
    },
  }

  /** The host of this spec, read from `ctx[Spec.hostKey]` on construction. */
  public readonly host: SpecHost

  /**
   * The context of this declaration, which is the isolation boundary: it owns
   * the isolate map of the declaration, and its `fiber` is the spec fiber.
   */
  public ctx: Context
  private _baseUrl?: string
  /** The local realm: the symbol of each service isolated with `true`. */
  private _realm: Dict<symbol> = Object.create(null)
  /** The resolved `inject`. */
  private _inject?: Dict
  private _runtime?: SpecRuntime
  /** The fiber that declares the services of `inject`, present whenever `_inject` is non-empty. */
  private _outerFiber?: Fiber
  private _innerFiber?: Fiber
  private _failure?: { error: unknown }
  private _locate?: (path: PropertyKey[], offset?: number) => SourceLocation | undefined

  constructor(ctx: Context, public config: SpecConfig) {
    const host = ctx[Spec.hostKey]
    if (!host) throw new TypeError('spec host is not available on the context')
    this.host = host
    this._baseUrl = (host.ctx.get('std:fs') as { baseUrl?: { href?: string } } | undefined)?.baseUrl?.href
    if (host.locate) {
      this._locate = (path, offset) => host.locate!(this, path, offset)
    }

    ctx[Spec.key] = this
    this.ctx = ctx.extend({ [Context.isolate]: Object.create(ctx[Context.isolate]) })
    callHost(host, host.attach, this)

    ctx.effect(() => () => {
      if (ctx[Spec.key] === this) delete ctx[Spec.key]
      this._failure = undefined
      this._stop()
      const task = this._innerFiber?.then(noop, noop) ?? Promise.resolve()
      callHost(host, host.detach, this, task)
      return task
    }, 'spec')

    ctx.on('internal/update', (next: SpecConfig) => {
      this._update(next)
    })

    this._updateIsolate()
    this._update(config)
  }

  /** The outer dependency fiber of this declaration, when `inject` is non-empty. */
  get outerFiber(): Fiber | undefined {
    return this._outerFiber
  }

  /** The live inner component fiber of this declaration, or `undefined` while unloaded. */
  get innerFiber(): Fiber | undefined {
    return this._innerFiber?.uid !== null ? this._innerFiber : undefined
  }

  /** The resolved service injection map of this declaration. */
  get resolvedInject(): Readonly<Dict> {
    return this._inject ?? Object.create(null)
  }

  /** Update the declaration through the spec fiber. */
  update(options: SpecConfig, noCommit = false): Promise<void> {
    if (this.ctx[Spec.key] !== this) {
      return Promise.reject(new CordisError('INACTIVE_EFFECT'))
    }
    return this.ctx.fiber.update(options, noCommit)
  }

  private _getStack = (): string[] => {
    const location = this._locate?.([])
    const label = this.config.id ?? this.config.name
    const frames = location ? [`    at ${label} (${formatLocation(location)})`] : []
    return [...frames, ...this.ctx.fiber.options.getStack?.() ?? []]
  }

  private _update(next: SpecConfig) {
    const prev = this.config
    this.config = next
    this._failure = undefined

    if (!deepEqual(next.isolate, prev.isolate)) this._updateIsolate()

    if (next.disabled === true) {
      this._stop()
      this._inject = undefined
      return
    }

    if (!this._inject || !deepEqual(next.inject, prev.inject)) {
      if (!this._resolveInject(next.inject)) {
        this._stop()
        if (this._inject) this._start()
        return
      }
      if (this._outerFiber) this._outerFiber.inject = this._inject!
    }

    this._runtime?.update(next)
  }

  private _resolveInject(inject: SpecConfig['inject']) {
    const prev = this._inject
    try {
      const value = composeError(
        () => interpolate(this.ctx, inject, ['inject'], this._locate, this._getStack),
        this._getStack,
      )
      if (!isNullable(value) && typeof value !== 'object') {
        throw new TypeError('inject must evaluate to an array or an object')
      }
      this._inject = Inject.resolve(value)
    } catch (error) {
      this.host.ctx.logger.error(error)
      this._failure = { error }
      this._inject = undefined
    }
    return !!prev && !!this._inject && hasSameKeys(prev, this._inject)
  }

  private _start() {
    if (!Object.keys(this._inject!).length) {
      new SpecRuntime(this.ctx)
      return
    }
    this._outerFiber = this.ctx.registry.use({
      name: 'spec:inner',
      inject: this._inject,
      apply: (ctx: Context) => {
        const runtime = new SpecRuntime(ctx)
        return () => runtime.dispose()
      },
    }, undefined, { getStack: this._getStack }).ctx.fiber
  }

  private _stop() {
    this._runtime?.dispose()
    const fiber = this._outerFiber
    this._outerFiber = undefined
    fiber?.dispose()
  }

  private _updateIsolate() {
    const ctx = this.ctx
    const parent = this.ctx.fiber.ctx

    const newMap: Dict<symbol> = Object.create(parent[Context.isolate])
    for (const [name, label] of Object.entries(this.config.isolate ?? {})) {
      newMap[name] = label === true
        ? this._realm[name] ??= Symbol(`${name}#${this.config.id ?? this.config.name}`)
        : accessGlobal(name, label)
    }

    const diff: Dict<[symbol, symbol, boolean]> = Object.create(null)
    const oldMap = ctx[Context.isolate]
    const names = new Set<string>()
    for (const name in oldMap) names.add(name)
    for (const name in newMap) names.add(name)
    for (const name of names) {
      if (newMap[name] === oldMap[name]) continue
      for (const symbol of [oldMap[name], newMap[name]]) {
        const impl = symbol && ctx.reflect.store[symbol]
        if (!impl) continue
        if (!impl.ctx.fiber) {
          this.host.ctx.logger.warn(new Error(`expected service ${name} to be implemented`))
          continue
        }
        const inside = within(impl.ctx[Context.isolate], oldMap, name)
        diff[name] = [oldMap[name], newMap[name], inside]
        if (!inside) break
      }
    }

    Object.setPrototypeOf(ctx[Context.isolate], parent[Context.isolate])
    swap(ctx[Context.isolate], newMap)

    for (const [symbol1, symbol2, inside] of Object.values(diff)) {
      const impl = ctx.reflect.store[symbol1]
      if (inside && impl && !ctx.reflect.store[symbol2]) {
        ctx.reflect.store[symbol2] = impl
        delete ctx.reflect.store[symbol1]
        impl.isolate = symbol2
      }
    }

    for (const side of [0, 1] as const) {
      let notifier = ctx
      for (const [name, symbols] of Object.entries(diff)) {
        if (symbols[side]) notifier = notifier.isolate(name, symbols[side])
      }
      notifier.reflect.notify(Object.keys(diff), (ctx, name) => {
        const [, , inside] = diff[name]
        const symbol = diff[name][side]
        return !!symbol && ctx[Context.isolate][name] === symbol && within(ctx[Context.isolate], oldMap, name) !== inside
      })
    }
  }

  /** The pending work of this declaration, or `undefined` when it is idle. */
  get inertia(): Promise<unknown> | undefined {
    return this.ctx.fiber.inertia
      ?? this._outerFiber?.inertia
      ?? (this._innerFiber?.uid === null ? this._innerFiber.then(noop, noop) : undefined)
      ?? this._runtime?.['_pending']()
  }

  /** Wait until all pending work of this spec and its inner fiber have settled. */
  async settle(): Promise<void> {
    for (let task = this.inertia; task; task = this.inertia) await task
    await this.ctx.fiber
    if (this._failure) throw this._failure.error
    await this._outerFiber
    const failure = this._runtime?.['_failure']
    if (failure) throw failure.error
    await this._innerFiber
  }
}

export default {
  name: 'spec',
  Config: Spec.Config,
  apply(ctx: Context, config: SpecConfig) {
    ctx[Spec.hostKey] ??= { ctx }
    new Spec(ctx, config)
  },
}
