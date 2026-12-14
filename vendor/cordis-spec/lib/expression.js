export function isJsExpr(_value) {
    return false;
}
export function isRawValue(value) {
    return value instanceof Object && '__rawValue' in value;
}
export function evaluate(_ctx, _expr) {
    throw new Error('pol does not evaluate expressions in config');
}
function isPlainObject(value) {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
export function interpolate(_ctx, value, _path, _locate, _getStack) {
    const seen = new WeakMap();
    const walk = (input) => {
        if (isRawValue(input))
            return input.__rawValue;
        if (!input || typeof input !== 'object')
            return input;
        if (seen.has(input))
            return seen.get(input);
        if (Array.isArray(input)) {
            const result = new Array(input.length);
            seen.set(input, result);
            for (let i = 0; i < input.length; i++) {
                if (i in input)
                    result[i] = walk(input[i]);
            }
            return result;
        }
        if (!isPlainObject(input))
            return input;
        const result = Object.getPrototypeOf(input) === null ? Object.create(null) : {};
        seen.set(input, result);
        for (const [key, item] of Object.entries(input)) {
            Object.defineProperty(result, key, {
                value: walk(item),
                writable: true,
                enumerable: true,
                configurable: true,
            });
        }
        return result;
    };
    return walk(value);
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
