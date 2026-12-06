import { Awaitable, defineProperty, Dict, isNullable } from './cosmokit.ts'
import { Context } from './context.ts'
import { Component } from './registry.ts'
import { buildStack, composeError, DisposableList, formatError, getTraceable, isConstructor, isObject, symbols } from './utils.ts'
import { Impl } from './reflect.ts'
import { StandardSchemaV1 } from './standard-schema.ts'

declare module './context.ts' {
  export interface Context extends Pick<Fiber, 'effect'> {
    fiber: Fiber
  }
}

const kValidationError = Symbol.for('ValidationError')

export class ValidationError extends TypeError {
  name = 'ValidationError'

  constructor(public issues: readonly StandardSchemaV1.Issue[]) {
    super(`invalid config:\n` + issues.map(issue => {
      if (issue.path?.length) {
        return `  - ${issue.message} (at ${ValidationError.formatPath(issue.path)})`
      } else {
        return `  - ${issue.message}`
      }
    }).join('\n'))
  }

  static is(error: unknown): error is ValidationError {
    return !!error?.[kValidationError]
  }

  static normalizePath(path: StandardSchemaV1.Issue['path'] = []) {
    return path.map(segment => typeof segment === 'object' ? segment.key : segment)
  }

  static formatPath(path: StandardSchemaV1.Issue['path']) {
    return ValidationError.normalizePath(path).map(String).join('.')
  }
}

Object.defineProperty(ValidationError.prototype, kValidationError, {
  value: true,
})

export function resolveConfig(runtime: Component.Runtime, config: any) {
  if (!runtime.Config) return config
  // TODO: async validation
  const result = runtime.Config['~standard'].validate(config)
  if ('then' in result) {
    throw new TypeError('Async config validation is not supported')
  }
  if (result.issues) {
    throw new ValidationError(result.issues)
  } else {
    return result.value
  }
}

interface AsyncDisposable<T extends Awaitable<void> = Awaitable<void>> extends PromiseLike<() => T> {
  (): T
}

export type Disposable<T = any> = () => T

export type Effect<T = any> =
  | SyncEffect<T>
  | AsyncEffect<T>

type SyncEffect<T = any> =
  | Disposable<T>
  | Iterable<Disposable<T>, void, void>

type AsyncEffect<T = any> =
  | Promise<Disposable<T>>
  | AsyncIterable<Disposable<T>, void, void>

export interface EffectMeta {
  label: string
  children: EffectMeta[]
}

interface EffectRunner<T> {
  epoch: T
  execute: () => any
  collect: (dispose: Disposable) => void
  getStack: () => string[]
}

export const enum FiberState {
  PENDING,
  LOADING,
  ACTIVE,
  FAILED,
  DISPOSED,
  UNLOADING,
  UPDATING,
}

interface Update extends PromiseWithResolvers<void> {
  config: any
  commit: Fiber.Options['commit']
}

function createUpdate(config: any, commit: Fiber.Options['commit']): Update {
  const update = { ...Promise.withResolvers<void>(), config, commit }
  // a caller that drops the result cannot turn it into an unhandled rejection,
  // while `await update()` still observes it
  update.promise.catch(() => {})
  return update
}

export class CordisError extends Error {
  constructor(public code: CordisError.Code, message?: string) {
    super(message ?? CordisError.Code[code])
  }
}

export namespace CordisError {
  export type Code = keyof typeof Code

  export const Code = {
    INACTIVE_EFFECT: 'cannot create effect on inactive context',
    UPDATE_SUPERSEDED: 'update superseded before it was applied',
  } as const
}

const INACTIVE = '__INACTIVE__'

/** Notify plugin teardown without allowing one observer to break ownership cleanup. */
function emitPluginDisposed(context: Context, fiber: Fiber) {
  const args: any[] = ['internal/plugin', fiber]
  let callbacks: Function[]
  try {
    callbacks = context.events.dispatch('emit', args)
  } catch (error) {
    context.logger.error(error)
    return
  }
  for (const callback of callbacks) {
    try {
      const returned = callback(...args)
      if (isObject(returned)) Promise.resolve(returned).catch(error => context.logger.error(error))
    } catch (error) {
      context.logger.error(error)
    }
  }
}

export namespace Fiber {
  export interface Options {
    getStack?: (this: void) => string[]
    config?: (this: Fiber, config: any, resolve: (config: any) => any) => any
    commit?: (this: Fiber, config: any) => void
    dispose?: (this: Fiber) => void
  }
}

