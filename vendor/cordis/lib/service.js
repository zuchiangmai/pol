import { defineProperty, isNullable } from './cosmokit.js';
import { Context } from './context.js';
import { locate } from './reflect.js';
import { createCallable, joinPrototype, symbols } from './utils.js';
/** Base class for services registered on `Context`. */
export class Service {
    ctx;
    /** Symbol key for an optional instance method run after class construction; its return value is collected as an effect. */
    static init = symbols.init;
    /**
     * Symbol key for an optional availability predicate evaluated in a dependent's context before admitting it.
     * @experimental
     */
    static check = symbols.check;
    /**
     * Symbol key for the call body of a callable service.
     * @experimental
     */
    static invoke = symbols.invoke;
    /**
     * Symbol key carrying the phantom intercept-metadata type parameter `T`.
     * @experimental
     */
    static metadata = symbols.metadata;
    /**
     * Symbol key for the protected helper that derives an extended service instance.
     * @experimental
     */
    static extend = symbols.extend;
    /**
     * Symbol key for context-tracing metadata attached to tracked objects.
     * @experimental
     */
    static tracker = symbols.tracker;
    /**
     * Symbol key for the hook that merges intercept metadata values.
     * @experimental
     */
    static mergeIntercept = symbols.mergeIntercept;
    /**
     * Symbol key for the helper that resolves effective intercept metadata for the current caller.
     * @experimental
     */
    static resolveIntercept = symbols.resolveIntercept;
    /** The service name under which this instance is registered. */
    name;
    /** Register this instance as service `name` on `ctx`. */
    constructor(
    /** Context associated with this service instance. */
    ctx, name) {
        this.ctx = ctx;
        let self = this;
        const tracker = {
            associate: name,
            property: 'ctx',
        };
        if (self[symbols.invoke]) {
            self = createCallable(name, joinPrototype(Object.getPrototypeOf(this), Function.prototype), tracker);
        }
        self.ctx = ctx;
        self.name = name;
        defineProperty(self, symbols.tracker, tracker);
        self.ctx.reflect.provide(name, self, this[symbols.check]);
        return self;
    }
    /**
     * Default event filter matching contexts in the same isolation realm for this service.
     * @experimental
     */
    [symbols.filter](ctx) {
        return ctx[symbols.isolate][this.name] === this.ctx[symbols.isolate][this.name];
    }
    /**
     * Derive an instance inheriting from this service with `props` assigned, preserving callability when `[Service.invoke]` is defined.
     * @experimental
     */
    [symbols.extend](props) {
        let self;
        if (this[Service.invoke]) {
            self = createCallable(this.name, this, this[symbols.tracker]);
        }
        else {
            self = Object.create(this);
        }
        return Object.assign(self, props);
    }
    /**
     * Merge intercept metadata values ordered from lowest to highest precedence.
     * Defaults to a shallow `Object.assign`.
     * @experimental
     */
    [symbols.mergeIntercept](...values) {
        return Object.assign({}, ...values);
    }
    /**
     * Resolve the effective intercept metadata for the current caller by combining
     * the admitting fiber's `inject` metadata and ancestor `ctx.intercept()`
     * entries through `[Service.mergeIntercept]`.
     * @experimental
     */
    [symbols.resolveIntercept]() {
        const values = [];
        let intercept = this.ctx[Context.intercept];
        while (this.name in intercept) {
            if (Object.hasOwn(intercept, this.name)) {
                values.unshift(intercept[this.name]);
            }
            intercept = Object.getPrototypeOf(intercept);
        }
        const value = locate(this[symbols.caller] ?? this.ctx, this.name)?.fiber?.inject[this.name];
        if (!isNullable(value))
            values.unshift(value);
        const merge = this[symbols.mergeIntercept] ?? Service.prototype[symbols.mergeIntercept];
        return merge.apply(this, values);
    }
    static [Symbol.hasInstance](instance) {
        if (!instance)
            return false;
        let constructor = instance.constructor;
        while (constructor) {
            // constructor may be a proxy
            constructor = constructor.prototype?.constructor;
            if (constructor === this)
                return true;
            constructor &&= Object.getPrototypeOf(constructor);
        }
        return false;
    }
}
