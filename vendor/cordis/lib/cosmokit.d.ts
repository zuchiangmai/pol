export type Dict<T = any, K extends string | symbol = string> = {
    [key in K]: T;
};
export type Promisify<T> = Promise<T extends Promise<infer S> ? S : T>;
export type Awaitable<T> = [T] extends [Promise<unknown>] ? T : T | Promise<T>;
export declare function isNullable(value: any): value is null | undefined | void;
export declare function defineProperty<T, K extends keyof T>(object: T, key: K, value: T[K]): T;
export declare function defineProperty<T, K extends keyof any>(object: T, key: K, value: any): T;
export declare function hyphenate(source: string): string;
/** Recursively readonly data returned by a volatile config reference. */
export type VolatileSnapshot<T> = T extends object ? {
    readonly [K in keyof T]: VolatileSnapshot<T[K]>;
} : T;
/** A stable reference; keep the reference, or capture its value for one operation only. */
export interface Volatile<T> {
    /** @returns the current immutable snapshot, including undefined for an absent value. */
    get(): VolatileSnapshot<T>;
}
/**
 * Create a detached reference containing an immutable copy of the supplied data.
 */
export declare function createVolatile<T>(value: T): Volatile<T>;
/**
 * Identify volatile references across module copies via the shared global symbol.
 */
export declare function isVolatile(value: unknown): value is Volatile<unknown>;
/**
 * Collect config references without descending into their snapshots or opaque objects.
 */
export declare function volatileEntries(value: unknown): {
    path: string[];
    ref: Volatile<unknown>;
}[];
/**
 * Commit an already validated immutable snapshot from another reference.
 */
export declare function updateVolatile(target: Volatile<unknown>, source: Volatile<unknown>): void;
export declare function deepEqual(a: any, b: any, strict?: boolean): boolean;
