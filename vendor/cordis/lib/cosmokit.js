// The parts of cosmokit 1.8.1 that Cordis uses, taken from its published
// lib/index.mjs and lib/index.d.ts unchanged except for TypeScript types.
// cosmokit is MIT, Copyright (c) 2021-present Shigma; see LICENSE.cosmokit.
// pol patch (Inline minimal dependencies, README.md): Cordis imports these locally instead of installing cosmokit.
export function isNullable(value) {
    return value === null || value === void 0;
}
export function defineProperty(object, key, value) {
    return Object.defineProperty(object, key, { writable: true, value, enumerable: false });
}
function tokenize(source, delimiters, delimiter) {
    const output = [];
    let state = 0; /* DELIM */
    for (let i = 0; i < source.length; i++) {
        const code = source.charCodeAt(i);
        if (code >= 65 && code <= 90) {
            if (state === 1 /* UPPER */) {
                const next = source.charCodeAt(i + 1);
                if (next >= 97 && next <= 122) {
                    output.push(delimiter);
                }
                output.push(code + 32);
            }
            else {
                if (state !== 0 /* DELIM */) {
                    output.push(delimiter);
                }
                output.push(code + 32);
            }
            state = 1; /* UPPER */
        }
        else if (code >= 97 && code <= 122) {
            output.push(code);
            state = 2; /* LOWER */
        }
        else if (delimiters.includes(code)) {
            if (state !== 0 /* DELIM */) {
                output.push(delimiter);
            }
            state = 0; /* DELIM */
        }
        else {
            output.push(code);
        }
    }
    return String.fromCharCode(...output);
}
export function hyphenate(source) {
    return tokenize(source, [45, 95], 45);
}
// Volatile config reference protocol and volatile-aware deepEqual, adapted from
// deepseek-ai/deepseek-harness (dsh-v0.2.3-alpha.4, packages/cosmokit/src/volatile.ts & types.ts).
// pol patch (Volatile configuration, README.md).
const kVolatileWrite = Symbol.for('cosmokit.volatile.write');
function snapshot(value, ancestors = new Set()) {
    if (typeof value === 'function')
        throw new TypeError('volatile config cannot contain functions');
    if (value === null || typeof value !== 'object')
        return value;
    if (ancestors.has(value))
        throw new TypeError('volatile config cannot contain cycles');
    ancestors.add(value);
    try {
        if (Array.isArray(value))
            return Object.freeze(value.map(item => snapshot(item, ancestors)));
        if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
            throw new TypeError('volatile config objects must be plain objects or arrays');
        }
        return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, ancestors)])));
    }
    finally {
        ancestors.delete(value);
    }
}
/**
 * Create a detached reference containing an immutable copy of the supplied data.
 */
export function createVolatile(value) {
    let current = snapshot(value);
    return Object.freeze({
        get: () => current,
        [kVolatileWrite]: (next) => { current = next; },
    });
}
/**
 * Identify volatile references across module copies via the shared global symbol.
 */
export function isVolatile(value) {
    return typeof value === 'object' && value !== null && kVolatileWrite in value;
}
/**
 * Collect config references without descending into their snapshots or opaque objects.
 */
export function volatileEntries(value) {
    const ancestors = new Set();
    function visit(current, path) {
        if (isVolatile(current))
            return [{ path, ref: current }];
        if (!current || typeof current !== 'object' || ancestors.has(current))
            return [];
        if (!Array.isArray(current) && Object.getPrototypeOf(current) !== Object.prototype && Object.getPrototypeOf(current) !== null)
            return [];
        ancestors.add(current);
        try {
            return Object.entries(current).flatMap(([key, child]) => visit(child, [...path, key]));
        }
        finally {
            ancestors.delete(current);
        }
    }
    return visit(value, []);
}
/**
 * Commit an already validated immutable snapshot from another reference.
 */
export function updateVolatile(target, source) {
    ;
    target[kVolatileWrite](source.get());
}
function is(type, value) {
    if (arguments.length === 1)
        return (value2) => is(type, value2);
    return (type in globalThis && value instanceof globalThis[type]) || Object.prototype.toString.call(value).slice(8, -1) === type;
}
function isArrayBufferLike(value) {
    return is('ArrayBuffer', value) || is('SharedArrayBuffer', value);
}
function isPlainRecord(value) {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
export function deepEqual(a, b, strict) {
    return _deepEqual(a, b, strict, new Set(), new Set());
}
function _deepEqual(a, b, strict, seenA, seenB) {
    if (a === b)
        return true;
    if (!strict && isNullable(a) && isNullable(b))
        return true;
    if (typeof a !== typeof b)
        return false;
    if (typeof a !== 'object')
        return false;
    if (!a || !b)
        return false;
    if (seenA.has(a) || seenB.has(b))
        return false;
    function check(test, then) {
        return test(a) ? (test(b) ? then(a, b) : false) : test(b) ? false : void 0;
    }
    seenA.add(a);
    seenB.add(b);
    try {
        return (check(isVolatile, () => true) ??
            check(Array.isArray, (a2, b2) => {
                if (a2.length !== b2.length)
                    return false;
                for (let i = 0; i < a2.length; i++) {
                    if (!_deepEqual(a2[i], b2[i], strict, seenA, seenB))
                        return false;
                }
                return true;
            }) ??
            check(is('Date'), (a2, b2) => a2.valueOf() === b2.valueOf()) ??
            check(is('RegExp'), (a2, b2) => a2.source === b2.source && a2.flags === b2.flags) ??
            check(is('URL'), (a2, b2) => a2.href === b2.href) ??
            check(isArrayBufferLike, (a2, b2) => {
                if (a2.byteLength !== b2.byteLength)
                    return false;
                const viewA = new Uint8Array(a2);
                const viewB = new Uint8Array(b2);
                for (let i = 0; i < viewA.length; i++) {
                    if (viewA[i] !== viewB[i])
                        return false;
                }
                return true;
            }) ??
            ((isPlainRecord(a) && isPlainRecord(b))
                ? Object.keys({ ...a, ...b }).every((key) => _deepEqual(a[key], b[key], strict, seenA, seenB))
                : false));
    }
    finally {
        seenA.delete(a);
        seenB.delete(b);
    }
}
