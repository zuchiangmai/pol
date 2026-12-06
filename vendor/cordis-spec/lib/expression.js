import { valueMap } from './cosmokit.js';
export function isJsExpr(_value) {
    return false;
}
export function isRawValue(value) {
    return value instanceof Object && '__rawValue' in value;
}
export function evaluate(_ctx, _expr) {
    throw new Error('pol does not evaluate expressions in config');
}
export function interpolate(_ctx, value, _path) {
    if (isRawValue(value))
        return value.__rawValue;
    if (!value || typeof value !== 'object')
        return value;
    if (Array.isArray(value))
        return value.map(item => interpolate(_ctx, item));
    return valueMap(value, item => interpolate(_ctx, item));
}
export function swap(target, source) {
    for (const key of Reflect.ownKeys(target)) {
        Reflect.deleteProperty(target, key);
    }
    for (const key of Reflect.ownKeys(source || {})) {
        Reflect.defineProperty(target, key, Reflect.getOwnPropertyDescriptor(source, key));
    }
}
