import { defineProperty } from './cosmokit.js';
import { ComponentFiber, FiberError, FiberState, PluginFiber } from './fiber.js';
import { buildStack, DisposableList, symbols, withProps } from './utils.js';
function isApplicable(object) {
    return object && typeof object === 'object' && typeof object.apply === 'function';
}
/**
 * Decorator declaring a required service on a class component or class method.
 *
 * - On a class: adds `name` (with optional intercept metadata `config`) to the static `inject` map, preserving inheritance.
 * - On a method: defers execution through `ctx.inject()` during component initialization until the declared services are available.
 * @experimental
 */
export function Inject(name, config) {
    return function (value, decorator) {
        if (decorator.kind === 'class') {
            if (!Object.hasOwn(value, 'inject')) {
                defineProperty(value, 'inject', Object.create(Object.getPrototypeOf(value).inject ?? null));
                defineProperty(value.inject, symbols.checkProto, true);
            }
            value.inject[name] = config;
        }
        else if (decorator.kind === 'method') {
            const inject = (value[symbols.decorator] ??= {}).inject ??= Object.create(null);
            inject[name] = config;
            decorator.addInitializer(function () {
                const property = this[symbols.tracker]?.property;
                (this[symbols.initHooks] ??= []).push(() => {
                    this.ctx.inject(inject, (ctx) => {
                        return value.call(property ? withProps(this, { [property]: ctx }) : this);
                    });
                });
            });
        }
        else {
            throw new Error('@Inject() can only be used on class or class methods');
        }
    };
}
(function (Inject) {
    /**
     * Normalize an array, object or decorator-inherited `Inject` declaration into
     * a plain map from service name to intercept metadata (or `null`).
     * @experimental
     */
    function resolve(inject, result = Object.create(null)) {
        if (!inject)
            return result;
        if (Array.isArray(inject)) {
            for (const name of inject) {
                result[name] = null;
            }
        }
        else if (Reflect.has(inject, symbols.checkProto)) {
            Object.assign(result, resolve(Object.getPrototypeOf(inject)));
            for (const name of Object.keys(inject)) {
                result[name] = inject[name] ?? null;
            }
        }
        else {
            for (const name of Object.keys(inject)) {
                result[name] = inject[name] ?? null;
            }
        }
        return result;
    }
    Inject.resolve = resolve;
})(Inject || (Inject = {}));
/** Define an object component with contextual typing and preserved component shape. */
export function defineComponent(component) {
    return component;
}
/** Component registry installed as `ctx.registry`, managing component runtimes and fiber instantiations. */
export class RegistryService {
    ctx;
    _counter = 0;
    _internal = new Map();
    _aliases = new WeakMap();
    constructor(ctx) {
        this.ctx = ctx;
        defineProperty(this, symbols.tracker, {
            property: 'ctx',
            noShadow: true,
        });
    }
    get counter() {
        return ++this._counter;
    }
    /**
     * Extract the identifying executable function from `component`.
     * @returns the executable function, or `undefined` if `component` is invalid.
     * @experimental
     */
    resolve(component) {
        // component.apply may throw
        try {
            if (typeof component === 'function')
                return component;
            if (isApplicable(component))
                return component.apply;
        }
        catch { }
    }
    _forward(component) {
        let key = this.resolve(component);
        while (key) {
            const next = this._aliases.get(key);
            if (!next)
                return [key, component];
            component = next;
            key = this.resolve(next);
        }
    }
    _create(callback, component) {
        let name = component.name;
        if (name === 'apply')
            name = undefined;
        const runtime = { name, callback, fibers: new DisposableList(), Config: component.Config };
        this._internal.set(callback, runtime);
        return runtime;
    }
    /**
     * Return the runtime record for `component` (following replacement aliases), or `undefined` if not registered.
     * @experimental
     */
    get(component) {
        const key = this._forward(component)?.[0];
        return key && this._internal.get(key);
    }
    /**
     * Return whether `component` (or its replacement alias) has a registered runtime.
     * @experimental
     */
    has(component) {
        const key = this._forward(component)?.[0];
        return !!key && this._internal.has(key);
    }
    _unregister(runtime) {
        if (this._internal.get(runtime.callback) === runtime)
            this._internal.delete(runtime.callback);
    }
    delete(component) {
        const runtime = this.get(component);
        if (!runtime)
            return;
        this._unregister(runtime);
        for (const fiber of [...runtime.fibers]) {
            void fiber.dispose().catch(error => this.ctx.logger.error(error));
        }
        return runtime;
    }
    /**
     * Replace `oldComponent` with `newComponent`, forwarding future references
     * and restarting all live fibers of `oldComponent` under `newComponent`.
     * @returns the live fibers that were reassigned.
     * @experimental
     */
    replace(oldComponent, newComponent) {
        const source = this._forward(oldComponent);
        if (!source)
            throw new Error('invalid component, expect function or object with an "apply" method, received ' + typeof oldComponent);
        const key = this.resolve(newComponent);
        if (!key)
            throw new Error('invalid component, expect function or object with an "apply" method, received ' + typeof newComponent);
        // `next` is an implementation of its own again
        this._aliases.delete(key);
        const [oldKey] = source;
        const runtime = this._internal.get(oldKey);
        let target = this._internal.get(key);
        if (oldKey !== key) {
            this._internal.delete(oldKey);
            this._aliases.set(oldKey, newComponent);
        }
        const fibers = runtime ? [...runtime.fibers] : [];
        if (!fibers.length)
            return fibers;
        target ??= this._create(key, newComponent);
        for (const fiber of fibers) {
            fiber['_replace'](target, Inject.resolve(newComponent.inject));
        }
        return fibers;
    }
    /**
     * Iterate the identifying callback functions of registered runtimes.
     * @experimental
     */
    keys() {
        return this._internal.keys();
    }
    /**
     * Iterate the registered `Component.Runtime` records.
     * @experimental
     */
    values() {
        return this._internal.values();
    }
    /**
     * Iterate `[callback, runtime]` pairs of registered runtimes.
     * @experimental
     */
    entries() {
        return this._internal.entries();
    }
    /**
     * Invoke `callback` for each registered runtime and its identifying callback.
     * @experimental
     */
    forEach(callback) {
        return this._internal.forEach(callback);
    }
    /** @see Context.inject */
    inject(inject, callback) {
        return this.plugin({ inject, apply: callback, name: callback.name });
    }
    plugin(component, config, options = {}) {
        const opts = typeof options === 'function' ? { getStack: options } : options;
        const { inject, runtime, created } = this._prepare(component, 'plugin');
        try {
            const fiber = new PluginFiber(this.ctx, config, inject, runtime, { ...opts, getStack: opts.getStack ?? buildStack() });
            const handle = Object.create(fiber);
            handle.then = (onFulfilled, onRejected) => fiber.await().then(() => fiber).then(onFulfilled, onRejected);
            return handle;
        }
        catch (error) {
            if (created && !runtime.fibers.length)
                this._unregister(runtime);
            throw error;
        }
    }
    /**
     * @param options - lifecycle hooks and stack-capture options for the fiber.
     * @see Context.use
     */
    use(component, config, options = {}) {
        const { inject, runtime, created } = this._prepare(component, 'component');
        try {
            return new ComponentFiber(this.ctx, config, inject, runtime, { ...options, getStack: options.getStack ?? buildStack() });
        }
        catch (error) {
            if (created && !runtime.fibers.length)
                this._unregister(runtime);
            throw error;
        }
    }
    _prepare(component, kind) {
        const forwarded = this._forward(component);
        if (!forwarded)
            throw new Error('invalid ' + kind + ', expect function or object with an "apply" method, received ' + typeof component);
        if (kind === 'plugin') {
            this.ctx.fiber.assertActive();
            if (this.ctx.fiber.state === FiberState.UNLOADING)
                throw new FiberError('INACTIVE_EFFECT');
        }
        else {
            this.ctx.fiber.assertRunning();
        }
        const [callback, target] = forwarded;
        const existing = this._internal.get(callback);
        const runtime = existing ?? this._create(callback, target);
        return { inject: Inject.resolve(target.inject), runtime, created: !existing };
    }
}
