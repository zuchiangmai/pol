export type Dict<T = any, K extends string | symbol = string> = {
    [key in K]: T;
};
export type Promisify<T> = Promise<T extends Promise<infer S> ? S : T>;
export type Awaitable<T> = [T] extends [Promise<unknown>] ? T : T | Promise<T>;
export declare function isNullable(value: any): value is null | undefined | void;
export declare function defineProperty<T, K extends keyof T>(object: T, key: K, value: T[K]): T;
export declare function defineProperty<T, K extends keyof any>(object: T, key: K, value: any): T;
export declare function hyphenate(source: string): string;
