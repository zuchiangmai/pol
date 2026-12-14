import { Awaitable, Promisify } from './cosmokit.ts';
import { Context } from './context.ts';
import { type Disposable, Fiber, FiberState } from './fiber.ts';
export type Parameters<F> = F extends (...args: infer P) => any ? P : never;
export type ReturnType<F> = F extends (...args: any) => infer R ? R : never;
export type ThisType<F> = F extends (this: infer T, ...args: any) => any ? T : never;
export type DispatchMode = 'emit' | 'parallel' | 'serial' | 'bail' | 'waterfall';
declare module './context.ts' {
    interface Context {
        /**
         * Dispatch an event asynchronously to all matching listeners concurrently.
         *
         * - Every matching listener still registered when reached runs even if an earlier listener fails.
         * - Failures are collected and rejected together as an `AggregateError` after all listeners settle.
         */
        parallel<K extends keyof Events>(name: K, ...args: Parameters<Events[K]>): Promise<void>;
        /**
         * Dispatch an event asynchronously to all matching listeners concurrently
         * with an explicit `this` receiver (also consulted for `[Context.filter]`).
         *
         * - Every matching listener still registered when reached runs even if an earlier listener fails.
         * - Failures are collected and rejected together as an `AggregateError` after all listeners settle.
         */
        parallel<K extends keyof Events>(thisArg: NoInfer<ThisType<Events[K]>>, name: K, ...args: Parameters<Events[K]>): Promise<void>;
        /**
         * Dispatch an event synchronously to all matching listeners.
         *
         * - Every matching listener still registered when reached runs even if an earlier listener throws.
         * - Thrown errors are collected and rethrown together as an `AggregateError`.
         */
        emit<K extends keyof Events>(name: K, ...args: Parameters<Events[K]>): void;
        /**
         * Dispatch an event synchronously to all matching listeners with an
         * explicit `this` receiver (also consulted for `[Context.filter]`).
         *
         * - Every matching listener still registered when reached runs even if an earlier listener throws.
         * - Thrown errors are collected and rethrown together as an `AggregateError`.
         */
        emit<K extends keyof Events>(thisArg: NoInfer<ThisType<Events[K]>>, name: K, ...args: Parameters<Events[K]>): void;
        /**
         * Dispatch an event asynchronously in order, awaiting each matching
         * listener until one returns a non-nullish value.
         * @returns the first non-nullish return value, or `undefined` if none bails.
         */
        serial<K extends keyof Events>(name: K, ...args: Parameters<Events[K]>): Promisify<ReturnType<Events[K]>>;
        /**
         * Dispatch an event asynchronously in order with an explicit `this`
         * receiver (also consulted for `[Context.filter]`), awaiting each matching
         * listener until one returns a non-nullish value.
         * @returns the first non-nullish return value, or `undefined` if none bails.
         */
        serial<K extends keyof Events>(thisArg: NoInfer<ThisType<Events[K]>>, name: K, ...args: Parameters<Events[K]>): Promisify<ReturnType<Events[K]>>;
        /**
         * Dispatch an event synchronously in order until a matching listener
         * returns a non-nullish value.
         * @returns the first non-nullish return value, or `undefined` if none bails.
         */
        bail<K extends keyof Events>(name: K, ...args: Parameters<Events[K]>): ReturnType<Events[K]>;
        /**
         * Dispatch an event synchronously in order with an explicit `this` receiver
         * (also consulted for `[Context.filter]`) until a matching listener returns
         * a non-nullish value.
         * @returns the first non-nullish return value, or `undefined` if none bails.
         */
        bail<K extends keyof Events>(thisArg: NoInfer<ThisType<Events[K]>>, name: K, ...args: Parameters<Events[K]>): ReturnType<Events[K]>;
        /**
         * Dispatch an event whose final argument is a `next` continuation.
         *
         * - Listeners wrap the remaining chain outermost-first; calling `next()` invokes the next listener and finally the supplied callback.
         * - Omitting `next()` short-circuits the remainder of the chain.
         */
        waterfall<K extends keyof Events>(name: K, ...args: Parameters<Events[K]>): ReturnType<Events[K]>;
        /**
         * Dispatch an event with an explicit `this` receiver (also consulted for
         * `[Context.filter]`) whose final argument is a `next` continuation.
         *
         * - Listeners wrap the remaining chain outermost-first; calling `next()` invokes the next listener and finally the supplied callback.
         * - Omitting `next()` short-circuits the remainder of the chain.
         */
        waterfall<K extends keyof Events>(thisArg: NoInfer<ThisType<Events[K]>>, name: K, ...args: Parameters<Events[K]>): ReturnType<Events[K]>;
        /**
         * Register an event listener that is removed on unload.
         * @param options - listener options; a boolean is shorthand for `{ prepend }`.
         * @returns a disposer that unregisters the listener.
         */
        on<K extends keyof Events>(name: K, listener: Events[K], options?: boolean | EventOptions): Disposable<void>;
        /**
         * Register an event listener that unregisters itself upon its first invocation.
         * @param options - listener options; a boolean is shorthand for `{ prepend }`.
         * @returns a disposer that unregisters the listener before it fires.
         */
        once<K extends keyof Events>(name: K, listener: Events[K], options?: boolean | EventOptions): Disposable<void>;
    }
}
export interface EventOptions {
    /** Insert the listener before existing listeners for the same event. */
    prepend?: boolean;
    /**
     * Receive dispatches regardless of the receiver's `[Context.filter]`.
     * @experimental
     */
    global?: boolean;
}
export interface Hook extends EventOptions {
    ctx: Context;
    callback: (...args: any[]) => any;
    removed?: boolean;
}
/** Event bus installed as `ctx.events`, whose dispatch and subscription methods are mixed onto `Context`. */
export declare class EventsService {
    private ctx;
    private _hooks;
    constructor(ctx: Context);
    private _isInactive;
    private _resolve;
    /**
     * Resolve bound listener callbacks for an event dispatch.
     * @deprecated
     */
    dispatch(type: string, args: any[]): ((...args: any[]) => any)[];
    /** @see Context.parallel */
    parallel(...args: any[]): Promise<void>;
    /** @see Context.emit */
    emit(...args: any[]): void;
    /** @see Context.serial */
    serial(...args: any[]): Promise<any>;
    /** @see Context.bail */
    bail(...args: any[]): any;
    /** @see Context.waterfall */
    waterfall(...args: any[]): any;
    private register;
    private unregister;
    /** @see Context.on */
    on(name: string | symbol, listener: (...args: any) => any, options?: boolean | EventOptions): any;
    /** @see Context.once */
    once(name: string | symbol, listener: (...args: any) => any, options?: boolean | EventOptions): any;
}
export interface Events {
    [key: symbol]: (...args: any[]) => any;
    /**
     * A component fiber was registered in the registry, or removed with its `uid` cleared to `null` on disposal.
     * Listeners must not change the fiber's state.
     * @experimental
     * @mode emit
     */
    'internal/fiber'(fiber: Fiber): void;
    'internal/plugin'(fiber: Fiber): void;
    'internal/commit'(fiber: Fiber, raw: unknown): void;
    'loader/volatile-update'(paths: string[][]): void;
    /**
     * A fiber was reassigned to a replacement component by `registry.replace()`,
     * before its dependencies are re-checked and the fiber restarts.
     * Listeners must not change the fiber's state.
     * @experimental
     * @mode emit
     */
    'internal/replace'(fiber: Fiber): void;
    /**
     * A fiber transitioned to a new `FiberState`.
     * Listeners must not change the fiber's state.
     * @experimental
     * @mode emit
     */
    'internal/status'(fiber: Fiber, oldValue: FiberState): void;
    /**
     * A service binding was refreshed in the matching isolation realm.
     * @experimental
     * @mode emit
     */
    'internal/service'(this: Context, name: string, value: any): void;
    /**
     * Apply a resolved configuration update to an active fiber.
     *
     * - Calling `next()` marks the execution for restart; omitting `next()` applies the update in place.
     * - Non-global listeners registered via `ctx.on()` are scoped to that context's fiber.
     * @experimental
     * @mode waterfall
     */
    'internal/update'(this: Fiber, resolvedConfig: any, next: () => Awaitable<void>): Awaitable<void>;
    /**
     * Resolve a fiber's raw configuration before activation or update.
     * The built-in listener validates the result of `next()` against `fiber.runtime.Config`.
     * Listeners must not change the fiber's state.
     * @experimental
     * @mode waterfall
     */
    'internal/config'(fiber: Fiber, next: () => any): any;
    /**
     * Intercept a non-accessor service property read on a component context proxy.
     * Throwing `error` produces an `Error` with the caller's stack trace.
     * @experimental
     * @mode waterfall
     */
    'internal/get'(ctx: Context, name: string, error: Error, next: () => any): any;
    /**
     * Intercept a non-accessor service property assignment on a context proxy.
     * Throwing `error` produces an `Error` with the caller's stack trace.
     * @experimental
     * @mode waterfall
     */
    'internal/set'(ctx: Context, name: string, value: any, error: Error, next: () => boolean): boolean;
    /**
     * Intercept listener registration in `ctx.on()`.
     * Returning a non-nullish disposer replaces default registration.
     * @experimental
     * @mode bail
     */
    'internal/listener'(this: Context, name: string, listener: any, options: EventOptions): void | Disposable<void>;
    /**
     * An event whose name does not start with `'internal/'` is about to be dispatched.
     * @experimental
     * @mode emit
     */
    'internal/dispatch'(mode: DispatchMode, name: string | symbol, args: any[], thisArg: any): void;
}
