import { Awaitable, Dict } from './cosmokit.ts';
import { Context } from './context.ts';
import { Component } from './registry.ts';
import { Impl } from './reflect.ts';
import { StandardSchemaV1 } from './standard-schema.ts';
declare module './context.ts' {
    interface Context extends Pick<Fiber, 'effect'> {
        fiber: Fiber;
    }
}
export declare class ValidationError extends TypeError {
    issues: readonly StandardSchemaV1.Issue[];
    name: string;
    constructor(issues: readonly StandardSchemaV1.Issue[]);
    static is(error: unknown): error is ValidationError;
    static normalizePath(path?: StandardSchemaV1.Issue['path']): PropertyKey[];
    static formatPath(path: StandardSchemaV1.Issue['path']): string;
}
export declare function resolveConfig(runtime: Component.Runtime, config: any): any;
interface AsyncDisposable<T extends Awaitable<void> = Awaitable<void>> extends PromiseLike<() => T> {
    (): T;
}
export type Disposable<T = any> = () => T;
export type Effect<T = any> = SyncEffect<T> | AsyncEffect<T>;
type SyncEffect<T = any> = Disposable<T> | Iterable<Disposable<T>, void, void>;
type AsyncEffect<T = any> = Promise<Disposable<T>> | AsyncIterable<Disposable<T>, void, void>;
export interface EffectMeta {
    label: string;
    children: EffectMeta[];
}
export declare const enum FiberState {
    PENDING = 0,
    LOADING = 1,
    ACTIVE = 2,
    FAILED = 3,
    DISPOSED = 4,
    UNLOADING = 5,
    UPDATING = 6
}
export declare class CordisError extends Error {
    code: CordisError.Code;
    constructor(code: CordisError.Code, message?: string);
}
export declare namespace CordisError {
    type Code = keyof typeof Code;
    const Code: {
        readonly INACTIVE_EFFECT: 'cannot create effect on inactive context';
        readonly UPDATE_SUPERSEDED: 'update superseded before it was applied';
    };
}
export declare namespace Fiber {
    interface Options {
        getStack?: (this: void) => string[];
        config?: (this: Fiber, config: any, resolve: (config: any) => any) => any;
        commit?: (this: Fiber, config: any) => void;
        dispose?: (this: Fiber) => void;
    }
}
export declare class Fiber<T = unknown> implements PromiseLike<T | undefined> {
    parent: Context;
    config: any;
    inject: Dict<any>;
    runtime: Component.Runtime | null;
    readonly options: Fiber.Options;
    uid: number | null;
    readonly ctx: Context;
    state: FiberState;
    readonly dispose: () => Promise<void>;
    committed: Readonly<Dict<Impl>> | undefined;
    readonly provisions: Set<Impl>;
    inertia: Promise<void> | undefined;
    private readonly _hooks;
    private readonly _disposables;
    protected context: Context;
    private _failure;
    private _instance;
    private _revision;
    private _configRevision;
    private _effectiveConfig;
    private _runner;
    private _store;
    private _release;
    private _remove;
    private _pendingUpdates;
    constructor(parent: Context, config: any, inject: Dict<any>, runtime: Component.Runtime | null, options?: Fiber.Options);
    /**
     * Stop disposing `dispose` with this fiber, so that the caller becomes
     * responsible for calling it.
     * @returns whether `dispose` was registered on this fiber
     */
    leak(dispose: Disposable): boolean;
    get name(): string;
    assertActive(): void;
    /** Raw input retained for the next activation, without evaluating expressions or validating it. */
    get rawConfig(): unknown;
    /** Retain raw input without changing the running config or triggering an update. */
    set rawConfig(config: unknown);
    /**
     * The object passed to plugin activation or the latest successful update that retained the instance.
     * Candidate resolution does not publish it; volatile updates retain its references.
     * Undefined before activation and readable after unload; callers requiring a live instance check `state`.
     */
    get effectiveConfig(): unknown;
    /**
     * Evaluate and validate a candidate using this fiber's `options.config`, `internal/config` hooks, and runtime schema.
     * Does not publish the result, replace raw input, or commit running volatile references.
     */
    resolveConfig(config: unknown): unknown;
    private _resolve;
    /**
     * Resolve the pending updates from the latest one. The first update that
     * resolves is applied and supersedes the earlier ones; an update that fails
     * to resolve is rejected. The result is that of applying the pending updates
     * one by one in the order they were submitted.
     * @returns the resolved config of the applied update, if any
     */
    private _resolveUpdate;
    /**
     * Apply a resolved update: store its config, commit it and fulfill it. A
     * failed commit is only logged, since this runs inside a state transition.
     */
    private _applyUpdate;
    /** Call a callback of the options whose failure is only logged. */
    private _callback;
    private _execute;
    effect<T>(execute: () => Disposable<T>, label?: string): Disposable<T>;
    effect(execute: () => SyncEffect, label?: string): Disposable<Awaitable<void>>;
    effect(execute: () => AsyncEffect, label?: string): AsyncDisposable<Promise<void>>;
    effect(execute: () => Effect, label?: string): AsyncDisposable<Awaitable<void>>;
    getEffects(): EffectMeta[];
    /** Whether a fiber in the given state provides its services. */
    private static _isAvailable;
    private _getState;
    private _updateState;
    private _checkImpl;
    private _replace;
    private _refresh;
    private _setEpoch;
    private _reload;
    /**
     * Called when a load or an update of the execution of `epoch` ends. The
     * execution is unloaded if it is no longer the target, and otherwise takes
     * the pending updates, if any.
     */
    private _continue;
    /**
     * Update the loaded execution with the pending updates. An update is
     * resolved before the fiber enters UPDATING; if none resolves, the state is
     * left as is.
     */
    private _updateActive;
    private _unload;
    /** @deprecated Use `await fiber` or `fiber.then()` instead. */
    await(): Promise<T | undefined>;
    /**
     * Wait until the fiber is in a *settled* state, i.e. `ACTIVE`, `PENDING`, `FAILED` or `DISPOSED`. The promise is
     * - rejected with the failure, if the fiber is `FAILED`;
     * - resolved with the instance of the current execution, if the fiber is `ACTIVE` and its component is a class;
     * - resolved with `undefined` otherwise.
     */
    then<R1 = T | undefined, R2 = never>(onFulfilled?: ((value: T | undefined) => R1 | PromiseLike<R1>) | null, onRejected?: ((reason: any) => R2 | PromiseLike<R2>) | null): Promise<R1 | R2>;
    private _bump;
    restart(): void;
    /**
     * Update an execution that is not loaded and has no work in flight with the
     * pending updates. A fiber that failed is loaded again once an update is
     * applied.
     */
    private _updateInactive;
    update(config: any, noCommit?: boolean): Promise<void>;
}
export {};
