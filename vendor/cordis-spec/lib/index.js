import { composeError, Context, FiberError, Inject } from 'cordis';
import { deepEqual, isNullable, noop } from './cosmokit.js';
import { formatLocation, interpolate, isJsExpr, isRawValue, swap } from './expression.js';
import { callHost, isObject, SpecRuntime } from './runtime.js';
export { equalExceptVolatile } from './diff.js';
export { evaluate, interpolate, isJsExpr, isRawValue } from './expression.js';
export { getImporter, setImporter, unwrapExports } from './import.js';
function isPlainObject(value) {
    return isObject(value) && !Object.hasOwn(value, '__jsExpr') && !isRawValue(value);
}
/**
 * Validate `value` against the `SpecConfig` structure and return any Standard Schema issues.
 * @experimental
 */
export function validateSpecConfig(value) {
    if (!isObject(value))
        return [{ message: 'spec must be an object', path: [] }];
    const issues = [];
    const check = (key, expected, valid, required = false) => {
        const field = value[key];
        if (field === undefined || field === null) {
            if (required)
                issues.push({ message: `${key} is required`, path: [key] });
        }
        else if (!valid(field)) {
            issues.push({ message: `${key} must be ${expected}`, path: [key] });
        }
    };
    check('id', 'a non-empty string', val => typeof val === 'string' && !!val);
    check('name', 'a string', val => typeof val === 'string', true);
    check('disabled', 'a boolean', val => typeof val === 'boolean' || isJsExpr(val));
    check('intercept', 'an object', isObject);
    check('inject', 'an array or an object', val => Array.isArray(val) || isObject(val));
    if (Array.isArray(value.inject)) {
        // indexed, so that the holes of a sparse array are reported
        for (let index = 0; index < value.inject.length; index++) {
            if (typeof value.inject[index] === 'string')
                continue;
            issues.push({ message: `inject.${index} must be a string`, path: ['inject', index] });
        }
    }
    check('isolate', 'an object', isPlainObject);
    if (isPlainObject(value.isolate)) {
        for (const [name, label] of Object.entries(value.isolate)) {
            if (label === true || typeof label === 'string')
                continue;
            issues.push({ message: `isolate.${name} must be true or a string`, path: ['isolate', name] });
        }
    }
    return issues;
}
function hasSameKeys(a, b) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key));
}
function quote(value) {
    return /^\w*$/.test(value) ? value : JSON.stringify(value);
}
/** The symbol of a service in a global realm, shared by every declaration isolating the same service under the same label. */
function accessGlobal(key, label) {
    return Symbol.for(`cordis.isolate.${quote(key)}@${quote(label)}`);
}
/**
 * Whether `table` resolves `name` through `boundary`, that is, `boundary` is
 * in the prototype chain of `table` and no table between them maps `name`.
 */
function within(table, boundary, name) {
    while (table) {
        if (table === boundary)
            return true;
        if (Object.hasOwn(table, name))
            return false;
        table = Object.getPrototypeOf(table);
    }
    return false;
}
/**
 * Realizes the declaration of a component within the lifecycle of its spec fiber,
 * and exposes `update()` and `settle()` for reconciling and awaiting it.
 */
