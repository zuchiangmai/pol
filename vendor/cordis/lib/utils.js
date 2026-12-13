import { defineProperty } from './cosmokit.js';
const kValidationError = Symbol.for('ValidationError');
/** Error thrown when a value fails Standard Schema validation. */
export class ValidationError extends TypeError {
    issues;
    name = 'ValidationError';
    static formatPath(path) {
        return ValidationError.normalizePath(path).map(String).join('.');
    }
    constructor(
    /** Standard Schema validation issues reported for the value. */
    issues, message = 'invalid config') {
        super(`${message}:\n` + issues.map(issue => {
            if (issue.path?.length) {
                return `  - ${issue.message} (at ${ValidationError.formatPath(issue.path)})`;
            }
            else {
                return `  - ${issue.message}`;
            }
        }).join('\n'));
        this.issues = issues;
    }
    /** Test whether `error` is a `ValidationError`, including across separate copies of `cordis`. */
    static is(error) {
        return !!error?.[kValidationError];
    }
    /**
     * Extract plain property keys from a Standard Schema issue path.
     * @experimental
     */
    static normalizePath(path = []) {
        return path.map(segment => typeof segment === 'object' ? segment.key : segment);
    }
}
Object.defineProperty(ValidationError.prototype, kValidationError, {
    value: true,
});
/**
 * Validate and normalize `config` synchronously against `runtime.Config`.
 *
 * - Returns `config` unchanged when `runtime.Config` is absent.
 * - Throws `ValidationError` when validation reports issues.
 * - Throws `TypeError` if the schema returns a promise.
 * @internal
 */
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
/**
 * An ordered list whose entries are removed through the disposers returned on insertion.
 * @experimental
 */
export class DisposableList {
    sn = 0;
    head = new Map();
    tail = new Map();
    weak = new WeakMap();
    /**
     * Number of entries currently in the list.
     * @experimental
     */
    get length() {
        return this.head.size + this.tail.size;
    }
    /**
     * Append `value` to the end of the list and return a disposer that removes this insertion.
     * @experimental
     */
    push(value) {
        const sn = ++this.sn;
        this.tail.set(sn, value);
        this.weak.set(value, sn);
        return () => {
            this.tail.delete(sn);
        };
    }
    /**
     * Prepend `value` to the start of the list and return a disposer that removes this insertion.
     * @experimental
     */
    unshift(value) {
        const sn = -++this.sn;
        this.head.set(sn, value);
        this.weak.set(value, sn);
        return () => {
            this.head.delete(sn);
        };
    }
    /**
     * Remove the most recent insertion of `value` from the list.
     * @experimental
     */
    delete(value) {
        const sn = this.weak.get(value);
        if (!sn)
            return;
        (sn < 0 ? this.head : this.tail).delete(sn);
    }
    /**
     * Remove all entries and return them in iteration order.
     * @experimental
     */
    drain() {
        const values = [...this];
        this.head.clear();
        this.tail.clear();
        return values;
    }
    [Symbol.iterator]() {
        if (!this.head.size)
            return this.tail.values();
        return [...this.head.values()].reverse().concat([...this.tail.values()]).values();
    }
    [Symbol.for('nodejs.util.inspect.custom')]() {
        return [...this];
    }
}
/**
 * Shared global symbols used internally and re-exposed as static constants on `Context` and `Service`.
 * @experimental
 */
