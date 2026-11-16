import { defineProperty } from './cosmokit.js';
import { Fiber } from './fiber.js';
import { buildOuterStack, DisposableList, symbols, withProps } from './utils.js';
function isApplicable(object) {
    return object && typeof object === 'object' && typeof object.apply === 'function';
}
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
    get size() {
        return this._internal.size;
    }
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
    get(component) {
        const key = this._forward(component)?.[0];
        return key && this._internal.get(key);
    }
    has(component) {
        const key = this._forward(component)?.[0];
        return !!key && this._internal.has(key);
    }
    _unregister(runtime) {
        this._internal.delete(runtime.callback);
    }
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
            fiber._replace(target, Inject.resolve(newComponent.inject));
        }
        return fibers;
    }
    keys() {
        return this._internal.keys();
    }
    values() {
        return this._internal.values();
    }
    entries() {
        return this._internal.entries();
    }
    forEach(callback) {
        return this._internal.forEach(callback);
    }
    inject(inject, callback) {
        return this.use({ inject, apply: callback, name: callback.name });
    }
    /** @deprecated Use `registry.use()` instead. */
    plugin(component, config, getOuterStack = buildOuterStack()) {
        return this.use(component, config, getOuterStack);
    }
    use(component, config, getOuterStack = buildOuterStack()) {
        // check if it's a valid component
        const forwarded = this._forward(component);
        if (!forwarded)
            throw new Error('invalid component, expect function or object with an "apply" method, received ' + typeof component);
        this.ctx.fiber.assertActive();
        const [callback, target] = forwarded;
        const runtime = this._internal.get(callback) ?? this._create(callback, target);
        const fiber = new Fiber(this.ctx, config, Inject.resolve(target.inject), runtime, getOuterStack);
        const wrapped = Object.create(fiber);
        wrapped.then = (onFulfilled, onRejected) => {
            return fiber.await().then(onFulfilled, onRejected);
        };
        return wrapped;
    }
}
