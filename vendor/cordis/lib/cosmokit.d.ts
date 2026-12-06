export type Dict<T = any, K extends string | symbol = string> = {
    [key in K]: T;
};
export type Promisify<T> = Promise<T extends Promise<infer S> ? S : T>;
export type Awaitable<T> = [T] extends [Promise<unknown>] ? T : T | Promise<T>;
export declare function isNullable(value: any): value is null | undefined | void;
export declare function defineProperty<T, K extends keyof T>(object: T, key: K, value: T[K]): T;
export declare function defineProperty<T, K extends keyof any>(object: T, key: K, value: any): T;
export declare function hyphenate(source: string): string;
export type VolatileSnapshot<T> = T extends object ? {
    readonly [K in keyof T]: VolatileSnapshot<T[K]>;
} : T;
export interface Volatile<T> {
    get(): VolatileSnapshot<T>;
}
export declare function createVolatile<T>(value: T): Volatile<T>;
export declare function isVolatile(value: unknown): value is Volatile<unknown>;
export declare function volatileEntries(value: unknown): {
    path: string[];
    ref: Volatile<unknown>;
}[];
export declare function updateVolatile(target: Volatile<unknown>, source: Volatile<unknown>): void;
export declare function deepEqual(a: any, b: any, strict?: boolean): boolean;