export const symbols = {
    // internal symbols
    shadow: Symbol.for('cordis.shadow'),
    caller: Symbol.for('cordis.caller'),
    receiver: Symbol.for('cordis.receiver'),
    original: Symbol.for('cordis.original'),
    decorator: Symbol.for('cordis.decorator'),
    initHooks: Symbol.for('cordis.initHooks'),
    checkProto: Symbol.for('cordis.checkProto'),
    // context symbols
    root: Symbol.for('cordis.root'),
    /** @deprecated No longer used. */
    effect: Symbol.for('cordis.effect'),
    filter: Symbol.for('cordis.filter'),
    isolate: Symbol.for('cordis.isolate'),
    intercept: Symbol.for('cordis.intercept'),
    // service symbols
    init: Symbol.for('cordis.init'),
    check: Symbol.for('cordis.check'),
    invoke: Symbol.for('cordis.invoke'),
    metadata: Symbol.for('cordis.metadata'),
    extend: Symbol.for('cordis.extend'),
    tracker: Symbol.for('cordis.tracker'),
    mergeIntercept: Symbol.for('cordis.mergeIntercept'),
    resolveIntercept: Symbol.for('cordis.resolveIntercept'),
};
const GeneratorFunction = function* () { }.constructor;
const AsyncGeneratorFunction = async function* () { }.constructor;
/** @internal */
export function isConstructor(func) {
    // async function or arrow function
    if (!func.prototype)
        return false;
    // generator function (a malformed definition is not rejected: `mock.fn()` is proxied)
    // we cannot use below check because `mock.fn()` is proxied
    // if (func.prototype.constructor !== func) return false
    if (func instanceof GeneratorFunction)
        return false;
    // polyfilled AsyncGeneratorFunction === Function
    if (AsyncGeneratorFunction !== Function && func instanceof AsyncGeneratorFunction)
        return false;
    return true;
}
/** @internal */
export function joinPrototype(proto1, proto2) {
    if (proto1 === Object.prototype)
        return proto2;
    const result = Object.create(joinPrototype(Object.getPrototypeOf(proto1), proto2));
    for (const key of Reflect.ownKeys(proto1)) {
        Object.defineProperty(result, key, Object.getOwnPropertyDescriptor(proto1, key));
    }
    return result;
}
/** @internal */
export function isObject(value) {
    return value && (typeof value === 'object' || typeof value === 'function');
}
/** @internal */
export function getPropertyDescriptor(target, prop) {
    let proto = target;
    while (proto) {
        const desc = Reflect.getOwnPropertyDescriptor(proto, prop);
        if (desc)
            return desc;
        proto = Object.getPrototypeOf(proto);
    }
}
/** @internal */
export function getTraceable(ctx, value) {
    if (!isObject(value))
        return value;
    if (Object.hasOwn(value, symbols.shadow)) {
        return Object.getPrototypeOf(value);
    }
    const tracker = value[symbols.tracker];
    if (!tracker)
        return value;
    return createTraceable(ctx, value, tracker);
}
/** @internal */
export function withProps(target, props) {
    if (!props)
        return target;
    return new Proxy(target, {
        get: (target, prop, receiver) => {
            if (prop in props && prop !== 'constructor')
                return Reflect.get(props, prop, receiver);
            return Reflect.get(target, prop, receiver);
        },
        set: (target, prop, value, receiver) => {
            if (prop in props && prop !== 'constructor')
                return Reflect.set(props, prop, value, receiver);
            return Reflect.set(target, prop, value, receiver);
        },
    });
}
function withProp(target, prop, value) {
    return withProps(target, Object.defineProperty(Object.create(null), prop, {
        value,
        writable: false,
    }));
}
function createShadow(useSite, target, property, receiver) {
    if (!property)
        return receiver;
    const value = getPropertyDescriptor(target, property)?.value;
    if (!value)
        return receiver;
    const defSite = value[symbols.shadow] ?? value;
    return withProp(receiver, property, useSite.extend({ [symbols.shadow]: defSite }));
}
function createShadowMethod(ctx, value, outer, shadow) {
    return new Proxy(value, {
        apply: (target, thisArg, args) => {
            if (thisArg === outer)
                thisArg = shadow;
            return getTraceable(ctx, Reflect.apply(target, thisArg, args));
        },
    });
}
// `ctx` may be a shadow, i.e. a pair of:
// - def site: where the accessing code was defined, governs service resolution
// - use site: where the service is consumed, governs intercept, isolate and effects
function createTraceable(ctx, value, tracker) {
    const defSite = ctx[symbols.shadow] ?? ctx;
    const useSite = ctx[symbols.shadow] ? Object.getPrototypeOf(ctx) : ctx;
    const proxy = new Proxy(value, {
        get: (target, prop, receiver) => {
            if (prop === symbols.original)
                return target;
            if (prop === symbols.caller)
                return defSite;
            if (prop === tracker.property)
                return useSite;
            if (typeof prop === 'symbol') {
                return Reflect.get(target, prop, receiver);
            }
            // `ctx` rather than `useSite`, so that `ctx.foo.bar` and `ctx['foo:bar']` are
            // governed by the same def site
            if (tracker.associate && useSite.reflect['props'][`${tracker.associate}:${prop}`]) {
                return Reflect.get(ctx, `${tracker.associate}:${prop}`, withProp(ctx, symbols.receiver, receiver));
            }
            let shadow, innerValue;
            const desc = getPropertyDescriptor(target, prop);
            if (desc && 'value' in desc) {
                innerValue = desc.value;
            }
            else {
                shadow = createShadow(useSite, target, tracker.property, receiver);
                innerValue = Reflect.get(target, prop, shadow);
            }
            const innerTracker = innerValue?.[symbols.tracker];
            if (innerTracker) {
                return createTraceable(useSite, innerValue, innerTracker);
            }
            else if (!tracker.noShadow && typeof innerValue === 'function') {
                shadow ??= createShadow(useSite, target, tracker.property, receiver);
                return createShadowMethod(useSite, innerValue, receiver, shadow);
            }
            else {
                return innerValue;
            }
        },
        set: (target, prop, value, receiver) => {
            if (prop === symbols.original)
                return false;
            if (prop === symbols.caller)
                return false;
            if (prop === tracker.property)
                return false;
            if (typeof prop === 'symbol') {
                return Reflect.set(target, prop, value, receiver);
            }
            if (tracker.associate && useSite.reflect['props'][`${tracker.associate}:${prop}`]) {
                return Reflect.set(ctx, `${tracker.associate}:${prop}`, value, withProp(ctx, symbols.receiver, receiver));
            }
            const shadow = createShadow(useSite, target, tracker.property, receiver);
            return Reflect.set(target, prop, value, shadow);
        },
        apply: (target, thisArg, args) => {
            const receiver = tracker.noShadow
                ? proxy
                : createShadow(useSite, target, tracker.property, proxy);
            return applyTraceable(receiver, target, thisArg, args);
        },
    });
    return proxy;
}
function applyTraceable(proxy, value, thisArg, args) {
    if (!value[symbols.invoke])
        return Reflect.apply(value, thisArg, args);
    return value[symbols.invoke].apply(proxy, args);
}
/** @internal */
export function createCallable(name, proto, tracker) {
    const self = function (...args) {
        const proxy = createTraceable(self['ctx'], self, tracker);
        return Reflect.apply(proxy, this, args);
    };
    defineProperty(self, 'name', name);
    return Object.setPrototypeOf(self, proto);
}
function handleError(info, reason, getStack) {
    // a value without a stack is thrown as it is, and wrapped by `formatError()` when reported
    if (typeof reason?.stack !== 'string')
        throw reason;
    // long stack trace
    const innerLines = info.error.stack.split('\n');
    const lines = reason.stack.split('\n');
    let index = lines.indexOf(innerLines[2]);
    if (index === -1)
        throw reason;
    index -= info.offset;
    while (index > 0) {
        if (!lines[index - 1].endsWith(' (<anonymous>)'))
            break;
        index -= 1;
    }
    lines.splice(index, Infinity, ...getStack());
    reason.stack = lines.join('\n');
    throw reason;
}
/**
 * Run `callback` and splice outer stack frames from `getStack` into any
 * synchronous or asynchronous error carrying a `stack` property.
 * @experimental
 */
