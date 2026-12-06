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
function isPlainRecord(value) {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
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
        if (!isPlainRecord(value))
            throw new TypeError('volatile config objects must be plain objects or arrays');
        return Object.freeze(Object.fromEntries(Object.entries(value).map(([k, v]) => [k, snapshot(v, ancestors)])));
    }
    finally {
        ancestors.delete(value);
    }
}
export function createVolatile(value) {
    let current = snapshot(value);
    return Object.freeze({
        get: () => current,
        [kVolatileWrite]: (next) => { current = next; },
    });
}
export function isVolatile(value) {
    return typeof value === 'object' && value !== null && kVolatileWrite in value;
}
export function volatileEntries(value) {
    const ancestors = new Set();
    const visit = (cur, path) => {
        if (isVolatile(cur))
            return [{ path, ref: cur }];
        if (!cur || typeof cur !== 'object' || ancestors.has(cur))
            return [];
        if (!Array.isArray(cur) && !isPlainRecord(cur))
            return [];
        ancestors.add(cur);
        try {
            return Object.entries(cur).flatMap(([k, child]) => visit(child, [...path, k]));
        }
        finally {
            ancestors.delete(cur);
        }
    };
    return visit(value, []);
}
export function updateVolatile(target, source) {
    ;
    target[kVolatileWrite](source.get());
}
const tagOf = (v) => Object.prototype.toString.call(v).slice(8, -1);
const isDate = (v) => v instanceof Date || tagOf(v) === 'Date';
const isRegExp = (v) => v instanceof RegExp || tagOf(v) === 'RegExp';
const isUrl = (v) => v instanceof URL || tagOf(v) === 'URL';
const isBuf = (v) => {
    const t = tagOf(v);
    return t === 'ArrayBuffer' || t === 'SharedArrayBuffer';
};
export function deepEqual(a, b, strict) {
    return _eq(a, b, strict, new Set(), new Set());
}
function _eq(a, b, strict, seenA, seenB) {
    if (a === b)
        return true;
    if (!strict && isNullable(a) && isNullable(b))
        return true;
    if (typeof a !== typeof b || typeof a !== 'object' || !a || !b)
        return false;
    if (seenA.has(a) || seenB.has(b))
        return false;
    const pair = (test, cmp) => test(a) ? (test(b) ? cmp(a, b) : false) : test(b) ? false : undefined;
    seenA.add(a);
    seenB.add(b);
    try {
        return (pair(isVolatile, () => true) ??
            pair(Array.isArray, (x, y) => {
                if (x.length !== y.length)
                    return false;
                for (let i = 0; i < x.length; i++)
                    if (!_eq(x[i], y[i], strict, seenA, seenB))
                        return false;
                return true;
            }) ??
            pair(isDate, (x, y) => x.valueOf() === y.valueOf()) ??
            pair(isRegExp, (x, y) => x.source === y.source && x.flags === y.flags) ??
            pair(isUrl, (x, y) => x.href === y.href) ??
            pair(isBuf, (x, y) => {
                if (x.byteLength !== y.byteLength)
                    return false;
                const va = new Uint8Array(x), vb = new Uint8Array(y);
                for (let i = 0; i < va.length; i++)
                    if (va[i] !== vb[i])
                        return false;
                return true;
            }) ??
            (isPlainRecord(a) && isPlainRecord(b) && Object.keys({ ...a, ...b }).every(k => _eq(a[k], b[k], strict, seenA, seenB))));
    }
    finally {
        seenA.delete(a);
        seenB.delete(b);
    }
}
