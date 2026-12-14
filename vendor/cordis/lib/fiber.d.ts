import { Awaitable, Dict } from './cosmokit.ts';
import { Context } from './context.ts';
import { Component } from './registry.ts';
import { DisposableList } from './utils.ts';
declare module './context.ts' {
    interface Context extends Pick<Fiber, 'effect'> {
        /** The fiber associated with this context. */
        fiber: Fiber;
    }
}
export interface AsyncDisposable<T extends Awaitable<void> = Awaitable<void>> extends PromiseLike<() => T> {
    (): T;
}
export type Disposable<T = any> = () => T;
export type Effect<T = any> = SyncEffect<T> | AsyncEffect<T>;
export type SyncEffect<T = any> = Disposable<T> | Iterable<Disposable<T>, void, void>;
export type AsyncEffect<T = any> = Promise<Disposable<T>> | AsyncIterable<Disposable<T>, void, void>;
/** @experimental */
export interface EffectMetadata {
    /** Human-readable label identifying the effect (such as `ctx.on("event")`). */
    label?: string;
    /** Metadata of nested effects collected while this effect executed. */
    children: EffectMetadata[];
}
export interface EffectMeta {
    label: string;
    children: EffectMeta[];
}
/** Lifecycle state of a `Fiber`. */
export declare enum FiberState {
    /** Waiting for required services to become available. */
    PENDING = 0,
    /** Executing the component callback or constructor and its initialization effect. */
    LOADING = 1,
    /** Loaded and providing its services. */
    ACTIVE = 2,
    /** Failed during configuration resolution or loading; recovers via `restart()`, `update()` or `registry.replace()`. */
    FAILED = 3,
    /** Permanently disposed; cannot be restarted or updated. */
    DISPOSED = 4,
    /** Waiting for dependent fibers to unload and running registered disposers. */
    UNLOADING = 5
}
/**
 * Error thrown when an operation is invalid for the fiber's current lifecycle state.
 * @experimental
 */
export declare class FiberError extends Error {
    /** Machine-readable error code. */
    code: FiberError.Code;
    /** @param message - optional message overriding `FiberError.Code[code]`. */
    constructor(
    /** Machine-readable error code. */
    code: FiberError.Code, message?: string);
}
/** @experimental */
export declare namespace FiberError {
    type Code = keyof typeof Code;
    /** Machine-readable error codes and their default messages. */
    const Code: {
        readonly NOT_RUNNING: 'cannot create effect on a fiber that is not running';
        readonly DISPOSED: 'fiber has been disposed';
        readonly INACTIVE_EFFECT: 'cannot create effect on inactive context while its fiber is not running';
    };
}
export { FiberError as CordisError };
export declare namespace Fiber {
    /** @experimental */
    interface Options {
        /** Return outer call-site stack frames spliced into errors from this fiber. */
        getStack?: (this: void) => string[];
        /** Custom configuration resolver wrapping the default resolution step. Must not change the fiber's state. */
        config?: (this: Fiber, config: any, resolve: (config: any) => any) => any;
        /** Callback invoked synchronously when a resolved update is applied. Must not change the fiber's state. */
        commit?: (this: Fiber, config: any) => void;
        /** Callback invoked synchronously during fiber disposal. Must not change the fiber's state. */
        dispose?: (this: Fiber) => void;
    }
}
/**
 * Runtime instantiation of a component created by `ctx.use()`, managing its
 * dependency state, configuration, effects and lifecycle transitions.
 */
