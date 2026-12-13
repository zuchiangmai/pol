import type { StandardSchemaV1 } from './standard-schema.ts';
import type { Context } from './context.ts';
import type { Component } from './registry.ts';
import type { Service } from './service.ts';
/** Error thrown when a value fails Standard Schema validation. */
export declare class ValidationError extends TypeError {
    /** Standard Schema validation issues reported for the value. */
    issues: readonly StandardSchemaV1.Issue[];
    name: string;
    static formatPath(path: StandardSchemaV1.Issue['path']): string;
    constructor(
    /** Standard Schema validation issues reported for the value. */
    issues: readonly StandardSchemaV1.Issue[], message?: string);
    /** Test whether `error` is a `ValidationError`, including across separate copies of `cordis`. */
    static is(error: unknown): error is ValidationError;
    /**
     * Extract plain property keys from a Standard Schema issue path.
     * @experimental
     */
    static normalizePath(path?: StandardSchemaV1.Issue['path']): PropertyKey[];
}
/**
 * Validate and normalize `config` synchronously against `runtime.Config`.
 *
 * - Returns `config` unchanged when `runtime.Config` is absent.
 * - Throws `ValidationError` when validation reports issues.
 * - Throws `TypeError` if the schema returns a promise.
 * @internal
 */
export declare function resolveConfig(runtime: Component.Runtime, config: any): any;
/**
 * An ordered list whose entries are removed through the disposers returned on insertion.
 * @experimental
 */
export declare class DisposableList<T extends WeakKey> {
    private sn;
    private head;
    private tail;
    private weak;
    /**
     * Number of entries currently in the list.
     * @experimental
     */
    get length(): number;
    /**
     * Append `value` to the end of the list and return a disposer that removes this insertion.
     * @experimental
     */
    push(value: T): () => void;
    /**
     * Prepend `value` to the start of the list and return a disposer that removes this insertion.
     * @experimental
     */
    unshift(value: T): () => void;
    /**
     * Remove the most recent insertion of `value` from the list.
     * @experimental
     */
    delete(value: T): void;
    /**
     * Remove all entries and return them in iteration order.
     * @experimental
     */
    drain(): T[];
    [Symbol.iterator](): IterableIterator<T>;
}
export interface Tracker {
    associate?: string;
    property?: string;
    noShadow?: boolean;
}
/**
 * Shared global symbols used internally and re-exposed as static constants on `Context` and `Service`.
 * @experimental
 */
export declare const symbols: {
    shadow: symbol;
    caller: symbol;
    receiver: symbol;
    original: symbol;
    decorator: symbol;
    initHooks: symbol;
    checkProto: symbol;
    root: typeof Context.root;
    /** @deprecated No longer used. */
    effect: typeof Context.effect;
    filter: typeof Context.filter;
    isolate: typeof Context.isolate;
    intercept: typeof Context.intercept;
    init: typeof Service.init;
    check: typeof Service.check;
    invoke: typeof Service.invoke;
    metadata: typeof Service.metadata;
    extend: typeof Service.extend;
    tracker: typeof Service.tracker;
    mergeIntercept: typeof Service.mergeIntercept;
    resolveIntercept: typeof Service.resolveIntercept;
};
/** @internal */
export declare function isConstructor(func: any): func is new (...args: any) => any;
/** @internal */
export declare function joinPrototype(proto1: {}, proto2: {}): any;
/** @internal */
export declare function isObject(value: any): value is {};
/** @internal */
export declare function getPropertyDescriptor(target: any, prop: string | symbol): TypedPropertyDescriptor<any> | undefined;
/** @internal */
export declare function getTraceable<T>(ctx: Context, value: T): T;
/** @internal */
export declare function withProps(target: any, props?: {}): any;
/** @internal */
export declare function createCallable(name: string, proto: {}, tracker: Tracker): any;
/** @experimental */
export interface StackInfo {
    offset: number;
    error: Error;
}
/**
 * Run `callback` and splice outer stack frames from `getStack` into any
 * synchronous or asynchronous error carrying a `stack` property.
 * @experimental
 */
export declare function composeError<T>(callback: (info: StackInfo) => T, getStack?: () => string[]): T;
/** @internal */
export declare function formatError(reason: unknown, getStack: () => string[]): unknown;
/** @internal */
export interface SuppressedError extends Error {
    error: any;
    suppressed: any;
}
/** @internal */
export interface SuppressedErrorConstructor {
    new (error: any, suppressed: any, message?: string): SuppressedError;
    (error: any, suppressed: any, message?: string): SuppressedError;
    readonly prototype: SuppressedError;
}
/** @internal */
export declare const SuppressedError: SuppressedErrorConstructor;
/** @internal */
export declare function buildStack(offset?: number): () => string[];
