import { defineProperty, isNullable } from './cosmokit.js';
import { buildStack, composeError, DisposableList, formatError, getTraceable, isConstructor, isObject, SuppressedError, symbols } from './utils.js';
/** Lifecycle state of a `Fiber`. */
export var FiberState;
(function (FiberState) {
    /** Waiting for required services to become available. */
    FiberState[FiberState["PENDING"] = 0] = "PENDING";
    /** Executing the component callback or constructor and its initialization effect. */
    FiberState[FiberState["LOADING"] = 1] = "LOADING";
    /** Loaded and providing its services. */
    FiberState[FiberState["ACTIVE"] = 2] = "ACTIVE";
    /** Failed during configuration resolution or loading; recovers via `restart()`, `update()` or `registry.replace()`. */
    FiberState[FiberState["FAILED"] = 3] = "FAILED";
    /** Permanently disposed; cannot be restarted or updated. */
    FiberState[FiberState["DISPOSED"] = 4] = "DISPOSED";
    /** Waiting for dependent fibers to unload and running registered disposers. */
    FiberState[FiberState["UNLOADING"] = 5] = "UNLOADING";
})(FiberState || (FiberState = {}));
/**
 * Error thrown when an operation is invalid for the fiber's current lifecycle state.
 * @experimental
 */
export class FiberError extends Error {
    code;
    /** @param message - optional message overriding `FiberError.Code[code]`. */
    constructor(
    /** Machine-readable error code. */
    code, message) {
        super(message ?? FiberError.Code[code]);
        this.code = code;
    }
}
/** @experimental */
(function (FiberError) {
    /** Machine-readable error codes and their default messages. */
    FiberError.Code = {
        NOT_RUNNING: 'cannot create effect on a fiber that is not running',
        DISPOSED: 'fiber has been disposed',
        INACTIVE_EFFECT: 'cannot create effect on inactive context while its fiber is not running',
    };
})(FiberError || (FiberError = {}));
export { FiberError as CordisError };
const INACTIVE = '__INACTIVE__';
function drain(disposables) {
    let hasError = false;
    let error;
    const record = (reason) => {
        if (hasError) {
            error = new SuppressedError(reason, error, 'An error was suppressed during disposal');
        }
        else {
            hasError = true;
            error = reason;
        }
    };
    const items = disposables.drain().reverse();
    const drainAsync = async (first, start) => {
        try {
            await first;
        }
        catch (reason) {
            record(reason);
        }
        for (let i = start; i < items.length; i++) {
            const dispose = items[i];
            try {
                await dispose();
            }
            catch (reason) {
                record(reason);
            }
        }
        if (hasError)
            throw error;
    };
    for (let i = 0; i < items.length; i++) {
        const dispose = items[i];
        try {
            const result = dispose();
            if (isObject(result) && 'then' in result) {
                return drainAsync(result, i + 1);
            }
        }
        catch (reason) {
            record(reason);
        }
    }
    if (hasError)
        throw error;
}
/**
 * Runtime instantiation of a component created by `ctx.use()`, managing its
 * dependency state, configuration, effects and lifecycle transitions.
 */
