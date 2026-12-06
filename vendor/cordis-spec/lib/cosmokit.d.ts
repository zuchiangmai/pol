export type Dict<T = any, K extends string | symbol = string> = {
    [key in K]: T;
};
export declare function noop(): any;
export declare function isNullable(value: any): value is null | undefined | void;
export declare function valueMap<U, T, K extends string>(object: Dict<T, K>, transform: (value: T, key: K) => U): Dict<U, K>;
export declare function deepEqual(a: any, b: any, strict?: boolean): boolean;
