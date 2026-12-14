import { defineProperty, isNullable } from './cosmokit.js';
import { getTraceable, symbols, withProps } from './utils.js';
// Construct the native error thrown by a failed access from its placeholder.
// This function must be called directly in a proxy trap,
// so that the second and third lines of the stack are this function and the trap.
function enhanceAccessError(placeholder) {
    const error = new Error(placeholder.message);
    const lines = error.stack.split('\n');
    lines.splice(0, 3, `Error: ${error.message}`);
    error.stack = lines.join('\n');
    return error;
}
// An access creates this placeholder before its outcome is known, since capturing a stack is costly.
function createAccessError(message) {
    const error = Object.create(Error.prototype);
    error.message = message;
    return error;
}
const RESERVED_WORDS = ['prototype', 'then'];
// - is a symbol
// - is a reserved word (prototype, then)
// - round-trips through `parseInt` (0, 1, 2, ... and `NaN`)
// - starts with `_`
function isSpecialProperty(prop) {
    return typeof prop === 'symbol'
        || RESERVED_WORDS.includes(prop)
        || parseInt(prop).toString() === prop
        || prop.startsWith('_');
}
class NamespaceHandler {
    ctx;
    prefix;
    constructor(ctx, prefix) {
        this.ctx = ctx;
        this.prefix = prefix;
    }
    get(target, prop) {
        if (prop === symbols.original)
            return target;
        if (isSpecialProperty(prop))
            return Reflect.get(target, prop);
        return Reflect.get(this.ctx, this.prefix + prop);
    }
    set(target, prop, value) {
        if (isSpecialProperty(prop))
            return false;
        return Reflect.set(this.ctx, this.prefix + prop, value);
    }
    has(target, prop) {
        if (isSpecialProperty(prop))
            return Reflect.has(target, prop);
        return Reflect.has(this.ctx, this.prefix + prop);
    }
}
/**
 * Resolve an access to service `name` from the def site `ctx` by walking up its fibers.
 * `fiber` is the fiber whose `inject` admits the access, and `impl` is the impl the access reaches.
 *
 * - `{ impl }`: a fiber provides the impl itself in the same isolation realm.
 * - `{ fiber, impl }`: the impl comes from the committed view of `fiber`.
 * - `{ fiber }`: `fiber` declares the service but is inactive.
 * - `undefined`: no fiber declares the service, or the walk reaches a context that isolates `name` again.
 * @internal
 */
