import { Component, composeError, Context, CordisError, Fiber, FiberState } from 'cordis'
import { deepEqual, Dict, isNullable, noop, updateVolatile, volatileEntries, type Volatile } from './cosmokit.ts'
import { equalExceptVolatile } from './diff.ts'
import { interpolate, swap } from './expression.ts'
import { importModule, unwrapExports } from './import.ts'
import { Spec, SpecConfig, SpecHost } from './index.ts'

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return !!value && (typeof value === 'object' || typeof value === 'function') && typeof (value as PromiseLike<unknown>).then === 'function'
}

/** Call a method of `host`, logging a thrown error or a rejection without waiting for it. */
export function callHost<A extends any[]>(host: SpecHost, method: ((this: SpecHost, ...args: A) => unknown) | undefined, ...args: A) {
  try {
    const result = method?.apply(host, args)
    if (isThenable(result)) Promise.resolve(result).catch(error => host.ctx.logger.error(error))
  } catch (error) {
    host.ctx.logger.error(error)
  }
}

function isLeaving(fiber: Fiber) {
  return fiber.uid === null || fiber.state === FiberState.UNLOADING
}

const kDetached: unique symbol = Symbol('cordis.spec.detached')

declare module 'cordis' {
  interface Fiber {
    [kDetached]?: true
  }
}

/**
 * Realizes `disabled`, `intercept`, `name` and `config` of a declaration in
 * its evaluation context. It registers itself as `spec._runtime`, and reads the
 * latest declaration from `spec.config` on construction.
 */
export class SpecRuntime {
  public spec: Spec
  public config: SpecConfig

  private _disabled?: boolean
  private _intercept?: Dict
  private _importTask?: PromiseWithResolvers<void>
  private _failure?: { error: unknown }

  constructor(public ctx: Context) {
    this.spec = ctx[Spec.key]!
    this.config = this.spec.config
    this.spec['_runtime'] = this
    this.update(this.config)
  }

  update(next: SpecConfig) {
    const prev = this.config
    this.config = next
    this._failure = undefined

    if (!deepEqual(next.disabled, prev.disabled) || this._disabled === undefined) {
      this._resolveDisabled(next.disabled)
    }
    if (this._disabled !== false) {
      this._intercept = undefined
      this._stop()
      return
    }
    if (!deepEqual(next.intercept, prev.intercept) || !this._intercept) {
      this._resolveIntercept(next.intercept)
    }
    if (!this._intercept) {
      this._stop()
      return
    }

    const fiber = this._getFiber()
    if (next.name !== prev.name || !(this._importTask || fiber)) {
      this._stop()
      this._import(next.name)
      return
    }
    if (this._importTask) return

    if (deepEqual(next.config, prev.config, true)) return
    const target = fiber!.ctx.fiber
    const sameEnvelope = deepEqual(next.disabled, prev.disabled)
      && deepEqual(next.intercept, prev.intercept)
      && deepEqual(next.inject, prev.inject)
      && deepEqual(next.isolate, prev.isolate)
    if (sameEnvelope && target.state === FiberState.ACTIVE
      && equalExceptVolatile(prev.config, next.config, target.runtime?.Config)) {
      target.rawConfig = next.config
      if (this._commitVolatile(target, next.config)) return
    }
    this._report('reload', fiber!)
    fiber!.update(next.config, true).catch((error) => {
      if (!(error instanceof CordisError && error.code === 'UPDATE_SUPERSEDED')) {
        this.spec.host.ctx.logger.error(error)
      }
    })
  }

  private _commitVolatile(fiber: Fiber, raw: unknown): boolean {
    const refs = volatileEntries(fiber.effectiveConfig)
    if (!refs.length) return true
    let candidate: unknown
    try {
      candidate = fiber.resolveConfig(raw)
    } catch (error) {
      this.spec.host.ctx.logger.warn('volatile config update failed for %s', this.spec.config.id ?? this.spec.config.name)
      this.spec.host.ctx.logger.warn(error)
      return true
    }
    if (!deepEqual(fiber.effectiveConfig, candidate, true)) {
      return false
    }
    const paths = refs.flatMap(({ path, ref }) => {
      const source = path.reduce<unknown>((value, key) => Reflect.get(value as object, key), candidate) as Volatile<unknown>
      if (deepEqual(ref.get(), source.get(), true)) return []
      updateVolatile(ref, source)
      return [path]
    })
    if (!paths.length) return true
    const self: Context = Object.create(fiber.ctx)
    self[Context.filter] = (owner: Context) => owner.fiber === fiber
    try {
      fiber.ctx.emit(self, 'loader/volatile-update', paths)
    } catch (error) {
      this.spec.host.ctx.logger.warn(error)
    }
    return true
  }

