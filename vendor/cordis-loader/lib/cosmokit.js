// The parts of cosmokit 1.8.1 that the Cordis loader uses, taken from its
// published lib/index.mjs and lib/index.d.ts unchanged except for TypeScript types.
// cosmokit is MIT, Copyright (c) 2021-present Shigma; see LICENSE.cosmokit.
// pol change V1 (README.md): the loader imports these from here, not from the cosmokit package.
export function isNullable(value) {
    return value === null || value === void 0;
}
export function isNonNullable(value) {
    return !isNullable(value);
}
export function defineProperty(object, key, value) {
    return Object.defineProperty(object, key, { writable: true, value, enumerable: false });
}
export function valueMap(object, transform) {
    return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, transform(value, key)]));
}
function is(type, value) {
    if (arguments.length === 1)
        return (value2) => is(type, value2);
    return (type in globalThis && value instanceof globalThis[type]) || Object.prototype.toString.call(value).slice(8, -1) === type;
}
function isArrayBufferLike(value) {
    return is('ArrayBuffer', value) || is('SharedArrayBuffer', value);
}
export function deepEqual(a, b, strict) {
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
    function check(test, then) {
        return test(a) ? (test(b) ? then(a, b) : false) : test(b) ? false : void 0;
    }
    return (check(Array.isArray, (a2, b2) => a2.length === b2.length && a2.every((item, index) => deepEqual(item, b2[index]))) ??
        check(is('Date'), (a2, b2) => a2.valueOf() === b2.valueOf()) ??
        check(is('RegExp'), (a2, b2) => a2.source === b2.source && a2.flags === b2.flags) ??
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
        Object.keys({ ...a, ...b }).every((key) => deepEqual(a[key], b[key], strict)));
}
