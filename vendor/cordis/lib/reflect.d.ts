import { Dict } from './cosmokit.ts';
import { Context } from './context.ts';
import type { Disposable, Fiber } from './fiber.ts';
declare module './context.ts' {
    interface Context extends Pick<ReflectService, 'get' | 'set' | 'provide' | 'accessor' | 'mixin'> {
    }
}
/**
 * Context property descriptor registered on `ReflectService`.
 * @experimental
 */
export type Property = Property.Service | Property.Accessor;
/** @experimental */
export declare namespace Property {
    interface Service {
        type: 'service';
    }
    interface Accessor {
        type: 'accessor';
        /**
         * Compute the property value. Throwing the provided stack-less `error`
         * placeholder raises a native `Error` carrying its message and caller stack.
         */
        get: (this: Context, receiver: any, error: Error) => any;
        /**
         * Assign the property value; return `false` to reject the write.
         * Throwing `error` raises a native `Error` carrying its message and caller stack.
         */
        set?: (this: Context, value: any, receiver: any, error: Error) => boolean;
    }
}
/**
 * Active service implementation record stored in `ReflectService.store`.
 * @experimental
 */
export interface Impl {
    uid: number;
    name: string;
    ctx: Context;
    dependents: Set<Fiber>;
    release?: () => void;
    value?: any;
    check?: () => boolean;
    isolate: symbol;
}
/**
 * Resolve an access to service `name` from the def site `ctx` by walking up its fibers.
 * `fiber` is the fiber whose `inject` admits the access, and `impl` is the impl the access reaches.
 *
 * - `{ impl }`: a fiber provides the impl itself in the same isolation realm.
 * - `{ fiber, impl }`: the impl comes from the committed view of `fiber`.
 * - `{ fiber }`: `fiber` declares the service but is inactive.
 * - `undefined`: no fiber declares the service, or the walk reaches a context that isolates `name` again.
 * @internal
 */
export declare function locate(ctx: Context, name: string): {
    fiber?: Fiber;
    impl?: Impl;
} | undefined;
/** Reflection service installed as `ctx.reflect`, backing the context proxy, service store, accessors and mixins. */
export declare class ReflectService {
    private ctx;
    /** Proxy traps implementing property resolution on `Context`. */
    private static handler;
    /**
     * Map from isolation realm symbols to active service implementation records.
     * @experimental
     */
    store: Dict<Impl, symbol>;
    readonly props: Dict<Property>;
    private _serviceCounts;
    private _implCounter;
    constructor(ctx: Context);
    /**
     * Read a service value directly from the store without requiring `inject`.
     * @param strict - when `true` (default), returns `undefined` unless the providing fiber is ready (`fiber.isReady`).
     */
    get<K extends string & keyof Context>(name: K, strict?: boolean): undefined | Context[K];
    get(name: string, strict?: boolean): any;
    /** Look up the `Impl` record for `name` in the current isolation realm. */
    private _getImpl;
    /**
     * Replace the value of a service provided by the current fiber.
     * Throws if `name` is not provided in the current realm or is provided by another fiber.
     * @experimental
     */
    set<K extends string & keyof Context>(name: K, value: undefined | Context[K]): boolean;
    set(name: string, value: any): boolean;
    /**
     * Register a service implementation that is removed on unload.
     *
     * - Throws if `name` is already declared as an accessor or already provided in the same isolation realm.
     * - Disposal notifies dependents and waits for all dependent fibers to finish unloading before withdrawing the provision.
     * @param check - optional availability predicate evaluated in a dependent's context.
     * @returns a disposer that unregisters the service.
     * @experimental
     */
    provide<K extends string & keyof Context>(name: K, value?: Context[K], check?: () => boolean): Disposable<Promise<void>>;
    provide(name: string, value?: any, check?: () => boolean): Disposable<Promise<void>>;
    /**
     * Re-evaluate fibers depending on `names` within isolation realms matching `filter`.
     * @experimental
     */
    notify(names: string[], filter?: (ctx: Context, name: string) => boolean): void;
    /**
     * Define a computed context property backed by `get` and optional `set` hooks.
     * Throws if `name` is already declared.
     * @experimental
     */
    accessor(name: string, options: Omit<Property.Accessor, 'type'>): Disposable<Promise<void>>;
    /**
     * Expose `name:key` as `ctx[name][key]` in the accessing context.
     * @experimental
     */
    namespace(name: string): Disposable<Promise<void>>;
    /**
     * Forward selected members of service `name` onto `ctx` as accessors.
     * @param mixins - property names to forward as-is, or a map from source keys to context keys.
     * @experimental
     */
    mixin<K extends string & keyof Context>(name: K, mixins: (string & keyof Context & keyof Context[K])[] | Dict<string>): Disposable<Promise<void>>;
    /**
     * Forward selected members of `source` onto `ctx` as accessors.
     * @param mixins - property names to forward as-is, or a map from source keys to context keys.
     * @experimental
     */
    mixin<T extends {}>(source: T, mixins: (string & keyof Context & keyof T)[] | Dict<string>): Disposable<Promise<void>>;
    mixin(source: any, mixins: string[] | Dict<string>): Disposable<Promise<void>>;
    private trace;
    private bind;
}