export function composeError(callback, getStack = buildStack()) {
    const info = { offset: 1, error: new Error() };
    try {
        const result = callback(info);
        if (isObject(result) && 'then' in result) {
            return result.then(undefined, (reason) => handleError(info, reason, getStack));
        }
        else {
            return result;
        }
    }
    catch (reason) {
        handleError(info, reason, getStack);
    }
}
/** @internal */
export function formatError(reason, getStack) {
    if (typeof reason?.stack === 'string')
        return reason;
    // `new Error()` cannot convert a symbol
    const error = new Error(typeof reason === 'symbol' ? reason.toString() : reason);
    const lines = error.stack.split('\n');
    lines.splice(1, Infinity, ...getStack());
    error.stack = lines.join('\n');
    return error;
}
function createSuppressedError() {
    const data = (value) => ({
        value, writable: true, configurable: true, enumerable: false,
    });
    function SuppressedError(error, suppressed, message) {
        const result = Reflect.construct(Error, [message], new.target ?? SuppressedError);
        return Object.defineProperties(result, {
            error: data(error),
            suppressed: data(suppressed),
        });
    }
    Object.setPrototypeOf(SuppressedError, Error);
    Object.setPrototypeOf(SuppressedError.prototype, Error.prototype);
    Object.defineProperties(SuppressedError.prototype, {
        name: data('SuppressedError'),
        message: data(''),
    });
    Object.defineProperty(SuppressedError, 'prototype', { writable: false });
    return SuppressedError;
}
/** @internal */
export const SuppressedError = globalThis.SuppressedError ?? createSuppressedError();
/** @internal */
export function buildStack(offset = 0) {
    const outerError = new Error();
    return () => outerError.stack.split('\n').slice(3 + offset);
}
