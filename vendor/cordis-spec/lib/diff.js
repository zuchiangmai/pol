import { deepEqual } from './cosmokit.js';
import { isJsExpr, isRawValue } from './expression.js';
const kConfigMeta = Symbol.for('pol.config.meta');
function getConfigMeta(schema) {
    if (!schema || (typeof schema !== 'object' && typeof schema !== 'function'))
        return undefined;
    return Reflect.get(schema, kConfigMeta);
}
function isRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || isJsExpr(value) || isRawValue(value))
        return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}
function equal(a, b, meta, ancestors) {
    if (meta?.kind === 'volatile')
        return true;
    if (meta?.kind !== 'object' || !meta.fields || !meta.hasVolatile || ancestors.has(meta))
        return deepEqual(a, b, true);
    const left = a ?? meta.defaultValue;
    const right = b ?? meta.defaultValue;
    if (!isRecord(left) || !isRecord(right))
        return deepEqual(left, right, true);
    const { fields } = meta;
    ancestors.add(meta);
    try {
        return Object.keys({ ...left, ...right }).every(key => equal(left[key], right[key], Object.hasOwn(fields, key) ? fields[key] : undefined, ancestors));
    }
    finally {
        ancestors.delete(meta);
    }
}
/**
 * Compare two raw configs, treating schema-declared volatile fields at fixed object paths as equal
 * and absent objects as their schema default, without validating config or modifying inputs.
 */
export function equalExceptVolatile(previous, next, schema) {
    const meta = getConfigMeta(schema);
    return meta?.hasVolatile ? equal(previous, next, meta, new Set()) : deepEqual(previous, next, true);
}