export class Fiber<T = unknown> implements PromiseLike<T | undefined> {
  public uid: number | null
  public readonly ctx: Context
  public state = FiberState.PENDING
  public readonly dispose: () => Promise<void>
  public committed: Readonly<Dict<Impl>> | undefined
  public readonly provisions = new Set<Impl>()
  public inertia: Promise<void> | undefined

  private readonly _hooks: Dict<DisposableList<Function>> = Object.create(null)
  private readonly _disposables = new DisposableList<Disposable>()

  // Same as `this.ctx`, but with a more specific type.
  protected context: Context

  private _failure: { error: unknown } | undefined
  private _instance: T | undefined
  private _revision = 0
  private _configRevision = 0
  private _effectiveConfig: unknown
  private _runner: EffectRunner<string>
  private _store: Dict<Impl> = Object.create(null)
  private _release: (() => void) | undefined
  private _remove: (() => void) | undefined
  private _pendingUpdates: Update[] = []

  constructor(
    public parent: Context,
    public config: any,
    public inject: Dict<any>,
    public runtime: Component.Runtime | null,
    public readonly options: Fiber.Options = {},
  ) {
    const getStack = options.getStack ?? (() => [])
    const collect = (dispose: Disposable) => {
      this._disposables.push(dispose)
    }

    if (runtime) {
      this.uid = parent.registry.counter
      this.ctx = this.context = parent.extend({ fiber: this })

      this._runner = {
        epoch: INACTIVE,
        getStack,
        execute: function (this: Fiber) {
          const { callback } = this.runtime!
          const resolved = this._resolveUpdate()
          const config = resolved ? resolved.config : this._resolve(this.config)
          this._effectiveConfig = config
          this._instance = undefined
          if (isConstructor(callback)) {
            // eslint-disable-next-line new-cap
            const instance = this._instance = new callback(this.ctx, config)
            for (const hook of instance?.[symbols.initHooks] ?? []) {
              hook()
            }
            return instance?.[symbols.init]?.()
          } else {
            return callback(this.ctx, config)
          }
        },
        collect,
      }

      this.dispose = parent.fiber.effect(() => {
        this._remove = runtime.fibers.push(this)
        return async () => {
          this.uid = null
          this._failure = undefined
          // a later update is rejected by `update()`, so the stack stays empty
          for (const update of this._pendingUpdates.splice(0)) {
            update.reject(new CordisError('UPDATE_SUPERSEDED'))
          }
          emitPluginDisposed(this.context, this)
          const runtime = this.runtime!
          this._remove!()
          if (!runtime.fibers.length) {
            this.ctx.registry['_unregister'](runtime)
          }
          this._setEpoch(INACTIVE)
          // A PENDING fiber can already own effects registered by an
          // internal/plugin observer. Its epoch is still INACTIVE, so
          // _setEpoch() has no transition to drive; explicitly unload that
          // pre-activation work before reporting disposal complete.
          if (!this.inertia && this._disposables.length) {
            this._updateState(() => {
              this.inertia = this._unload()
              return FiberState.UNLOADING
            })
          }
          this._callback(this.options.dispose)
          // `_reload`, `_updateActive` and `_unload` log their own work errors
          // instead of rejecting `inertia`.
          while (this.inertia) {
            await this.inertia
          }
          // `_setEpoch()` above returns early for a fiber that was not ACTIVE,
          // so the cached state is not refreshed. Re-derive it now that
          // `uid` is null; the empty callback falls through to `_getState()`.
          this._updateState(() => {})
        }
      }, 'ctx.use()')

      try {
        // Publish only after the parent owns a fully assigned disposer. A
        // synchronous observer may dispose either this fiber or its parent.
        this.context.emit('internal/plugin', this)
      } catch (error) {
        void Promise.resolve(this.dispose()).catch(reason => this.ctx.logger.error(reason))
        throw error
      }

      if (this.uid !== null && parent.fiber.state !== FiberState.UNLOADING) {
        for (const name of Object.keys(this.inject)) {
          this._checkImpl(name)
        }
        try {
          this._refresh()
        } catch (error) {
          this.ctx.logger.error(formatError(error, this._runner.getStack))
          this._failure = { error }
        }
      }
    } else {
      this.uid = 0
      this.ctx = this.context = parent
      this.state = FiberState.ACTIVE
      this.committed = Object.create(null)
      this._runner = {
        epoch: '0',
        getStack,
        execute: () => {},
        collect,
      }
      this.dispose = async () => {
        this.restart()
        await this
      }
    }
  }