  dispose() {
    const spec = this.spec
    if (spec['_runtime'] === this) {
      this._stop()
      spec['_runtime'] = undefined
    }
    const fiber = spec['_innerFiber']
    if (!fiber || fiber.uid !== null || fiber.parent.fiber !== this.ctx.fiber) return
    return fiber.then(noop, noop)
  }

  private _getFiber() {
    const fiber = this.spec['_innerFiber']
    if (fiber?.uid !== null) return fiber
  }

  private _report(type: 'apply' | 'reload' | 'unload', fiber: Fiber) {
    callHost(this.spec.host, this.spec.host.report, type, fiber, this.spec)
  }

  private _commit(patch: Partial<SpecConfig>) {
    this.config = { ...this.config, ...patch }
    const spec = this.spec
    const fiber = spec.ctx.fiber
    if (isLeaving(fiber)) return
    spec.config = { ...spec.config, ...patch }
    const raw = fiber.config
    const next = isObject(raw) ? { ...raw, ...patch } : spec.config
    fiber.config = next
    callHost(spec.host, spec.host.commit, spec, patch)
    return fiber.options.commit?.call(fiber, next)
  }

  private _pending() {
    return this._importTask?.promise ?? this._getFiber()?.inertia
  }

  private _fail(error: unknown) {
    this.spec.host.ctx.logger.error(error)
    this._failure = { error }
  }

  private _resolveDisabled(disabled: SpecConfig['disabled']) {
    const spec = this.spec
    try {
      this._disabled = !!composeError(
        () => interpolate(this.ctx, disabled),
        spec['_getStack'],
      )
    } catch (error) {
      this._fail(error)
      this._disabled = undefined
    }
  }

  private _resolveIntercept(intercept: SpecConfig['intercept']) {
    const spec = this.spec
    try {
      const value = composeError(
        () => interpolate(this.ctx, intercept),
        spec['_getStack'],
      )
      const target = this._intercept ?? Object.create(this.ctx[Context.intercept])
      Object.setPrototypeOf(target, this.ctx[Context.intercept])
      if (!isNullable(value) && !isObject(value)) {
        throw new TypeError('intercept must evaluate to an object')
      }
      swap(target, value)
      this._intercept = target
    } catch (error) {
      this._fail(error)
      this._intercept = undefined
    }
  }

  private _stop() {
    this._importTask?.resolve()
    this._importTask = undefined
    const fiber = this._getFiber()
    if (!fiber) return
    fiber[kDetached] = true
    fiber.dispose()
  }

  private _import(name: string) {
    const spec = this.spec
    const task = Promise.withResolvers<void>()
    this._importTask = task
    const cancelled = () => this._importTask !== task || isLeaving(spec.ctx.fiber) || isLeaving(this.ctx.fiber)
    const loadModule = spec.host.import
      ? () => spec.host.import!(name, spec['_baseUrl'], spec['_getStack'])
      : () => importModule(name, spec['_baseUrl'], spec['_getStack'])
    ;(async () => {
      try {
        const [exports] = await Promise.all([
          loadModule(),
          spec['_innerFiber']?.then(noop, noop),
        ])
        if (cancelled()) return
        this._start(unwrapExports(exports))
      } catch (error) {
        if (cancelled()) return
        this._fail(error)
      } finally {
        if (this._importTask === task) this._importTask = undefined
        task.resolve()
      }
    })()
  }

  private _start(component: Component) {
    const self = this
    const spec = this.spec
    const evalCtx = this.ctx
    const innerCtx = evalCtx.extend({ [Context.intercept]: this._intercept })
    const fiber = spec['_innerFiber'] = innerCtx.registry.use(component, this.config.config, {
      getStack: spec['_getStack'],
      config(config, resolve) {
        return resolve(interpolate(evalCtx, config))
      },
      commit(config) {
        if (spec['_innerFiber'] !== this || this.uid === null || isLeaving(this.parent.fiber)) return
        const schema = this.runtime?.Config
        const simplified = typeof schema?.['simplify'] === 'function' ? schema['simplify'].call(schema, config) : config
        return self._commit({ config: simplified })
      },
      dispose() {
        self._report('unload', this)

        this.then(noop, noop).then(() => {
          if (spec['_innerFiber'] === this) spec['_innerFiber'] = undefined
        })

        if (this[kDetached]) return
        if (isLeaving(this.parent.fiber)) return

        self._disabled = true
        self._intercept = undefined
        return self._commit({ disabled: true })
      },
    })
    this._report('apply', fiber)
  }
}
