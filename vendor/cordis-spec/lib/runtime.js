import { composeError, Context, CordisError, ValidationError } from 'cordis';
import { deepEqual, isNullable, noop } from './cosmokit.js';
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
function isLeaving(fiber) {
    return fiber.uid === null || fiber.state === 5 /* FiberState.UNLOADING */;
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
        if (!deepEqual(next.disabled, prev.disabled) || this._disabled === undefined) {
            this._resolveDisabled(next.disabled);
        }
        if (this._disabled !== false) {
            this._intercept = undefined;
            this._stop();
            return;
        }
        if (!deepEqual(next.intercept, prev.intercept) || !this._intercept) {
            this._resolveIntercept(next.intercept);
        }
        if (!this._intercept) {
            this._stop();
            return;
        }
        const fiber = this._getFiber();
        if (next.name !== prev.name || !(this._importTask || fiber)) {
            this._stop();
            this._import(next.name);
            return;
        }
        if (this._importTask)
            return;
        if (deepEqual(next.config, prev.config))
            return;
        this._report('reload', fiber);
        fiber.update(next.config, true).catch((error) => {
            if (!(error instanceof CordisError && error.code === 'UPDATE_SUPERSEDED')) {
                this.spec.host.ctx.logger.error(error);
            }
        });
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
        return fiber.then(noop, noop);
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
        this.config = { ...this.config, ...patch };
        const spec = this.spec;
        const fiber = spec.ctx.fiber;
        if (isLeaving(fiber))
            return;
        spec.config = { ...spec.config, ...patch };
        const raw = fiber.config;
        const next = isObject(raw) ? { ...raw, ...patch } : spec.config;
        fiber.config = next;
        callHost(spec.host, spec.host.commit, spec, patch);
        return fiber.options.commit?.call(fiber, next);
    }
    _pending() {
        return this._importTask?.promise ?? this._getFiber()?.inertia;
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
        const cancelled = () => this._importTask !== task || isLeaving(spec.ctx.fiber) || isLeaving(this.ctx.fiber);
        const loadModule = spec.host.import
            ? () => spec.host.import(name, spec['_baseUrl'], spec['_getStack'])
            : () => importModule(name, spec['_baseUrl'], spec['_getStack']);
        (async () => {
            try {
                const [exports] = await Promise.all([
                    loadModule(),
                    spec['_innerFiber']?.then(noop, noop),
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
                if (spec['_innerFiber'] !== this || this.uid === null || isLeaving(this.parent.fiber))
                    return;
                const schema = this.runtime?.Config;
                const simplified = typeof schema?.['simplify'] === 'function' ? schema['simplify'].call(schema, config) : config;
                return self._commit({ config: simplified });
            },
            dispose() {
                self._report('unload', this);
                this.then(noop, noop).then(() => {
                    if (spec['_innerFiber'] === this)
                        spec['_innerFiber'] = undefined;
                });
                if (this[kDetached])
                    return;
                if (isLeaving(this.parent.fiber))
                    return;
                self._disabled = true;
                self._intercept = undefined;
                return self._commit({ disabled: true });
            },
        });
        this._report('apply', fiber);
    }
}
