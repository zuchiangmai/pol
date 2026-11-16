import { defineProperty, isNullable } from './cosmokit.js';
import { buildOuterStack, composeError, DisposableList, getTraceable, isConstructor, isObject, symbols } from './utils.js';
const kValidationError = Symbol.for('ValidationError');
export class ValidationError extends TypeError {
    issues;
    name = 'ValidationError';
    constructor(issues) {
        super(`invalid config:\n` + issues.map(issue => {
            if (issue.path?.length) {
                return `  - ${issue.message} (at ${ValidationError.formatPath(issue.path)})`;
            }
            else {
                return `  - ${issue.message}`;
            }
        }).join('\n'));
        this.issues = issues;
    }
    static is(error) {
        return !!error?.[kValidationError];
    }
    static normalizePath(path = []) {
        return path.map(segment => typeof segment === 'object' ? segment.key : segment);
    }
    static formatPath(path) {
        return ValidationError.normalizePath(path).map(String).join('.');
    }
}
Object.defineProperty(ValidationError.prototype, kValidationError, {
    value: true,
});
export function resolveConfig(runtime, config) {
    if (!runtime.Config)
        return config;
    // TODO: async validation
    const result = runtime.Config['~standard'].validate(config);
    if ('then' in result) {
        throw new TypeError('Async config validation is not supported');
    }
    if (result.issues) {
        throw new ValidationError(result.issues);
    }
    else {
        return result.value;
    }
}
export class CordisError extends Error {
    code;
    constructor(code, message) {
        super(message ?? CordisError.Code[code]);
        this.code = code;
    }
}
(function (CordisError) {
    CordisError.Code = {
        INACTIVE_EFFECT: 'cannot create effect on inactive context',
    };
})(CordisError || (CordisError = {}));
const INACTIVE = '__INACTIVE__';
export class Fiber {
    parent;
    config;
    inject;
    runtime;
    uid;
    ctx;
    state = 0 /* FiberState.PENDING */;
    dispose;
    committed;
    provisions = new Set();
    inertia;
    _hooks = Object.create(null);
    _disposables = new DisposableList();
    // Same as `this.ctx`, but with a more specific type.
    context;
    _error;
    _revision = 0;
    _runner;
    _store = Object.create(null);
    _release;
    _remove;
    constructor(parent, config, inject, runtime, getOuterStack) {
        this.parent = parent;
        this.config = config;
        this.inject = inject;
        this.runtime = runtime;
        const collect = (dispose) => {
            this._disposables.push(dispose);
        };
        if (runtime) {
            this.uid = parent.registry.counter;
            this.ctx = this.context = parent.extend({ fiber: this });
            this._runner = {
                epoch: INACTIVE,
                getOuterStack,
                execute: function () {
                    const { callback } = this.runtime;
                    const config = this._resolve(this.config);
                    if (isConstructor(callback)) {
                        // eslint-disable-next-line new-cap
                        const instance = new callback(this.ctx, config);
                        for (const hook of instance?.[symbols.initHooks] ?? []) {
                            hook();
                        }
                        return instance?.[symbols.init]?.();
                    }
                    else {
                        return callback(this.ctx, config);
                    }
                },
                collect,
            };
            this.context.emit('internal/plugin', this);
            for (const name of Object.keys(this.inject)) {
                this._checkImpl(name);
            }
            this.dispose = parent.fiber.effect(() => {
                this._remove = runtime.fibers.push(this);
                try {
                    this._refresh();
                }
                catch (error) {
                    this.ctx.logger.error(error);
                    this._error = error;
                }
                return async () => {
                    this.uid = null;
                    this.context.emit('internal/plugin', this);
                    const runtime = this.runtime;
                    this._remove();
                    if (!runtime.fibers.length) {
                        this.ctx.registry._unregister(runtime);
                    }
                    this._setEpoch(INACTIVE);
                    // `inertia` never rejects: `_reload` and `_unload` both log their
                    // own work errors. A rejection here would mean the logger itself
                    // failed, so let it propagate.
                    while (this.inertia) {
                        await this.inertia;
                    }
                    // `_setEpoch()` above returns early for a fiber that was not ACTIVE,
                    // so the cached state is not refreshed. Re-derive it now that
                    // `uid` is null; the empty callback falls through to `_getState()`.
                    this._updateState(() => { });
                };
            }, 'ctx.use()');
        }
        else {
            this.uid = 0;
            this.ctx = this.context = parent;
            this.state = 2 /* FiberState.ACTIVE */;
            this.committed = Object.create(null);
            this._runner = {
                epoch: '0',
                getOuterStack,
                execute: () => { },
                collect,
            };
            this.dispose = () => this.restart();
        }
    }
    get name() {
        let fiber = this;
        do {
            if (fiber.runtime?.name)
                return fiber.runtime.name;
            fiber = fiber.parent.fiber;
        } while (fiber !== fiber.parent.fiber);
        return 'root';
    }
    assertActive() {
        if (this.uid !== null)
            return;
        throw new CordisError('INACTIVE_EFFECT');
    }
    _resolve(config) {
        return this.context.waterfall('internal/config', this, () => config);
    }
    _execute(runner) {
        const oldEpoch = runner.epoch;
        return composeError((info) => {
            const safeCollect = (dispose) => {
                if (typeof dispose === 'function') {
                    runner.collect(dispose);
                }
                else if (!isNullable(dispose)) {
                    throw new TypeError('Invalid effect');
                }
            };
            const effect = runner.execute.call(this);
            if (typeof effect === 'function') {
                return runner.collect(effect);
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
        }, runner.getOuterStack);
    }
    effect(execute, label = 'anonymous') {
        this.assertActive();
        const disposables = [];
        const dispose = () => {
            let task;
            for (const dispose of disposables.splice(0).reverse()) {
                if (task) {
                    task = task.then(dispose);
                }
                else {
                    const result = dispose();
                    if (isObject(result) && 'then' in result) {
                        task = result;
                    }
                }
            }
            return task;
        };
        const meta = { label, children: [] };
        const runner = {
            execute,
            epoch: true,
            collect: (dispose) => {
                disposables.push(dispose);
                this._disposables.delete(dispose);
                if (dispose[symbols.effect]) {
                    meta.children.push(dispose[symbols.effect]);
                }
            },
            getOuterStack: buildOuterStack(),
        };
        let task;
        try {
            task = this._execute(runner);
        }
        catch (reason) {
            dispose();
            throw reason;
        }
        // prevent unhandled rejection — both from `task` itself and from the
        // disposer chain if it fails to settle cleanly.
        task?.catch(dispose).catch((error) => this.ctx.logger.error(error));
        const wrapper = defineProperty(() => {
            if (!runner.epoch)
                return;
            runner.epoch = false;
            return task ? task.then(dispose) : dispose();
        }, symbols.effect, meta);
        const disposeAsync = () => {
            if (!runner.epoch)
                return;
            runner.epoch = false;
            return dispose();
        };
        wrapper.then = async (onFulfilled, onRejected) => {
            return Promise.resolve(task)
                .then(() => disposeAsync)
                .then(onFulfilled, onRejected);
        };
        disposables.push(this._disposables.push(wrapper));
        return wrapper;
    }
    getEffects() {
        return [...this._disposables]
            .map(dispose => dispose[symbols.effect])
            .filter(Boolean);
    }
    _getState() {
        if (this.uid === null)
            return 4 /* FiberState.DISPOSED */;
        if (this._error)
            return 3 /* FiberState.FAILED */;
        if (this._runner.epoch !== INACTIVE)
            return 2 /* FiberState.ACTIVE */;
        return 0 /* FiberState.PENDING */;
    }
    _updateState(callback) {
        const oldState = this.state;
        this.state = callback() ?? this._getState();
        if (oldState === this.state)
            return;
        // FIXME internal/fiber-info
        this.context.emit('internal/status', this, oldState);
        // only notify changes between ACTIVE and NON-ACTIVE states
        if (oldState !== 2 /* FiberState.ACTIVE */ && this.state !== 2 /* FiberState.ACTIVE */)
            return;
        for (const impl of this.provisions) {
            if (this.ctx.reflect.store[impl.isolate] !== impl)
                continue;
            this.ctx.isolate(impl.name, impl.isolate).reflect.notify([impl.name]);
        }
    }
    _checkImpl(name) {
        const impl = this.ctx.reflect._getImpl(name, true);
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
        this.context.emit('internal/replace', this);
        this._store = Object.create(null);
        for (const name of Object.keys(this.inject)) {
            this._checkImpl(name);
        }
        this._error = undefined;
        this._revision++;
        this._refresh();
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
        // a failed fiber only recovers through update(), which clears _error
        if (this._error)
            return;
        this._runner.epoch = epoch;
        if (this.inertia)
            return;
        this._updateState(() => {
            if (epoch !== INACTIVE && oldEpoch === INACTIVE) {
                this.inertia = this._reload();
                return 1 /* FiberState.LOADING */;
            }
            else {
                this.inertia = this._unload();
                return 5 /* FiberState.UNLOADING */;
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
                await this._execute(this._runner);
            }
        }
        catch (reason) {
            // impl guarantees that the error is non-null (?)
            this.ctx.logger.error(reason);
            // A superseded load still needs cleanup, but cannot fail the new target.
            if (this._runner.epoch === oldEpoch) {
                this._error = reason;
                this._runner.epoch = INACTIVE;
            }
        }
        this._updateState(() => {
            if (this._runner.epoch === oldEpoch) {
                this.inertia = undefined;
            }
            else {
                this.inertia = this._unload();
                return 5 /* FiberState.UNLOADING */;
            }
        });
    }
    async _unload() {
        // Dependents are notified when this fiber leaves ACTIVE, but may still
        // access its services during their own teardown, so the effects of this
        // fiber are only disposed after every dependent has unloaded.
        while ([...this.provisions].some(impl => impl.dependents.size)) {
            await new Promise((resolve) => this._release = resolve);
        }
        this._release = undefined;
        // Disposers are started in the reverse order of registration and run
        // concurrently; the order does not make one teardown wait for another.
        // Effects that depend on one another use an effect iterator or a service.
        await Promise.all(this._disposables.clear().reverse().map(async (dispose) => {
            try {
                await composeError(async (info) => {
                    await Promise.resolve();
                    info.error = new Error();
                    await dispose();
                }, this._runner.getOuterStack);
            }
            catch (reason) {
                this.ctx.logger.error(reason);
            }
        }));
        // release the providers waiting for this fiber to unload
        for (const impl of Object.values(this.committed ?? {})) {
            if (!impl.dependents.delete(this) || impl.dependents.size)
                continue;
            impl.release?.();
            impl.ctx.fiber._release?.();
        }
        this.committed = undefined;
        this._updateState(() => {
            if (this._runner.epoch === INACTIVE) {
                this.inertia = undefined;
            }
            else {
                this.inertia = this._reload();
                return 1 /* FiberState.LOADING */;
            }
        });
    }
    async await() {
        while (this.inertia) {
            await this.inertia;
        }
        if (this._error)
            throw this._error;
        return this;
    }
    async restart() {
        const fiber = this.ctx.fiber;
        fiber.assertActive();
        fiber._revision++;
        fiber._refresh();
        await fiber.await();
    }
    update(config, noSave = false) {
        const fiber = this.ctx.fiber;
        fiber.assertActive();
        const loaded = fiber._runner.epoch !== INACTIVE;
        const resolved = loaded ? fiber._resolve(config) : undefined;
        if (!noSave)
            fiber.context.emit('internal/commit', fiber, config);
        fiber.config = config;
        fiber._error = undefined;
        const restart = () => fiber.restart();
        const result = loaded
            ? fiber.context.waterfall(fiber, 'internal/update', resolved, restart)
            : restart();
        // a listener may veto the restart, in which case there is nothing to await
        if (result === undefined)
            return;
        const task = Promise.resolve(result);
        // the failure is already reported by the fiber, so mark it handled here:
        // a caller that drops the result cannot turn it into an unhandled
        // rejection, while `await update()` still observes it
        task.catch(() => { });
        return task;
    }
}