  /**
   * Stop disposing `dispose` with this fiber, so that the caller becomes
   * responsible for calling it.
   * @returns whether `dispose` was registered on this fiber
   */
  leak(dispose: Disposable) {
    return this.ctx.fiber._disposables.delete(dispose)
  }

  get name() {
    let fiber: Fiber = this
    do {
      if (fiber.runtime?.name) return fiber.runtime.name
      fiber = fiber.parent.fiber
    } while (fiber !== fiber.parent.fiber)
    return 'root'
  }

  assertActive() {
    if (this.uid !== null) return
    throw new CordisError('INACTIVE_EFFECT')
  }

  /** Raw input retained for the next activation, without evaluating expressions or validating it. */
  get rawConfig(): unknown {
    return this.ctx.fiber.config
  }

  /** Retain raw input without changing the running config or triggering an update. */
  set rawConfig(config: unknown) {
    this.ctx.fiber.config = config
    this.ctx.fiber._configRevision++
  }

  /**
   * The object passed to plugin activation or the latest successful update that retained the instance.
   * Candidate resolution does not publish it; volatile updates retain its references.
   * Undefined before activation and readable after unload; callers requiring a live instance check `state`.
   */
  get effectiveConfig(): unknown {
    return this.ctx.fiber._effectiveConfig
  }

  /**
   * Evaluate and validate a candidate using this fiber's `options.config`, `internal/config` hooks, and runtime schema.
   * Does not publish the result, replace raw input, or commit running volatile references.
   */
  resolveConfig(config: unknown): unknown {
    return this.ctx.fiber._resolve(config)
  }

  private _resolve(config: any) {
    const resolve = (config: any) => this.context.waterfall('internal/config', this, () => config)
    return this.options.config ? this.options.config.call(this, config, resolve) : resolve(config)
  }

  /**
   * Resolve the pending updates from the latest one. The first update that
   * resolves is applied and supersedes the earlier ones; an update that fails
   * to resolve is rejected. The result is that of applying the pending updates
   * one by one in the order they were submitted.
   * @returns the resolved config of the applied update, if any
   */
  private _resolveUpdate(): { config: any } | undefined {
    let update: Update | undefined
    while ((update = this._pendingUpdates.pop())) {
      let config: any
      try {
        config = this._resolve(update.config)
      } catch (error) {
        update.reject(error)
        continue
      }
      this._applyUpdate(update)
      for (const earlier of this._pendingUpdates.splice(0)) {
        earlier.reject(new CordisError('UPDATE_SUPERSEDED'))
      }
      return { config }
    }
  }

  /**
   * Apply a resolved update: store its config, commit it and fulfill it. A
   * failed commit is only logged, since this runs inside a state transition.
   */
  private _applyUpdate(update: Update) {
    this.config = update.config
    this._configRevision++
    this._callback(update.commit, update.config)
    update.resolve()
  }

  /** Call a callback of the options whose failure is only logged. */
  private _callback<A extends any[]>(callback: ((this: Fiber, ...args: A) => void) | undefined, ...args: A) {
    try {
      const result: unknown = callback?.apply(this, args)
      if (isObject(result)) Promise.resolve(result).catch((error) => this.ctx.logger.error(error))
    } catch (error) {
      this.ctx.logger.error(error)
    }
  }

  private _execute<T>(runner: EffectRunner<T>) {
    const oldEpoch = runner.epoch
    return composeError((info) => {
      const safeCollect = (dispose: void | Disposable) => {
        if (typeof dispose === 'function') {
          runner.collect(dispose)
        } else if (!isNullable(dispose)) {
          throw new TypeError('Invalid effect')
        }
      }
      const effect: Effect = runner.execute.call(this)
      if (typeof effect === 'function') {
        return runner.collect(effect)
      } else if (isNullable(effect)) {
        // return
      } else if (!isObject(effect)) {
        throw new TypeError('Invalid effect')
      } else if ('then' in effect) {
        return effect.then(safeCollect)
      } else if (Symbol.iterator in effect) {
        info.error = new Error()
        const iter = effect[Symbol.iterator]()
        while (true) {
          const result = iter.next()
          safeCollect(result.value)
          if (result.done) return
        }
      } else if (Symbol.asyncIterator in effect) {
        const iter = effect[Symbol.asyncIterator]()
        return (async () => {
          // force async stack trace
          await Promise.resolve()
          info.error = new Error()
          let done = false
          try {
            while (runner.epoch === oldEpoch) {
              const result = await iter.next()
              done = !!result.done
              safeCollect(result.value)
              if (done) return
            }
          } finally {
            // close the iterator so that its finally blocks run
            if (!done) await iter.return?.()
          }
        })()
      } else {
        throw new TypeError('Invalid effect')
      }
    }, runner.getStack)
  }

