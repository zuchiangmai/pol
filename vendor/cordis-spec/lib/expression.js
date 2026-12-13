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
export function interpolate(_ctx, value, _path, _locate, _getStack) {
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
export function formatLocation(location) {
    return `${location.filename}:${location.line}:${location.column}`;
}
export function formatIssue(message, location, path) {
    const where = [path, location && formatLocation(location)].filter(Boolean).join(', ');
    return where ? `  - ${message} (at ${where})` : `  - ${message}`;
}
export function formatIssues(title, issues, locate) {
    const lines = issues.map(({ message, path }) => {
        return formatIssue(message, locate?.(path), path.length ? path.map(String).join('.') : undefined);
    });
    return `${title}:\n${lines.join('\n')}`;
}
export function relocate(error, message, frames) {
    error.message = message;
    error.stack = [`${error.name}: ${message}`, ...frames].join('\n');
}
