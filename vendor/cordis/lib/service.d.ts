import { Context } from './context.ts';
import { symbols } from './utils.ts';
/** Base class for services registered on `Context`. */
export declare abstract class Service<out T = never> {
    /** Context associated with this service instance. */
    protected ctx: Context;
    /** Symbol key for an optional instance method run after class construction; its return value is collected as an effect. */
    static readonly init: unique symbol;
    /**
     * Symbol key for an optional availability predicate evaluated in a dependent's context before admitting it.
     * @experimental
     */
    static readonly check: unique symbol;
    /**
     * Symbol key for the call body of a callable service.
     * @experimental
     */
    static readonly invoke: unique symbol;
    /**
     * Symbol key carrying the phantom intercept-metadata type parameter `T`.
     * @experimental
     */
    static readonly metadata: unique symbol;
    /**
     * Symbol key for the protected helper that derives an extended service instance.
     * @experimental
     */
    static readonly extend: unique symbol;
    /**
     * Symbol key for context-tracing metadata attached to tracked objects.
     * @experimental
     */
    static readonly tracker: unique symbol;
    /**
     * Symbol key for the hook that merges intercept metadata values.
     * @experimental
     */
    static readonly mergeIntercept: unique symbol;
    /**
     * Symbol key for the helper that resolves effective intercept metadata for the current caller.
     * @experimental
     */
    static readonly resolveIntercept: unique symbol;
    [symbols.metadata]: T;
    /** The service name under which this instance is registered. */
    name: string;
    /** Register this instance as service `name` on `ctx`. */
    constructor(
    /** Context associated with this service instance. */
    ctx: Context, name: string);
    /**
     * Default event filter matching contexts in the same isolation realm for this service.
     * @experimental
     */
    protected [symbols.filter](ctx: Context): boolean;
    /**
     * Derive an instance inheriting from this service with `props` assigned, preserving callability when `[Service.invoke]` is defined.
     * @experimental
     */
    protected [symbols.extend](props?: any): any;
    /**
     * Merge intercept metadata values ordered from lowest to highest precedence.
     * Defaults to a shallow `Object.assign`.
     * @experimental
     */
    [symbols.mergeIntercept](...values: T[]): T;
    /**
     * Resolve the effective intercept metadata for the current caller by combining
     * the admitting fiber's `inject` metadata and ancestor `ctx.intercept()`
     * entries through `[Service.mergeIntercept]`.
     * @experimental
     */
    [symbols.resolveIntercept](): T;
    static [Symbol.hasInstance](instance: any): boolean;
}
