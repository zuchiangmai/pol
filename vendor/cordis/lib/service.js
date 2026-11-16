import { defineProperty, isNullable } from './cosmokit.js';
import { Context } from './context.js';
import { locate } from './reflect.js';
import { createCallable, joinPrototype, symbols } from './utils.js';
export class Service {
    ctx;
    static init = symbols.init;
    static check = symbols.check;
    static invoke = symbols.invoke;
    static metadata = symbols.metadata;
    static extend = symbols.extend;
    static tracker = symbols.tracker;
    static mergeIntercept = symbols.mergeIntercept;
    static resolveIntercept = symbols.resolveIntercept;
    name;
    constructor(ctx, name) {
        this.ctx = ctx;
        name ??= this.constructor['provide'];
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
    [symbols.filter](ctx) {
        return ctx[symbols.isolate][this.name] === this.ctx[symbols.isolate][this.name];
    }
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
    [symbols.mergeIntercept](...values) {
        return Object.assign({}, ...values);
    }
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