  effect<T>(execute: () => Disposable<T>, label?: string): Disposable<T>
  effect(execute: () => SyncEffect, label?: string): Disposable<Awaitable<void>>
  effect(execute: () => AsyncEffect, label?: string): AsyncDisposable<Promise<void>>
  effect(execute: () => Effect, label?: string): AsyncDisposable<Awaitable<void>>
  effect(execute: () => Effect, label = 'anonymous'): any {
    this.assertActive()
    if (this.state === FiberState.UNLOADING) {
      throw new CordisError('INACTIVE_EFFECT')
    }

    const disposables: Disposable[] = []
    const dispose = () => {
      let task!: void | Promise<void>
      for (const dispose of disposables.splice(0).reverse()) {
        if (task) {
          task = task.then(dispose)
        } else {
          const result = dispose()
          if (isObject(result) && 'then' in result) {
            task = result as any
          }
        }
      }
      return task
    }

    const meta: EffectMeta = { label, children: [] }
    const runner: EffectRunner<boolean> = {
      execute,
      epoch: true,
      collect: (dispose) => {
        disposables.push(dispose)
        this._disposables.delete(dispose)
        if (dispose[symbols.effect]) {
          meta.children.push(dispose[symbols.effect])
        }
      },
      getStack: buildStack(),
    }

    // The teardown starts on the first call. Every later call returns the
    // same teardown, so that each caller can wait for it to settle. The effect
    // stays in the fiber's disposables until the teardown settles, so that an
    // unloading fiber also waits for a teardown started before or during setup.
    let task: void | Promise<void>
    let executing = true
    let setupBarrier: PromiseWithResolvers<void> | undefined
    let remove = () => {}
    let teardown: void | Promise<void>

    const run = () => {
      try {
        const result = dispose()
        if (result) return Promise.resolve(result).finally(remove)
        remove()
      } catch (reason) {
        remove()
        throw reason
      }
    }

    const settle = () => {
      if (!runner.epoch) return teardown
      runner.epoch = false
      if (executing) {
        setupBarrier ??= Promise.withResolvers<void>()
        return teardown = setupBarrier.promise.then(run, run)
      }
      return teardown = task ? task.then(run, run) : run()
    }

    const wrapper = defineProperty(() => settle(), symbols.effect, meta) as AsyncDisposable
    remove = this._disposables.push(wrapper)

    try {
      task = this._execute(runner)
    } catch (reason) {
      executing = false
      if (!runner.epoch) {
        setupBarrier?.reject(reason)
      } else {
        runner.epoch = false
        teardown = run()
        if (teardown) teardown.catch((error) => this.ctx.logger.error(error))
      }
      throw reason
    }
    executing = false
    if (setupBarrier) {
      if (task) {
        task.then(setupBarrier.resolve, setupBarrier.reject)
      } else {
        setupBarrier.resolve()
      }
    }

    // If an async setup fails before disposal starts, roll back the collected
    // disposers as the teardown of the effect.
    task?.catch(() => {
      if (runner.epoch) return settle()
    }).catch((error) => this.ctx.logger.error(error))

    wrapper.then = (onFulfilled, onRejected) => {
      return Promise.resolve(task)
        .then(() => settle)
        .then(onFulfilled, onRejected)
    }
    return wrapper
  }

  getEffects() {
    return [...this._disposables]
      .map<EffectMeta>(dispose => dispose[symbols.effect])
      .filter(Boolean)
  }

  /** Whether a fiber in the given state provides its services. */
  private static _isAvailable(state: FiberState) {
    return state === FiberState.ACTIVE || state === FiberState.UPDATING
  }

  private _getState() {
    if (this.uid === null) return FiberState.DISPOSED
    if (this._failure) return FiberState.FAILED
    if (this._runner.epoch !== INACTIVE) return FiberState.ACTIVE
    return FiberState.PENDING
  }