export declare class Fiber<T = unknown> {
    parent: Context;
    config: any;
    inject: Dict<any>;
    runtime: Component.Runtime | null;
    readonly options: Fiber.Options;
    /**
     * Unique identifier within the registry; `0` for the root fiber and `null` once disposed.
     * @experimental
     */
    uid: number | null;
    /** Context created for this fiber's component. */
    readonly ctx: Context;
    /** Dispose this fiber (or restart the root fiber) and resolve once teardown completes. */
    readonly dispose: () => Promise<void>;
    private _state;
    private _inertia;
    private committed;
    private readonly provisions;
    private readonly _hooks;
    readonly _disposables: DisposableList<Disposable<any>>;
    private readonly _effects;
    private _failure;
    private _instance;
    private _revision;
    private _runner;
    private _store;
    private _release;
    private _remove;
    private _configRevision;
    private _effectiveConfig;
    private _draining;
    /** @experimental */
    constructor(parent: Context, config: any, inject: Dict<any>, runtime: Component.Runtime | null, options?: Fiber.Options);
    /** Current lifecycle state of this fiber. */
    get state(): FiberState;
    /** Whether this fiber is in a running lifecycle state (`LOADING` or `ACTIVE`) and has not been disposed. */
    get isRunning(): boolean;
    /** Whether this fiber is in a lifecycle state that provides services (`ACTIVE`). */
    get isReady(): boolean;
    /**
     * Promise for the in-flight lifecycle phase (`LOADING` or `UNLOADING`), or `undefined` when settled.
     * @experimental
     */
    get inertia(): Promise<void> | undefined;
    /**
     * Detach an effect disposer created by `effect()` from this fiber so that
     * the caller becomes responsible for calling it.
     * @experimental
     */
    leak(dispose: Disposable): void;
    /** Display name inherited from the nearest named ancestor fiber, or `'root'`. */
    get name(): string;
    /**
     * Throw a `FiberError` if this fiber is not running.
     * @experimental
     */
    assertRunning(): void;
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
     * Evaluate and validate a candidate using this fiber's `internal/config` hooks and runtime schema.
     * Does not publish the result, replace raw input, or commit running volatile references.
     * Required injections must be available when a hook uses them.
     * @param config Raw candidate input.
     * @returns The candidate's resolved config, retaining the schema's result identity.
     * @throws {ValidationError} when the runtime schema rejects the candidate; hook errors propagate.
     */
    resolveConfig(config: unknown): unknown;
    private _callback;
    private _execute;
    private _registerEffect;
    private _collect;
    /**
     * Register a revertible effect on this fiber. Throws a `FiberError` if the fiber is not running.
     *
     * @param label - diagnostic label identifying the effect.
     * @returns a callable, thenable handle whose invocation reverts the effect and whose `await` observes setup.
     * @remarks
     * ## Setup
     *
     * `execute` runs immediately and may return a disposer, `null`/`undefined`, a sync/async iterable yielding disposers, or a promise thereof.
     *
     * - Synchronous setup throws directly on error, draining already-collected disposers in reverse order without registering the effect (logging rollback failures via `ctx.logger.error` and waiting on any async rollback during fiber unload).
     * - Asynchronous setup reports its outcome through `await dispose`, resolving to a disposer sharing the same teardown on fulfillment, or rejecting with the setup error and rolling back collected disposers on rejection.
     *
     * ## Teardown
     *
     * Calling the returned disposer (or unloading the fiber) starts a shared, idempotent teardown that drains collected disposers serially in LIFO order, folding multiple failures into a `SuppressedError` chain.
     *
     * - Sync cleanup runs immediately. The returned promise joins all outstanding setup and cleanup.
     * - Reflects only teardown or rollback errors, never setup errors.
     */
    effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>>;
    effect(execute: () => Effect, label?: string): AsyncDisposable<Promise<void>>;
    /**
     * Return the diagnostic `EffectMetadata` trees of all effects currently registered on this fiber.
     * @experimental
     */
    getEffects(): EffectMetadata[];
    private _getState;
    private _updateState;
    _checkImpl(name: string): boolean | undefined;
    private _replace;
    private _refresh;
    private _setEpoch;
    private _reload;
    private _unload;
    await(): Promise<T | undefined>;
    protected _result(): T | undefined;
    restart(): Promise<void>;
    update(config: any, noCommit?: boolean): Promise<void>;
    private _hasUpdateHandlers;
    private _commitUpdate;
}
export declare class ComponentFiber<T = unknown> extends Fiber<T> implements PromiseLike<T | undefined> {
    update(config: any, noCommit?: boolean): Promise<void>;
    /**
     * Wait until the fiber is in a *settled* state, i.e. `ACTIVE`, `PENDING`, `FAILED` or `DISPOSED`. The promise is
     * - rejected with the failure, if the fiber is `FAILED`;
     * - resolved with the instance of the current execution, if the fiber is `ACTIVE` and its component is a class;
     * - resolved with `undefined` otherwise.
     */
    then<R1 = T | undefined, R2 = never>(onFulfilled?: ((value: T | undefined) => R1 | PromiseLike<R1>) | null, onRejected?: ((reason: any) => R2 | PromiseLike<R2>) | null): Promise<R1 | R2>;
}
export declare class PluginFiber extends Fiber<PluginFiber> {
    protected _result(): this;
}
export type PluginHandle = PluginFiber & PromiseLike<PluginFiber>;