export class Spec {
    config;
    /**
     * Context property symbol binding a `Spec` instance to its fiber context.
     * @experimental
     */
    static key = Symbol.for('cordis.spec');
    /**
     * Context property symbol providing a `SpecHost` to descendant specs.
     * @experimental
     */
    static hostKey = Symbol.for('cordis.spec.host');
    /** Standard Schema validator for `SpecConfig`. */
    static Config = {
        '~standard': {
            version: 1,
            vendor: 'cordis',
            validate(value) {
                const issues = validateSpecConfig(value);
                return issues.length ? { issues } : { value: value };
            },
        },
    };
    /** The host of this spec, read from `ctx[Spec.hostKey]` on construction. */
    host;
    /**
     * The context of this declaration, which is the isolation boundary: it owns
     * the isolate map of the declaration, and its `fiber` is the spec fiber.
     * @experimental
     */
    ctx;
    _baseUrl;
    /** The local realm: the symbol of each service isolated with `true`. */
    _realm = Object.create(null);
    /** The resolved `inject`. */
    _inject;
    /**
     * The current `SpecRuntime`, which is constructed
     * - by the `apply` of the outer fiber, if there is one, and is absent until then;
     * - otherwise, on `ctx` by `_start()`.
     */
    _runtime;
    /** The fiber that declares the services of `inject`, present whenever `_inject` is non-empty. */
    _outerFiber;
    /**
     * The inner fiber of this declaration:
     * - while its `uid` is non-null, it is live and belongs to `_runtime`;
     * - otherwise, it is unloading, and is cleared once it settles.
     */
    _innerFiber;
    _failure;
    _locate;
    constructor(ctx, config) {
        this.config = config;
        const host = ctx[Spec.hostKey];
        if (!host)
            throw new TypeError('spec host is not available on the context');
        this.host = host;
        this._baseUrl = host.ctx.baseUrl ?? host.ctx.get('std:fs')?.baseUrl?.href;
        if (host.locate) {
            this._locate = (path, offset) => host.locate(this, path, offset);
        }
        // on the context of the spec fiber, so that `fiber.ctx[Spec.key]` reads it
        ctx[Spec.key] = this;
        this.ctx = ctx.extend({ [Context.isolate]: Object.create(ctx[Context.isolate]) });
        // before the first evaluation, whose errors the host may locate
        callHost(host, host.attach, this);
        ctx.effect(() => () => {
            if (ctx[Spec.key] === this)
                delete ctx[Spec.key];
            this._failure = undefined;
            this._stop();
            const task = this._innerFiber?.await().then(noop, noop) ?? Promise.resolve();
            callHost(host, host.detach, this, task);
            return task;
        }, 'spec');
        ctx.on('internal/update', (next) => {
            this._update(next);
        });
        this._updateIsolate();
        this._update(config);
    }
    /** The outer dependency fiber of this declaration, when `inject` is non-empty. */
    get outerFiber() {
        return this._outerFiber;
    }
    /** The live inner component fiber of this declaration, or `undefined` while unloaded. */
    get innerFiber() {
        return this._innerFiber?.uid !== null ? this._innerFiber : undefined;
    }
    /** The resolved service injection map of this declaration. */
    get resolvedInject() {
        return this._inject ?? Object.create(null);
    }
    /** Update the declaration through the spec fiber. */
    update(options, noCommit = false) {
        if (this.ctx[Spec.key] !== this) {
            return Promise.reject(new FiberError('DISPOSED'));
        }
        return this.ctx.fiber.update(options, noCommit);
    }
    /**
     * The frames of this declaration: the frame located by the host, if any,
     * followed by the frames of the spec fiber.
     */
    _getStack = () => {
        const location = this._locate?.([]);
        const label = this.config.id ?? this.config.name;
        const frames = location ? [`    at ${label} (${formatLocation(location)})`] : [];
        return [...frames, ...this.ctx.fiber.options.getStack?.() ?? []];
    };
    _update(next) {
        const prev = this.config;
        this.config = next;
        this._failure = undefined;
        // step 1: isolate, before anything that evaluates or creates a fiber;
        // the constructor applies the initial isolation
        if (!deepEqual(next.isolate, prev.isolate))
            this._updateIsolate();
        // step 2: a literal `disabled: true` needs no service
        if (next.disabled === true) {
            this._stop();
            this._inject = undefined;
            return;
        }
        // step 3: inject, rebuilt when the set of names changes
        if (!this._inject || !deepEqual(next.inject, prev.inject, true)) {
            if (!this._resolveInject(next.inject)) {
                this._stop();
                if (this._inject)
                    this._start();
                return;
            }
            // the outer fiber reads the values of `inject` on each resolution
            if (this._outerFiber)
                this._outerFiber.inject = this._inject;
        }
        // step 4: the rest of the declaration; without a `SpecRuntime`,
        // the one that the outer fiber constructs later reads `this.config`
        this._runtime?.update(next);
    }
    /** Evaluate `inject` into `_inject`, and return whether the set of names is unchanged. */
    _resolveInject(inject) {
        const prev = this._inject;
        try {
            const value = composeError(() => interpolate(this.ctx, inject, ['inject'], this._locate, this._getStack), this._getStack);
            if (!isNullable(value) && typeof value !== 'object') {
                throw new TypeError('inject must evaluate to an array or an object');
            }
            this._inject = Inject.resolve(value);
        }
        catch (error) {
            this.host.ctx.logger.error(error);
            this._failure = { error };
            this._inject = undefined;
        }
        return !!prev && !!this._inject && hasSameKeys(prev, this._inject);
    }
    _start() {
        if (!Object.keys(this._inject).length) {
            new SpecRuntime(this.ctx);
            return;
        }
        this._outerFiber = this.ctx.registry.use({
            name: 'spec:inner',
            inject: this._inject,
            apply: (ctx) => {
                const runtime = new SpecRuntime(ctx);
                return () => runtime.dispose();
            },
        }, undefined, { getStack: this._getStack }).ctx.fiber;
    }
    _stop() {
        // the inner fiber is detached before the outer fiber waits for it
        this._runtime?.dispose();
        const fiber = this._outerFiber;
        this._outerFiber = undefined;
        fiber?.dispose();
    }
    /**
     * Apply `isolate` to the isolation boundary: swap its isolate map, transfer
     * the impls that go with the boundary, and notify the affected fibers.
     * The change is completed synchronously, so that a later change of the
     * isolation computes its diff from a consistent registry.
     */
    _updateIsolate() {
        const ctx = this.ctx;
        const parent = this.ctx.fiber.ctx;
        // step 1: generate new isolate map
        const newMap = Object.create(parent[Context.isolate]);
        for (const [name, label] of Object.entries(this.config.isolate ?? {})) {
            newMap[name] = label === true
                ? this._realm[name] ??= Symbol(`${name}#${this.config.id ?? this.config.name}`)
                : accessGlobal(name, label);
        }
        // step 2: generate service diff
        // `inside`: whether the provider resolves the name through the boundary
        const diff = Object.create(null);
        const oldMap = ctx[Context.isolate];
        // `for...in` includes the names inherited from the old and new parents
        const names = new Set();
        for (const name in oldMap)
            names.add(name);
        for (const name in newMap)
            names.add(name);
        for (const name of names) {
            if (newMap[name] === oldMap[name])
                continue;
            for (const symbol of [oldMap[name], newMap[name]]) {
                const impl = symbol && ctx.reflect.store[symbol];
                if (!impl)
                    continue;
                if (!impl.ctx.fiber) {
                    this.host.ctx.logger.warn(new Error(`expected service ${name} to be implemented`));
                    continue;
                }
                // the provision context, which may isolate the name apart from its fiber
                const inside = within(impl.ctx[Context.isolate], oldMap, name);
                diff[name] = [oldMap[name], newMap[name], inside];
                if (!inside)
                    break;
            }
        }
        // step 3: set prototype for transferred context
        Object.setPrototypeOf(ctx[Context.isolate], parent[Context.isolate]);
        swap(ctx[Context.isolate], newMap);
        // step 4: replace service impl
        for (const [symbol1, symbol2, inside] of Object.values(diff)) {
            const impl = ctx.reflect.store[symbol1];
            if (inside && impl && !ctx.reflect.store[symbol2]) {
                ctx.reflect.store[symbol2] = impl;
                delete ctx.reflect.store[symbol1];
                impl.isolate = symbol2;
            }
        }
        // step 5: reflect notify
        // The fibers on each side of the transfer are notified from a context that
        // resolves the names to that side, which reports the service of that side.
        // The isolate map is swapped in place, so `oldMap` is still the boundary;
        // a context is affected if it lies on the other side of it.
        for (const side of [0, 1]) {
            let notifier = ctx;
            for (const [name, symbols] of Object.entries(diff)) {
                if (symbols[side])
                    notifier = notifier.isolate(name, symbols[side]);
            }
            notifier.reflect.notify(Object.keys(diff), (ctx, name) => {
                const [, , inside] = diff[name];
                const symbol = diff[name][side];
                return !!symbol && ctx[Context.isolate][name] === symbol && within(ctx[Context.isolate], oldMap, name) !== inside;
            });
        }
    }
    /** The pending work of this declaration, or `undefined` when it is idle. */
    get inertia() {
        return this.ctx.fiber.inertia
            ?? this._outerFiber?.inertia
            ?? (this._innerFiber?.uid === null ? this._innerFiber.await().then(noop, noop) : undefined)
            ?? this._runtime?.['_pending']();
    }
    /** Wait until all pending work of this spec and its inner fiber have settled. */
    async settle() {
        await Promise.resolve();
        for (let task = this.inertia; task; task = this.inertia)
            await task;
        await this.ctx.fiber.await();
        if (this._failure)
            throw this._failure.error;
        await this._outerFiber;
        const failure = this._runtime?.['_failure'];
        if (failure)
            throw failure.error;
        await this._innerFiber;
    }
}
export default Spec;