  private _updateState(callback: () => void | FiberState) {
    const oldState = this.state
    this.state = callback() ?? this._getState()
    if (oldState === this.state) return
    // FIXME internal/fiber-info
    // a listener cannot interrupt the transition that published the state
    try {
      this.context.emit('internal/status', this, oldState)
    } catch (error) {
      this.ctx.logger.error(error)
    }

    // only notify changes of availability
    if (Fiber._isAvailable(oldState) === Fiber._isAvailable(this.state)) return
    for (const impl of this.provisions) {
      if (this.ctx.reflect.store[impl.isolate] !== impl) continue
      this.ctx.isolate(impl.name, impl.isolate).reflect.notify([impl.name])
    }
  }

  private _checkImpl(name: string) {
    const impl = this.ctx.reflect._getImpl(name, true)
    if (!impl) return delete this._store[name]
    try {
      if (impl.check && !impl.check.call(getTraceable(this.ctx, impl.value))) {
        return delete this._store[name]
      }
    } catch (error) {
      impl.ctx.logger.error(error)
      return delete this._store[name]
    }
    this._store[name] = impl
  }

  private _replace(runtime: Component.Runtime, inject: Dict<any>) {
    if (runtime !== this.runtime) {
      this._remove!()
      this._remove = runtime.fibers.push(this)
      this.runtime = runtime
    }
    this.inject = inject
    this.context.emit('internal/replace', this)
    this._store = Object.create(null)
    for (const name of Object.keys(this.inject)) {
      this._checkImpl(name)
    }
    this._failure = undefined
    this._revision++
    this._refresh()
  }

  private _refresh() {
    if (this.uid === null) return
    let epoch = `${this._revision}`
    for (const name of Object.keys(this.inject)) {
      const impl = this._store[name]
      if (!impl) {
        epoch = INACTIVE
        break
      }
      epoch += ':' + impl.uid
    }
    this._setEpoch(epoch)
  }

  private _setEpoch(epoch: string) {
    const oldEpoch = this._runner.epoch
    if (epoch === oldEpoch) return
    // a failed fiber only recovers through update() or _replace(), which clear the failure
    if (this._failure) return
    this._runner.epoch = epoch
    if (this.inertia) return
    this._updateState(() => {
      if (epoch !== INACTIVE && oldEpoch === INACTIVE) {
        this.inertia = this._reload()
        return FiberState.LOADING
      } else {
        this.inertia = this._unload()
        return FiberState.UNLOADING
      }
    })
  }

  private async _reload() {
    this.committed = { ...this._store }
    for (const impl of Object.values(this.committed)) {
      if (impl.ctx.fiber === this) continue
      impl.dependents.add(this)
    }
    const oldEpoch = this._runner.epoch
    try {
      await Promise.resolve()
      if (this._runner.epoch === oldEpoch) {
        await this._execute(this._runner)
      }
    } catch (reason) {
      this.ctx.logger.error(formatError(reason, this._runner.getStack))
      // A superseded load still needs cleanup, but cannot fail the new target.
      if (this._runner.epoch === oldEpoch) {
        this._failure = { error: reason }
        this._runner.epoch = INACTIVE
      }
    }
    this._continue(oldEpoch)
  }

  /**
   * Called when a load or an update of the execution of `epoch` ends. The
   * execution is unloaded if it is no longer the target, and otherwise takes
   * the pending updates, if any.
   */
  private _continue(epoch: string) {
    if (this._runner.epoch !== epoch) {
      this._updateState(() => {
        this.inertia = this._unload()
        return FiberState.UNLOADING
      })
      return
    }
    if (this._pendingUpdates.length) {
      this._updateActive()
    } else {
      this._updateState(() => {
        this.inertia = undefined
      })
    }
  }

  /**
   * Update the loaded execution with the pending updates. An update is
   * resolved before the fiber enters UPDATING; if none resolves, the state is
   * left as is.
   */
  private _updateActive() {
    const epoch = this._runner.epoch
    const phase = Promise.withResolvers<void>()
    // set before resolving, so that a reentrant call is kept pending
    this.inertia = phase.promise
    const resolved = this._resolveUpdate()
    if (!resolved) {
      this._continue(epoch)
      phase.resolve()
      return
    }
    const { config } = resolved
    const configRevision = this._configRevision
    const committed = this.committed
    let restarted = false
    this._updateState(() => FiberState.UPDATING)
    let task: Promise<void>
    try {
      // the default tail restarts the execution, which is then unloaded after the chain
      task = Promise.resolve(this.context.waterfall(this, 'internal/update', config, () => {
        restarted = true
        return this._bump()
      }))
    } catch (error) {
      task = Promise.reject(error)
    }
    task.then(() => {
      if (!restarted && this.uid !== null && this._configRevision === configRevision
        && this._runner.epoch === epoch && this.committed === committed) {
        this._effectiveConfig = config
      }
      this._continue(epoch)
    }, (reason) => {
      this.ctx.logger.error(formatError(reason, this._runner.getStack))
      // a failure after the execution is superseded cannot fail the new target
      if (this._runner.epoch === epoch) {
        this._failure = { error: reason }
        this._runner.epoch = INACTIVE
      }
      this._continue(epoch)
    }).catch((error) => {
      // keep `inertia` from rejecting
      this.ctx.logger.error(error)
    }).finally(phase.resolve)
  }