export function locate(ctx, name) {
    const key = ctx[symbols.isolate][name];
    let table = ctx[symbols.isolate];
    let fiber = ctx.fiber;
    while (true) {
        let impl;
        for (const provision of fiber['provisions']) {
            if (provision.name === name && provision.isolate === key)
                impl = provision;
        }
        if (impl)
            return { impl };
        while (table !== fiber.ctx[symbols.isolate]) {
            if (!table || Object.hasOwn(table, name))
                return;
            table = Object.getPrototypeOf(table);
        }
        impl = fiber['committed']?.[name];
        if (impl || name in fiber.inject)
            return { fiber, impl };
        if (!fiber.runtime)
            return;
        fiber = fiber.parent.fiber;
    }
}
/** Reflection service installed as `ctx.reflect`, backing the context proxy, service store, accessors and mixins. */
export class ReflectService {
    ctx;
    /** Proxy traps implementing property resolution on `Context`. */
    static handler = {
        get: (target, prop, ctx) => {
            if (isSpecialProperty(prop)) {
                return Reflect.get(target, prop, ctx);
            }
            if (Reflect.has(target, prop)) {
                return getTraceable(ctx, Reflect.get(target, prop, ctx));
            }
            const error = createAccessError(`cannot get property "${prop}" without inject`);
            try {
                const def = target.reflect.props[prop];
                if (def?.type === 'accessor') {
                    return def.get.call(ctx, ctx[symbols.receiver], error);
                }
                // a fiber-less def site cannot declare `inject` at all, so it keeps the unchecked root access.
                const defSite = ctx[symbols.shadow] ?? ctx;
                if (!defSite.fiber.runtime)
                    return ctx.reflect.get(prop, false);
                return ctx.events.waterfall('internal/get', ctx, prop, error, () => {
                    const result = locate(defSite, prop);
                    if (!result)
                        throw error;
                    if (result.impl)
                        return getTraceable(ctx, result.impl.value);
                    error.message = `cannot get required service "${prop}" in inactive context`;
                    throw error;
                });
            }
            catch (e) {
                throw e === error ? enhanceAccessError(e) : e;
            }
        },
        set: (target, prop, value, ctx) => {
            if (isSpecialProperty(prop)) {
                return Reflect.set(target, prop, value, ctx);
            }
            const error = createAccessError(`cannot set property "${prop}" without provide`);
            const def = target.reflect.props[prop];
            if (!def) {
                if (!ctx.fiber.runtime)
                    return Reflect.set(target, prop, value, ctx);
                throw enhanceAccessError(error);
            }
            try {
                if (def.type === 'accessor') {
                    if (!def.set)
                        return false;
                    return def.set.call(ctx, value, ctx[symbols.receiver], error);
                }
                return ctx.events.waterfall('internal/set', ctx, prop, value, error, () => {
                    return ctx.reflect.set(prop, value);
                });
            }
            catch (e) {
                throw e === error ? enhanceAccessError(e) : e;
            }
        },
        has: (target, prop) => {
            if (isSpecialProperty(prop)) {
                return Reflect.has(target, prop);
            }
            if (Reflect.has(target, prop))
                return true;
            return !!target.reflect.props[prop];
        },
    };
    /**
     * Map from isolation realm symbols to active service implementation records.
     * @experimental
     */
    store = Object.create(null);
    props = Object.create(null);
    _serviceCounts = Object.create(null);
    _implCounter = 0;
    constructor(ctx) {
        this.ctx = ctx;
        defineProperty(this, symbols.tracker, {
            property: 'ctx',
            noShadow: true,
        });
        this.mixin('reflect', ['get', 'set', 'provide', 'accessor', 'mixin']);
        this.mixin('fiber', ['runtime', 'effect']);
        this.mixin('registry', ['inject', 'use', 'plugin']);
        this.mixin('events', ['on', 'once', 'parallel', 'emit', 'serial', 'bail', 'waterfall']);
    }
    get(name, strict = true) {
        return getTraceable(this.ctx, this._getImpl(name, strict)?.value);
    }
    /** Look up the `Impl` record for `name` in the current isolation realm. */
    _getImpl(name, strict = true) {
        const key = this.ctx[symbols.isolate][name];
        const impl = key && this.store[key];
        if (!impl)
            return;
        if (strict && !impl.ctx.fiber.isReady)
            return;
        return impl;
    }
    set(name, value) {
        const key = this.ctx[symbols.isolate][name];
        const impl = this.store[key];
        if (!impl) {
            throw new Error(`cannot set property "${name}" without provide`);
        }
        if (impl.ctx.fiber !== this.ctx.fiber) {
            throw new Error(`cannot set property "${name}" in multiple fibers`);
        }
        impl.value = value;
        return true;
    }
    provide(name, value, check) {
        return this.ctx.fiber.effect(() => {
            if (this.props[name] && this.props[name].type !== 'service') {
                throw new Error(`property "${name}" is already declared as ${this.props[name].type}`);
            }
            this.ctx[symbols.root][symbols.isolate][name] ??= Symbol(name);
            const key = this.ctx[symbols.isolate][name];
            if (this.store[key]) {
                throw new Error(`service "${name}" has been registered at <${this.store[key].ctx.fiber.name}>`);
            }
            const impl = { uid: ++this._implCounter, name, value, ctx: this.ctx, check, isolate: key, dependents: new Set() };
            this.props[name] ??= { type: 'service' };
            this._serviceCounts[name] = (this._serviceCounts[name] ?? 0) + 1;
            this.store[key] = impl;
            this.ctx.fiber['provisions'].add(impl);
            if (this.ctx.fiber.isReady) {
                this.notify([name]);
            }
            return async () => {
                if (this.store[impl.isolate] === impl)
                    delete this.store[impl.isolate];
                this.ctx.isolate(name, impl.isolate).reflect.notify([name]);
                await new Promise((resolve) => {
                    impl.release = resolve;
                    if (!impl.dependents.size)
                        resolve();
                });
                impl.release = undefined;
                this.ctx.fiber['provisions'].delete(impl);
                const remaining = (this._serviceCounts[name] ?? 1) - 1;
                if (remaining <= 0) {
                    delete this._serviceCounts[name];
                    if (this.props[name]?.type === 'service')
                        delete this.props[name];
                }
                else {
                    this._serviceCounts[name] = remaining;
                }
            };
        }, `ctx.provide(${JSON.stringify(name)})`);
    }
    /**
     * Re-evaluate fibers depending on `names` within isolation realms matching `filter`.
     * @experimental
     */
    notify(names, filter = (ctx, name) => ctx[symbols.isolate][name] === this.ctx[symbols.isolate][name]) {
        for (const runtime of this.ctx.registry.values()) {
            for (const fiber of [...runtime.fibers]) {
                let hasUpdate = false;
                for (const name of names) {
                    if (!(name in fiber.inject))
                        continue;
                    if (!filter(fiber.ctx, name))
                        continue;
                    hasUpdate = true;
                    fiber._checkImpl(name);
                }
                if (!hasUpdate)
                    continue;
                fiber['_refresh']();
            }
        }
        for (const name of names) {
            const self = Object.create(this.ctx);
            self[symbols.filter] = (target) => filter(target, name);
            try {
                this.ctx.events.emit(self, 'internal/service', name, this._getImpl(name, false)?.value);
            }
            catch (error) {
                this.ctx.logger.error(error);
            }
        }
    }
    /**
     * Define a computed context property backed by `get` and optional `set` hooks.
     * Throws if `name` is already declared.
     * @experimental
     */
    accessor(name, options) {
        return this.ctx.fiber.effect(() => {
            if (name in this.props) {
                throw new Error(`property "${name}" is already declared as ${this.props[name].type}`);
            }
            this.props[name] = { type: 'accessor', ...options };
            return () => delete this.props[name];
        }, `ctx.accessor(${JSON.stringify(name)})`);
    }
    /**
     * Expose `name:key` as `ctx[name][key]` in the accessing context.
     * @experimental
     */
    namespace(name) {
        const target = Object.freeze(Object.create(null));
        const prefix = name + ':';
        return this.accessor(name, {
            get() { return new Proxy(target, new NamespaceHandler(this, prefix)); },
        });
    }
    mixin(source, mixins) {
        const self = this;
        return this.ctx.fiber.effect(function* () {
            const entries = Array.isArray(mixins) ? mixins.map(key => [key, key]) : Object.entries(mixins);
            const getTarget = (ctx, error) => {
                // TODO enhance error message
                return ctx[source];
            };
            for (const [key, value] of entries) {
                yield self.accessor(value, {
                    get(receiver, error) {
                        const service = getTarget(this, error);
                        if (isNullable(service))
                            return service;
                        const mixin = receiver ? withProps(receiver, service) : service;
                        const value = Reflect.get(service, key, mixin);
                        if (typeof value !== 'function')
                            return value;
                        return value.bind(mixin ?? service);
                    },
                    set(value, receiver, error) {
                        const service = getTarget(this, error);
                        const mixin = receiver ? withProps(receiver, service) : service;
                        return Reflect.set(service, key, value, mixin);
                    },
                });
            }
        }, `ctx.mixin(${JSON.stringify(source)})`);
    }
    trace(value) {
        return getTraceable(this.ctx, value);
    }
    bind(callback) {
        return new Proxy(callback, {
            apply: (target, thisArg, args) => {
                return Reflect.apply(target, this.trace(thisArg), args.map(arg => this.trace(arg)));
            },
            construct: (target, args, newTarget) => {
                return Reflect.construct(target, args.map(arg => this.trace(arg)), newTarget);
            },
        });
    }
}
