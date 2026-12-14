import { composeError, Context, FiberState, ValidationError } from 'cordis';
import { deepEqual, isNullable, isVolatile, noop, updateVolatile, volatileEntries } from './cosmokit.js';
import { equalExceptVolatile } from './diff.js';
import { formatIssues, formatLocation, interpolate, relocate, swap } from './expression.js';
import { importModule, ModuleNotFoundError, unwrapExports } from './import.js';
import { Spec } from './index.js';
export function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
function isThenable(value) {
    return !!value && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}
/** Call a method of `host`, logging a thrown error or a rejection without waiting for it. */
export function callHost(host, method, ...args) {
    try {
        const result = method?.apply(host, args);
        if (isThenable(result))
            Promise.resolve(result).catch(error => host.ctx.logger.error(error));
    }
    catch (error) {
        host.ctx.logger.error(error);
    }
}
const kDetached = Symbol('cordis.spec.detached');
/**
 * Realizes `disabled`, `intercept`, `name` and `config` of a declaration in
 * its evaluation context. It registers itself as `spec._runtime`, and reads the
 * latest declaration from `spec.config` on construction.
 */
export class SpecRuntime {
    ctx;
    spec;
    config;
    _disabled;
    _intercept;
    _importTask;
    _failure;
    _updateTask;
    _updateFailed = false;
    constructor(ctx) {
        this.ctx = ctx;
        this.spec = ctx[Spec.key];
        this.config = this.spec.config;
        this.spec['_runtime'] = this;
        this.update(this.config);
    }
    update(next) {
        const prev = this.config;
        this.config = next;
        this._failure = undefined;
        // step 1: evaluate disabled and intercept
        if (!deepEqual(next.disabled, prev.disabled) || this._disabled === undefined) {
            this._resolveDisabled(next.disabled);
        }
        if (this._disabled !== false) {
            this._intercept = undefined;
            this._stop();
            return;
        }
        if (!deepEqual(next.intercept, prev.intercept, true) || !this._intercept) {
            this._resolveIntercept(next.intercept);
        }
        if (!this._intercept) {
            this._stop();
            return;
        }
        // step 2: import the component
        const fiber = this._getFiber();
        if (next.name !== prev.name || !(this._importTask || fiber)) {
            this._stop();
            this._import(next.name);
            return;
        }
        if (this._importTask)
            return;
        // step 3: update live inner fiber
        const target = fiber.ctx.fiber;
        const retry = this._updateFailed || target.state === FiberState.FAILED;
        if (!retry && deepEqual(next.config, prev.config, true))
            return;
        this._updateTask?.finish();
        this._updateFailed = false;
        const sameEnvelope = deepEqual(next.disabled, prev.disabled)
            && deepEqual(next.intercept, prev.intercept, true)
            && deepEqual(next.inject, prev.inject, true)
            && deepEqual(next.isolate, prev.isolate);
        if (!retry && sameEnvelope && target.state === FiberState.ACTIVE
            && equalExceptVolatile(prev.config, next.config, target.runtime?.Config)) {
            let outcome;
            try {
                outcome = this._commitVolatile(target, next.config);
            }
            catch (error) {
                this.config = { ...this.config, config: prev.config };
                throw error;
            }
            if (outcome === 'committed')
                return;
            if (outcome === 'invalid') {
                this.config = { ...this.config, config: prev.config };
                return;
            }
        }
        this._report('reload', fiber);
        const { promise, resolve } = Promise.withResolvers();
        const settle = () => {
            if (this._updateTask?.promise === promise)
                this._updateTask = undefined;
            resolve();
        };
        // A retained update can outlive its activation. Unload, a newer declaration
        // or a self-commit releases waiters without cancelling the caller's promise.
        const finish = target.isRunning ? target.effect(() => settle, 'spec.update') : settle;
        this._updateTask = { promise, finish };
        target.update(next.config, true).then(finish, (error) => {
            const current = this._updateTask?.promise === promise;
            finish();
            if (!current || this._getFiber() !== target)
                return;
            if (ValidationError.is(error)) {
                this.spec.host.ctx.logger.error(error);
            }
            else {
                this._updateFailed = true;
                if (target.state !== FiberState.FAILED)
                    this._fail(error);
            }
        });
    }
    _commitVolatile(fiber, raw) {
        const refs = volatileEntries(fiber.effectiveConfig);
        if (!refs.length) {
            fiber.rawConfig = raw;
            return 'committed';
        }
        let candidate;
        try {
            candidate = fiber.resolveConfig(raw);
        }
        catch (error) {
            this.spec.host.ctx.logger.warn('volatile config update failed for %s', this.spec.config.id ?? this.spec.config.name);
            this.spec.host.ctx.logger.warn(error);
            return 'invalid';
        }
        if (!deepEqual(fiber.effectiveConfig, candidate, true)) {
            return 'remount';
        }
        const pending = [];
        for (const { path, ref } of refs) {
            let current = candidate;
            for (const key of path) {
                if (!current || typeof current !== 'object') {
                    throw new TypeError(`missing volatile config reference at ${path.join('.')}`);
                }
                current = Reflect.get(current, key);
            }
            if (!isVolatile(current)) {
                throw new TypeError(`expected volatile config reference at ${path.join('.')}`);
            }
            if (!deepEqual(ref.get(), current.get(), true)) {
                pending.push({ path, ref, source: current });
            }
        }
        for (const { ref, source } of pending) {
            updateVolatile(ref, source);
        }
        fiber.rawConfig = raw;
        const paths = pending.map(({ path }) => path);
        if (!paths.length)
            return 'committed';
        const self = Object.create(fiber.ctx);
        self[Context.filter] = (owner) => owner.fiber === fiber;
        try {
            fiber.ctx.emit(self, 'loader/volatile-update', paths);
        }
        catch (error) {
            this.spec.host.ctx.logger.warn(error);
        }
        return 'committed';
    }
    dispose() {
        const spec = this.spec;
        if (spec['_runtime'] === this) {
            this._stop();
            spec['_runtime'] = undefined;
        }
        const fiber = spec['_innerFiber'];
        if (!fiber || fiber.uid !== null || fiber.parent.fiber !== this.ctx.fiber)
            return;
        return fiber.await().then(noop, noop);
    }
    _getFiber() {
        const fiber = this.spec['_innerFiber'];
        if (fiber?.uid !== null)
            return fiber;
    }
    _traceValidation(error) {
        const locate = this.spec['_locate'];
        const frames = this.spec['_getStack']();
        if (!locate || !frames.length)
            return;
        const issues = error.issues.map(({ message, path }) => ({ message, path: ValidationError.normalizePath(path) }));
        relocate(error, formatIssues('invalid config', issues, path => locate(['config', ...path])), frames);
    }
    _traceImport(error) {
        const location = this.spec['_locate']?.(['name']);
        if (!location)
            return;
        const [first, ...hints] = error.message.split('\n');
        relocate(error, [`${first} (at name, ${formatLocation(location)})`, ...hints].join('\n'), this.spec['_getStack']());
    }
    _report(type, fiber) {
        callHost(this.spec.host, this.spec.host.report, type, fiber, this.spec);
    }
    _commit(patch) {
        this._updateTask?.finish();
        this._updateFailed = false;
        this.config = { ...this.config, ...patch };
        const spec = this.spec;
        const fiber = spec.ctx.fiber;
        if (!fiber.isRunning)
            return;
        spec.config = { ...spec.config, ...patch };
        const raw = fiber.config;
        const next = isObject(raw) ? { ...raw, ...patch } : spec.config;
        fiber.config = next;
        callHost(spec.host, spec.host.commit, spec, patch);
        return fiber.options.commit?.call(fiber, next);
    }
    _pending() {
        return this._importTask?.promise ?? this._getFiber()?.inertia ?? this._updateTask?.promise;
    }
    _fail(error) {
        this.spec.host.ctx.logger.error(error);
        this._failure = { error };
    }
    _resolveDisabled(disabled) {
        const spec = this.spec;
        try {
            this._disabled = !!composeError(() => interpolate(this.ctx, disabled, ['disabled'], spec['_locate'], spec['_getStack']), spec['_getStack']);
        }
        catch (error) {
            this._fail(error);
            this._disabled = undefined;
        }
    }
    _resolveIntercept(intercept) {
        const spec = this.spec;
        try {
            const value = composeError(() => interpolate(this.ctx, intercept, ['intercept'], spec['_locate'], spec['_getStack']), spec['_getStack']);
            const target = this._intercept ?? Object.create(this.ctx[Context.intercept]);
            Object.setPrototypeOf(target, this.ctx[Context.intercept]);
            if (!isNullable(value) && !isObject(value)) {
                throw new TypeError('intercept must evaluate to an object');
            }
            swap(target, value);
            this._intercept = target;
        }
        catch (error) {
            this._fail(error);
            this._intercept = undefined;
        }
    }
    _stop() {
        this._updateTask?.finish();
        this._updateFailed = false;
        this._importTask?.resolve();
        this._importTask = undefined;
        const fiber = this._getFiber();
        if (!fiber)
            return;
        fiber[kDetached] = true;
        fiber.dispose();
    }
    _import(name) {
        const spec = this.spec;
        const task = Promise.withResolvers();
        this._importTask = task;
        const cancelled = () => this._importTask !== task || !spec.ctx.fiber.isRunning || !this.ctx.fiber.isRunning;
        (async () => {
            try {
                const [exports] = await Promise.all([
                    spec.host.import
                        ? spec.host.import(name, spec['_baseUrl'], spec['_getStack'])
                        : importModule(name, spec['_baseUrl'], spec['_getStack']),
                    // the previous inner fiber, if any, is unloading
                    spec['_innerFiber']?.await().then(noop, noop),
                ]);
                if (cancelled())
                    return;
                this._start(unwrapExports(exports));
            }
            catch (error) {
                if (cancelled())
                    return;
                if (error instanceof ModuleNotFoundError)
                    this._traceImport(error);
                this._fail(error);
            }
            finally {
                if (this._importTask === task)
                    this._importTask = undefined;
                task.resolve();
            }
        })();
    }
    _start(component) {
        this._updateFailed = false;
        const self = this;
        const spec = this.spec;
        const evalCtx = this.ctx;
        const innerCtx = evalCtx.extend({ [Context.intercept]: this._intercept });
        const fiber = spec['_innerFiber'] = innerCtx.registry.use(component, this.config.config, {
            getStack: spec['_getStack'],
            config(config, resolve) {
                const isDeclared = Object.is(config, self.config.config);
                const locate = isDeclared ? spec['_locate'] : undefined;
                try {
                    return resolve(interpolate(evalCtx, config, ['config'], locate, spec['_getStack']));
                }
                catch (error) {
                    if (isDeclared && ValidationError.is(error))
                        self._traceValidation(error);
                    throw error;
                }
            },
            commit(config) {
                if (spec['_innerFiber'] !== this || this.uid === null || !this.parent.fiber.isRunning)
                    return;
                const schema = this.runtime?.Config;
                const simplified = typeof schema?.['simplify'] === 'function' ? schema['simplify'](config) : config;
                return self._commit({ config: simplified });
            },
            dispose() {
                self._report('unload', this);
                // the fiber stays in `spec._innerFiber` until it settles
                this.await().then(noop, noop).then(() => {
                    if (spec['_innerFiber'] === this)
                        spec['_innerFiber'] = undefined;
                });
                // case 1: the fiber is detached by `_stop()`, e.g. when the declaration is disabled
                if (this[kDetached])
                    return;
                // case 2: the parent fiber is no longer running (disposed, or unloading on a dependency loss)
                if (!this.parent.fiber.isRunning)
                    return;
                // otherwise, the component disposes itself: disable the declaration
                self._disabled = true;
                self._intercept = undefined;
                return self._commit({ disabled: true });
            },
        });
        this._report('apply', fiber);
    }
}