export class Fiber {
    parent;
    config;
    inject;
    runtime;
    options;
    /**
     * Unique identifier within the registry; `0` for the root fiber and `null` once disposed.
     * @experimental
     */
    uid;
    /** Context created for this fiber's component. */
    ctx;
    /** Dispose this fiber (or restart the root fiber) and resolve once teardown completes. */
    dispose;
    _state = FiberState.PENDING;
    _inertia;
    committed;
    provisions = new Set();
    _hooks = Object.create(null);
    _disposables = new DisposableList();
    _effects = new WeakMap();
    _failure;
    _instance;
    _revision = 0;
    _runner;
    _store = Object.create(null);
    _release;
    _remove;
    _configRevision = 0;
    _effectiveConfig;
    _draining = false;
    /** @experimental */
    constructor(parent, config, inject, runtime, options = {}) {
        this.parent = parent;
        this.config = config;
        this.inject = inject;
        this.runtime = runtime;
        this.options = options;
        const getStack = options.getStack ?? (() => []);
        if (runtime) {
            this.uid = parent.registry['counter'];
            this.ctx = parent.extend({ fiber: this });
            this._runner = {
                epoch: INACTIVE,
                getStack,
                execute: function () {
                    const { callback } = this.runtime;
                    const config = this.resolveConfig(this.config);
                    this._effectiveConfig = config;
                    this._instance = undefined;
                    if (isConstructor(callback)) {
                        // eslint-disable-next-line new-cap
                        const instance = this._instance = new callback(this.ctx, config);
                        for (const hook of instance?.[symbols.initHooks] ?? []) {
                            hook();
                        }
                        return instance?.[symbols.init]?.();
                    }
                    else {
                        return callback(this.ctx, config);
                    }
                },
            };
            this.dispose = parent.fiber.effect(() => {
                this._remove = runtime.fibers.push(this);
                return async () => {
                    this.uid = null;
                    this._failure = undefined;
                    this._callback(() => this.ctx.emit('internal/plugin', this));
                    const runtime = this.runtime;
                    this._remove();
                    if (!runtime.fibers.length)
                        this.ctx.registry['_unregister'](runtime);
                    this._callback(() => this.ctx.emit('internal/fiber', this));
                    this._setEpoch(INACTIVE);
                    if (!this._inertia) {
                        this._updateState(() => {
                            this._inertia = this._unload();
                            return FiberState.UNLOADING;
                        });
                    }
                    this._callback(this.options.dispose);
                    while (this._inertia)
                        await this._inertia;
                    this._updateState(() => { });
                };
            }, 'ctx.use()');
            try {
                this.ctx.emit('internal/plugin', this);
            }
            catch (error) {
                void this.dispose().catch(reason => this.ctx.logger.error(reason));
                throw error;
            }
            if (this.uid !== null)
                this._callback(() => this.ctx.emit('internal/fiber', this));
            if (this.uid !== null && parent.fiber.state !== FiberState.UNLOADING) {
                for (const name of Object.keys(this.inject))
                    this._checkImpl(name);
                this._refresh();
            }
        }
        else {
            this.uid = 0;
            this.ctx = parent;
            this._state = FiberState.ACTIVE;
            this.committed = Object.create(null);
            this._runner = {
                epoch: '0',
                getStack,
                execute: () => { },
            };
            this.dispose = () => this.restart();
        }
    }
    /** Current lifecycle state of this fiber. */
    get state() {
        return this._state;
    }
    /** Whether this fiber is in a running lifecycle state (`LOADING` or `ACTIVE`) and has not been disposed. */
    get isRunning() {
        return this.uid !== null && (this._state === FiberState.LOADING ||
            this._state === FiberState.ACTIVE);
    }
    /** Whether this fiber is in a lifecycle state that provides services (`ACTIVE`). */
    get isReady() {
        return this._state === FiberState.ACTIVE;
    }
    /**
     * Promise for the in-flight lifecycle phase (`LOADING` or `UNLOADING`), or `undefined` when settled.
     * @experimental
     */
    get inertia() {
        return this._inertia;
    }
    /**
     * Detach an effect disposer created by `effect()` from this fiber so that
     * the caller becomes responsible for calling it.
     * @experimental
     */
    leak(dispose) {
        this._effects.get(dispose)?.remove();
    }
    /** Display name inherited from the nearest named ancestor fiber, or `'root'`. */
    get name() {
        let fiber = this;
        do {
            if (fiber.runtime?.name)
                return fiber.runtime.name;
            fiber = fiber.parent.fiber;
        } while (fiber !== fiber.parent.fiber);
        return 'root';
    }
    /**
     * Throw a `FiberError` if this fiber is not running.
     * @experimental
     */
    assertRunning() {
        if (this.isRunning)
            return;
        throw new FiberError('NOT_RUNNING');
    }
    assertActive() {
        if (this.uid === null)
            throw new FiberError('INACTIVE_EFFECT');
    }
    /** Raw input retained for the next activation, without evaluating expressions or validating it. */
    get rawConfig() {
        return this.ctx.fiber.config;
    }
    /** Retain raw input without changing the running config or triggering an update. */
    set rawConfig(config) {
        this.ctx.fiber.config = config;
        this.ctx.fiber._configRevision++;
    }
    /**
     * The object passed to plugin activation or the latest successful update that retained the instance.
     * Candidate resolution does not publish it; volatile updates retain its references.
     * Undefined before activation and readable after unload; callers requiring a live instance check `state`.
     */
    get effectiveConfig() {
        return this.ctx.fiber._effectiveConfig;
    }
    /**
     * Evaluate and validate a candidate using this fiber's `internal/config` hooks and runtime schema.
     * Does not publish the result, replace raw input, or commit running volatile references.
     * Required injections must be available when a hook uses them.
     * @param config Raw candidate input.
     * @returns The candidate's resolved config, retaining the schema's result identity.
     * @throws {ValidationError} when the runtime schema rejects the candidate; hook errors propagate.
     */
    resolveConfig(config) {
        const fiber = this.ctx.fiber;
        const resolve = (value) => fiber.ctx.waterfall('internal/config', fiber, () => value);
        return fiber.options.config ? fiber.options.config.call(fiber, config, resolve) : resolve(config);
    }
    _callback(callback, ...args) {
        try {
            const result = callback?.apply(this, args);
            if (isObject(result))
                Promise.resolve(result).catch((error) => this.ctx.logger.error(error));
        }
        catch (error) {
            this.ctx.logger.error(error);
        }
    }
    _execute(runner, collect) {
        const oldEpoch = runner.epoch;
        return composeError((info) => {
            const safeCollect = (dispose) => {
                if (typeof dispose === 'function') {
                    collect(dispose);
                }
                else if (!isNullable(dispose)) {
                    throw new TypeError('Invalid effect');
                }
            };
            const effect = runner.execute.call(this);
            if (typeof effect === 'function') {
                return collect(effect);
            }
            else if (isNullable(effect)) {
                // return
            }
            else if (!isObject(effect)) {
                throw new TypeError('Invalid effect');
            }
            else if ('then' in effect) {
                return effect.then(safeCollect);
            }
            else if (Symbol.iterator in effect) {
                info.error = new Error();
                const iter = effect[Symbol.iterator]();
                while (true) {
                    const result = iter.next();
                    safeCollect(result.value);
                    if (result.done)
                        return;
                }
            }
            else if (Symbol.asyncIterator in effect) {
                const iter = effect[Symbol.asyncIterator]();
                return (async () => {
                    // force async stack trace
                    await Promise.resolve();
                    info.error = new Error();
                    let done = false;
                    try {
                        while (runner.epoch === oldEpoch) {
                            const result = await iter.next();
                            done = !!result.done;
                            safeCollect(result.value);
                            if (done)
                                return;
                        }
                    }
                    finally {
                        // close the iterator so that its finally blocks run
                        if (!done)
                            await iter.return?.();
                    }
                })();
            }
            else {
                throw new TypeError('Invalid effect');
            }
        }, runner.getStack);
    }
    _registerEffect(dispose, children, label) {
        const meta = { label: label ?? 'anonymous', children: [] };
        defineProperty(dispose, symbols.effect, meta);
        const node = { dispose, meta, label, children, remove: this._disposables.push(dispose) };
        this._effects.set(dispose, node);
        return node;
    }
    _collect(parent, dispose) {
        const node = this._effects.get(dispose);
        if (node) {
            if (node.settled)
                return;
            node.remove();
            node.remove = parent.children.push(node.dispose);
            parent.meta.children.push(node.meta);
        }
        else {
            parent.children.push(dispose);
        }
    }
    effect(execute, label) {
        this.assertActive();
        if (this._state === FiberState.UNLOADING)
            throw new FiberError('INACTIVE_EFFECT');
        const disposables = new DisposableList();
        const dispose = () => drain(disposables);
        const runner = {
            execute,
            epoch: true,
            getStack: buildStack(),
        };
        let task;
        let executing = true;
        let setup;
        // The teardown starts on the first call. Every later call returns the
        // same teardown, so that each caller can wait for it to settle. The effect
        // stays in its owner's disposables until the teardown settles, so that an
        // unloading fiber or outer effect also waits for a teardown started earlier.
        let teardown;
        const finalize = () => {
            node.settled = true;
            node.remove();
        };
        const run = () => {
            try {
                const result = dispose();
                if (result)
                    return Promise.resolve(result).finally(finalize);
                finalize();
            }
            catch (reason) {
                finalize();
                throw reason;
            }
        };
        const settle = () => {
            if (!runner.epoch)
                return teardown;
            runner.epoch = false;
            if (executing) {
                setup = Promise.withResolvers();
                return teardown = setup.promise.then(run, run);
            }
            return teardown = task ? task.then(run, run) : run();
        };
        const node = this._registerEffect(settle, disposables, label);
        try {
            task = this._execute(runner, dispose => this._collect(node, dispose));
        }
        catch (reason) {
            executing = false;
            this._effects.delete(settle);
            setup?.resolve();
            try {
                teardown = settle()?.catch(error => this.ctx.logger.error(error));
            }
            catch (error) {
                this.ctx.logger.error(error);
            }
            throw reason;
        }
        executing = false;
        setup?.resolve(task);
        task?.catch(() => {
            if (runner.epoch)
                return settle();
        }).catch((error) => this.ctx.logger.error(error));
        const finish = () => Promise.resolve(settle());
        const wrapper = (() => finish());
        wrapper.then = (onFulfilled, onRejected) => {
            return Promise.resolve(task)
                .then(() => finish)
                .then(onFulfilled, onRejected);
        };
        for (const handle of [wrapper, finish]) {
            defineProperty(handle, symbols.effect, node.meta);
            this._effects.set(handle, node);
        }
        return wrapper;
    }
    /**
     * Return the diagnostic `EffectMetadata` trees of all effects currently registered on this fiber.
     * @experimental
     */
    getEffects() {
        const collect = (disposables) => {
            const result = [];
            for (const dispose of disposables) {
                const node = this._effects.get(dispose);
                if (!node)
                    continue;
                result.push({
                    label: node.label,
                    children: collect(node.children),
                });
            }
            return result;
        };
        return collect(this._disposables);
    }
    _getState() {
        if (this.uid === null)
            return FiberState.DISPOSED;
        if (this._failure)
            return FiberState.FAILED;
        if (this._runner.epoch !== INACTIVE)
            return FiberState.ACTIVE;
        return FiberState.PENDING;
    }
    _updateState(callback) {
        const oldState = this._state;
        const wasReady = this.isReady;
        this._state = callback() ?? this._getState();
        if (oldState === this._state)
            return;
        // FIXME internal/fiber-info
        // a listener cannot interrupt the transition that published the state
        this._callback(() => this.ctx.emit('internal/status', this, oldState));
        if (wasReady === this.isReady)
            return;
        for (const impl of this.provisions) {
            if (this.ctx.reflect.store[impl.isolate] !== impl)
                continue;
            this.ctx.isolate(impl.name, impl.isolate).reflect.notify([impl.name]);
        }
    }
    _checkImpl(name) {
        const impl = this.ctx.reflect['_getImpl'](name, true);
        if (!impl)
            return delete this._store[name];
        try {
            if (impl.check && !impl.check.call(getTraceable(this.ctx, impl.value))) {
                return delete this._store[name];
            }
        }
        catch (error) {
            impl.ctx.logger.error(error);
            return delete this._store[name];
        }
        this._store[name] = impl;
    }
    _replace(runtime, inject) {
        if (runtime !== this.runtime) {
            this._remove();
            this._remove = runtime.fibers.push(this);
            this.runtime = runtime;
        }
        this.inject = inject;
        this._callback(() => this.ctx.emit('internal/replace', this));
        this._store = Object.create(null);
        for (const name of Object.keys(this.inject)) {
            this._checkImpl(name);
        }
        this._failure = undefined;
        this._revision++;
        this._refresh();
        if (!this._inertia)
            this._updateState(() => { });
    }
    _refresh() {
        if (this.uid === null)
            return;
        let epoch = `${this._revision}`;
        for (const name of Object.keys(this.inject)) {
            const impl = this._store[name];
            if (!impl) {
                epoch = INACTIVE;
                break;
            }
            epoch += ':' + impl.uid;
        }
        this._setEpoch(epoch);
    }
    _setEpoch(epoch) {
        const oldEpoch = this._runner.epoch;
        if (epoch === oldEpoch)
            return;
        // a failed fiber only recovers through restart(), update() or _replace(), which clear the failure
        if (this._failure)
            return;
        this._runner.epoch = epoch;
        if (this._inertia)
            return;
        this._updateState(() => {
            if (epoch !== INACTIVE && oldEpoch === INACTIVE) {
                this._inertia = this._reload();
                return FiberState.LOADING;
            }
            else {
                this._inertia = this._unload();
                return FiberState.UNLOADING;
            }
        });
    }
    async _reload() {
        this.committed = { ...this._store };
        for (const impl of Object.values(this.committed)) {
            if (impl.ctx.fiber === this)
                continue;
            impl.dependents.add(this);
        }
        const oldEpoch = this._runner.epoch;
        try {
            await Promise.resolve();
            if (this._runner.epoch === oldEpoch) {
                let node;
                await this._execute(this._runner, (dispose) => {
                    if (!node) {
                        const children = new DisposableList();
                        node = this._registerEffect(() => drain(children), children, 'apply');
                    }
                    this._collect(node, dispose);
                });
            }
        }
        catch (reason) {
            this.ctx.logger.error(formatError(reason, this._runner.getStack));
            // A superseded load still needs cleanup, but cannot fail the new target.
            if (this._runner.epoch === oldEpoch) {
                this._failure = { error: reason };
                this._runner.epoch = INACTIVE;
            }
        }
        this._updateState(() => {
            if (this._runner.epoch === oldEpoch) {
                this._inertia = undefined;
            }
            else {
                this._inertia = this._unload();
                return FiberState.UNLOADING;
            }
        });
    }
    async _unload() {
        this._instance = undefined;
        // Dependents are notified when this fiber leaves ACTIVE, but may still
        // access its services during their own teardown, so the effects of this
        // fiber are only disposed after every dependent has unloaded.
        while ([...this.provisions].some(impl => impl.dependents.size)) {
            await new Promise((resolve) => this._release = resolve);
        }
        this._release = undefined;
        this._draining = true;
        try {
            await Promise.all(this._disposables.drain().reverse().map(async (dispose) => {
                try {
                    await composeError(async (info) => {
                        await Promise.resolve();
                        info.error = new Error();
                        await dispose();
                    }, this._runner.getStack);
                }
                catch (reason) {
                    this.ctx.logger.error(formatError(reason, this._runner.getStack));
                }
            }));
        }
        finally {
            this._draining = false;
        }
        // release the providers waiting for this fiber to unload
        for (const impl of Object.values(this.committed ?? {})) {
            if (!impl.dependents.delete(this) || impl.dependents.size)
                continue;
            impl.release?.();
            impl.ctx.fiber._release?.();
        }
        this.committed = undefined;
        if (this._runner.epoch !== INACTIVE) {
            // the pending updates are taken by the next load
            this._updateState(() => {
                this._inertia = this._reload();
                return FiberState.LOADING;
            });
            return;
        }
        // settle on the stable state first, then update the inactive execution
        this._updateState(() => {
            this._inertia = undefined;
        });
    }
    async await() {
        while (this._inertia) {
            await this._inertia;
        }
        if (this._failure)
            throw this._failure.error;
        return this._result();
    }
    _result() {
        if (this._state === FiberState.ACTIVE)
            return this._instance;
    }
    restart() {
        const fiber = this.ctx.fiber;
        if (fiber.uid === null)
            throw new FiberError('DISPOSED');
        fiber._failure = undefined;
        fiber._revision++;
        fiber._refresh();
        if (!fiber._inertia)
            fiber._updateState(() => { });
        const task = fiber.await().then(() => { });
        task.catch(() => { });
        return task;
    }
    update(config, noCommit = false) {
        const fiber = this.ctx.fiber;
        if (fiber.uid === null)
            throw new FiberError('DISPOSED');
        const mode = fiber._state === FiberState.ACTIVE
            ? 'active'
            : fiber._state === FiberState.LOADING && fiber._hasUpdateHandlers()
                ? 'loading'
                : 'restart';
        const resolved = mode === 'restart' ? undefined : fiber.resolveConfig(config);
        const task = fiber._commitUpdate(config, noCommit, mode, resolved);
        task.catch(() => { });
        return task;
    }
    _hasUpdateHandlers() {
        return Boolean(this._hooks['internal/update']?.length);
    }
    async _commitUpdate(config, noCommit, mode, resolved) {
        const beforeRevision = this._configRevision;
        if (!noCommit)
            this.ctx.emit('internal/commit', this, config);
        if (this.uid === null)
            return;
        if (this._configRevision !== beforeRevision)
            return this.await().then(() => { });
        this.config = config;
        this._failure = undefined;
        const revision = ++this._configRevision;
        const epoch = this._runner.epoch;
        const committed = this.committed;
        if (!noCommit)
            this._callback(this.options.commit, config);
        if (this.uid === null)
            return;
        if (this._configRevision !== revision)
            return this.await().then(() => { });
        if (mode === 'restart')
            return this.restart();
        if (mode === 'loading') {
            const loading = this._inertia;
            if (loading)
                await loading;
            if (this.uid === null)
                return;
            if (this._configRevision !== revision)
                return this.await().then(() => { });
            if (this._failure)
                return this.restart();
            if (!this.isReady || this._runner.epoch !== epoch || this.committed !== committed) {
                return this.await().then(() => { });
            }
        }
        else if (!this.isReady || this._runner.epoch !== epoch || this.committed !== committed) {
            return this.await().then(() => { });
        }
        let restarted = false;
        const restart = () => {
            restarted = true;
            return this.restart();
        };
        const result = this.ctx.waterfall(this, 'internal/update', resolved, restart);
        if (result !== undefined)
            await result;
        if (!restarted && this.uid !== null && this.isReady && this._configRevision === revision
            && this._runner.epoch === epoch && this.committed === committed) {
            this._effectiveConfig = resolved;
        }
    }
}
export class ComponentFiber extends Fiber {
    update(config, noCommit = false) {
        try {
            return super.update(config, noCommit);
        }
        catch (error) {
            const task = Promise.reject(error);
            task.catch(() => { });
            return task;
        }
    }
    /**
     * Wait until the fiber is in a *settled* state, i.e. `ACTIVE`, `PENDING`, `FAILED` or `DISPOSED`. The promise is
     * - rejected with the failure, if the fiber is `FAILED`;
     * - resolved with the instance of the current execution, if the fiber is `ACTIVE` and its component is a class;
     * - resolved with `undefined` otherwise.
     */
    then(onFulfilled, onRejected) {
        return this.await().then(onFulfilled, onRejected);
    }
}
export class PluginFiber extends Fiber {
    _result() {
        return this;
    }
}
