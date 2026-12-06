export { deepEqual, isVolatile, updateVolatile, volatileEntries, type Volatile, type VolatileSnapshot, } from 'cordis';
export type Dict<T = any, K extends string | symbol = string> = {
    [key in K]: T;
};
export declare function noop(): any;
export declare function isNullable(value: any): value is null | undefined | void;
export declare function valueMap<U, T, K extends string>(object: Record<K, T>, transform: (value: T, key: K) => U): Record<K, U>;