  private async _unload() {
    this._instance = undefined
    // Dependents are notified when this fiber leaves ACTIVE, but may still
    // access its services during their own teardown, so the effects of this
    // fiber are only disposed after every dependent has unloaded.
    while ([...this.provisions].some(impl => impl.dependents.size)) {
      await new Promise<void>((resolve) => this._release = resolve)
    }
    this._release = undefined
    // Disposers are started in the reverse order of registration and run
    // concurrently; the order does not make one teardown wait for another.
    // Effects that depend on one another use an effect iterator or a service.
    await Promise.all(this._disposables.clear().reverse().map(async (dispose) => {
      try {
        await composeError(async (info) => {
          await Promise.resolve()
          info.error = new Error()
          await dispose()
        }, this._runner.getStack)
      } catch (reason) {
        this.ctx.logger.error(formatError(reason, this._runner.getStack))
      }
    }))
    // release the providers waiting for this fiber to unload
    for (const impl of Object.values(this.committed ?? {})) {
      if (!impl.dependents.delete(this) || impl.dependents.size) continue
      impl.release?.()
      impl.ctx.fiber._release?.()
    }
    this.committed = undefined
    if (this._runner.epoch !== INACTIVE) {
      // the pending updates are taken by the next load
      this._updateState(() => {
        this.inertia = this._reload()
        return FiberState.LOADING
      })
      return
    }
    // settle on the stable state first, then update the inactive execution
    this._updateState(() => {
      this.inertia = undefined
    })
    if (this._pendingUpdates.length) this._updateInactive()
  }

  /** @deprecated Use `await fiber` or `fiber.then()` instead. */
  async await(): Promise<T | undefined> {
    while (this.inertia) {
      await this.inertia
    }
    if (this._failure) throw this._failure.error
    if (this.state === FiberState.ACTIVE) return this._instance
  }

  /**
   * Wait until the fiber is in a *settled* state, i.e. `ACTIVE`, `PENDING`, `FAILED` or `DISPOSED`. The promise is
   * - rejected with the failure, if the fiber is `FAILED`;
   * - resolved with the instance of the current execution, if the fiber is `ACTIVE` and its component is a class;
   * - resolved with `undefined` otherwise.
   */
  then<R1 = T | undefined, R2 = never>(
    onFulfilled?: ((value: T | undefined) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: any) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.await().then(onFulfilled, onRejected)
  }

  private _bump() {
    this._revision++
    this._refresh()
  }

  restart() {
    const fiber = this.ctx.fiber
    fiber.assertActive()
    fiber._bump()
  }

  /**
   * Update an execution that is not loaded and has no work in flight with the
   * pending updates. A fiber that failed is loaded again once an update is
   * applied.
   */
  private _updateInactive() {
    // set while resolving, so that a reentrant call is kept pending and a
    // change of the target does not start a load before the update is applied
    this.inertia = Promise.resolve()
    if (this._resolveUpdate() && this._failure) {
      this._failure = undefined
      this._bump()
    }
    const target = this._runner.epoch !== INACTIVE
    this._updateState(() => {
      this.inertia = target ? this._reload() : undefined
      if (target) return FiberState.LOADING
    })
    if (target) return
    if (this._pendingUpdates.length) this._updateInactive()
  }

  update(config: any, noCommit = false): Promise<void> {
    const fiber = this.ctx.fiber
    const update = createUpdate(config, noCommit ? undefined : fiber.options.commit)
    if (fiber.uid === null) {
      update.reject(new CordisError('INACTIVE_EFFECT'))
      return update.promise
    }
    // kept pending during a phase, and taken when the phase ends
    fiber._pendingUpdates.push(update)
    if (fiber.inertia) return update.promise
    if (fiber.state === FiberState.ACTIVE) {
      fiber._updateActive()
    } else {
      fiber._updateInactive()
    }
    return update.promise
  }
}
