import { valueMap } from './cosmokit.js';
// pol patch (Configuration never executes code, README.md):
// `{ __jsExpr }` is treated as plain data, never an executable expression.
export function isJsExpr(_value) {
    return false;
}
export function isRawValue(value) {
    return value instanceof Object && '__rawValue' in value;
}
// pol patch (Configuration never executes code, README.md):
// There is no `new Function` or `eval` wrapper; `evaluate()` always throws.
export function evaluate(_ctx, _expr, _trace) {
    throw new Error('pol does not evaluate expressions in config');
}
/** Evaluate the expressions in a value, skipping `RawValue` nodes. */
export function interpolate(ctx, value, path, getLocation, getStack) {
    if (isRawValue(value)) {
        return value.__rawValue;
    }
    else if (isJsExpr(value)) {
        const trace = getLocation ? {
            label: path.map(String).join('.'),
            locate: (offset) => getLocation(path, offset),
            getStack: getStack ?? (() => []),
        } : undefined;
        return evaluate(ctx, value.__jsExpr, trace);
    }
    else if (!value || typeof value !== 'object') {
        return value;
    }
    else if (Array.isArray(value)) {
        return value.map((item, index) => interpolate(ctx, item, [...path, index], getLocation, getStack));
    }
    else {
        return valueMap(value, (item, key) => interpolate(ctx, item, [...path, key], getLocation, getStack));
    }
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
