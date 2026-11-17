export type Dict<T = any, K extends string | symbol = string> = {
    [key in K]: T;
};
export type Awaitable<T> = [T] extends [Promise<unknown>] ? T : T | Promise<T>;
export declare function isNullable(value: any): value is null | undefined | void;
export declare function isNonNullable<T>(value: T): value is NonNullable<T>;
export declare function defineProperty<T, K extends keyof T>(object: T, key: K, value: T[K]): T;
export declare function defineProperty<T, K extends keyof any>(object: T, key: K, value: any): T;
export declare function valueMap<U, T, K extends string>(object: Dict<T, K>, transform: (value: T, key: K) => U): Dict<U, K>;
export declare function deepEqual(a: any, b: any, strict?: boolean): boolean;
