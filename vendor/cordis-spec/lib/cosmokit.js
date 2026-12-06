// The parts of cosmokit 1.8.1 that @cordisjs/spec uses, re-exporting shared
// deepEqual and volatile helpers from vendored cordis.
// cosmokit is MIT, Copyright (c) 2021-present Shigma; see LICENSE.cosmokit.
// pol patch (Inline minimal dependencies, README.md).
export { deepEqual, isVolatile, updateVolatile, volatileEntries, } from 'cordis';
export function noop() { }
export function isNullable(value) {
    return value === null || value === void 0;
}
export function valueMap(object, transform) {
    return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, transform(value, key)]));
}
